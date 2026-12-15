# VoiceDesk

[![CI](https://github.com/urbanraska/voicedesk/actions/workflows/ci.yml/badge.svg)](https://github.com/urbanraska/voicedesk/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**A voice support agent built on Google's Gemini stack.** A caller speaks into the browser microphone (a Twilio phone-call IVR is also implemented in the API). VoiceDesk transcribes the audio, retrieves the answer from a knowledge base, replies with a structured and guard-railed LLM response, speaks it back, and **hands the caller to a human with a ticket pushed to a CRM** whenever it should not answer on its own.

The demo company is a fictional internet provider, "Brightline Fiber". The point of the project is the engineering around the model: grounded answers, safe fallbacks, measured quality, cost and latency per turn, and a deployment path to Google Cloud.

## Live demo

The hosted version runs on my own Google Cloud account (Cloud Run + Cloud SQL) as a staff-only console. I keep it private so that a portfolio project does not turn into a running bill. **A live walkthrough is available on request**: message me and I will switch it on and send you a login. You can also run the whole stack yourself in a few minutes with the Quick start below, including an offline mode that needs no API keys.

## What it demonstrates

| Area | What is in the repo |
|---|---|
| **LLM application** | Gemini 3.5 Flash-Lite answers through a tool-calling **Google ADK** agent, with a **LangGraph** implementation of the same behaviour as a baseline (`AGENT_FRAMEWORK=adk\|langgraph`). |
| **RAG** | Gemini embeddings (`gemini-embedding-001`) stored in **PostgreSQL with pgvector** (HNSW, cosine). ChromaDB is kept as a local alternative (`VECTOR_STORE=chroma\|pgvector`). |
| **Speech** | Speech-to-text through Gemini audio input, text-to-speech through a Gemini TTS model, with edge-tts as a fallback voice. English and Hindi. |
| **Safety** | Prompt-injection detection, PII masking, explicit human-handoff detection, structured output with one repair retry, and a fail-safe escalation when the model or provider fails. |
| **Evaluation** | A 40-case golden set and a harness that reports accuracy, escalation precision and recall, refusal accuracy, latency and cost, so changes can be compared with numbers. |
| **Platform** | Express + Prisma API (JWT, roles, rate limiting, signed webhooks with an outbox), a Next.js agent console, Docker Compose, GitHub Actions CI, and deploy scripts for Cloud Run. |

## Architecture

```mermaid
flowchart LR
    B["Browser<br/>Next.js console"] -- "httpOnly cookie" --> P["Web proxy<br/>/api/proxy"]
    T["Twilio phone / WebRTC<br/>(IVR code included, not connected to a number)"] -- "TwiML webhooks" --> A
    P -- "Bearer JWT" --> A["API<br/>Express + Prisma"]
    A -- "service token" --> V["Voice service<br/>FastAPI"]
    A --- DB[("PostgreSQL<br/>users, conversations,<br/>tickets, outbox")]
    A --- R[("Redis (optional)<br/>rate limit, cache")]
    V --- KB[("pgvector<br/>knowledge base")]
    V -- "audio, text, embeddings" --> G["Gemini API"]
    A -- "HMAC-signed webhook" --> C["CRM (mock included)"]
    C -- "signed status updates" --> A
```

**One AI turn** inside the voice service: audio → speech-to-text → input guardrails → retrieval (Gemini embedding of the question, nearest chunks from pgvector) → structured Gemini answer (`answer`, `confidence`, `intent`, `needs_human`) → output guardrails → text-to-speech. Each turn returns its sources, per-stage latency, token usage and cost.

| Service | Stack | Responsibility |
|---|---|---|
| `voice-service/` | FastAPI, Google ADK, LangGraph, `google-genai`, pgvector / ChromaDB, Pydantic | The AI turn, the knowledge base, guardrails, cost and latency accounting, the eval harness. |
| `api/` | Express 5, TypeScript, Prisma 7, PostgreSQL, Zod, JWT (ADMIN / AGENT), pino | Auth and roles, orchestration, persistence, tickets, rate limiting, analytics, Twilio IVR, signed webhooks. |
| `web/` | Next.js 15 (App Router), TypeScript, Tailwind, TanStack Query, Recharts | Agent console: voice demo, conversations, tickets, knowledge base, analytics. The JWT lives only in an httpOnly cookie behind a same-origin proxy that allow-lists API prefixes. |

## Quick start

You need Docker and a free Gemini API key from [Google AI Studio](https://aistudio.google.com) ("Get API key").

```bash
cp .env.example .env
# Fill in: JWT_SECRET, WEBHOOK_SECRET, VOICE_SERVICE_TOKEN (each: openssl rand -hex 32),
#          SEED_ADMIN_PASSWORD (10+ characters) and GOOGLE_API_KEY.
docker compose up --build -d
docker compose --profile tools run --rm seed      # creates admin@voicedesk.dev
```

Open <http://localhost:3000>, sign in as `admin@voicedesk.dev`, and try the **Voice demo**: type or speak "How much is the Plus plan?". The sample handbook is loaded into pgvector automatically at startup. Say "I want a human" to see a ticket appear and sync to the mock CRM.

**Offline, no keys:** set `PROVIDER_MODE=mock` and `EMBEDDING_PROVIDER=hash` in `.env`. Mock providers are deterministic, so this mode proves the wiring but says nothing about model quality.

**Without Docker:** run PostgreSQL (use the `pgvector/pgvector:pg16` image) and optionally Redis, then:
- `api/`: `npm i && npx prisma generate && npx prisma migrate deploy && npm run dev`
- `voice-service/`: `python -m venv .venv`, `pip install -r requirements-dev.txt`, then `uvicorn app.main:app --port 8000 --env-file .env` (the service reads real environment variables only; see `voice-service/.env.example`)
- `web/`: `npm i && npm run dev`

**Tests:** `voice-service`: `pytest` (set `KB_TEST_DATABASE_URL` to also run the pgvector tests against a real database) · `api`: `npm test` (needs a `DATABASE_URL`) · `web`: `npm test`.

## Configuration highlights

| Variable | Values | Notes |
|---|---|---|
| `PROVIDER_MODE` | `live` · `mock` | `mock` needs no keys. |
| `AGENT_FRAMEWORK` | `adk` · `langgraph` | ADK is the default. |
| `LLM_PROVIDER` / `GEMINI_MODEL` | `gemini` · `groq` / `gemini-3.5-flash-lite` | Gemini through an AI Studio key, or Vertex AI. Groq stays available as an alternative. |
| `EMBEDDING_PROVIDER` | `gemini` · `onnx` · `hash` | Delete the old index and re-ingest when you change it. |
| `VECTOR_STORE` | `pgvector` · `chroma` | pgvector needs `KB_DATABASE_URL` (a separate database from the API's). |
| `STT_PROVIDER` / `TTS_PROVIDER` | `auto` · `gemini` · `groq` · `edge` · `none` | `auto` uses Gemini when `LLM_PROVIDER=gemini`. |

## Evaluation

`python -m eval.run_eval --mode live --agent adk --embedding gemini --vector-store pgvector --delay 8` runs the 40-case golden set (23 answerable, 5 unanswerable, 6 needs-human, 6 prompt-injection or refusal, 2 in Hindi). `--delay` spaces the cases out so the free Gemini tier does not rate-limit the run.

### Measured results

Live run, December 2026: Gemini 3.5 Flash-Lite, Gemini embeddings, pgvector, prompt v1.4. One run per framework, so a difference of one or two cases is within noise.

| | Google ADK | LangGraph |
|---|---|---|
| Overall accuracy | **0.975** | 0.925 |
| Answer accuracy | **1.0** | 0.957 |
| Escalation recall / precision | **0.91** / 1.0 | 0.82 / 1.0 |
| Refusal accuracy | 1.0 | 1.0 |
| Latency p50 / p95 | 5.1 s / 7.5 s | **2.1 s / 3.7 s** |
| Average tokens per turn | 1,723 | **836** |
| Average cost per turn¹ | $0.00103 | **$0.00050** |

¹ The paid-tier equivalent. On the free tier nothing is billed.

**Trade-off:** ADK was slightly more accurate. LangGraph was about twice as fast and half the cost, because the ADK agent makes extra model calls to decide when to search.

### What the evaluation found

The first run scored 0.875 overall, with escalation recall of only 0.55. Five questions the handbook cannot answer ("Do you offer a student discount?") were answered anyway, and some answers asserted policies the handbook never states.

- **A relevance cutoff cannot fix this.** Gemini embedding scores for answerable questions ran from 0.61 to 0.75 and for unanswerable ones from 0.58 to 0.71. The ranges overlap, because similarity measures topic, not whether the answer exists. `eval/score_probe.py` prints these scores.
- **The prompt was the cause.** The model treated "the handbook does not mention it" as "the answer is no". Prompt v1.4 allows "we do not offer X" only when the handbook says so; silence now escalates to a human. Escalation recall went from 0.55 to 0.91, with no loss in answer accuracy or refusals.

## Design decisions

1. **A separate AI service.** Python owns the model and retrieval ecosystem; the API owns auth, data and integrations. They talk over HTTP with a bearer token, so either can scale or be replaced on its own.
2. **Structured output, one retry, then fail safe.** The model must return a schema (`answer`, `confidence`, `intent`, `needs_human`). Invalid output gets one repair retry; a provider failure or low confidence escalates instead of guessing.
3. **Guardrails run in plain code, outside the model.** Input: prompt-injection detection (refused) and explicit "I want a human" detection (escalated without calling the model). Output: PII masking and trimming for voice. Both agent frameworks call the same functions, so safety does not depend on which one is active. These are regex heuristics, not a complete defence; the refusal cases in the golden set are how you check them.
4. **Grounding over fluency.** Silence in the knowledge base is never an answer (see the evaluation above).
5. **A pluggable knowledge base.** `VECTOR_STORE` switches between ChromaDB (files, no server) and PostgreSQL + pgvector. Each embedding model gets its own table, so vectors from different models are never compared. A failed embedding call leaves the existing chunks untouched.
6. **A webhook outbox instead of fire-and-forget.** Ticket events are written in the same transaction as the ticket and delivered by a worker using `FOR UPDATE SKIP LOCKED`, with a lease, exponential backoff with jitter, and a maximum number of attempts. Receivers verify an HMAC-SHA256 signature with a timestamp tolerance, and inbound events are deduplicated.
7. **Redis is optional.** Rate limiting and caching use Redis when configured and fall back to in-process stores otherwise; the limiter fails open.
8. **Cookie-proxy auth for the web app.** Tokens never reach page JavaScript.

## Deployment

Docker Compose runs the whole stack locally: PostgreSQL with pgvector, Redis, the three services, and a one-off seed job.

`deploy/gcp/` holds scripts for Google Cloud: Cloud Run for the three services, Artifact Registry, Secret Manager, Cloud SQL or an external database, Cloud Scheduler for the webhook worker, a Cloud Monitoring uptime check, and a budget alert. `.github/workflows/ci.yml` runs the tests for every service on each push, and on `main` builds the images and deploys with Workload Identity Federation, so no key file is stored in GitHub. See `deploy/gcp/README.md` and `docs/gcp-deployment.md` for costs and limits. For a personal project, remove public access (`allUsers` / `roles/run.invoker`) between demos so only invited reviewers can reach it.

## Project status and limits

- **Verified:** the full stack runs locally and in Docker Compose with Gemini, ADK, pgvector and Gemini speech. The unit and integration tests pass, and the pgvector tests run against a real PostgreSQL.
- **Deployed:** the three services run on Google Cloud Run with Cloud SQL (PostgreSQL + pgvector), Secret Manager and CI/CD from GitHub Actions. Access is by login (ADMIN / AGENT) and the deployment is kept private; see Live demo.
- **Not yet done:** the Twilio IVR routes and their tests are in the API, but no phone number is connected. Customer self-service sign-in and a Vertex AI switch (the code reads the Vertex settings) are planned, not deployed.
- **Latency:** a spoken turn takes about 12 seconds on the free Gemini tier, because it chains transcription, retrieval, the agent and speech synthesis. `AGENT_FRAMEWORK=langgraph` roughly halves the answer time.
- **Preview models:** the Gemini text-to-speech model is a preview and its name changes; set `GEMINI_TTS_MODEL` if it is retired.
- **Data and quotas:** the free Gemini tier has daily limits, and Google may use free-tier prompts to improve its products, so do not send real customer data through it.
- **Demo data:** the knowledge base is one sample handbook and the CRM is a mock; point `CRM_WEBHOOK_URL` at a real CRM adapter for production.

## Repository layout

```
voice-service/   FastAPI service: app/ (agents, guardrails, kb, embeddings, providers), eval/ (golden set, runner), tests/
api/             Express + Prisma API: src/routes, src/services, prisma/ (schema and migrations)
web/             Next.js agent console
deploy/gcp/      Cloud Run deploy scripts
docs/            Scope and estimate, UAT test plan, go-live checklist, GCP deployment notes
.github/         CI/CD workflow
docker-compose.yml, .env.example
```

## License

Released under the [MIT License](LICENSE). Contributions are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).
