import { TERMINAL_NODE_DIR, TERMINAL_OUTPUT_MAX_BYTES, TERMINAL_SANDBOX_HOME, TERMINAL_SANDBOX_USER, TERMINAL_WORKSPACE_ROOT } from './constants.ts'
import { TERMINAL_GIT_DIR } from './git_sync.ts'

/** PATH of sandbox commands: Node 24 first, then the image's system tools. */
export const TERMINAL_SANDBOX_PATH = `${TERMINAL_NODE_DIR}/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`

/**
 * Root script run once on every new Boat VM before any tool call. Idempotent.
 *
 * - Creates the `capgo` user that runs every command. Boat's own `user` account has
 *   passwordless sudo and the docker group; `capgo` has neither, so the git sync token (root
 *   only) and the VM stay out of reach of sandbox commands.
 * - Creates the root-owned `/workspace` (so `capgo` cannot swap `project` for a symlink), the
 *   `capgo`-owned workspace tree, and root-owned git metadata under `/var/lib/capgo-git` (mode 711
 *   on the parent so `capgo` can traverse to its scope gitdirs).
 * - Copies the newest Node 24 from the image's nvm (readable only by Boat's user) to a
 *   root-owned folder on PATH; the image's system node is older.
 */
export function buildSandboxBootstrapScript(): string {
  const gitBase = TERMINAL_GIT_DIR.slice(0, TERMINAL_GIT_DIR.lastIndexOf('/'))
  return [
    'set -eu',
    `id -u ${TERMINAL_SANDBOX_USER} >/dev/null 2>&1 || useradd --create-home --home-dir ${TERMINAL_SANDBOX_HOME} --shell /bin/bash ${TERMINAL_SANDBOX_USER}`,
    // Never grant the sandbox user anything extra, even if the image ever adds it to a group.
    `gpasswd -d ${TERMINAL_SANDBOX_USER} docker >/dev/null 2>&1 || true`,
    `gpasswd -d ${TERMINAL_SANDBOX_USER} sudo >/dev/null 2>&1 || true`,
    'install -d -o root -g root -m 755 /workspace',
    `install -d -o ${TERMINAL_SANDBOX_USER} -g ${TERMINAL_SANDBOX_USER} -m 755 ${TERMINAL_WORKSPACE_ROOT}`,
    // 0711 so the capgo user can traverse to GIT_BASE/repo/scopes (scopes stay 0700 capgo-owned).
    `install -d -o root -g root -m 711 ${gitBase}`,
    `if [ ! -x ${TERMINAL_NODE_DIR}/bin/node ]; then`,
    '  src=$(ls -d /home/*/.nvm/versions/node/v24.* 2>/dev/null | sort -V | tail -n 1 || true)',
    '  if [ -n "$src" ]; then',
    `    rm -rf ${TERMINAL_NODE_DIR}.tmp && cp -a "$src" ${TERMINAL_NODE_DIR}.tmp && chown -R root:root ${TERMINAL_NODE_DIR}.tmp && chmod -R u+rwX,go+rX,go-w ${TERMINAL_NODE_DIR}.tmp && mv ${TERMINAL_NODE_DIR}.tmp ${TERMINAL_NODE_DIR}`,
    '  fi',
    'fi',
    `${TERMINAL_NODE_DIR}/bin/node -v 2>/dev/null || node -v`,
  ].join('\n')
}

/**
 * Boat runs a command through its own bash. That bash would report the watchdog that
 * `buildRunCommandScript` kills ("Killed ...") and run login scripts, so the script is handed
 * to a plain `sh` that replaces it. The script travels in the environment, which Boat does not
 * keep in command history, so no quoting is needed either.
 */
export function shScriptCommand(script: string): { command: string, env: Record<string, string> } {
  return { command: 'exec sh -c "$CAPGO_SCRIPT"', env: { CAPGO_SCRIPT: script } }
}

