#!/usr/bin/env bash
# Cache keys for the Reylo query check, shared by tests.yml and reylo_cache.yml.
# `schema` covers everything that shapes the database or the checker, ignoring release versions.
set -euo pipefail

hash() { git hash-object --stdin; }

schema="$({
  git ls-files -s -- backend ':!backend/functions' ':!backend/tests' ':!backend/templates' ':!*.md' \
    .reylo.yaml patches 'scripts/local-db.ts' 'scripts/reylo*' .github/scripts/reylo-cache-key.sh
  grep -v '^ *"version": ' bun.lock
  grep -v '^  "version": ' package.json
} | hash)"
queries="$(git ls-files -s -- backend/functions cloudflare_workers ':!*/version.ts' | hash)"

echo "schema=${schema}" >> "$GITHUB_OUTPUT"
echo "key=reylo-v2-${schema}-${queries}" >> "$GITHUB_OUTPUT"
