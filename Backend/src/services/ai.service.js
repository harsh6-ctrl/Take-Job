const { GoogleGenAI, Type } = require("@google/genai")
const PDFDocument = require("pdfkit")

const ai = new GoogleGenAI({
    apiKey: process.env.GOOGLE_GENAI_API_KEY || process.env.GOOGLE_API_KEY
})

const PRIMARY_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"
const FALLBACK_MODELS = [
    ...new Set([PRIMARY_MODEL, "gemini-3.1-flash-lite", "gemini-3.8-flash"])
]
const MAX_ATTEMPTS = 3
const RETRYABLE_STATUS = [429, 500, 502, 503, 504]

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

async function generateContentWithRetry(params) {
    let busyError
    let lastError

    for (const model of FALLBACK_MODELS) {
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            try {
                return await ai.models.generateContent({ ...params, model })
            } catch (err) {
                lastError = err
                const status = err?.status || err?.error?.code

                // Model not available for this API key: try the next one
                if (status === 404) break

                // Bad request, bad key etc: retrying will not help
                if (status && !RETRYABLE_STATUS.includes(status)) throw err

                busyError = err
                console.warn(`Gemini ${model} failed (${status || err.message}), attempt ${attempt + 1}`)

                if (attempt < MAX_ATTEMPTS - 1) {
                    // about 1s, then 2s, plus jitter
                    await sleep(1000 * 2 ** attempt + Math.random() * 500)
                }
            }
        }
    }

    // Prefer the "busy" error so a missing fallback model does not hide it
    throw busyError || lastError
}

async function generateInterviewReport({ resume, selfDescription, jobDescription }) {
    const prompt = `Analyze the candidate's resume and self-description against the job description and return a complete JSON interview report.
Requirements:
- title: concise job title (non-empty)
- matchScore: number from 0 to 100
- technicalQuestions: at least 5 items (question, intention, answer)
- behavioralQuestions: at least 3 items (question, intention, answer)
- skillGaps: at least 2 items (skill, severity: "low" | "medium" | "high")
- preparationPlan: at least 3 day-wise items (day, focus, tasks)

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

// The built-in PDF fonts only cover Latin characters
function clean(value) {
    return String(value || "")
        .replace(/\u20B9/g, "Rs. ")
        .replace(/[\u2192\u27A1]/g, "->")
        .replace(/[\u2010\u2011\u2012]/g, "-")
        .replace(/[^\x20-\x7E\xA0-\xFF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC\n]/g, "")
        .trim()
}

function createResumePdf(data) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: "A4", margin: 48 })
        const chunks = []
        doc.on("data", (chunk) => chunks.push(chunk))
        doc.on("end", () => resolve(Buffer.concat(chunks)))
        doc.on("error", reject)

        const write = (text, { font = "Helvetica", size = 10, ...options } = {}) => {
            if (clean(text)) doc.font(font).fontSize(size).text(clean(text), options)
        }

        write(data.name, { font: "Helvetica-Bold", size: 20, align: "center" })
        write(data.contact, { align: "center" })

        for (const section of data.sections || []) {
            doc.moveDown(0.8)
            // keep a heading from being stranded at the bottom of a page
            if (doc.y > doc.page.height - 120) doc.addPage()
            write(clean(section.heading).toUpperCase(), { font: "Helvetica-Bold", size: 11.5 })
            doc.moveTo(48, doc.y + 1).lineTo(doc.page.width - 48, doc.y + 1).lineWidth(0.7).stroke()
            doc.moveDown(0.4)

            for (const item of section.items || []) {
                write(item.title, { font: "Helvetica-Bold", size: 10.5 })
                write(item.subtitle, { font: "Helvetica-Oblique" })
                const bullets = (item.bullets || []).map(clean).filter(Boolean)
                if (bullets.length) {
                    doc.font("Helvetica").fontSize(10)
                        .list(bullets, { bulletRadius: 1.8, textIndent: 10, bulletIndent: 4 })
                }
                doc.moveDown(0.3)
            }
        }

        doc.end()
    })
}

const text = { type: Type.STRING }

const resumeNativeSchema = {
    type: Type.OBJECT,
    properties: {
        name: text,
        contact: text,
        sections: {
            type: Type.ARRAY,
            items: {
                type: Type.OBJECT,
                properties: {
                    heading: text,
                    items: {
                        type: Type.ARRAY,
                        items: {
                            type: Type.OBJECT,
                            properties: {
                                title: text,
                                subtitle: text,
                                bullets: { type: Type.ARRAY, items: text }
                            }
                        }
                    }
                },
                required: ["heading", "items"]
            }
        }
    },
    required: ["name", "contact", "sections"]
}

async function generateResumePdf({ resume, selfDescription, jobDescription }) {
    const prompt = `Write an ATS-friendly resume tailored to the job description.
Rules:
- Use only facts found in the resume and self-description. Never invent skills, experience, numbers or dates.
- contact: one line with email, phone and links, separated by " | ".
- sections: for example Summary, Skills, Projects, Experience, Education.
- Each item may have a title, a subtitle and bullets. For Summary and Skills, use bullets only.
- Plain text only, no HTML or Markdown. Keep it to 1-2 pages.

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
            responseSchema: resumeNativeSchema
        }
    })

    const data = parseJsonResponse(extractResponseText(response))

    if (!data?.name || !data?.sections?.length) {
        throw new Error("Gemini returned an empty resume. Please retry.")
    }

    return createResumePdf(data)
}

module.exports = { generateInterviewReport, generateResumePdf }