#!/bin/sh
# Turns capgo-proxy's env vars into the CAPGO_PROXY_* values the Caddyfile reads, then runs Caddy
# with the given arguments (default: run).
set -eu

fail() {
  echo "capgo-proxy: $1" >&2
  exit 1
}

DOMAIN="${DOMAIN:-}"
[ -n "$DOMAIN" ] || fail "set DOMAIN to the public host name (or localhost / an IPv4 address for plain HTTP)"
case "$DOMAIN" in
  *[!A-Za-z0-9.-]*) fail "DOMAIN must be a bare host name or IPv4 address, without scheme, port or path: $DOMAIN" ;;
esac

# localhost and IP addresses can't get a public certificate: serve plain HTTP on port 80, any host.
if [ "$DOMAIN" = localhost ] || printf '%s' "$DOMAIN" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$'; then
  scheme=http
  CAPGO_PROXY_SITE=':80'
  CAPGO_PROXY_CSP_UPGRADE=''
else
  scheme=https
  CAPGO_PROXY_SITE="$DOMAIN"
  CAPGO_PROXY_CSP_UPGRADE='; upgrade-insecure-requests'
fi

ACME_EMAIL="${ACME_EMAIL:-}"
case "$ACME_EMAIL" in
  *[[:space:]]* | *[{}]*) fail "ACME_EMAIL must be a single email address" ;;
esac
CAPGO_PROXY_ACME_EMAIL_OPTION="${ACME_EMAIL:+email $ACME_EMAIL}"

# The URL browsers and CLIs use. Override it when a port mapping or another proxy changes it.
CAPGO_PUBLIC_URL="${CAPGO_PUBLIC_URL:-$scheme://$DOMAIN}"
CAPGO_PUBLIC_URL="${CAPGO_PUBLIC_URL%/}"
case "$CAPGO_PUBLIC_URL" in
  http://* | https://*) ;;
  *) fail "CAPGO_PUBLIC_URL must start with http:// or https://: $CAPGO_PUBLIC_URL" ;;
esac

export CAPGO_PROXY_SITE CAPGO_PROXY_CSP_UPGRADE CAPGO_PROXY_ACME_EMAIL_OPTION CAPGO_PUBLIC_URL
export CAPGO_CAPTCHA_KEY="${CAPGO_CAPTCHA_KEY:-}"
export CAPGO_API_UPSTREAM="${CAPGO_API_UPSTREAM:-api:8787}"
export CAPGO_PLUGIN_UPSTREAM="${CAPGO_PLUGIN_UPSTREAM:-plugin:8787}"
export CAPGO_FILES_UPSTREAM="${CAPGO_FILES_UPSTREAM:-files:8787}"

if [ "$#" -eq 0 ]; then
  set -- run
fi
case "$1" in
  run | validate | adapt) set -- "$@" --config /etc/caddy/Caddyfile --adapter caddyfile ;;
esac
exec caddy "$@"
