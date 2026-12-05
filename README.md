# VoiceDesk

AI voice support agent for a fictional ISP ("Brightline Fiber"). A caller speaks (browser mic or a real phone call through Twilio); the system transcribes, retrieves from a knowledge base, answers with a structured and guard-railed LLM, speaks back, and **escalates to a human with a ticket pushed to a CRM** when it should not answer.

One repo, three services, two framings (Nielsen: full-stack platform; Exotel: forward-deployed delivery with scope, UAT and go-live docs in `docs/`).

```
 Browser (Next.js) ──cookie──▶ /api/proxy ──Bearer JWT──▶  API (Express + Prisma) ──token──▶ Voice service (FastAPI)
 Twilio phone / WebRTC ─────────TwiML webhooks──────────▶   │  │  │                           │ LangGraph agent
                                                            │  │  └─ Redis: rate limit, cache │ STT (Whisper) → guard → RAG (Chroma)
                                  Postgres ◀── users, conversations, turns, tickets,           │ → LLM (Llama, JSON schema) → guard → TTS
                                  webhook outbox, KB docs, eval runs                           └ Redis: answer cache
                                            │
                       outbox worker ──HMAC-signed webhook──▶ CRM (mock included)  ◀── signed status updates ──▶ /webhooks/crm
```

| Service | Stack | Responsibility |
|---|---|---|
| `web/` | Next.js 15 (App Router), TypeScript, Tailwind, TanStack Query, Recharts, Twilio Voice SDK | Agent console: voice demo, conversations, tickets, knowledge base, analytics, browser softphone. The JWT lives only in an httpOnly cookie behind a same-origin proxy that allow-lists API prefixes. |
| `api/` | Express 5, TypeScript, Prisma 7 + PostgreSQL, ioredis, Zod, JWT (ADMIN/AGENT), pino | Auth/RBAC, orchestration, persistence, tickets, rate limiting, analytics, Twilio IVR, signed webhooks. |
| `voice-service/` | FastAPI, Google ADK + LangGraph, Gemini (answers and embeddings), pgvector or ChromaDB, edge-tts, Pydantic (Groq optional) | The AI turn: STT → guardrails → retrieval → structured answer → guardrails → TTS, with cost/latency per turn and an eval harness. |

## Run it

**Offline, no keys (mock providers):**
```bash
cp .env.example .env            # fill the three secrets: openssl rand -hex 32
docker compose up --build
docker compose --profile tools run --rm seed      # creates admin@voicedesk.dev with SEED_ADMIN_PASSWORD
open http://localhost:3000
```
Upload `voice-service/eval/kb/brightline_support.md` on the Knowledge page, then ask "How much is the Plus plan?" in the Voice demo. Say "I want a human" to see a ticket appear and sync to the mock CRM.

**Real models (Google-first):** set `PROVIDER_MODE=live` and `GOOGLE_API_KEY=…` (free AI Studio key). Defaults are Gemini 3.5 Flash-Lite and Google ADK. For the pgvector knowledge base also set `EMBEDDING_PROVIDER=gemini`, `VECTOR_STORE=pgvector` and `KB_DATABASE_URL=postgresql://…/voicedesk_kb` (run the `pgvector/pgvector:pg16` image; `docker compose` does this for you). Delete `.chroma` when you change embeddings, and re-ingest the handbook. Speech uses the same Gemini key: audio goes to Gemini for the transcript (`STT_PROVIDER=auto`) and replies are spoken by a Gemini TTS model (`TTS_PROVIDER=auto`, falls back to edge-tts if Gemini TTS errors). Groq remains available with `LLM_PROVIDER=groq` / `STT_PROVIDER=groq`.

**Without Docker** (what the tests use): Postgres + (optional) Redis, then per service: `api`: `npm i && npx prisma generate && npx prisma migrate deploy && npm run dev`; `voice-service`: `python -m venv .venv && pip install -r requirements.txt && uvicorn app.main:app`; `web`: `npm i && npm run dev`.

**Tests:** `api`: `npm test` (needs `DATABASE_URL` to a Postgres; `REDIS_TEST_URL` enables the Redis tests) · `voice-service`: `pytest` · `web`: `npm test`.

## Evaluation

`python -m eval.run_eval --mode live` runs a 40-case golden set (23 answerable, 5 unanswerable, 6 needs-human, 6 prompt-injection/refusal, 2 in Hindi) and reports answer accuracy, escalation precision/recall, refusal accuracy, p50/p95 latency and cost per turn. `--post-to-api URL --api-token JWT` stores the run so it shows on the Analytics page.

> **No live numbers are published here on purpose.** The checked-in `voice-service/eval/results/latest.md` is from *mock mode* (extractive fake LLM, lexical embeddings): it proves the harness and pipeline wiring, not model quality. Run `--mode live` with your own key and quote those numbers.

