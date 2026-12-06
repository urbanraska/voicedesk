#!/usr/bin/env bash
# Cloud Scheduler drives the webhook retry worker; Cloud Monitoring watches /readyz and emails you when it fails.
set -euo pipefail
cd "$(dirname "$0")"; source ./env.sh
: "${ALERT_EMAIL:?export ALERT_EMAIL=you@example.com}"
SCHEDULE="${TICK_SCHEDULE:-*/5 * * * *}"   # every 5 minutes keeps Cloud Run requests low; use "* * * * *" for every minute
API_URL="$(url_of voicedesk-api)"; HOST="${API_URL#https://}"
TOKEN="$(gcloud secrets versions access latest --secret WORKER_TICK_TOKEN)"

echo "== Cloud Scheduler -> POST /internal/worker-tick"
# create takes --headers, update takes --update-headers. Output is hidden so a failure never prints the token.
if gcloud scheduler jobs describe voicedesk-worker-tick --location "$REGION" >/dev/null 2>&1; then VERB=update; HDR=--update-headers; else VERB=create; HDR=--headers; fi
gcloud scheduler jobs "$VERB" http voicedesk-worker-tick --location "$REGION" --schedule "$SCHEDULE" \
  --uri "$API_URL/internal/worker-tick" --http-method POST "$HDR=x-worker-token=$TOKEN" --attempt-deadline 60s >/dev/null \
  && echo "   scheduler job ready ($SCHEDULE)" || { echo "   scheduler job failed (details hidden to keep the token out of the terminal)"; exit 1; }

echo "== Cloud Monitoring uptime check on /readyz"
gcloud monitoring uptime create voicedesk-api-ready --resource-type=uptime-url \
  --resource-labels="host=$HOST,project_id=$PROJECT_ID" --path=/readyz --protocol=https --period=5 --timeout=10 2>/dev/null \
  || echo "   uptime check already exists (or this gcloud lacks the command): create it in the console if needed"

echo "== alert policy -> email"
CH="$(gcloud beta monitoring channels list --filter='displayName="voicedesk-email"' --format='value(name)' | head -1)"
[ -n "$CH" ] || CH="$(gcloud beta monitoring channels create --display-name=voicedesk-email --type=email --channel-labels="email_address=$ALERT_EMAIL" --format='value(name)')"
cat > /tmp/policy.json <<JSON
{"displayName":"VoiceDesk API not ready","combiner":"OR","notificationChannels":["$CH"],
 "conditions":[{"displayName":"readyz uptime check failing","conditionThreshold":{
   "filter":"metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND resource.type=\"uptime_url\" AND resource.labels.host=\"$HOST\"",
   "comparison":"COMPARISON_GT","thresholdValue":1,"duration":"300s",
   "aggregations":[{"alignmentPeriod":"300s","perSeriesAligner":"ALIGN_NEXT_OLDER","crossSeriesReducer":"REDUCE_COUNT_FALSE","groupByFields":["resource.label.host"]}]}}]}
JSON
EXISTING="$(gcloud alpha monitoring policies list --filter='displayName="VoiceDesk API not ready"' --format='value(name)' | head -1)"
if [ -n "$EXISTING" ]; then echo "   alert policy already exists, left unchanged"
else gcloud alpha monitoring policies create --policy-from-file=/tmp/policy.json >/dev/null && echo "   alert policy created"; fi
echo "Done."
