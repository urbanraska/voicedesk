#!/usr/bin/env bash
# Build the three images, push them to Artifact Registry and deploy to Cloud Run (voice -> api -> web), then wire the URLs.
set -euo pipefail
cd "$(dirname "$0")"; source ./env.sh
ROOT="$(cd ../.. && pwd)"
# BUILD_MODE=cloudbuild (default): Google builds and pushes the images inside its own network, so a flaky or blocked connection from your
# shell cannot break the push. BUILD_MODE=docker builds on this machine and pushes from it.
BUILD_MODE="${BUILD_MODE:-cloudbuild}"
if [ "$BUILD_MODE" = cloudbuild ]; then
  gcloud services enable cloudbuild.googleapis.com
  PN="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
  # New projects run builds as the default Compute Engine service account; it needs the builder role to push images and write logs.
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member "serviceAccount:${PN}-compute@developer.gserviceaccount.com" \
    --role roles/cloudbuild.builds.builder --condition=None >/dev/null
else
  gcloud auth configure-docker "${REGION}-docker.pkg.dev" --quiet
fi

build() { # service dir -> image
  if [ "$BUILD_MODE" = cloudbuild ]; then
    gcloud builds submit "$ROOT/$2" --tag "$REGISTRY/$1:$TAG" --quiet
  else
    docker build -t "$REGISTRY/$1:$TAG" "$ROOT/$2" && docker push "$REGISTRY/$1:$TAG"
  fi
}
build voice voice-service; build api api; build web web

# environment and secrets for the voice service, built from the choices in env.sh
VOICE_ENV="PROVIDER_MODE=live,EMBEDDING_PROVIDER=$EMBEDDING_PROVIDER,VECTOR_STORE=$VECTOR_STORE,LLM_PROVIDER=$LLM_PROVIDER,AGENT_FRAMEWORK=$AGENT_FRAMEWORK,GEMINI_MODEL=$GEMINI_MODEL,KB_SEED_DIR=/srv/kb_seed,CHROMA_PATH=/tmp/chroma"
VOICE_SECRETS="VOICE_SERVICE_TOKEN=VOICE_SERVICE_TOKEN:latest"
[ "$GEMINI_AUTH" = vertex ] && VOICE_ENV="$VOICE_ENV,GOOGLE_GENAI_USE_VERTEXAI=true,GOOGLE_CLOUD_PROJECT=$PROJECT_ID,GOOGLE_CLOUD_LOCATION=$REGION"
[ "$GEMINI_AUTH" = key ] && VOICE_SECRETS="$VOICE_SECRETS,GOOGLE_API_KEY=GOOGLE_API_KEY:latest"
[ "$VECTOR_STORE" = pgvector ] && VOICE_SECRETS="$VOICE_SECRETS,KB_DATABASE_URL=KB_DATABASE_URL:latest"
# Groq is optional: attach its secret only if 00-setup.sh created it
gcloud secrets describe GROQ_API_KEY >/dev/null 2>&1 && VOICE_SECRETS="$VOICE_SECRETS,GROQ_API_KEY=GROQ_API_KEY:latest"
VOICE_SQL=(); [ "$DB_MODE" = cloudsql ] && [ "$VECTOR_STORE" = pgvector ] && VOICE_SQL=(--add-cloudsql-instances "${PROJECT_ID}:${REGION}:${SQL_INSTANCE}")
COMMON=(--region "$REGION" --allow-unauthenticated --max-instances 1 --min-instances 0 --quiet)

echo "== voice-service"
gcloud run deploy voicedesk-voice --image "$REGISTRY/voice:$TAG" "${COMMON[@]}" "${VOICE_SQL[@]}" \
  --service-account "$VOICE_SA" --memory 2Gi --cpu 1 --timeout 120 --concurrency 4 \
  --set-env-vars "$VOICE_ENV" --set-secrets "$VOICE_SECRETS"
VOICE_URL="$(url_of voicedesk-voice)"

echo "== api"
SQL_FLAGS=(); [ "$DB_MODE" = cloudsql ] && SQL_FLAGS=(--add-cloudsql-instances "${PROJECT_ID}:${REGION}:${SQL_INSTANCE}")
gcloud run deploy voicedesk-api --image "$REGISTRY/api:$TAG" "${COMMON[@]}" "${SQL_FLAGS[@]}" \
  --service-account "$API_SA" --memory 512Mi --cpu 1 --timeout 60 \
  --set-env-vars "NODE_ENV=production,VOICE_SERVICE_URL=$VOICE_URL,WEBHOOK_WORKER_ENABLED=false" \
  --set-secrets "DATABASE_URL=DATABASE_URL:latest,JWT_SECRET=JWT_SECRET:latest,WEBHOOK_SECRET=WEBHOOK_SECRET:latest,VOICE_SERVICE_TOKEN=VOICE_SERVICE_TOKEN:latest,WORKER_TICK_TOKEN=WORKER_TICK_TOKEN:latest"
API_URL="$(url_of voicedesk-api)"

echo "== web"
gcloud run deploy voicedesk-web --image "$REGISTRY/web:$TAG" "${COMMON[@]}" --memory 512Mi --set-env-vars "API_URL=$API_URL"
WEB_URL="$(url_of voicedesk-web)"

echo "== wiring URLs (the API needs its own public URL for Twilio signatures and the CRM webhook, and the web URL for CORS)"
gcloud run services update voicedesk-api --region "$REGION" --quiet \
  --update-env-vars "PUBLIC_API_URL=$API_URL,CRM_WEBHOOK_URL=$API_URL/mock-crm/tickets,CORS_ORIGIN=$WEB_URL"

echo; echo "web:   $WEB_URL"; echo "api:   $API_URL"; echo "voice: $VOICE_URL"
echo "Next: ./20-scheduler-and-monitoring.sh   then seed an admin:  see docs/gcp-deployment.md"
