const pdfParse = require("pdf-parse")
const { generateInterviewReport, generateResumePdf } = require("../services/ai.service")
const interviewReportModel = require("../models/interviewReport.model")

async function extractPdfText(buffer) {
    if (typeof pdfParse === "function") {
        const parsed = await pdfParse(buffer)
        return parsed?.text || ""
    }

    if (pdfParse?.PDFParse) {
        const parser = new pdfParse.PDFParse({ data: Uint8Array.from(buffer) })
        const parsed = await parser.getText()
        return parsed?.text || ""
    }

    throw new Error("Unsupported pdf-parse export")
}

function resolveReportTitle(aiReport, body) {
    return (
        aiReport?.title?.trim() ||
        body?.title?.trim() ||
        body?.jobTitle?.trim() ||
        "Interview Preparation Report"
    )
}

/**
 * @description Controller to generate interview report based on user self description, resume and job description.
 */
async function generateInterViewReportController(req, res) {
    try {
        if (!req.file?.buffer) {
            return res.status(400).json({
                message: "Resume PDF file is required."
            })
        }

        const resumeText = (await extractPdfText(req.file.buffer)).trim()
        if (!resumeText) {
            return res.status(400).json({
                message: "Could not extract text from the uploaded PDF. Please upload a text-based resume."
            })
        }

        const { selfDescription = "", jobDescription = "" } = req.body

        const interViewReportByAi = await generateInterviewReport({
            resume: resumeText,
            selfDescription,
            jobDescription
        })

        const title = resolveReportTitle(interViewReportByAi, req.body)

        const interviewReport = await interviewReportModel.create({
            ...interViewReportByAi,
            user: req.user.id,
            resume: resumeText,
            selfDescription,
            jobDescription,
            title
        })

        return res.status(201).json({
            message: "Interview report generated successfully.",
            interviewReport
        })
    } catch (error) {
        console.error("generateInterViewReportController error:", error)
        const status = error?.status || error?.error?.code

        if (error?.name === "ValidationError") {
            return res.status(400).json({
                message: error.message
            })
        }

        if (status === 503 || status === 429) {
            return res.status(status).json({
                message: "AI service is currently busy. Please try again in a moment."
            })
        }

        return res.status(500).json({
            message: error?.message || "Failed to generate interview report."
        })
    }
}

/**
 * @description Controller to get interview report by interviewId.
 */
async function getInterviewReportByIdController(req, res) {
    try {
        const { interviewId } = req.params

        const interviewReport = await interviewReportModel.findOne({
            _id: interviewId,
            user: req.user.id
        })

        if (!interviewReport) {
            return res.status(404).json({
                message: "Interview report not found."
            })
        }

        return res.status(200).json({
            message: "Interview report fetched successfully.",
            interviewReport
        })
    } catch (error) {
        console.error("getInterviewReportByIdController error:", error)
        return res.status(500).json({
            message: error?.message || "Failed to fetch interview report."
        })
    }
}

/**
 * @description Controller to get all interview reports of logged in user.
 */
async function getAllInterviewReportsController(req, res) {
    try {
        const interviewReports = await interviewReportModel
            .find({ user: req.user.id })
            .sort({ createdAt: -1 })
            .select("-resume -selfDescription -jobDescription -__v -technicalQuestions -behavioralQuestions -skillGaps -preparationPlan")

        return res.status(200).json({
            message: "Interview reports fetched successfully.",
            interviewReports
        })
    } catch (error) {
        console.error("getAllInterviewReportsController error:", error)
        return res.status(500).json({
            message: error?.message || "Failed to fetch interview reports."
        })
    }
}

/**
 * @description Controller to generate resume PDF based on user self description, resume and job description.
 */
async function generateResumePdfController(req, res) {
    try {
        const { interviewReportId } = req.params

        const interviewReport = await interviewReportModel.findOne({
            _id: interviewReportId,
            user: req.user.id
        })

        if (!interviewReport) {
            return res.status(404).json({
                message: "Interview report not found."
            })
        }

        const { resume, jobDescription, selfDescription } = interviewReport

        const pdfBuffer = await generateResumePdf({
            resume,
            jobDescription,
            selfDescription
        })

        res.set({
            "Content-Type": "application/pdf",
            "Content-Disposition": `attachment; filename=resume_${interviewReportId}.pdf`
        })

        return res.send(pdfBuffer)
    } catch (error) {
        console.error("generateResumePdfController error:", error)
        const status = error?.status || error?.error?.code

        if (status === 503 || status === 429) {
            return res.status(status).json({
                message: "AI service is currently busy. Please try again in a moment."
            })
        }

        return res.status(500).json({
            message: error?.message || "Failed to generate resume PDF."
        })
    }
}

module.exports = {
    generateInterViewReportController,
    getInterviewReportByIdController,
    getAllInterviewReportsController,
    generateResumePdfController
}