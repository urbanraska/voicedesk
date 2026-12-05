#!/usr/bin/env bash
# One-time project setup: APIs, Artifact Registry, service accounts, secrets, (optionally) Cloud SQL.
# Safe to re-run: every step checks before it creates.
set -euo pipefail
cd "$(dirname "$0")"; source ./env.sh

gcloud config set project "$PROJECT_ID" >/dev/null
echo "== enabling APIs"
gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com \
  cloudscheduler.googleapis.com monitoring.googleapis.com aiplatform.googleapis.com \
  $([ "$DB_MODE" = cloudsql ] && echo sqladmin.googleapis.com)

echo "== Artifact Registry (keeps only the last 2 images per image name, so storage stays inside the free allowance)"
gcloud artifacts repositories describe "$REPO" --location "$REGION" >/dev/null 2>&1 || \
  gcloud artifacts repositories create "$REPO" --repository-format=docker --location "$REGION" --description="VoiceDesk images"
cat > /tmp/ar-policy.json <<'JSON'
[{"name":"keep-last-2","action":{"type":"Keep"},"mostRecentVersions":{"keepCount":2}},
 {"name":"delete-rest","action":{"type":"Delete"},"condition":{"tagState":"any"}}]
JSON
gcloud artifacts repositories set-cleanup-policies "$REPO" --location "$REGION" --policy=/tmp/ar-policy.json --no-dry-run >/dev/null

echo "== service accounts"
for sa in voicedesk-voice voicedesk-api; do
  gcloud iam service-accounts describe "$sa@${PROJECT_ID}.iam.gserviceaccount.com" >/dev/null 2>&1 || \
    gcloud iam service-accounts create "$sa" --display-name "$sa"
done
bind() { gcloud projects add-iam-policy-binding "$PROJECT_ID" --member "serviceAccount:$1" --role "$2" --condition=None >/dev/null; }
bind "$VOICE_SA" roles/aiplatform.user            # call Gemini on Vertex AI with no API key
bind "$VOICE_SA" roles/secretmanager.secretAccessor
bind "$API_SA"   roles/secretmanager.secretAccessor
if [ "$DB_MODE" = cloudsql ]; then bind "$API_SA" roles/cloudsql.client; bind "$VOICE_SA" roles/cloudsql.client; fi

echo "== secrets"
secret() { # name, value-from-stdin; creates the secret or adds a new version only if it does not exist yet
  if gcloud secrets describe "$1" >/dev/null 2>&1; then echo "   $1 exists, left unchanged"; else
    gcloud secrets create "$1" --replication-policy=automatic >/dev/null && cat | gcloud secrets versions add "$1" --data-file=- >/dev/null && echo "   $1 created"; fi
}
rand() { openssl rand -hex 32; }
rand | secret JWT_SECRET
rand | secret WEBHOOK_SECRET
rand | secret VOICE_SERVICE_TOKEN
rand | secret WORKER_TICK_TOKEN
if [ "$GEMINI_AUTH" = key ]; then
  : "${GOOGLE_API_KEY:?GEMINI_AUTH=key needs GOOGLE_API_KEY (a free key from aistudio.google.com). Set it with: read -rs GOOGLE_API_KEY; export GOOGLE_API_KEY}"
  printf %s "$GOOGLE_API_KEY" | secret GOOGLE_API_KEY
fi
# Groq is optional now (Gemini answers; Google STT arrives in a later step). Without a key, audio turns return 501 and text turns work.
if [ -n "${GROQ_API_KEY:-}" ]; then printf %s "$GROQ_API_KEY" | secret GROQ_API_KEY; else echo "   GROQ_API_KEY not set: skipping (speech-to-text stays off)"; fi

if [ "$DB_MODE" = cloudsql ]; then
  echo "== Cloud SQL (smallest shared-core Postgres; billed hourly, so run 99-teardown.sh when you are done)"
  if ! gcloud sql instances describe "$SQL_INSTANCE" >/dev/null 2>&1; then
    gcloud sql instances create "$SQL_INSTANCE" --database-version=POSTGRES_16 --edition=ENTERPRISE --tier=db-f1-micro \
      --region "$REGION" --storage-type=HDD --storage-size=10 --availability-type=ZONAL --no-backup
  fi
  gcloud sql databases describe "$DB_NAME" --instance "$SQL_INSTANCE" >/dev/null 2>&1 || gcloud sql databases create "$DB_NAME" --instance "$SQL_INSTANCE"
  if ! gcloud secrets describe DATABASE_URL >/dev/null 2>&1; then
    PW="$(openssl rand -hex 16)"
    gcloud sql users create "$DB_USER" --instance "$SQL_INSTANCE" --password "$PW" 2>/dev/null || gcloud sql users set-password "$DB_USER" --instance "$SQL_INSTANCE" --password "$PW"
    CONN="${PROJECT_ID}:${REGION}:${SQL_INSTANCE}"
    printf 'postgresql://%s:%s@localhost/%s?host=/cloudsql/%s' "$DB_USER" "$PW" "$DB_NAME" "$CONN" | secret DATABASE_URL
  fi
else
  : "${DATABASE_URL:?DB_MODE=external needs DATABASE_URL (e.g. a Neon connection string)}"
  printf %s "$DATABASE_URL" | secret DATABASE_URL
fi

if [ "$VECTOR_STORE" = pgvector ] && ! gcloud secrets describe KB_DATABASE_URL >/dev/null 2>&1; then
  echo "== knowledge-base database (pgvector)"
  if [ "$DB_MODE" = cloudsql ]; then
    gcloud sql databases describe "$KB_DB_NAME" --instance "$SQL_INSTANCE" >/dev/null 2>&1 || gcloud sql databases create "$KB_DB_NAME" --instance "$SQL_INSTANCE"
    # same user and password as the API database, different database name
    gcloud secrets versions access latest --secret DATABASE_URL | sed "s#/${DB_NAME}?#/${KB_DB_NAME}?#" | secret KB_DATABASE_URL
  else
    printf %s "${KB_DATABASE_URL:-$DATABASE_URL}" | secret KB_DATABASE_URL   # external: a separate URL, or the same database (tables live in the "kb" schema)
  fi
fi
echo "Done. Next: ./10-deploy.sh"
