#!/usr/bin/env bash
# Stores the repository secrets SAVE_ATTACHMENTS and TICKET_API_URL on the
# worker. A secret that is not set in the repository is skipped, so the value
# already on the worker is left unchanged.
#
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment, and
# .wrangler/deploy.json from scripts/provision.sh for the worker name.
set -euo pipefail

for name in SAVE_ATTACHMENTS TICKET_API_URL; do
  value="${!name:-}"
  if [ -z "$value" ]; then
    echo "$name is not set in the repository; leaving the worker's value unchanged"
    continue
  fi
  # The value goes through stdin, not the command line, so it stays out of the
  # process list.
  printf '%s' "$value" | npx wrangler secret put "$name" --config .wrangler/deploy.json >/dev/null
  echo "Set $name on the worker"
done
