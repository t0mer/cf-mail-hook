#!/usr/bin/env bash
# Creates the R2 bucket and D1 database the worker uses, if they do not exist,
# applies the SQL files in migrations/, and writes .wrangler/deploy.json: a copy
# of wrangler.jsonc with the LOG_DB and ATTACHMENTS_BUCKET bindings added and
# the dashboard assets directory made absolute. The deploy step deploys that
# copy. dashboard/dist must be built before this runs.
#
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.
set -euo pipefail

DB_NAME="${D1_DATABASE_NAME:-email-log}"
BUCKET_NAME="${R2_BUCKET_NAME:-mailhook-attachments}"
OUT_DIR=".wrangler"
OUT="$OUT_DIR/deploy.json"

if npx wrangler r2 bucket info "$BUCKET_NAME" >/dev/null 2>&1; then
  echo "R2 bucket $BUCKET_NAME already exists"
else
  echo "Creating R2 bucket $BUCKET_NAME"
  npx wrangler r2 bucket create "$BUCKET_NAME"
fi

# Wrangler 3 needs the database UUID for the binding, so look it up by name.
find_db_id() {
  npx wrangler d1 list --json 2>/dev/null \
    | jq -r --arg name "$DB_NAME" '.[] | select(.name == $name) | .uuid'
}

DB_ID="$(find_db_id)"
if [ -z "$DB_ID" ]; then
  echo "Creating D1 database $DB_NAME"
  npx wrangler d1 create "$DB_NAME"
  DB_ID="$(find_db_id)"
fi
if [ -z "$DB_ID" ]; then
  echo "::error::D1 database $DB_NAME not found after creating it" >&2
  exit 1
fi
echo "D1 database $DB_NAME has id $DB_ID"

# Each migration uses CREATE ... IF NOT EXISTS, so re-running them is safe.
# Applying them this way skips `wrangler d1 migrations apply`, which may prompt.
for file in migrations/*.sql; do
  echo "Applying $file to $DB_NAME"
  npx wrangler d1 execute "$DB_NAME" --remote --file "$file"
done

mkdir -p "$OUT_DIR"
# main is made absolute because Wrangler resolves it relative to the config file,
# which now lives in $OUT_DIR.
jq --arg main "$PWD/src/index.ts" \
   --arg db "$DB_NAME" \
   --arg id "$DB_ID" \
   --arg bucket "$BUCKET_NAME" \
   --arg assets "$PWD/dashboard/dist" '
  .main = $main
  | .d1_databases = [{ binding: "LOG_DB", database_name: $db, database_id: $id }]
  | .r2_buckets = [{ binding: "ATTACHMENTS_BUCKET", bucket_name: $bucket }]
  | .assets.directory = $assets
' wrangler.jsonc > "$OUT"

echo "Wrote $OUT"
