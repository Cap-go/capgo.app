#!/usr/bin/env bash
# Runs terminal git sync integration tests as root with a real capgo unix user (CI only).
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then
  echo "terminal git sync capgo CI must run as root (use sudo)." >&2
  exit 1
fi
if ! id capgo >/dev/null 2>&1; then
  # Without -m: it copies /etc/skel, which is large on CI runner images.
  useradd -r -d /home/capgo -s /usr/sbin/nologin capgo
  install -d -o capgo -g capgo -m 700 /home/capgo
fi
if [ -n "${SUDO_USER:-}" ] && [ -n "${SUDO_UID:-}" ]; then
  SUDO_HOME=$(getent passwd "$SUDO_USER" | cut -d: -f6)
  export PATH="${SUDO_HOME}/.bun/bin:${PATH}"
else
  export PATH="${HOME}/.bun/bin:${PATH}"
fi
cd "$(dirname "$0")/.."
command -v bun >/dev/null 2>&1 || { echo "bun not found (install via scripts/setup-bun.sh)" >&2; exit 127; }
if [ -z "${CAPGO_PRUNE_NODE:-}" ]; then
  CAPGO_PRUNE_NODE=$(command -v node 2>/dev/null || true)
  [ -n "$CAPGO_PRUNE_NODE" ] || CAPGO_PRUNE_NODE=/exec-daemon/node
  export CAPGO_PRUNE_NODE
fi
# Four sibling files share the suite, one worker each.
bun vitest run --maxWorkers=4 tests/terminal-git-sync-root-capgo-
