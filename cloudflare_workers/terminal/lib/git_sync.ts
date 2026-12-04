import { TERMINAL_WORKSPACE_ROOT } from './constants.ts'

/**
 * Code sync between the cloud terminal workspace and the app's GitHub repository.
 *
 * The API worker loads the repository token (stored encrypted, never sent by the agent) and
 * passes it here. The git process runs as root with the token only in its environment
 * (GIT_CONFIG_* sets an Authorization header for github.com), so commands of the sandbox user
 * (uid 1000) cannot read it from /proc, the command line or any file. Nothing is written to
 * .git/config except the token-less remote URL, and the token is scrubbed from the output.
 */

export type GitSyncAction = 'push' | 'pull'

export interface GitSyncRequest {
  action: GitSyncAction
  /** `owner/name` on github.com. */
  repository: string
  branch: string
  token: string
  message?: string
  authorName?: string
  authorEmail?: string
}

const REPOSITORY_RE = /^[\w.-]{1,100}\/[\w.-]{1,100}$/
// Git ref names: no spaces, `..`, `~^:?*[\`, control characters, leading `-` or trailing `.lock`.
const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\.lock$)(?!.*\/$)[\w./-]{1,200}$/

export function parseGitSyncRequest(raw: unknown): { ok: true, request: GitSyncRequest } | { ok: false, message: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { ok: false, message: 'body must be an object' }
  const body = raw as Record<string, unknown>
  if (body.action !== 'push' && body.action !== 'pull')
    return { ok: false, message: 'action must be push or pull' }
  if (typeof body.repository !== 'string' || !REPOSITORY_RE.test(body.repository) || body.repository.includes('..'))
    return { ok: false, message: 'repository must be owner/name' }
  if (typeof body.branch !== 'string' || !BRANCH_RE.test(body.branch))
    return { ok: false, message: 'branch is invalid' }
  if (typeof body.token !== 'string' || !/^[\w-]{20,255}$/.test(body.token))
    return { ok: false, message: 'token is invalid' }
  const optional = (value: unknown, max: number) => typeof value === 'string' && value.length <= max ? value : undefined
  return {
    ok: true,
    request: {
      action: body.action,
      repository: body.repository,
      branch: body.branch,
      token: body.token,
      message: optional(body.message, 2000),
      authorName: optional(body.authorName, 200),
      authorEmail: optional(body.authorEmail, 320),
    },
  }
}

/** Environment of the git process only: the token never appears in the script or on disk. */
export function gitSyncEnv(request: GitSyncRequest): Record<string, string> {
  const basic = btoa(`x-access-token:${request.token}`)
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    GIT_CONFIG_KEY_1: 'safe.directory',
    GIT_CONFIG_VALUE_1: '*',
    CAPGO_GIT_REPOSITORY_URL: `https://github.com/${request.repository}.git`,
    CAPGO_GIT_BRANCH: request.branch,
    CAPGO_GIT_MESSAGE: request.message?.trim() || 'Update from Capgo cloud terminal',
    CAPGO_GIT_AUTHOR_NAME: request.authorName?.trim() || 'Capgo cloud terminal',
    CAPGO_GIT_AUTHOR_EMAIL: request.authorEmail?.trim() || 'terminal@capgo.app',
  }
}

/**
 * Shell script for one sync. Values come from the environment (gitSyncEnv), never from string
 * interpolation, so a branch or message cannot inject shell code. It always gives the workspace
 * back to the sandbox user, even when git fails.
 */
