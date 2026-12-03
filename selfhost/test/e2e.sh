#!/usr/bin/env bash
# End-to-end check of the self-host stack (selfhost/compose.yml):
#
#   selfhost/test/e2e.sh
#
# Builds the four Capgo images at this checkout, starts the stack with generated secrets on
# this machine's IPv4 address (plain HTTP), then does what a new install does: sign up in the
# console's API, create an API key, upload a bundle with the CLI, and ask the plugin endpoint
# for it. Needs docker (compose v2), bun, curl and openssl. Everything it starts runs without a
# restart policy and is removed on exit, volumes included.
#
#   E2E_HOST=<IPv4>     address the stack is reached on (default: this machine's first address)
#   E2E_SEED=1          load supabase/seed.sql first. Needed today: the migrations alone leave the
#                       plans and the RBAC permissions empty, so no organization or API key can
#                       be created. Without it the check shows that gap.
#   E2E_SKIP_BUILD=1    reuse the capgo-*:e2e images of a previous run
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
    for service in setup-db auth setup db-settings storage-init workers proxy; do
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

build() {
  local name="$1" context="$2" dockerfile="$3"
  echo "Building $name"
  docker build -q -t "$name" -f "$dockerfile" "$context" >/dev/null
}

HOST="$(host_ip)"
[ -n "$HOST" ] || fail "could not find this machine's IPv4 address: set E2E_HOST"
# Plain HTTP on purpose: an IPv4 address cannot get a certificate, and nothing leaves this machine.
PUBLIC_URL="http://$HOST" # NOSONAR

if [ -z "${E2E_SKIP_BUILD:-}" ]; then
  build capgo-setup:e2e "$ROOT" "$ROOT/selfhost/capgo-setup/Dockerfile"
  build capgo-workers:e2e "$ROOT" "$ROOT/selfhost/capgo-workers/Dockerfile"
  build capgo-auth:e2e "$ROOT/cloudflare_workers/gotrue" "$ROOT/cloudflare_workers/gotrue/Dockerfile"
  build capgo-proxy:e2e "$ROOT" "$ROOT/selfhost/capgo-proxy/Dockerfile"
fi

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
CAPGO_PROXY_IMAGE=capgo-proxy:e2e
CAPGO_WORKERS_IMAGE=capgo-workers:e2e
CAPGO_SETUP_IMAGE=capgo-setup:e2e
CAPGO_AUTH_IMAGE=capgo-auth:e2e
EOF

echo "Starting the stack on $PUBLIC_URL (project $PROJECT)"
compose up -d --wait --wait-timeout 600 || fail "the stack did not start"
echo "ok: every service is up, the one-shot services exited 0"

if [ -n "${E2E_SEED:-}" ]; then
  echo "::warning::E2E_SEED: loading supabase/seed.sql (plans and RBAC permissions are not in the migrations)"
  compose exec -T db psql -X -q -v ON_ERROR_STOP=1 --single-transaction -h 127.0.0.1 -U postgres -d postgres \
    < "$ROOT/supabase/seed.sql" >/dev/null || fail "supabase/seed.sql did not apply"
fi

[ -f "$ROOT/cli/dist/index.js" ] || (cd "$ROOT" && bun run cli:build >/dev/null) || fail "the CLI did not build"
E2E_PUBLIC_URL="$PUBLIC_URL" E2E_CLI_URL="http://127.0.0.1" E2E_WORK="$WORK" bun "$HERE/e2e-flow.ts"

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
status="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$PUBLIC_URL/auth/v1/token?grant_type=password" \
  -H 'content-type: application/json' --data @"$WORK/sign-in.json")"
[ "$status" = 200 ] || fail "sign in after the password change answered $status"
if gotrue_login "$old_password"; then fail "gotrue_cf still logs in with the old password"; fi
gotrue_login "$(sed -n 's/^GOTRUE_DB_PASSWORD=//p' "$ENV_FILE")" || fail "gotrue_cf cannot log in with the new password"
echo "ok: after a password change and a second up, sign in still works and the old password is refused"

echo "End-to-end check passed"
