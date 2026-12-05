#!/usr/bin/env bash
# Shared settings for every script in this folder. Copy to env.local.sh and edit, or export the variables first.
[ -f "$(dirname "${BASH_SOURCE[0]}")/env.local.sh" ] && source "$(dirname "${BASH_SOURCE[0]}")/env.local.sh"

: "${PROJECT_ID:?set PROJECT_ID (gcloud projects list)}"
export REGION="${REGION:-us-central1}"          # free-tier friendly US region; Vertex AI Gemini is available here
export REPO="${REPO:-voicedesk}"                # Artifact Registry repository
export DB_MODE="${DB_MODE:-cloudsql}"           # cloudsql | external (Neon/Supabase URL in DATABASE_URL)
export SQL_INSTANCE="${SQL_INSTANCE:-voicedesk-db}"
export DB_NAME="${DB_NAME:-voicedesk}"
export DB_USER="${DB_USER:-voicedesk}"
export AGENT_FRAMEWORK="${AGENT_FRAMEWORK:-adk}"        # adk | langgraph
export LLM_PROVIDER="${LLM_PROVIDER:-gemini}"           # gemini | groq
export GEMINI_AUTH="${GEMINI_AUTH:-key}"                # key = AI Studio key from Secret Manager (tested) | vertex = Vertex AI with the Cloud Run service account
export EMBEDDING_PROVIDER="${EMBEDDING_PROVIDER:-gemini}"
export VECTOR_STORE="${VECTOR_STORE:-pgvector}"         # pgvector | chroma (chroma is wiped on every Cloud Run restart)
export KB_DB_NAME="${KB_DB_NAME:-voicedesk_kb}"         # the knowledge base gets its own database inside the same Cloud SQL instance
export GEMINI_MODEL="${GEMINI_MODEL:-gemini-3.5-flash-lite}"
export REGISTRY="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}"
export TAG="${TAG:-$(git rev-parse --short HEAD 2>/dev/null || date +%s)}"

# Service accounts: least privilege per service
export VOICE_SA="voicedesk-voice@${PROJECT_ID}.iam.gserviceaccount.com"
export API_SA="voicedesk-api@${PROJECT_ID}.iam.gserviceaccount.com"

url_of() { gcloud run services describe "$1" --region "$REGION" --project "$PROJECT_ID" --format='value(status.url)'; }
