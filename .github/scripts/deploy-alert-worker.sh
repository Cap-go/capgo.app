#!/usr/bin/env bash
# Pass secrets to the version being deployed, including the EU version upload.
set -euo pipefail
target=$1
case "$target" in
  api) : "${CHANGELOG_GITHUB_TOKEN:?Missing GitHub credential for release notes}" ;;
  mcp|plugin_*) ;;
  *) exit 1 ;;
esac
if [[ "$target" != api && -z "${BOT_HUB_INGEST_SECRET:-}" ]]; then
  exec bun run "deploy:cloudflare:$target:prod"
fi
secrets_file=$(mktemp)
trap 'rm -f "$secrets_file"' EXIT
bun -e '
  const { BOT_HUB_INGEST_SECRET, BOT_HUB_ALERT_PRIMARY, CHANGELOG_GITHUB_TOKEN } = process.env
  const bindings = process.argv[2] === "api" ? { GITHUB_TOKEN: CHANGELOG_GITHUB_TOKEN } : {}
  if (BOT_HUB_INGEST_SECRET) {
    bindings.BOT_HUB_INGEST_SECRET = BOT_HUB_INGEST_SECRET
    bindings.BOT_HUB_ALERT_PRIMARY = String(BOT_HUB_ALERT_PRIMARY === "true")
  }
  await Bun.write(process.argv[1], JSON.stringify(bindings))
' "$secrets_file" "$target"
bun run "deploy:cloudflare:$target:prod" --secrets-file "$secrets_file"
