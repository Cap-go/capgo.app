import { TERMINAL_WORKSPACE_ROOT } from './constants.ts'

/**
 * Code sync between the cloud terminal workspace and the app's GitHub repository.
 *
 * The API worker loads the repository token (stored encrypted, never sent by the agent) and
 * passes it here. The git process runs as root with the token only in its environment
 * (GIT_CONFIG_* sets an Authorization header for github.com), so commands of the sandbox user
 * (uid 1000) cannot read it from /proc, the command line or any file. The token is scrubbed from
 * the output.
 *
 * The repository metadata (GIT_DIR) lives outside the workspace, in a folder only root can
 * write (TERMINAL_GIT_DIR), with the workspace as its work tree. Git never reads a `.git` the
 * sandbox user controls (no hooks, config, commondir or gitdir indirection), so nothing the
 * sandbox writes can make the root git process run a command or read the token.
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

/** Root-only folder holding the repository metadata (created in the image, mode 700). */
export const TERMINAL_GIT_DIR = '/var/lib/capgo-git/repo'

const REPOSITORY_RE = /^[\w.-]{1,100}\/[\w.-]{1,100}$/
const BRANCH_CHARS_RE = /^[\w./-]{1,200}$/

/** Enforces Git check-ref-format rules for branch names (no leading/trailing / or ., no //, .., or .lock components). */
export function isValidGitBranch(branch: string): boolean {
  if (!BRANCH_CHARS_RE.test(branch))
    return false
  if (branch === '@' || branch.startsWith('-') || branch.startsWith('/') || branch.endsWith('/') || branch.endsWith('.'))
    return false
  if (branch.includes('..') || branch.includes('//'))
    return false
  return branch.split('/').every(part => part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock'))
}

export function parseGitSyncRequest(raw: unknown): { ok: true, request: GitSyncRequest } | { ok: false, message: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { ok: false, message: 'body must be an object' }
  const body = raw as Record<string, unknown>
  if (body.action !== 'push' && body.action !== 'pull')
    return { ok: false, message: 'action must be push or pull' }
  if (typeof body.repository !== 'string' || !REPOSITORY_RE.test(body.repository) || body.repository.includes('..'))
    return { ok: false, message: 'repository must be owner/name' }
  if (typeof body.branch !== 'string' || !isValidGitBranch(body.branch))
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
    `[ ! -L ${TERMINAL_WORKSPACE_ROOT} ] && [ -d ${TERMINAL_WORKSPACE_ROOT} ] && cd ${TERMINAL_WORKSPACE_ROOT} || exit 1`,
    'finish() { rc=$?; chown -R -h -P 1000:1000 . 2>/dev/null; exit $rc; }',
    'trap finish EXIT',
    // Metadata outside the workspace: the sandbox user cannot write it, so no hook, config key,
    // commondir or gitdir file it plants is ever read by this root git process. A `.git` the
    // sandbox user creates in the workspace is ignored by git (paths named .git are never added).
    // Each (repository, branch) pair gets its own isolated root-owned gitdir under GIT_BASE/scopes
    // so switching repositories or branches never mixes history and never deletes unpublished commits
    // from a previous repository if the new target is unreachable.
    `GIT_BASE="\${CAPGO_GIT_DIR:-${TERMINAL_GIT_DIR}}"; GIT_WORK_TREE="$PWD"; export GIT_WORK_TREE`,
    'mkdir -p "$(dirname "$GIT_BASE")" "$GIT_BASE/scopes" && chmod 700 "$GIT_BASE" "$GIT_BASE/scopes" || exit 1',
    // Serialize git sync operations on this workspace (kernel releases fd 9 on exit or SIGKILL).
    'if command -v flock >/dev/null 2>&1; then exec 9>"${GIT_BASE}.lock" && flock 9 || exit 1; fi',
    'SCOPE_KEY=$(printf "%s\\n%s\\n" "$CAPGO_GIT_REPOSITORY_URL" "$CAPGO_GIT_BRANCH" | (sha256sum 2>/dev/null || shasum -a 256) | awk \'{print $1}\')',
    '[ -n "$SCOPE_KEY" ] || exit 1',
    'GIT_DIR="$GIT_BASE/scopes/$SCOPE_KEY"; export GIT_DIR',
    'g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c submodule.recurse=false -c protocol.ext.allow=never -c user.name="$CAPGO_GIT_AUTHOR_NAME" -c user.email="$CAPGO_GIT_AUTHOR_EMAIL" "$@"; }',
    'PREV_KEY=$(cat "$GIT_BASE/.active-key" 2>/dev/null || true)',
    'PREV_URL=$(cat "$GIT_BASE/.active-url" 2>/dev/null || true)',
    'PREV_BRANCH=$(cat "$GIT_BASE/.active-branch" 2>/dev/null || true)',
    'PREV_DIR=""',
    'if [ -n "$PREV_KEY" ] && [ "$PREV_KEY" != "$SCOPE_KEY" ] && [ -d "$GIT_BASE/scopes/$PREV_KEY" ]; then',
    '  PREV_DIR="$GIT_BASE/scopes/$PREV_KEY"',
    '  if [ -f "$PREV_DIR/MERGE_HEAD" ]; then echo "A merge is already in progress on $PREV_BRANCH. Finish resolving the conflicted files and push before switching."; echo "CAPGO_GIT_PENDING_MERGE"; exit 1; fi',
    '  if [ -f "$PREV_DIR/HEAD" ]; then',
    '    dirty=$(GIT_DIR="$PREV_DIR" g status --porcelain 2>/dev/null || true)',
    action === 'pull'
      ? '    if [ -n "$dirty" ]; then echo "The workspace has uncommitted changes from branch $PREV_BRANCH. Push or clean them before switching to $CAPGO_GIT_BRANCH."; exit 1; fi'
      : '    if [ -n "$dirty" ] && [ "$PREV_URL" = "$CAPGO_GIT_REPOSITORY_URL" ]; then echo "The workspace has uncommitted changes from branch $PREV_BRANCH. Push or clean them before switching to $CAPGO_GIT_BRANCH."; exit 1; fi',
    '  fi',
    'fi',
    'ensure_repo() {',
    '  mkdir -p "$GIT_DIR" && chmod 700 "$GIT_DIR" || return 1',
    '  [ -f "$GIT_DIR/HEAD" ] || g init -q -b "$CAPGO_GIT_BRANCH" || return 1',
    '  if g remote get-url origin >/dev/null 2>&1; then g remote set-url origin "$CAPGO_GIT_REPOSITORY_URL"; else g remote add origin "$CAPGO_GIT_REPOSITORY_URL"; fi',
    '}',
    'mark_active() {',
    '  printf "%s" "$SCOPE_KEY" > "$GIT_BASE/.active-key"',
    '  printf "%s" "$CAPGO_GIT_REPOSITORY_URL" > "$GIT_BASE/.active-url"',
    '  printf "%s" "$CAPGO_GIT_BRANCH" > "$GIT_BASE/.active-branch"',
    '}',
    'sync_local_exclude() {',
    // Seed default ignores in root-owned GIT_DIR/info/exclude (never writing .gitignore as root
    // inside the writable workspace) while respecting any existing project .gitignore.
    '  mkdir -p "$GIT_DIR/info" || return 1',
    String.raw`  if [ -e .gitignore ] || [ -L .gitignore ]; then : > "$GIT_DIR/info/exclude"; else printf 'node_modules/\n.DS_Store\n' > "$GIT_DIR/info/exclude"; fi`,
    '}',
  ]
  if (action === 'push') {
    return [
      ...common,
      'if [ -n "$PREV_DIR" ] && [ "$PREV_URL" = "$CAPGO_GIT_REPOSITORY_URL" ]; then echo "The workspace is currently on branch $PREV_BRANCH. Pull $CAPGO_GIT_BRANCH first before pushing to it."; exit 1; fi',
      'ensure_repo || exit 1',
      'sync_local_exclude || exit 1',
      'g add -A || exit 1',
      'if [ ! -f "$GIT_DIR/MERGE_HEAD" ] && g diff --cached --quiet 2>/dev/null && g rev-parse -q --verify HEAD >/dev/null; then echo "No changes to commit."; else g commit -q -m "$CAPGO_GIT_MESSAGE" || exit 1; fi',
      'push_out=$(g push -u origin "HEAD:refs/heads/$CAPGO_GIT_BRANCH" 2>&1) || { printf "%s\\n" "$push_out"; if printf "%s\\n" "$push_out" | grep -qE "\\[rejected\\]|non-fast-forward|fetch first"; then echo "CAPGO_GIT_PUSH_REJECTED"; fi; exit 1; }',
      'mark_active',
      'printf "%s\\n" "$push_out"',
      'echo "CAPGO_GIT_COMMIT=$(g rev-parse HEAD)"',
    ].join('\n')
  }
  return [
    ...common,
    'ensure_repo || exit 1',
    'sync_local_exclude || exit 1',
    'if [ -f "$GIT_DIR/MERGE_HEAD" ]; then echo "A merge is already in progress. Finish resolving the conflicted files and push to commit the merge."; echo "CAPGO_GIT_PENDING_MERGE"; exit 1; fi',
    // ls-remote tells an unreachable or unauthorized repository (failure) from a repository with
    // nothing pushed yet (no branches at all) and from a repository without this branch.
    'heads=$(g ls-remote --heads origin 2>&1) || { echo "$heads"; echo "Could not read the repository: check that the saved token can still read it."; exit 1; }',
    'if [ -z "$heads" ]; then echo "CAPGO_GIT_REMOTE_EMPTY"; exit 0; fi',
    'printf "%s\\n" "$heads" | cut -f2 | grep -qxF "refs/heads/$CAPGO_GIT_BRANCH" || { echo "CAPGO_GIT_BRANCH_MISSING"; exit 1; }',
    // Fetch the exact branch ref verified above (never a same-named tag).
    'g fetch -q --no-tags origin "+refs/heads/$CAPGO_GIT_BRANCH:refs/remotes/origin/$CAPGO_GIT_BRANCH" 2>&1 || exit 1',
    // Never overwrite untracked ignored local files (including file/directory ancestor/descendant collisions
    // such as a tracked file `z` vs an ignored `z/keep`) when HEAD or FETCH_HEAD tracks a colliding path.
    '{ g -c core.quotepath=false ls-files --others --ignored --exclude-standard 2>/dev/null || true; if [ -n "$PREV_DIR" ] && [ -f "$PREV_DIR/HEAD" ]; then GIT_DIR="$PREV_DIR" g -c core.quotepath=false ls-files --others --ignored --exclude-standard 2>/dev/null || true; fi; } | sort -u > "$GIT_DIR/.capgo-ignored"',
    'if [ -s "$GIT_DIR/.capgo-ignored" ]; then',
    '  { g -c core.quotepath=false ls-tree -r --name-only FETCH_HEAD 2>/dev/null || true; if g rev-parse -q --verify HEAD >/dev/null 2>&1; then g -c core.quotepath=false ls-tree -r --name-only HEAD 2>/dev/null || true; fi; } | sort -u > "$GIT_DIR/.capgo-target-files"',
    String.raw`  collisions=$(awk 'NR==FNR{sub(/\/+$/,""); if($0=="") next; ignored[$0]=1; p=$0; while(sub(/\/[^\/]+$/,"",p)) ignored_parents[p]=1; next} {if($0 in ignored || $0 in ignored_parents){print $0; next} p=$0; while(sub(/\/[^\/]+$/,"",p)) if(p in ignored){print $0; next}}' "$GIT_DIR/.capgo-ignored" "$GIT_DIR/.capgo-target-files" || true)`,
    '  rm -f "$GIT_DIR/.capgo-ignored" "$GIT_DIR/.capgo-target-files"',
    '  if [ -n "$collisions" ]; then echo "Pull aborted to avoid overwriting ignored local files:"; printf "%s\\n" "$collisions"; exit 1; fi',
    'else',
    '  rm -f "$GIT_DIR/.capgo-ignored"',
    'fi',
    // Transitioning cleanly from a previously active scope: remove its clean tracked files and prune
    // any parent directories left empty (without touching untracked/ignored files) only after fetch
    // and ignored-collision checks passed. Roll back any partial target checkout and restore the
    // previous scope if target checkout fails.
    'prune_paths() {',
    '  while IFS= read -r p; do',
    '    [ -n "$p" ] || continue',
    '    [ -d "$p" ] || rm -f -- "$p" 2>/dev/null || true',
    '    d=$(dirname -- "$p")',
    '    while [ "$d" != "." ] && [ "$d" != "/" ]; do',
    '      rmdir -- "$d" 2>/dev/null || break',
    '      d=$(dirname -- "$d")',
    '    done',
    '  done',
    '}',
    'if [ -n "$PREV_DIR" ] && [ -f "$PREV_DIR/HEAD" ]; then',
    '  GIT_DIR="$PREV_DIR" g ls-files -z | xargs -0 rm -f -- 2>/dev/null || true',
    '  GIT_DIR="$PREV_DIR" g -c core.quotepath=false ls-files | prune_paths',
    'fi',
    'restore_prev() {',
    '  if [ -n "$PREV_DIR" ] && [ -f "$PREV_DIR/HEAD" ]; then',
    '    if g rev-parse -q --verify HEAD >/dev/null 2>&1; then g -c core.quotepath=false ls-tree -r --name-only HEAD 2>/dev/null | prune_paths; fi',
    '    GIT_DIR="$PREV_DIR" g checkout-index -a 2>/dev/null || true',
    '  fi',
    '}',
    'if g rev-parse -q --verify HEAD >/dev/null; then',
    '  if [ -n "$PREV_DIR" ] && [ -f "$PREV_DIR/HEAD" ]; then g read-tree HEAD && g checkout-index -a || { restore_prev; exit 1; }; fi',
    // --allow-unrelated-histories lets a fresh workspace that committed before pulling merge with a repo initialized with a README.
    '  g merge --no-edit --allow-unrelated-histories FETCH_HEAD 2>&1 || { if [ -f "$GIT_DIR/MERGE_HEAD" ]; then mark_active; echo "Conflicted files:"; g diff --name-only --diff-filter=U; echo "CAPGO_GIT_MERGE_CONFLICT"; fi; exit 1; }',
    'else',
    // A fresh sandbox: check out the branch without -f and with --no-overwrite-ignore so local files are never overwritten.
    '  g checkout -q --no-overwrite-ignore -B "$CAPGO_GIT_BRANCH" FETCH_HEAD 2>&1 || { restore_prev; exit 1; }',
    'fi',
    'mark_active',
    'g branch -q --set-upstream-to="origin/$CAPGO_GIT_BRANCH" 2>/dev/null',
    'echo "CAPGO_GIT_COMMIT=$(g rev-parse HEAD)"',
  ].join('\n')
}

