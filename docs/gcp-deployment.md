# GCP deployment and cost plan

Target: deploy VoiceDesk on Google Cloud with the 90-day, $300 Free Trial, spending as little credit as possible. Scripts are in `deploy/gcp/` (not yet run against a real project by their author; read each before running).

## What runs where
| Piece | Service | Billing behaviour |
|---|---|---|
| web, api, voice-service | Cloud Run, `min-instances 0`, `max-instances 1` | Cloud Run has an always-free monthly quota (2 million requests per month at the time of writing) and scales to zero |
| Postgres | Cloud SQL (`DB_MODE=cloudsql`, db-f1-micro, 10 GB HDD, zonal, no backups) **or** Neon/Supabase free tier (`DB_MODE=external`) | Cloud SQL has no always-free tier: it bills hourly and is paid from trial credit. Neon is free |
| Secrets | Secret Manager | a handful of secrets stays within the free allowance |
| Images | Artifact Registry, cleanup policy keeps the last 2 | small free allowance |
| Retry worker | Cloud Scheduler → `POST /internal/worker-tick` | Scheduler includes a few free jobs |
| Monitoring | Cloud Monitoring uptime check on `/readyz` + email alert | |
| Answers | Gemini on Vertex AI, called with the service's own identity (no API key) | billed per token, paid from trial credit |
| Speech-to-text / text-to-speech | Gemini audio input and a Gemini TTS model, called with the same service identity (no extra key); edge-tts is the fallback voice | billed per token, paid from trial credit |
| Knowledge base | pgvector in PostgreSQL (`VECTOR_STORE=pgvector`, `KB_DATABASE_URL`) or local ChromaDB. Cloud Run disks are wiped, so a pgvector database (Neon free tier, or Cloud SQL) keeps the knowledge base; the handbook is re-seeded at startup either way | same database cost as above |
| Redis | not deployed; the code falls back to in-process caching and rate limiting | free. Add Upstash only if you need shared limits |

## Rules that keep credit use low
1. Set the budget alert first (`98-budget.sh`, default $10).
2. **Delete Cloud SQL when you are not demoing** (`99-teardown.sh`), or use `DB_MODE=external`. After the trial ends, anything still running bills your card.
3. Never raise `max-instances`; keep `min-instances 0` except for a phone demo.
4. Keep answers short (`MAX_ANSWER_WORDS`) and the answer cache on: repeated questions cost no model call.
5. Do not loop the eval against live Gemini. 40 cases is cheap; running it every commit is not what the CI does (CI uses mock mode).
6. The Free Trial cannot pay for partner models served on Vertex AI (for example Claude); use Gemini.

## Known limits of this design
- **Knowledge base on Cloud Run:** the disk is wiped on restart. The sample documents are re-ingested at startup from `KB_SEED_DIR`; documents uploaded through the console are lost when the instance is replaced. For durable uploads, move Chroma to a persistent store (a VM disk, or a hosted vector database).
- **Cold starts:** the first request after idle takes seconds (voice-service loads the embedding model, which the Dockerfile pre-downloads into the image). A Twilio webhook that waits too long gives up; set `--min-instances 1` on the API for a live phone demo.
- **Cloud SQL connection:** the `DATABASE_URL` uses the Unix-socket form (`?host=/cloudsql/PROJECT:REGION:INSTANCE`). That form is standard for node-postgres on Cloud Run; confirm Prisma's `migrate deploy` accepts it on first deploy and, if not, run migrations once from your laptop through the Cloud SQL Auth Proxy.

## Sources
Google Cloud Free Program: https://docs.cloud.google.com/free · Cloud Run ADK quickstart: https://docs.cloud.google.com/run/docs/ai/build-and-deploy-ai-agents/adk
