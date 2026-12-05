#!/usr/bin/env bash
# Email alerts when spend passes 50/90/100% of a small budget. Run once, with a billing-admin account.
set -euo pipefail
cd "$(dirname "$0")"; source ./env.sh
: "${BILLING_ACCOUNT:?export BILLING_ACCOUNT (gcloud billing accounts list)}"
gcloud services enable billingbudgets.googleapis.com
gcloud billing budgets create --billing-account "$BILLING_ACCOUNT" --display-name voicedesk-budget --budget-amount "${BUDGET_USD:-10}USD" \
  --filter-projects "projects/$PROJECT_ID" --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0
echo "A budget only alerts, it does not stop spending. Run 99-teardown.sh to stop it."
