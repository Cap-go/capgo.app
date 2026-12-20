#!/usr/bin/env bash
# Smoke test of the capgo-workers image against a real database and S3 server:
#
#   selfhost/capgo-workers/test/smoke.sh [image]     (default capgo-workers:test)
#
# Starts supabase/postgres (bootstrap + migrations via scripts/selfhost-setup.ts, then seed.sql),
# RustFS (the S3 server the R2 shim recommends) and the image on one Docker network, then checks:
# the three Workers answer, /updates serves a bundle, that bundle (written straight to S3)
# downloads through the files Worker's R2 binding, device stats land in Postgres, and the cron
# starts the QueueDispatcher. Needs docker, bun and psql on the host. Everything it starts runs
# without a restart policy and is removed on exit.
set -euo pipefail

IMAGE="${1:-capgo-workers:test}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
HERE="$ROOT/selfhost/capgo-workers/test"
# Unique per run: two runs at once never share (or clean up) each other's containers.
PREFIX="capgo-workers-smoke-$(openssl rand -hex 3)"
NET="$PREFIX-net"
DB_PORT="${SMOKE_DB_PORT:-55442}"
S3_PORT="${SMOKE_S3_PORT:-59010}"
API_PORT="${SMOKE_API_PORT:-58787}"
PLUGIN_PORT="${SMOKE_PLUGIN_PORT:-58788}"
FILES_PORT="${SMOKE_FILES_PORT:-58789}"
POSTGRES_IMAGE="${POSTGRES_IMAGE:-supabase/postgres:17.6.1.143}"
S3_IMAGE=rustfs/rustfs:1.0.7
S3_ACCESS_KEY="smoke$(openssl rand -hex 8)"
S3_SECRET_KEY="$(openssl rand -hex 24)"
APP_ID=com.selfhost.smoke
BUNDLE_KEY=orgs/046a36ac-e03c-4590-9257-bd6c9dba9ee8/apps/$APP_ID/1.0.1.zip
DEVICE_ID=00000000-0000-4000-8000-0000000051ed
WORK="$(mktemp -d)"

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- capgo-workers log (last 80 lines) ---"
    docker logs "$PREFIX-workers" 2>&1 | tail -80 || true
  fi
  docker rm -f "$PREFIX-workers" "$PREFIX-s3" "$PREFIX-db" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT

fail() {
  echo "::error::$*"
  exit 1
}

wait_for() {
  local what="$1" attempts="$2"
  shift 2
  for _ in $(seq 1 "$attempts"); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  fail "timed out waiting for $what"
}

docker network create "$NET" >/dev/null

echo "Starting Postgres and RustFS"
docker run -d --name "$PREFIX-db" --network "$NET" --network-alias db -e POSTGRES_PASSWORD=postgres \
  -p "127.0.0.1:$DB_PORT:5432" "$POSTGRES_IMAGE" >/dev/null
docker run -d --name "$PREFIX-s3" --network "$NET" --network-alias s3 \
  -e RUSTFS_ACCESS_KEY="$S3_ACCESS_KEY" -e RUSTFS_SECRET_KEY="$S3_SECRET_KEY" \
  -p "127.0.0.1:$S3_PORT:9000" "$S3_IMAGE" >/dev/null
# TCP check: the init server only listens on the socket, so this waits for the real start.
wait_for Postgres 90 docker exec "$PREFIX-db" pg_isready -U postgres -h 127.0.0.1
wait_for RustFS 60 curl -s -o /dev/null "http://127.0.0.1:$S3_PORT/"

echo "Preparing the database (bootstrap, migrations, seed)"
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:$DB_PORT/postgres" \
  SUPABASE_ADMIN_URL="postgresql://supabase_admin:postgres@127.0.0.1:$DB_PORT/postgres" \
  CAPGO_INTERNAL_URL=http://127.0.0.1 API_SECRET=smoke-setup \
  bun "$ROOT/scripts/selfhost-setup.ts"
