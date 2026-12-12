#!/bin/bash

# This script is NOT memory safe
# It's NOT supposed to be used in production!!!

REPO_ROOT="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
ENV_FILE="${REPO_ROOT}/internal/cloudflare/.env.local"
[ ! -f "$ENV_FILE" ] && { echo "File not found: $ENV_FILE" >&2; exit 1; }

cd "$REPO_ROOT" || exit 1
exec bun scripts/cloudflare.ts dev api local --port=7777 --env-file="$ENV_FILE"
