#!/usr/bin/env bash
# Test of the capgo-setup image on an empty database, in the self-host start order:
#
#   selfhost/capgo-setup/test/two-phase.sh [image]     (default capgo-setup:test)
#
# setup-db (phase 1), GoTrue as gotrue_cf on auth_cf, then the rest of the migrations (phase 2).
# Checks that the auth_cf cutover ended like production (GoTrue's own tables, the foreign keys
# and the two auth triggers on auth_cf), that a GoTrue sign-up works, and that running both
# phases again applies nothing. Then changes GOTRUE_DB_PASSWORD and checks that setup-db applies
# it: the new password logs in, the old one is refused. Needs docker and curl. Everything it starts runs without a
# restart policy and is removed on exit.
set -euo pipefail

IMAGE="${1:-capgo-setup:test}"
POSTGRES_IMAGE="${POSTGRES_IMAGE:-supabase/postgres:17.6.1.143}"
# Same release as our GoTrue (cloudflare_workers/gotrue/Dockerfile), so the same migrations.
GOTRUE_IMAGE="${GOTRUE_IMAGE:-supabase/gotrue:v2.199.0}"
# Unique per run: two runs at once never share (or clean up) each other's containers.
PREFIX="capgo-setup-test-$(openssl rand -hex 3)"
NET="$PREFIX-net"
GOTRUE_PORT="${TEST_GOTRUE_PORT:-59999}"
DB_PASSWORD="$(openssl rand -hex 12)"
GOTRUE_DB_PASSWORD="$(openssl rand -hex 16)"
GOTRUE_JWT_SECRET="$(openssl rand -hex 32)"

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- GoTrue log (last 40 lines) ---"
    docker logs "$PREFIX-auth" 2>&1 | tail -40 || true
  fi
  docker rm -f "$PREFIX-auth" "$PREFIX-db" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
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

setup() {
  docker run --rm --network "$NET" \
    -e DATABASE_URL="postgresql://postgres:$DB_PASSWORD@db:5432/postgres" \
    -e SUPABASE_ADMIN_URL="postgresql://supabase_admin:$DB_PASSWORD@db:5432/postgres" \
    -e GOTRUE_DB_PASSWORD="$GOTRUE_DB_PASSWORD" \
    "$IMAGE" "$@"
}

# One value from the database, as postgres.
sql() {
  docker exec -e PGPASSWORD="$DB_PASSWORD" "$PREFIX-db" psql -X -At -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d postgres -c "$1"
}

expect() {
  local what="$1" want="$2" got
  got="$(sql "$3")"
  [ "$got" = "$want" ] || fail "$what: expected $want, got $got"
  echo "ok: $what"
}

# GoTrue as gotrue_cf on auth_cf, with the current GOTRUE_DB_PASSWORD.
start_gotrue() {
  docker run -d --name "$PREFIX-auth" --network "$NET" -p "127.0.0.1:$GOTRUE_PORT:9999" \
    -e GOTRUE_API_HOST=0.0.0.0 -e PORT=9999 -e GOTRUE_DB_DRIVER=postgres \
    -e DATABASE_URL="postgresql://gotrue_cf:$GOTRUE_DB_PASSWORD@db:5432/postgres" \
    -e DB_NAMESPACE=auth_cf \
    -e API_EXTERNAL_URL="http://127.0.0.1:$GOTRUE_PORT" -e GOTRUE_SITE_URL="http://127.0.0.1:$GOTRUE_PORT" \
    -e GOTRUE_JWT_SECRET="$GOTRUE_JWT_SECRET" -e GOTRUE_JWT_AUD=authenticated \
    -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_MAILER_AUTOCONFIRM=true \
    -e GOTRUE_HOOK_BEFORE_USER_CREATED_ENABLED=true \
    -e GOTRUE_HOOK_BEFORE_USER_CREATED_URI=pg-functions://postgres/public/hook_before_user_created \
    "$GOTRUE_IMAGE" >/dev/null
}

# Logs in as gotrue_cf with the given password. Over the network address ("db"), where Postgres
# asks for the password: the image trusts 127.0.0.1 without one.
gotrue_cf_login() {
  docker exec -e PGPASSWORD="$1" "$PREFIX-db" psql -X -At -h db -U gotrue_cf -d postgres -c 'select 1'
}

docker network create "$NET" >/dev/null
echo "Starting an empty database"
docker run -d --name "$PREFIX-db" --network "$NET" --network-alias db -e POSTGRES_PASSWORD="$DB_PASSWORD" "$POSTGRES_IMAGE" >/dev/null
# TCP check: the init server only listens on the socket, so this waits for the real start.
wait_for Postgres 90 docker exec "$PREFIX-db" pg_isready -U postgres -h 127.0.0.1

