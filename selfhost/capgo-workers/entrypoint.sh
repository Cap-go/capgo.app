#!/bin/sh
# capgo-workers entrypoint: checks the environment, resolves the config template written at
# build time (selfhost/capgo-workers/render-config.ts), then runs workerd in the foreground
# (it drains on SIGTERM). Extra arguments go to `workerd serve`.
#
# Template markers: `#@REQUIRED NAME ...` must be set; a line `#@IFSET NAME <binding>` is kept
# only when NAME is set, `#@IFUNSET NAME <binding>` only when it is not. Values never enter the
# file: every binding reads its variable with fromEnvironment.
set -eu

workers_dir="${CAPGO_WORKERS_DIR:-/app/workers}"
config_dir="${CAPGO_CONFIG_DIR:-/tmp/capgo-workers}"
template="$workers_dir/config.template.capnp"
config="$config_dir/config.capnp"

fail() {
  echo "capgo-workers: $*" >&2
  exit 1
}

missing=""
for name in $(sed -n 's/^#@REQUIRED //p' "$template"); do
  [ -n "$(printenv "$name" || true)" ] || missing="$missing $name"
done
[ -z "$missing" ] || fail "missing required environment variables:$missing"

# Never echo a database URL: it holds the password.
for name in DATABASE_URL DATABASE_READ_URL; do
  value="$(printenv "$name" || true)"
  case "$value" in
    "" | postgresql://* | postgres://*) ;;
    *) fail "$name must start with postgresql://" ;;
  esac
done

bucket="$(sed -n 's/^#@S3_BUCKET //p' "$template")"
if [ -n "${S3_BUCKET:-}" ] && [ "$S3_BUCKET" != "$bucket" ]; then
  fail "S3_BUCKET must be $bucket: the R2 bindings are built with that bucket"
fi

gotrue="${GOTRUE_ADDRESS:-gotrue:9999}"
case "$gotrue" in
  *[!A-Za-z0-9._:-]* | :* | *: | *:*:*) fail "GOTRUE_ADDRESS must be <host>:<port>" ;;
  *:*) ;;
  *) fail "GOTRUE_ADDRESS must be <host>:<port>" ;;
esac

# The state directories the config's disk services use (the volume may be empty).
for dir in $(sed -n 's/.*(path = "\([^"]*\)".*/\1/p' "$template"); do
  mkdir -p "$dir"
done

mkdir -p "$config_dir"
awk '
  $1 == "#@IFSET" || $1 == "#@IFUNSET" {
    if (($1 == "#@IFSET") == (ENVIRON[$2] != "")) {
      line = $0
      sub(/#@IF(UN)?SET [A-Za-z0-9_]+ /, "", line)
      print line
    }
    next
  }
  { print }
' "$template" > "$config"

# --experimental: workerd's bundled KV, queues, cron and R2 Workers and the cache are experimental.
exec workerd serve --experimental --verbose --external-addr "gotrue=$gotrue" "$config" config "$@"
