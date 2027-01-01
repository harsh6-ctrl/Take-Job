# Take-Job

An AI-assisted full-stack interview preparation and resume generation web application built with the MERN stack. Users can upload a resume
or enter a self-description alongside a target job description to generate a match score, skill gaps, technical/behavioral interview questions,
a preparation roadmap, and a downloadable PDF resume.

## Live Deployment

- **Frontend (Vercel):** https://take-job.vercel.app/
- **Backend (Render):** https://take-job.onrender.com
- **Repository:** https://github.com/harsh6-ctrl/Take-Job

## Tech Stack

- **Frontend:** React, Vite, SCSS, Axios, React Router
- **Backend:** Node.js, Express, MongoDB (Mongoose), JWT / Cookie Auth
- **AI Integration:** Google Gemini API (`@google/genai`)
- **PDF Generation:** Puppeteer / `puppeteer-core` (HTML-to-PDF pipeline)

## Project Structure

```text
Take-Job/
├── Backend/
│   └── src/
│       ├── controllers/
│       ├── routes/
│       ├── services/
│       │   └── ai.service.js
│       └── server.js
└── Frontend/
    ├── src/
    │   └── features/
    ├── vercel.json
    └── vite.config.*
