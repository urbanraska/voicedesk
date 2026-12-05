# Go-live checklist

## Before
- [ ] UAT exit criteria met and signed off by the customer's UAT owner
- [ ] `eval.run_eval --mode live` run on the final prompt version; numbers recorded; regression vs previous < 2 points
- [ ] Production secrets generated (`openssl rand -hex 32`): `JWT_SECRET`, `WEBHOOK_SECRET`, `VOICE_SERVICE_TOKEN`; none reused from staging
- [ ] `TWILIO_VALIDATE_SIGNATURE=true` and `PUBLIC_API_URL` exactly matches the URL configured in Twilio
- [ ] Twilio voice webhook → `POST {API}/telephony/voice`; TwiML App for the softphone configured
- [ ] `CRM_WEBHOOK_URL` points at the production CRM adapter; shared `WEBHOOK_SECRET` exchanged over a secure channel
- [ ] `HUMAN_AGENT_NUMBER` staffed during the announced hours; after-hours message agreed
- [ ] Admin user seeded with a strong password; default/demo users removed
- [ ] `CORS_ORIGIN` set to the real web origin only
- [ ] Database backups enabled and one restore tested; `prisma migrate deploy` ran cleanly
- [ ] Uptime checks on `/readyz` (API) and `/healthz` (voice, web); alert route defined
- [ ] Provider spend limit set; budget alert on cost per turn
- [ ] Rollback plan: previous image tag noted; migration is additive (no destructive change in this release)

## Go-live
- [ ] Deploy order: voice-service → API (runs migrations) → web (`deploy/gcp/10-deploy.sh` or the CI deploy job)
- [ ] Smoke: login, one voice turn, one escalation → ticket → CRM id, one phone call
- [ ] Announce to the support team; share the runbook and the escalation contact

## After (hypercare, 2 weeks)
- [ ] Daily check: escalation rate, p95 latency, cost/turn, failed webhook deliveries (should be 0 pending > 15 min)
- [ ] Review 20 random conversations per week; add failures to the golden set
- [ ] Weekly report to the customer; decide on expanding scope

## Runbook (quick)
| Symptom | Check | Action |
|---|---|---|
| Callers hear a handoff immediately | Voice-service `/readyz`, provider key/quota | Fix provider; escalation is the designed fail-safe |
| Tickets show "pending sync" | CRM endpoint health, `WebhookDelivery` rows with `FAILED`/`PENDING` | Restore CRM; worker retries automatically |
| 401 on Twilio webhooks | `PUBLIC_API_URL` vs Twilio-configured URL (scheme, host, path) | Make them identical |
| Slow first request | Free-tier cold start | Keep-alive pinger or paid instance |