/** Restores sandbox user ownership after a sync that was killed by timeout/truncation before its EXIT trap ran. */
export function buildRepairWorkspaceOwnershipScript(): string {
  return `[ ! -L ${TERMINAL_WORKSPACE_ROOT} ] && [ -d ${TERMINAL_WORKSPACE_ROOT} ] && chown -R -h -P 1000:1000 ${TERMINAL_WORKSPACE_ROOT} 2>/dev/null || true`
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
  status: 'pushed' | 'pulled' | 'remote_empty' | 'branch_missing' | 'push_rejected' | 'merge_conflict' | 'pending_merge' | 'failed'
  output: string
}

export function summarizeGitSync(action: GitSyncAction, exitCode: number, rawOutput: string, token: string): GitSyncResult {
  const output = scrubGitOutput(rawOutput, token)
  const lines = output.split('\n')
  const hasMarker = (marker: string) => lines.some(line => line.trim() === marker)
  const commit = lines.map(line => /^CAPGO_GIT_COMMIT=([0-9a-f]{7,64})$/.exec(line.trim())?.[1]).find(Boolean)
  const clean = lines.filter(line => !line.startsWith('CAPGO_GIT_')).join('\n').trim()
  if (exitCode === 0 && hasMarker('CAPGO_GIT_REMOTE_EMPTY'))
    return { ok: true, action, status: 'remote_empty', output: clean }
  if (hasMarker('CAPGO_GIT_BRANCH_MISSING'))
    return { ok: false, action, status: 'branch_missing', output: clean || 'The repository has no branch with this name. Push to create it, or save another branch in the Capgo console.' }
  if (hasMarker('CAPGO_GIT_PUSH_REJECTED'))
    return { ok: false, action, status: 'push_rejected', output: clean }
  if (hasMarker('CAPGO_GIT_PENDING_MERGE'))
    return { ok: false, action, status: 'pending_merge', output: clean }
  if (hasMarker('CAPGO_GIT_MERGE_CONFLICT'))
    return { ok: false, action, status: 'merge_conflict', output: clean }
  if (exitCode !== 0)
    return { ok: false, action, status: 'failed', output: clean }
  return { ok: true, action, commit, status: action === 'push' ? 'pushed' : 'pulled', output: clean }
}