echo "Phase 1: setup-db"
setup setup-db
expect "phase 1 stops before the auth_cf cutover" 0 "select count(*) from supabase_migrations.schema_migrations where version > '20261110143436'"
expect "phase 1 creates the role and the empty schema" t "select to_regnamespace('auth_cf') is not null and to_regclass('auth_cf.users') is null and exists (select 1 from pg_roles where rolname = 'gotrue_cf')"

echo "Starting GoTrue as gotrue_cf on auth_cf"
start_gotrue
# GoTrue logged in with the password whose SCRAM verifier phase 1 sent, and created its tables.
wait_for "GoTrue (login as gotrue_cf, its migrations)" 60 curl -sf "http://127.0.0.1:$GOTRUE_PORT/health"
expect "GoTrue created its tables in auth_cf" r "select relkind from pg_class where oid = 'auth_cf.users'::regclass"

echo "Phase 2: the remaining migrations"
setup
expect "auth_cf.users is GoTrue's table, not a view" r "select relkind from pg_class where oid = 'auth_cf.users'::regclass"
expect "no public foreign key references auth.users" 0 "select count(*) from pg_constraint where contype = 'f' and confrelid = 'auth.users'::regclass and connamespace = 'public'::regnamespace"
expect "the public foreign keys reference auth_cf.users" t "select count(*) > 0 from pg_constraint where contype = 'f' and confrelid = 'auth_cf.users'::regclass and connamespace = 'public'::regnamespace"
expect "the SSO sign-up trigger is on auth_cf.users" 1 "select count(*) from pg_trigger where tgname = 'prevent_password_signup_on_sso' and tgrelid = 'auth_cf.users'::regclass"
expect "the MFA trigger is on auth_cf.mfa_factors" 1 "select count(*) from pg_trigger where tgname = 'trg_enforce_email_otp_for_mfa' and tgrelid = 'auth_cf.mfa_factors'::regclass"
expect "no public function still reads auth.users" 0 "select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p') and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') and pg_get_functiondef(p.oid) ~ '[^[:alnum:]_.\"]auth\\.users\\M'"

email="setup-test-$(openssl rand -hex 4)@example.com"
signup="$(curl -s -X POST "http://127.0.0.1:$GOTRUE_PORT/signup" -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"password\":\"Aa1!$(openssl rand -hex 8)\"}")"
case "$signup" in
  *'"access_token"'*) echo "ok: a GoTrue sign-up returns a session" ;;
  *) fail "sign-up answered $signup" ;;
esac
expect "the new user is in auth_cf.users" 1 "select count(*) from auth_cf.users where email = '$email'"

echo "Both phases again"
again="$(setup setup-db)"
echo "$again"
case "$again" in
  "Migrations: 0 applied,"*) ;;
  *) fail "the second setup-db applied migrations again" ;;
esac
again="$(setup)"
echo "$again"
case "$again" in
  "Migrations: 0 applied,"*) ;;
  *) fail "the second run applied migrations again: setup is not idempotent" ;;
esac
# setup-db set the password again (new salt): a new GoTrue connection must still log in.
docker restart "$PREFIX-auth" >/dev/null
wait_for "GoTrue after the password was set again" 60 curl -sf "http://127.0.0.1:$GOTRUE_PORT/health"
echo "ok: both phases are idempotent"

echo "A changed GOTRUE_DB_PASSWORD"
old_password="$GOTRUE_DB_PASSWORD"
gotrue_cf_login "$old_password" >/dev/null 2>&1 || fail "gotrue_cf cannot log in with its password before the change"
GOTRUE_DB_PASSWORD="$(openssl rand -hex 16)"
setup setup-db
gotrue_cf_login "$GOTRUE_DB_PASSWORD" >/dev/null 2>&1 || fail "setup-db did not apply the new GOTRUE_DB_PASSWORD: the new password is refused"
echo "ok: the new password logs in"
if gotrue_cf_login "$old_password" >/dev/null 2>&1; then
  fail "the old gotrue_cf password still logs in after GOTRUE_DB_PASSWORD changed"
fi
echo "ok: the old password is refused"
docker rm -f "$PREFIX-auth" >/dev/null
start_gotrue
wait_for "GoTrue with the new password" 60 curl -sf "http://127.0.0.1:$GOTRUE_PORT/health"
echo "ok: GoTrue connects with the new password"

echo "capgo-setup test passed"
