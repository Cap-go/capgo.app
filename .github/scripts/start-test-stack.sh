#!/usr/bin/env bash
# Provisions the local Postgres started by `db:up`, exports its endpoints and starts the
# Cloudflare Workers for integration tests. Usage: start-test-stack.sh [auth|db]
set -euo pipefail

mode="${1:-auth}"
bun run db:provision

endpoints="${RUNNER_TEMP}/test-stack.env"
if [ "$mode" = "auth" ]; then
  bun run --silent db:env > "$endpoints"
else
  db_url="$(bun scripts/local-db.ts url)"
  cat > "$endpoints" <<EOF
SUPABASE_URL=http://127.0.0.1:9
SUPABASE_ANON_KEY=sb_publishable_local_db_no_api
SUPABASE_SERVICE_KEY=sb_secret_local_db_no_api
SUPABASE_SERVICE_ROLE_KEY=sb_secret_local_db_no_api
SUPABASE_DB_URL=${db_url}
MAIN_SUPABASE_DB_URL=${db_url}
EOF
fi
offset="${CLOUDFLARE_WORKER_PORT_OFFSET:-0}"
echo "CLOUDFLARE_FUNCTION_URL=http://127.0.0.1:$((8787 + offset))" >> "$endpoints"
cat "$endpoints" >> "$GITHUB_ENV"
while IFS= read -r line; do
  export "${line?}"
done < "$endpoints"

bun scripts/quiesce-test-scheduler.ts

export BACKGROUND_SERVICE_NAME="Cloudflare Workers"
export BACKGROUND_RUN_COMMAND="exec ./scripts/start-cloudflare-workers.sh"
export BACKGROUND_LOG_PATH="${RUNNER_TEMP}/cloudflare-workers.log"
export BACKGROUND_WAIT_TIMEOUT_MS=120000
export BACKGROUND_TAIL_LINES=400
export BACKGROUND_WAIT_ON="http-get://127.0.0.1:$((8787 + offset))/ok
http-get://127.0.0.1:$((8788 + offset))/ok
http-get://127.0.0.1:$((8789 + offset))/ok"
bash .github/scripts/start-background-service.sh

for attempt in 1 2 3 4 5; do
  status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$((8788 + offset))/updates" \
    -H 'Content-Type: application/json' \
    -d '{"device_id":"warm","app_id":"com.warm.plugin","version_name":"1.0.0","version_build":"1.0.0","platform":"android","plugin_version":"6.25.0"}' || true)
  echo "plugin warm attempt=${attempt} status=${status}"
  if [ "$status" != "502" ] && [ "$status" != "503" ] && [ "$status" != "000" ]; then
    break
  fi
  sleep "$attempt"
done