psql_db() { PGPASSWORD=postgres psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$DB_PORT" -U postgres -d postgres "$@"; }
psql_db --single-transaction -f "$ROOT/supabase/seed.sql" >/dev/null
psql_db -f "$HERE/smoke.sql"
# seed.sql's inserts queue a backlog across many queues. The Queue DOs would start working it
# the moment the image boots, and with direct connections (no Hyperdrive) that burst fills
# Postgres' connection slots while the checks below run. This test is not about that backlog.
psql_db -c "SELECT pgmq.purge_queue(queue_name) FROM pgmq.list_queues(); DELETE FROM public.http_dispatch_outbox;" >/dev/null

echo "Storing a bundle in S3"
head -c 1048576 /dev/urandom > "$WORK/bundle.zip"
export S3_ENDPOINT="http://127.0.0.1:$S3_PORT" S3_ACCESS_KEY_ID="$S3_ACCESS_KEY" S3_SECRET_ACCESS_KEY="$S3_SECRET_KEY"
bun "$HERE/s3.ts" bucket capgo
bun "$HERE/s3.ts" bucket capgo-plugin-state-pointers
bun "$HERE/s3.ts" put capgo "$BUNDLE_KEY" "$WORK/bundle.zip"

echo "Starting $IMAGE"
docker run -d --name "$PREFIX-workers" --network "$NET" \
  -e DATABASE_URL=postgresql://postgres:postgres@db:5432/postgres \
  -e API_SECRET="smoke-$(openssl rand -hex 16)" \
  -e SUPABASE_URL="http://127.0.0.1:$API_PORT" \
  -e SUPABASE_SERVICE_ROLE_KEY=smoke-service-role \
  -e SUPABASE_ANON_KEY=smoke-anon \
  -e S3_ENDPOINT=http://s3:9000 \
  -e S3_ACCESS_KEY_ID="$S3_ACCESS_KEY" \
  -e S3_SECRET_ACCESS_KEY="$S3_SECRET_KEY" \
  -e FILES_PUBLIC_URL="http://127.0.0.1:$FILES_PORT" \
  -p "127.0.0.1:$API_PORT:8787" -p "127.0.0.1:$PLUGIN_PORT:8788" -p "127.0.0.1:$FILES_PORT:8789" \
  "$IMAGE" >/dev/null

for port in "$API_PORT" "$PLUGIN_PORT" "$FILES_PORT"; do
  wait_for "/ok on port $port" 45 curl -sf "http://127.0.0.1:$port/ok"
done
echo "ok: the api, plugin and files Workers answer /ok"

updates="$(curl -s -X POST "http://127.0.0.1:$PLUGIN_PORT/updates" -H 'content-type: application/json' \
  -d "{\"app_id\":\"$APP_ID\",\"device_id\":\"$DEVICE_ID\",\"version_name\":\"1.0.0\",\"version_build\":\"1.0.0\",\"is_emulator\":false,\"is_prod\":true,\"platform\":\"android\",\"plugin_version\":\"7.0.0\",\"custom_id\":\"\",\"defaultChannel\":\"\",\"version_os\":\"14\"}")"
echo "/updates: $updates"
case "$updates" in
  *'"version":"1.0.1"'*) echo "ok: /updates serves bundle 1.0.1" ;;
  *) fail "/updates did not serve bundle 1.0.1" ;;
esac

behind_tls="$(curl -s -X POST "http://127.0.0.1:$PLUGIN_PORT/updates" -H 'content-type: application/json' -H 'X-Forwarded-Proto: https' \
  -d "{\"app_id\":\"$APP_ID\",\"device_id\":\"$DEVICE_ID\",\"version_name\":\"1.0.0\",\"version_build\":\"1.0.0\",\"is_emulator\":false,\"is_prod\":true,\"platform\":\"android\",\"plugin_version\":\"7.0.0\",\"custom_id\":\"\",\"defaultChannel\":\"\",\"version_os\":\"14\"}")"
case "$behind_tls" in
  *'"url":"https://'*) echo "ok: behind a TLS proxy (X-Forwarded-Proto: https) the download URL is https" ;;
  *) fail "with X-Forwarded-Proto: https, /updates answered $behind_tls" ;;
esac

# Download the URL /updates returned, as the plugin does. Without the proxy, /files/* is served on
# the files Worker's port: only the origin is swapped, the path and query stay as returned.
returned_url="$(printf '%s' "$updates" | bun -e 'const u = new URL(JSON.parse(await Bun.stdin.text()).url); process.stdout.write(u.pathname + u.search)')"
case "$returned_url" in
  /files/read/attachments/"$BUNDLE_KEY"\?*) ;;
  *) fail "/updates returned an unexpected download path: $returned_url" ;;
esac
download="http://127.0.0.1:$FILES_PORT$returned_url"
curl -sf -o "$WORK/downloaded.zip" "$download" || fail "the bundle download failed"
cmp -s "$WORK/bundle.zip" "$WORK/downloaded.zip" || fail "the downloaded bundle differs from the one stored in S3"
range_status="$(curl -s -o "$WORK/range.bin" -w '%{http_code}' -H 'Range: bytes=10-19' "$download")"
[ "$range_status" = 206 ] && [ "$(wc -c < "$WORK/range.bin" | tr -d ' ')" = 10 ] || fail "range download answered $range_status"
echo "ok: the bundle written to S3 downloads through R2 (full and ranged)"

wait_for "device stats in Postgres" 15 sh -c "[ \"\$(PGPASSWORD=postgres psql -X -At -h 127.0.0.1 -p $DB_PORT -U postgres -d postgres -c \"select count(*) from public.devices where app_id = '$APP_ID'\")\" -gt 0 ]"
echo "ok: device stats are written to Postgres"

wait_for "the QueueDispatcher (cron, then its alarm loop)" 45 sh -c "docker logs $PREFIX-workers 2>&1 | grep -q 'POST /triggers/http_dispatch/claim'"
echo "ok: the cron started the QueueDispatcher"

echo "Smoke test passed"
