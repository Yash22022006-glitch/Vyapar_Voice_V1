# VyaparVoice

**Speak your language. Run your business. Connect with the world.**

VyaparVoice is a multilingual AI business communication and trade documentation platform supporting **English**, **Tamil**, and **Hindi**. It enables two-way in-app calling with real-time speech transcription, translation, voice synthesis, and post-call AI extraction of business records that remain under human review until explicitly approved.

## Architecture

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Vite (`src/`).
- **Backend & Real-Time Calling**: Express + WebSocket (`ws`) server (`server.ts`) running on port `3000`.
- **AI Services (`server/gemini.ts`)**: Server-side `@google/genai` SDK using:
  - `gemini-3.5-transcribe` for spoken business audio transcription
  - `gemini-4-hydrogen` for low-latency translation and structured post-call business extraction
  - `gemini-3.8-flash-lite-tts` for synthesized spoken audio playback (`audio/wav`)
- **Persistence (`server/db.ts`)**: Atomic JSON-backed relational store (`data/vyaparvoice.json`) storing users, contacts, projects, call sessions, transcripts, summaries, business records, project links, and action items.

## Environment Variables

Copy `.env.example` to `.env` if you want to customize environment variables (not required to start the app):

- `GEMINI_API_KEY`: Optional server-side API key for `@google/genai` (live translation, TTS, AI summaries). Never exposed to the browser. Without it, the app starts cleanly in Local Workspace Mode and shows an `"AI key not set"` notice when AI-powered actions are triggered.
- `PORT`: HTTP server port (defaults to `3000`).
- `APP_URL`: Runtime application URL.

## Quick Start with Docker

Start the full application on port `3000` with a single command (no `.env` or secret keys required):

```bash
docker compose up --build
```

Then open `http://localhost:3000`.

## Running Locally (Node.js 22+)

```bash
npm install
npm run dev
```

To type-check, build, and run in production mode:

```bash
npm run lint
npm run build
npm start
```

