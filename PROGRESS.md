# VyaparVoice — Development Progress

**Current Phase:** MVP Complete (Phases 1–5 implemented and ready for verification)

## Completed Features

- **Foundation & Data Layer**: Persistent server-side relational schema (`users`, `contacts`, `projects`, `calls`, `call_transcripts`, `call_summaries`, `business_records`, `project_call_links`, `action_items`) with pre-seeded English/Tamil/Hindi trade records.
- **In-App Multilingual Calling**: WebSocket room server (`/ws/call`), room code creation & invite URL joining (`?room=VV-XXXX`), mute/speaker controls, elapsed call timer, and explicit transcription consent toggle.
- **Live Speech & Text Translation Pipeline**: Server-side `@google/genai` pipeline (`gemini-3.5-transcribe` STT + `gemini-4-hydrogen` translation + `gemini-3.8-flash-lite-tts` WAV playback) preserving exact numbers, prices, units, and dates across English, Tamil, and Hindi.
- **Post-Call AI Business Intelligence**: Structured extraction enforcing strict anti-hallucination rules, separating discussed/proposed/negotiating deals from confirmed agreements, and flagging uncertain or conflicting figures.
- **Human Review & Approval Workflow**: Editable summary prose, editable business records (quantity, unit price, total, delivery date, payment terms, deal stage), explicit `AI Draft -> Under Review -> Approved -> Edited After Approval` lifecycle with audit history.
- **Contacts, Projects & Searchable Records**: Full Contacts CRUD with preferred languages, Projects with linked calls and records, and multi-field searchable Business Records ledger.

## Required Credentials

- `GEMINI_API_KEY` (configured server-side via environment / Secrets panel).

## Known Limitations

- Audio calling uses WebSocket turn-based audio/text translation rooms rather than full peer-to-peer LiveKit SFU media mixing, enabling zero-credential in-browser deployment without external LiveKit servers.
