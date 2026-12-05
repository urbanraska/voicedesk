#!/usr/bin/env bash
# Deletes everything the other scripts created. Cloud SQL is the piece that keep costing money.
set -euo pipefail
cd "$(dirname "$0")"; source ./env.sh
read -r -p "Delete VoiceDesk from project $PROJECT_ID? Type the project id to confirm: " ok; [ "$ok" = "$PROJECT_ID" ] || { echo aborted; exit 1; }
for s in voicedesk-web voicedesk-api voicedesk-voice; do gcloud run services delete "$s" --region "$REGION" --quiet || true; done
gcloud scheduler jobs delete voicedesk-worker-tick --location "$REGION" --quiet || true
gcloud sql instances delete "$SQL_INSTANCE" --quiet || true
gcloud artifacts repositories delete "$REPO" --location "$REGION" --quiet || true
for sec in JWT_SECRET WEBHOOK_SECRET VOICE_SERVICE_TOKEN WORKER_TICK_TOKEN GROQ_API_KEY GOOGLE_API_KEY DATABASE_URL KB_DATABASE_URL; do gcloud secrets delete "$sec" --quiet || true; done
for id in $(gcloud monitoring uptime list-configs --filter='displayName:voicedesk-api-ready' --format='value(name)' 2>/dev/null); do gcloud monitoring uptime delete "$id" --quiet || true; done
echo "Deleted. Check the Billing console tomorrow to confirm nothing is still accruing."