/** Environment of every sandbox command run as `capgo` (the Capgo key is added by the caller). */
export function sandboxCommandEnv(capgoApiKey: string | undefined): Record<string, string> {
  return {
    HOME: TERMINAL_SANDBOX_HOME,
    USER: TERMINAL_SANDBOX_USER,
    LOGNAME: TERMINAL_SANDBOX_USER,
    PATH: TERMINAL_SANDBOX_PATH,
    // A small Boat VM has 4 GB of memory; leave room for npm and the OS.
    NODE_OPTIONS: '--max-old-space-size=3072',
    CI: '1',
    // The Capgo CLI reads CAPGO_TOKEN, so `npx @capgo/cli` runs as the user who started the session.
    ...(capgoApiKey ? { CAPGO_TOKEN: capgoApiKey } : {}),
  }
}

/** Exit codes of the file scripts, mapped to the errno names the tool error mapping knows. */
export const FILE_SCRIPT_ERRORS: Record<number, string> = {
  2: 'ENOENT',
  3: 'EISDIR',
  4: 'EACCES',
  5: 'ENOTDIR',
  6: 'ENOSPC',
}

/**
 * Reads `$CAPGO_FILE` as `capgo` and prints at most one byte past the read cap, base64 encoded,
 * so the worker can tell a file at the cap from a larger one. The path comes from the
 * environment, never from string interpolation.
 */
export function buildReadFileScript(): string {
  return [
    'p="$CAPGO_FILE"',
    '[ -e "$p" ] || exit 2',
    '[ -d "$p" ] && exit 3',
    '[ -r "$p" ] || exit 4',
    `head -c ${TERMINAL_OUTPUT_MAX_BYTES + 1} -- "$p" | base64 -w 0`,
  ].join('\n')
}

/** Writes stdin to `$CAPGO_FILE` as `capgo`, creating parent folders. */
export function buildWriteFileScript(): string {
  return [
    'p="$CAPGO_FILE"',
    'd=$(dirname -- "$p")',
    '[ -d "$p" ] && exit 3',
    'if [ ! -d "$d" ]; then mkdir -p -- "$d" 2>/dev/null || { [ -e "$d" ] && exit 5; exit 4; }; fi',
    '[ -w "$d" ] || exit 4',
    'cat > "$p" || { df -P -- "$d" | awk \'NR==2 { exit ($4 > 0) }\' && exit 6; exit 4; }',
  ].join('\n')
}

/**
 * Builds the `sh -c` script used by the `run_command` MCP tool.
 *
 * The user command runs under `setsid`, so it leads a fresh session and process
 * group. Backgrounded children (for example `sleep 600 &`) stay in that group, so
 * one `kill -KILL -<pgid>` removes all of them and releases the stdout pipe.
 * The group is killed when the command finishes, when the in-container watchdog
 * fires after `timeoutMs`, or when the wrapper shell receives TERM/INT/HUP (for
 * example from `proc.kill()` or the exec abort signal).
 */
export function buildRunCommandScript(command: string, timeoutMs: number): string {
  const escaped = command.replace(/'/g, `'\\''`)
  const timeoutSeconds = Math.max(1, Math.ceil(timeoutMs / 1000))
  // The trap is installed before anything is spawned: the user command can print (and the
  // caller can send TERM) before the wrapper reaches later lines. `$!` covers a signal that
  // lands between a launch and its `p=`/`w=` assignment, and the plain pid kill covers a
  // child that has not called setsid yet.
  return [
    'p=',
    'w=',
    'trap \'q=$!; for t in $p $w $q; do kill -KILL -$t 2>/dev/null; kill -KILL $t 2>/dev/null; done; exit 143\' TERM INT HUP',
    `setsid sh -c '${escaped}' &`,
    'p=$!',
    `setsid sh -c "sleep ${timeoutSeconds}; kill -KILL -$p" </dev/null >/dev/null 2>&1 &`,
    'w=$!',
    'wait $p',
    'rc=$?',
    'kill -KILL -$p 2>/dev/null',
    'kill -KILL -$w 2>/dev/null',
    'exit $rc',
  ].join('\n')
}
