# Deploying VoiceDesk to Google Cloud (Cloud Run)

Everything here is a script you read and run yourself. **These scripts have not been run against a real Google Cloud project by their author**: the syntax is checked, the behaviour is not. Run them one at a time and read the output.

| Step | Script | What it does |
|---|---|---|
| 0 | `env.local.sh` | `export PROJECT_ID=…`, optional `REGION`, `DB_MODE`, `ALERT_EMAIL`. Also export `GOOGLE_API_KEY` in the shell (`read -rs GOOGLE_API_KEY; export GOOGLE_API_KEY`), never in a file. Defaults: AI Studio key from Secret Manager (`GEMINI_AUTH=key`; `vertex` uses the service account instead), Gemini embeddings, pgvector in Cloud SQL (a second database, `voicedesk_kb`, in the same instance) |
| 1 | `00-setup.sh` | enables APIs, creates Artifact Registry (keeps last 2 images), service accounts, Secret Manager secrets (including `GOOGLE_API_KEY`), Cloud SQL with the API and knowledge-base databases (or uses your external DB) |
| 2 | `10-deploy.sh` | builds and pushes images, deploys voice → api → web, then wires their URLs together |
| 3 | `20-scheduler-and-monitoring.sh` | Cloud Scheduler drives the webhook retry worker; Cloud Monitoring uptime check on `/readyz` + email alert |
| – | `98-budget.sh` | budget alerts at 50/90/100% (alerts only; it cannot stop spending) |
| – | `99-teardown.sh` | deletes everything, including Cloud SQL |

## After the first deploy
1. Seed an admin user. Easiest from your laptop through the Cloud SQL Auth Proxy: run `cloud-sql-proxy PROJECT:REGION:voicedesk-db` in one terminal, then in `api/`: `DATABASE_URL="postgresql://voicedesk:<password>@localhost:5432/voicedesk" SEED_ADMIN_PASSWORD=… npx tsx src/seed.ts` (the password is in the `DATABASE_URL` secret).
2. Open the web URL, sign in, and try the Voice demo. The sample knowledge base is loaded automatically at startup (`KB_SEED_DIR`).
3. Twilio (optional): set the number's voice webhook to `<api url>/telephony/voice`, add the `TWILIO_*` values with `gcloud run services update voicedesk-api --update-env-vars …`, and keep the API at `--min-instances 1` only on demo day.

## CI/CD (GitHub Actions)
`.github/workflows/ci.yml` tests everything on each push and, on `main`, pushes images and updates the three services. It uses **Workload Identity Federation**, so no key file is stored in GitHub:
```bash
gcloud iam service-accounts create gh-deploy
for r in run.admin artifactregistry.writer iam.serviceAccountUser; do
  gcloud projects add-iam-policy-binding $PROJECT_ID --member serviceAccount:gh-deploy@$PROJECT_ID.iam.gserviceaccount.com --role roles/$r; done
gcloud iam workload-identity-pools create github --location global
gcloud iam workload-identity-pools providers create-oidc github --location global --workload-identity-pool github \
  --issuer-uri https://token.actions.githubusercontent.com --attribute-mapping google.subject=assertion.sub,attribute.repository=assertion.repository \
  --attribute-condition "assertion.repository=='YOUR_GH_USER/YOUR_REPO'"
gcloud iam service-accounts add-iam-policy-binding gh-deploy@$PROJECT_ID.iam.gserviceaccount.com --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/$(gcloud projects describe $PROJECT_ID --format='value(projectNumber)')/locations/global/workloadIdentityPools/github/attribute.repository/YOUR_GH_USER/YOUR_REPO"
```
Then in GitHub: variables `GCP_PROJECT_ID`, `GCP_REGION`; secrets `GCP_DEPLOY_SA` (the service account email) and `GCP_WIF_PROVIDER` (`projects/<number>/locations/global/workloadIdentityPools/github/providers/github`).

## Keeping it inside the free trial
See `docs/gcp-deployment.md` for the cost table and the rules that matter (Cloud SQL and Gemini calls are the only real spenders; delete Cloud SQL when you finish).
