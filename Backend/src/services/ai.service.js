const { GoogleGenAI, Type } = require("@google/genai")
const { z } = require("zod")
const puppeteer = require("puppeteer")

const ai = new GoogleGenAI({
    apiKey: process.env.GOOGLE_GENAI_API_KEY || process.env.GOOGLE_API_KEY
})

const envFallbacks = (process.env.GEMINI_FALLBACK_MODELS || "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean)

const PRIMARY_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"
const FALLBACK_MODELS = [
    PRIMARY_MODEL,
    ...envFallbacks
].filter((model, index, arr) => model && arr.indexOf(model) === index)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const questionItemSchema = {
    type: Type.OBJECT,
    properties: {
        question: { type: Type.STRING },
        intention: { type: Type.STRING },
        answer: { type: Type.STRING }
    },
    required: ["question", "intention", "answer"]
}

const interviewReportNativeSchema = {
    type: Type.OBJECT,
    properties: {
        title: { type: Type.STRING },
        matchScore: { type: Type.NUMBER },
        technicalQuestions: {
            type: Type.ARRAY,
            items: questionItemSchema
        },
        behavioralQuestions: {
            type: Type.ARRAY,
            items: questionItemSchema
        },
        skillGaps: {
            type: Type.ARRAY,
            items: {
                type: Type.OBJECT,
                properties: {
                    skill: { type: Type.STRING },
                    severity: { type: Type.STRING, enum: ["low", "medium", "high"] }
                },
                required: ["skill", "severity"]
            }
        },
        preparationPlan: {
            type: Type.ARRAY,
            items: {
                type: Type.OBJECT,
                properties: {
                    day: { type: Type.INTEGER },
                    focus: { type: Type.STRING },
                    tasks: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING }
                    }
                },
                required: ["day", "focus", "tasks"]
            }
        }
    },
    required: [
        "title",
        "matchScore",
        "technicalQuestions",
        "behavioralQuestions",
        "skillGaps",
        "preparationPlan"
    ]
}

function extractResponseText(response) {
    if (typeof response?.text === "string" && response.text.trim()) {
        return response.text
    }

    const parts = response?.candidates?.[0]?.content?.parts || []
    return parts.map((p) => p?.text || "").join("").trim()
}

function parseJsonResponse(text) {
    if (!text) {
        throw new Error("Empty response received from Gemini")
    }
    const cleaned = text
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim()
    return JSON.parse(cleaned)
}

function getErrorStatus(err) {
    return (
        err?.status ||
        err?.statusCode ||
        err?.code ||
        err?.error?.code ||
        err?.response?.status
    )
}

function isRetryableError(err) {
    const status = Number(getErrorStatus(err))
    if ([408, 429, 500, 502, 503, 504].includes(status)) return true
    const msg = String(err?.message || "").toLowerCase()
    return (
        msg.includes("unavailable") ||
        msg.includes("high demand") ||
        msg.includes("timeout")
    )
}

async function generateContentWithRetry(params) {
    let lastError

    for (const model of FALLBACK_MODELS) {
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                return await ai.models.generateContent({
                    ...params,
                    model
                })
            } catch (err) {
                lastError = err
                const status = getErrorStatus(err)
                console.warn(
                    `[AI] model=${model} attempt=${attempt + 1} failed (${status}):`,
                    err?.message
                )

                if (!isRetryableError(err)) {
                    break
                }

                if (attempt < 2) {
                    const backoff = 1200 * (attempt + 1) + Math.floor(Math.random() * 600)
                    await sleep(backoff)
                }
            }
        }
    }

    throw lastError
}

async function generateInterviewReport({ resume, selfDescription, jobDescription }) {
    const prompt = `Analyze the candidate's resume and self-description against the job description and return a complete JSON interview report.
Requirements:
- title: concise job title (non-empty)
- matchScore: number from 0 to 100
- technicalQuestions: at least 5 items (question, intention, answer)
- behavioralQuestions: at least 3 items (question, intention, answer)
- skillGaps: at least 2 items (skill, severity: "low" | "medium" | "high")
- preparationPlan: at least 7 day-wise items (day, focus, tasks)

Resume:
${resume}

Self Description:
${selfDescription || "Not provided"}

Job Description:
${jobDescription}
`

    const response = await generateContentWithRetry({
        contents: prompt,
        config: {
            responseMimeType: "application/json",
            responseSchema: interviewReportNativeSchema
        }
    })

    const rawText = extractResponseText(response)
    const parsed = parseJsonResponse(rawText)

    const hasQuestions =
        Array.isArray(parsed?.technicalQuestions) && parsed.technicalQuestions.length > 0

    if (!hasQuestions) {
        console.error("Incomplete AI report payload:", JSON.stringify(parsed, null, 2))
        throw new Error("Gemini returned an empty interview report. Please retry.")
    }

    return parsed
}

async function generatePdfFromHtml(htmlContent) {
    const launchOptions = {
        headless: true,
        args: [
            "--no-sandbox",
            "--disable-setuid-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
            "--no-zygote",
            "--single-process"
        ]
    }

    if (process.env.PUPPETEER_EXECUTABLE_PATH) {
        launchOptions.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH
    }

    const browser = await puppeteer.launch(launchOptions)

    try {
        const page = await browser.newPage()
        page.setDefaultTimeout(30000)
        await page.setContent(htmlContent, { waitUntil: "domcontentloaded" })

        const pdfBuffer = await page.pdf({
            format: "A4",
            printBackground: true,
            margin: {
                top: "15mm",
                bottom: "15mm",
                left: "12mm",
                right: "12mm"
            }
        })

        return pdfBuffer
    } finally {
        await browser.close().catch(() => {})
    }
}

async function generateResumePdf({ resume, selfDescription, jobDescription }) {
    const resumePdfSchema = z.object({
        html: z.string().min(1)
    })

    const prompt = `Generate an ATS-friendly HTML resume tailored to the job description.
Return JSON with a single field "html" and resume should be look like a human generated,professional.

Resume:
${resume}

Self Description:
${selfDescription || "Not provided"}

Job Description:
${jobDescription}
`

    const response = await generateContentWithRetry({
        contents: prompt,
        config: {
            responseMimeType: "application/json",
            responseSchema: {
                type: Type.OBJECT,
                properties: {
                    html: { type: Type.STRING }
                },
                required: ["html"]
            }
        }
    })

    const rawText = extractResponseText(response)
    const jsonContent = resumePdfSchema.parse(parseJsonResponse(rawText))

    return generatePdfFromHtml(jsonContent.html)
}

module.exports = { generateInterviewReport, generateResumePdf }