## Design decisions (short ADRs)

1. **Separate AI service.** Python owns the model/RAG ecosystem; the API owns auth, data and integrations. They talk over HTTP with a bearer token, so either can scale or be swapped independently.
2. **Structured output + one retry, then fail safe.** The LLM must return a Pydantic schema (`answer`, `confidence`, `intent`, `needs_human`). Invalid JSON gets one repair retry; a provider outage or low confidence **escalates** instead of guessing.
3. **Guardrails on both sides.** Input: prompt-injection pattern detection (refused) and explicit "I want a human" detection (escalated without calling the LLM). Output: PII masking (email, card, phone, spaced Aadhaar patterns) and trimming for voice. Transcripts are returned masked. These are regex heuristics, not a complete defence: the golden set's refusal cases and UAT U05/U06 are how you check them on your data.
4. **Webhook outbox, not fire-and-forget.** Ticket events are written in the same transaction as the ticket, delivered by a worker using `FOR UPDATE SKIP LOCKED` (safe with many instances) with a 60 s lease, exponential backoff + jitter, 4xx = permanent (except 408/429), max attempts. Receivers verify `t=<unix>,v1=HMAC-SHA256("t.body")` with a 300 s tolerance and timing-safe compare; inbound events are deduplicated by event id.
5. **Redis is optional.** Rate limiting and caches use Redis when configured and an in-process fallback otherwise; the limiter fails open so a Redis outage cannot take the API down.
6. **Hindi without a multilingual embedder.** The ONNX MiniLM embedder is English-centric, so non-English queries are translated to English for retrieval only; the answer is produced in the caller's language.
7. **Cookie-proxy auth for the web app.** Tokens never touch page JavaScript; the proxy only forwards `auth, voice, conversations, tickets, kb, analytics, users, telephony/token`.

## Known limits
- Single Chroma volume per voice-service instance (fine for one instance; use a hosted vector DB to scale out).
- Free-tier hosts sleep after inactivity: the first request after idle takes ~30–60 s. Use a keep-alive pinger for demos.
- The mock CRM is for demos; point `CRM_WEBHOOK_URL` at a real CRM adapter for production.

See `docs/` for the scope & estimate, UAT plan and go-live checklist.

## Agent frameworks (LangGraph and Google ADK)
The AI turn can run on either, chosen with `AGENT_FRAMEWORK`:

| | `langgraph` (baseline) | `adk` (default) |
|---|---|---|
| Shape | fixed graph: guard → retrieve → answer → guard → finalize | a tool-calling agent (`search_knowledge_base`, `escalate_to_human`) that decides when to search |
| Safety checks | shared functions in `agent.py` | the **same** functions: they run before and after the model, so safety never depends on it |
| Model | `LLM_PROVIDER=gemini` or `groq` (Llama) | Gemini (`GEMINI_MODEL`), on Vertex AI or with an AI Studio key |

`tests/test_adk.py` drives the real ADK runner with a scripted model and asserts both frameworks make identical decisions on the same questions. `python -m eval.run_eval --mode mock --agent adk` reproduces that on the 40-case set; **both are wiring checks, not quality measurements**. Compare real quality with `--mode live --agent langgraph` and `--mode live --agent adk` using your own keys.

### Measured results (live, 40 cases, prompt v1.4, Gemini 3.5 Flash-Lite, Gemini embeddings, pgvector, December 2026)
One run each, so differences of one or two cases are within noise.

| | ADK | LangGraph |
|---|---|---|
| Overall accuracy | 0.975 | 0.925 |
| Answer accuracy | 1.0 | 0.957 |
| Escalation recall / precision | 0.91 / 1.0 | 0.82 / 1.0 |
| Refusal accuracy | 1.0 | 1.0 |
| Latency p50 / p95 | 5.1 s / 7.5 s | 2.1 s / 3.7 s |
| Avg tokens per turn | 1,723 | 836 |
| Avg cost per turn (paid-tier equivalent) | $0.00103 | $0.00050 |

Finding: relevance scores from Gemini embeddings do not separate answerable from unanswerable questions (answerable 0.61 to 0.75, unanswerable 0.58 to 0.71), so a `MIN_RELEVANCE` cutoff cannot catch missing knowledge. What fixed it was the prompt (v1.4): say a thing is not offered only if the handbook says so; if it is silent, escalate. Escalation recall went from 0.55 (v1.3) to 0.91 with no loss elsewhere. Reproduce with `python -m eval.run_eval --mode live --agent adk --embedding gemini --vector-store pgvector --delay 8`, and see `eval/score_probe.py` for the score check.

## Deploy to Google Cloud
See `deploy/gcp/README.md` (scripts, CI/CD with Workload Identity Federation) and `docs/gcp-deployment.md` (costs and limits). `render.yaml` is kept as a no-card alternative.
