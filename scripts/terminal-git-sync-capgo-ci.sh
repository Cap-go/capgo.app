#!/usr/bin/env bash
# Runs terminal git sync integration tests as root with a real capgo unix user (CI only).
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then
  echo "terminal git sync capgo CI must run as root (use sudo)." >&2
  exit 1
fi
if ! id capgo >/dev/null 2>&1; then
  useradd -r -m -d /home/capgo -s /usr/sbin/nologin capgo
fi
export PATH="${HOME}/.bun/bin:${PATH}"
cd "$(dirname "$0")/.."
bun vitest run tests/terminal-git-sync-root-capgo.integration.test.ts