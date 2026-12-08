#!/usr/bin/env bash
# End-to-end check of the self-host stack (selfhost/compose.yml):
#
#   selfhost/test/e2e.sh
#
# Builds the Capgo images at this checkout (docker compose build), starts the stack with generated secrets on
# this machine's IPv4 address (plain HTTP), then does what a new install does, with no seed: sign up in the
# console's API, create an API key, upload a bundle with the CLI, and ask the plugin endpoint
# for it. Needs docker (compose v2), bun, curl and openssl. Everything it starts runs without a
# restart policy and is removed on exit, volumes included.
#
#   E2E_HOST=<IPv4>     address the stack is reached on (default: this machine's first address)
#   E2E_SKIP_BUILD=1    reuse the capgo-*:local images and the CLI build of a previous run
#   E2E_KEEP=1          leave the stack running on exit (debugging); remove it with
#                       `docker compose -p <project> down -v`
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="$ROOT/selfhost/test"
# Unique per run: two runs at once never share (or clean up) each other's containers.
PROJECT="capgo-e2e-$(openssl rand -hex 3)"
WORK="$(mktemp -d)"
ENV_FILE="$WORK/.env"
compose() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f "$ROOT/selfhost/compose.yml" "$@"; }

cleanup() {
  status=$?
  if [ "$status" -ne 0 ] && [ -f "$ENV_FILE" ]; then
    for service in setup-db auth setup storage-init workers proxy; do
      echo "--- $service log (last 60 lines) ---"
      compose logs --no-color --tail 60 "$service" 2>&1 || true
    done
  fi
  if [ -z "${E2E_KEEP:-}" ] && [ -f "$ENV_FILE" ]; then
    compose down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  [ -n "${E2E_KEEP:-}" ] && echo "Stack left running: project $PROJECT, env file $ENV_FILE" || rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT

fail() {
  echo "::error::$*"
  exit 1
}

host_ip() {
  if [ -n "${E2E_HOST:-}" ]; then
    echo "$E2E_HOST"
  elif command -v ip >/dev/null 2>&1; then
    ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p'
  else
    ipconfig getifaddr en0
  fi
}

# HS256 JWT with the given role, signed with $1 (what GoTrue and the Workers verify).
jwt() {
  local secret="$1" role="$2" header payload signature
  b64() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
  header="$(printf '{"alg":"HS256","typ":"JWT"}' | b64)"
  payload="$(printf '{"role":"%s","iss":"capgo-selfhost","iat":%s,"exp":%s}' "$role" "$(date +%s)" "$(($(date +%s) + 315360000))" | b64)"
  signature="$(printf '%s.%s' "$header" "$payload" | openssl dgst -sha256 -hmac "$secret" -binary | b64)"
  printf '%s.%s.%s' "$header" "$payload" "$signature"
}

HOST="$(host_ip)"
[ -n "$HOST" ] || fail "could not find this machine's IPv4 address: set E2E_HOST"
# Plain HTTP on purpose: an IPv4 address cannot get a certificate, and nothing leaves this machine.
PUBLIC_URL="http://$HOST" # NOSONAR

JWT_SECRET="$(openssl rand -hex 32)"
cat > "$ENV_FILE" <<EOF
DOMAIN=$HOST
CAPGO_PUBLIC_URL=$PUBLIC_URL
POSTGRES_PASSWORD=$(openssl rand -hex 16)
GOTRUE_DB_PASSWORD=$(openssl rand -hex 16)
JWT_SECRET=$JWT_SECRET
ANON_KEY=$(jwt "$JWT_SECRET" anon)
SERVICE_ROLE_KEY=$(jwt "$JWT_SECRET" service_role)
API_SECRET=$(openssl rand -hex 32)
S3_ACCESS_KEY_ID=e2e$(openssl rand -hex 8)
S3_SECRET_ACCESS_KEY=$(openssl rand -hex 24)
BUILD_CREDENTIALS_ENCRYPTION_KEY=$(openssl rand -hex 32)
BUNDLE_UPLOAD_SESSION_SECRET=$(openssl rand -hex 32)
MANIFEST_SIZE_RECEIPT_SECRET=$(openssl rand -hex 32)
MANIFEST_UPLOAD_CAPABILITY_SECRET=$(openssl rand -hex 32)
MANIFEST_UPLOAD_CAPABILITY_KEY_ID=e2e-1
WEBHOOK_SECRET=$(openssl rand -hex 32)
CAPGO_PASSKEYS_ENABLED=false
CAPGO_RESTART=no
EOF

if [ -z "${E2E_SKIP_BUILD:-}" ]; then
  echo "Building the Capgo images"
  compose build --quiet || fail "the images did not build"
fi

echo "Starting the stack on $PUBLIC_URL (project $PROJECT)" # NOSONAR: local stack, plain HTTP on purpose
compose up -d --wait --wait-timeout 600 || fail "the stack did not start"
echo "ok: every service is up, the one-shot services exited 0"

# The CLI of this checkout, like the images (E2E_SKIP_BUILD reuses the last build).
if [ -z "${E2E_SKIP_BUILD:-}" ] || [ ! -f "$ROOT/cli/dist/index.js" ]; then
  (cd "$ROOT" && bun run cli:build >/dev/null) || fail "the CLI did not build"
fi
E2E_PUBLIC_URL="$PUBLIC_URL" E2E_CLI_URL="http://127.0.0.1" E2E_WORK="$WORK" bun "$HERE/e2e-flow.ts" # NOSONAR: plain HTTP to loopback, nothing leaves this machine

# Queue wakeups only go through the outbox and the Workers' QueueDispatcher (no pg_net):
# the bundle upload queued an on_version_create message, and the stack must consume it.
echo "Waiting for the queue consumers to process the upload"
db_query() { compose exec -T db psql -X -At -U postgres -d postgres -c "$1"; }
queue_state=''
for _ in $(seq 1 60); do
  queue_state="$(db_query "SELECT m.total_messages, m.queue_length, (SELECT count(*) FROM pgmq.a_on_version_create), (SELECT count(*) FROM public.http_dispatch_outbox) FROM pgmq.metrics('on_version_create') m")"
  IFS='|' read -r sent waiting failed outbox <<< "$queue_state"
  if [ "${sent:-0}" -ge 1 ] && [ "$waiting" = 0 ] && [ "$outbox" = 0 ]; then
    break
  fi
  sleep 3
done
IFS='|' read -r sent waiting failed outbox <<< "$queue_state"
[ "${sent:-0}" -ge 1 ] || fail "the upload queued no on_version_create message (state: $queue_state)"
[ "$waiting" = 0 ] && [ "$outbox" = 0 ] || fail "queue wakeups were not drained in 3 minutes (sent|waiting|failed|outbox: $queue_state)"
[ "$failed" = 0 ] || fail "on_version_create failed and was archived (sent|waiting|failed|outbox: $queue_state)"
echo "ok: the QueueDispatcher woke the consumer and the upload's queue message was processed"

# A changed password in .env must take effect on the next `up`: the role gets the new password
# before GoTrue starts, and GoTrue is recreated with it.
echo "Changing GoTrue's database password and starting again"
auth_before="$(compose ps -q auth)"
old_password="$(sed -n 's/^GOTRUE_DB_PASSWORD=//p' "$ENV_FILE")"
# From another container, over the network: connections from inside the db container are trusted.
gotrue_login() {
  compose run --rm --no-deps -T -e PGPASSWORD="$1" --entrypoint psql setup-db \
    -X -At -h db -U gotrue_cf -d postgres -c 'select 1' >/dev/null 2>&1
}
gotrue_login "$old_password" || fail "gotrue_cf cannot log in with the password from the env file"
sed -i.bak "s/^GOTRUE_DB_PASSWORD=.*/GOTRUE_DB_PASSWORD=$(openssl rand -hex 16)/" "$ENV_FILE"
compose up -d --wait --wait-timeout 300 || fail "the stack did not start again after the password change"
[ "$(compose ps -q auth)" != "$auth_before" ] || fail "auth was not recreated after its database password changed"
# The local stack, plain HTTP on purpose (an IPv4 address gets no certificate).
status="$(curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' --data @"$WORK/sign-in.json" -X POST "$PUBLIC_URL/auth/v1/token?grant_type=password")" # NOSONAR
[ "$status" = 200 ] || fail "sign in after the password change answered $status"
if gotrue_login "$old_password"; then fail "gotrue_cf still logs in with the old password"; fi
gotrue_login "$(sed -n 's/^GOTRUE_DB_PASSWORD=//p' "$ENV_FILE")" || fail "gotrue_cf cannot log in with the new password"
echo "ok: after a password change and a second up, sign in still works and the old password is refused"

echo "End-to-end check passed"
