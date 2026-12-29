const express = require("express")
const cookieParser = require("cookie-parser")
const cors = require("cors")

const app = express()

const normalizeOrigin = (url) => (url ? url.trim().replace(/\/+$/, "") : "")

const allowedOrigins = [
  normalizeOrigin(process.env.FRONTEND_URL),
  "http://localhost:5173",
].filter(Boolean)

app.use(express.json())
app.use(cookieParser())

const corsOptions = {
  origin(origin, callback) {
    const normalized = normalizeOrigin(origin)
    if (!origin || allowedOrigins.includes(normalized)) {
      return callback(null, true)
    }
    return callback(null, false)
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
}

app.use(cors(corsOptions))
app.options(/.*/, cors(corsOptions))

/* require all the routes here */
const authRouter = require("./routes/auth.routes")
const interviewRouter = require("./routes/interview.routes")

/* using all the routes here */
app.use("/api/auth", authRouter)
app.use("/api/interview", interviewRouter)

module.exports = app