export function buildGitSyncScript(action: GitSyncAction): string {
  const common = [
    `cd ${TERMINAL_WORKSPACE_ROOT} || exit 1`,
    'finish() { rc=$?; chown -R 1000:1000 . 2>/dev/null; exit $rc; }',
    'trap finish EXIT',
    // Hooks and repository config are written by the sandbox user, and git runs as root here:
    // hooks are disabled and .git/config is recreated by git init, so no config key
    // (core.fsmonitor, filter drivers, credential helpers, ...) can run a command as root.
    'g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c user.name="$CAPGO_GIT_AUTHOR_NAME" -c user.email="$CAPGO_GIT_AUTHOR_EMAIL" "$@"; }',
    'ensure_repo() {',
    '  if [ -L .git ] || [ -f .git ]; then echo "The workspace .git must be a folder."; return 1; fi',
    '  rm -f .git/config',
    '  g init -q -b "$CAPGO_GIT_BRANCH" || return 1',
    '  if g remote get-url origin >/dev/null 2>&1; then g remote set-url origin "$CAPGO_GIT_REPOSITORY_URL"; else g remote add origin "$CAPGO_GIT_REPOSITORY_URL"; fi',
    '}',
  ]
  if (action === 'push') {
    return [
      ...common,
      'ensure_repo || exit 1',
      // A new project would otherwise push node_modules: ignore dependencies when the project has no .gitignore.
      '[ -e .gitignore ] || printf \'node_modules/\\n.DS_Store\\n\' > .gitignore',
      'g add -A || exit 1',
      'if g diff --cached --quiet 2>/dev/null && g rev-parse -q --verify HEAD >/dev/null; then echo "No changes to commit."; else g commit -q -m "$CAPGO_GIT_MESSAGE" || exit 1; fi',
      'g push -u origin "HEAD:refs/heads/$CAPGO_GIT_BRANCH" 2>&1 || { echo "CAPGO_GIT_PUSH_REJECTED"; exit 1; }',
      'echo "CAPGO_GIT_COMMIT=$(g rev-parse HEAD)"',
    ].join('\n')
  }
  return [
    ...common,
    'had_repo=0; [ -d .git ] && had_repo=1',
    'ensure_repo || exit 1',
    'if ! g fetch -q origin "$CAPGO_GIT_BRANCH" 2>&1; then echo "CAPGO_GIT_REMOTE_EMPTY"; exit 0; fi',
    'if [ "$had_repo" = 1 ] && g rev-parse -q --verify HEAD >/dev/null; then',
    '  g merge --no-edit FETCH_HEAD 2>&1 || { echo "CAPGO_GIT_MERGE_CONFLICT"; exit 1; }',
    'else',
    // A fresh sandbox: take the branch as it is in the repository (local untracked files are kept).
    '  g checkout -q -f -B "$CAPGO_GIT_BRANCH" FETCH_HEAD || exit 1',
    'fi',
    'g branch -q --set-upstream-to="origin/$CAPGO_GIT_BRANCH" 2>/dev/null',
    'echo "CAPGO_GIT_COMMIT=$(g rev-parse HEAD)"',
  ].join('\n')
}

/** Removes the token (raw and in the Authorization header form) from git output. */
export function scrubGitOutput(output: string, token: string): string {
  let text = output
  for (const secret of [token, btoa(`x-access-token:${token}`)]) {
    if (secret)
      text = text.split(secret).join('***')
  }
  return text
}

export interface GitSyncResult {
  ok: boolean
  action: GitSyncAction
  commit?: string
  status: 'pushed' | 'pulled' | 'remote_empty' | 'push_rejected' | 'merge_conflict' | 'failed'
  output: string
}

export function summarizeGitSync(action: GitSyncAction, exitCode: number, rawOutput: string, token: string): GitSyncResult {
  const output = scrubGitOutput(rawOutput, token)
  const commit = /CAPGO_GIT_COMMIT=([0-9a-f]{7,64})/.exec(output)?.[1]
  const clean = output.split('\n').filter(line => !line.startsWith('CAPGO_GIT_')).join('\n').trim()
  if (output.includes('CAPGO_GIT_REMOTE_EMPTY'))
    return { ok: true, action, status: 'remote_empty', output: clean }
  if (output.includes('CAPGO_GIT_PUSH_REJECTED'))
    return { ok: false, action, status: 'push_rejected', output: clean }
  if (output.includes('CAPGO_GIT_MERGE_CONFLICT'))
    return { ok: false, action, status: 'merge_conflict', output: clean }
  if (exitCode !== 0)
    return { ok: false, action, status: 'failed', output: clean }
  return { ok: true, action, commit, status: action === 'push' ? 'pushed' : 'pulled', output: clean }
}
