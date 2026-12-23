import { TERMINAL_SANDBOX_HOME, TERMINAL_SANDBOX_USER, TERMINAL_WORKSPACE_ROOT } from './constants.ts'

/**
 * Code sync between the cloud terminal workspace and the app's GitHub repository.
 *
 * The API worker loads the repository token (stored encrypted, never sent by the agent) and
 * passes it here. Network git (fetch, push, ls-remote) runs as root with the token only in its
 * environment (GIT_CONFIG_* sets an Authorization header for github.com). Steps that read or
 * write the workspace work tree run as the sandbox user (`capgo`) with auth config stripped, so
 * filters or nested git metadata in the workspace cannot run with the token. The token is
 * scrubbed from the output.
 *
 * The repository metadata (GIT_DIR) lives outside the workspace, in a folder only root can
 * write (TERMINAL_GIT_DIR), with the workspace as its work tree. Root reclaims GIT_DIR after
 * each workspace git phase so hooks stay root-owned.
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

// Byte-preserving, workspace-confined removal of relative NUL-delimited paths.
// Uses raw Buffers (no UTF-8 loss) and opens every intermediate directory with
// O_RDONLY | O_DIRECTORY | O_NOFOLLOW (via /proc/self/fd on Linux) so a concurrent
// symlink swap in the sandbox cannot escape the workspace when git runs as root.
const PRUNE_NODE_CORE = [
  'const fs=require("fs");',
  'const F=fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW;',
  'const linuxFd=process.platform==="linux"&&fs.existsSync("/proc/self/fd");',
  'const rootPath=process.cwd();',
  'const rootFd=fs.openSync(".",F);',
  'const split=(b,sep)=>{const o=[];let s=0;for(let i=0;i<=b.length;i++){if(i===b.length||b[i]===sep){if(i>s)o.push(b.subarray(s,i));s=i+1}}return o};',
  'const dot=Buffer.from("."),dotdot=Buffer.from("..");',
  'const pruneOne=(raw)=>{',
  'const parts=split(raw,0x2f);',
  'if(!parts.length||parts.some(p=>p.equals(dot)||p.equals(dotdot)))return;',
  'const fds=[rootFd];',
  'try{',
  'if(linuxFd){',
  'for(let i=0;i<parts.length-1;i++){process.chdir("/proc/self/fd/"+fds[fds.length-1]);fds.push(fs.openSync(parts[i],F))}',
  'process.chdir("/proc/self/fd/"+fds[fds.length-1]);',
  'const base=parts[parts.length-1];',
  'if(!fs.lstatSync(base).isDirectory())fs.unlinkSync(base);',
  'for(let i=parts.length-2;i>=0;i--){process.chdir("/proc/self/fd/"+fds[i]);try{fs.rmdirSync(parts[i])}catch{break}}',
  '}else{',
  'process.chdir(rootPath);',
  'for(let i=0;i<parts.length-1;i++){const fd=fs.openSync(parts[i],F);fs.closeSync(fd);process.chdir(parts[i].toString())}',
  'const base=parts[parts.length-1];',
  'if(!fs.lstatSync(base).isDirectory())fs.unlinkSync(base);',
  'for(let i=parts.length-2;i>=0;i--){process.chdir("..");try{fs.rmdirSync(parts[i])}catch{break}}',
  '}',
  '}catch{}finally{',
  'for(let i=fds.length-1;i>=1;i--){try{fs.closeSync(fds[i])}catch{}}',
  'try{if(linuxFd)process.chdir("/proc/self/fd/"+rootFd);else process.chdir(rootPath)}catch{}',
  '}};',
].join('')

const PRUNE_NUL_HELPER = [
  'prune_nul() {',
  `  node -e '${PRUNE_NODE_CORE}for(const p of split(fs.readFileSync(0),0)){pruneOne(p)}fs.closeSync(rootFd)'`,
  '}',
  'prune_scope_checked_out() {',
  '  scope_dir="$1"',
  '  (GIT_DIR="$scope_dir" g_ws update-index -q --refresh 2>/dev/null || true)',
  '  (GIT_DIR="$scope_dir" g_ws ls-files -z 2>/dev/null || true) > "$GIT_BASE/.capgo-prune-all"',
  '  (GIT_DIR="$scope_dir" g_ws diff-files -z --name-only 2>/dev/null || true) > "$GIT_BASE/.capgo-prune-skip"',
  `  node -e '${PRUNE_NODE_CORE}const skip=new Set(split(fs.readFileSync(process.argv[2]),0).map(b=>b.toString("hex")));for(const p of split(fs.readFileSync(process.argv[1]),0)){if(!skip.has(p.toString("hex")))pruneOne(p)}fs.closeSync(rootFd)' "$GIT_BASE/.capgo-prune-all" "$GIT_BASE/.capgo-prune-skip"`,
  '  rm -f "$GIT_BASE/.capgo-prune-all" "$GIT_BASE/.capgo-prune-skip"',
  '}',
  'restore_scope_files() {',
  '  scope_dir="$1"',
  // Restore any missing files without overwriting existing ones, refresh the stat cache, then
  // verify every tracked file matches the scope index (makes retries idempotent after partial restore).
  '  (GIT_DIR="$scope_dir" g_ws checkout-index -a 2>/dev/null || true)',
  '  (GIT_DIR="$scope_dir" g_ws update-index -q --refresh 2>/dev/null || true)',
  '  (GIT_DIR="$scope_dir" g_ws diff-files --quiet 2>/dev/null)',
  '}',
].join('\n')

const GIT_CLI_HARDEN = '-c core.hooksPath=/dev/null -c core.fsmonitor=false -c submodule.recurse=false -c protocol.ext.allow=never -c credential.helper='
const GIT_USER_CFG = '-c user.name="$CAPGO_GIT_AUTHOR_NAME" -c user.email="$CAPGO_GIT_AUTHOR_EMAIL"'

/** Root git for network and root-owned metadata only. Inherits the saved token through GIT_CONFIG_*. */
const GIT_NET_HELPER = `g_net() { git ${GIT_CLI_HARDEN} ${GIT_USER_CFG} "$@"; }`

/**
 * Git that reads or writes the workspace work tree runs as the sandbox user with auth config stripped
 * from the environment so workspace-planted filters cannot run with the token.
 */
const GIT_WS_HELPER = [
  'strip_git_auth() {',
  '  unset GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0 GIT_CONFIG_KEY_1 GIT_CONFIG_VALUE_1 GIT_CONFIG_NOSYSTEM GIT_CONFIG_GLOBAL || true',
  '}',
  'prep_ws_git() {',
  '  [ "$(id -u)" -eq 0 ] || return 0',
  '  chmod 711 "$GIT_BASE" "$GIT_BASE/scopes"',
  `  chown -R ${TERMINAL_SANDBOX_USER}:${TERMINAL_SANDBOX_USER} "$GIT_DIR"`,
  '  install -d -o root -g root -m 755 "$GIT_DIR/hooks"',
  '}',
  'done_ws_git() {',
  '  [ "$(id -u)" -eq 0 ] || return 0',
  '  chown -R root:root "$GIT_DIR"',
  '  chmod 700 "$GIT_DIR" "$GIT_BASE/scopes" "$GIT_BASE"',
  '}',
  GIT_NET_HELPER,
  'g_ws() {',
  '  prep_ws_git',
  '  rc=1',
  `  if [ "$(id -u)" -eq 0 ] && command -v runuser >/dev/null 2>&1 && id -u ${TERMINAL_SANDBOX_USER} >/dev/null 2>&1; then`,
  `    runuser -u ${TERMINAL_SANDBOX_USER} -g ${TERMINAL_SANDBOX_USER} -- env -i \\`,
  `      HOME=${TERMINAL_SANDBOX_HOME} PATH="$PATH" USER=${TERMINAL_SANDBOX_USER} LOGNAME=${TERMINAL_SANDBOX_USER} \\`,
  '      GIT_DIR="$GIT_DIR" GIT_WORK_TREE="$GIT_WORK_TREE" \\',
  '      CAPGO_GIT_AUTHOR_NAME="$CAPGO_GIT_AUTHOR_NAME" CAPGO_GIT_AUTHOR_EMAIL="$CAPGO_GIT_AUTHOR_EMAIL" \\',
  `      git ${GIT_CLI_HARDEN} ${GIT_USER_CFG} "$@"`,
  '    rc=$?',
  '  elif [ "$(id -u)" -eq 0 ]; then',
  '    echo "Workspace git requires the capgo sandbox user." >&2',
  '  else',
  '    ( strip_git_auth',
  `    git ${GIT_CLI_HARDEN} ${GIT_USER_CFG} "$@"`,
  '    )',
  '    rc=$?',
  '  fi',
  '  done_ws_git',
  '  return $rc',
  '}',
].join('\n')

// Byte-preserving NUL-delimited collision check (exact, ancestor, descendant) without UTF-8 loss.
const IGNORED_COLLISION_NODE = [
  'const fs=require("fs");',
  'const split=(b,sep)=>{const o=[];let s=0;for(let i=0;i<=b.length;i++){if(i===b.length||b[i]===sep){if(i>s)o.push(b.subarray(s,i));s=i+1}}return o};',
  'const trimSlash=b=>{let e=b.length;while(e>0&&b[e-1]===0x2f)e--;return b.subarray(0,e)};',
  'const ignored=new Set(),parents=new Set();',
  'for(const raw of split(fs.readFileSync(process.argv[1]),0)){const b=trimSlash(raw);if(!b.length)continue;ignored.add(b.toString("hex"));for(let i=b.lastIndexOf(0x2f);i>0;i=b.lastIndexOf(0x2f,i-1))parents.add(b.subarray(0,i).toString("hex"))}',
  'const seen=new Set();',
  'for(const raw of split(fs.readFileSync(process.argv[2]),0)){const b=trimSlash(raw);if(!b.length)continue;const h=b.toString("hex");if(seen.has(h))continue;let hit=ignored.has(h)||parents.has(h);if(!hit){for(let i=b.lastIndexOf(0x2f);i>0;i=b.lastIndexOf(0x2f,i-1)){if(ignored.has(b.subarray(0,i).toString("hex"))){hit=true;break}}}if(hit){seen.add(h);process.stdout.write(b);process.stdout.write("\\n")}}',
].join('')

// Two-phase switch journal recovery:
// - If `.switch-committed` exists, the switch to target succeeded before interruption: roll forward
//   its active metadata and keep target's worktree files intact.
// - Otherwise, if `.switch-in-progress` exists, the switch died mid-flight: prune target's checked-out
//   files, restore the previous scope's files AND active metadata, and clear the marker only on success.
const RECOVER_INTERRUPTED_SWITCH_LINES = [
  'if [ -f "$GIT_BASE/.switch-committed" ]; then',
  '  commit_key=$(sed -n "1p" "$GIT_BASE/.switch-committed" 2>/dev/null || true)',
  '  commit_url=$(sed -n "2p" "$GIT_BASE/.switch-committed" 2>/dev/null || true)',
  '  commit_branch=$(sed -n "3p" "$GIT_BASE/.switch-committed" 2>/dev/null || true)',
  '  if [ -n "$commit_key" ]; then',
  '    printf "%s" "$commit_key" > "$GIT_BASE/.active-key"',
  '    printf "%s" "$commit_url" > "$GIT_BASE/.active-url"',
  '    printf "%s" "$commit_branch" > "$GIT_BASE/.active-branch"',
  '  fi',
  '  rm -f "$GIT_BASE/.switch-in-progress" "$GIT_BASE/.switch-committed"',
  'elif [ -f "$GIT_BASE/.switch-in-progress" ]; then',
  '  switch_prev=$(sed -n "1p" "$GIT_BASE/.switch-in-progress" 2>/dev/null || true)',
  '  switch_target=$(sed -n "2p" "$GIT_BASE/.switch-in-progress" 2>/dev/null || true)',
  '  switch_prev_url=$(sed -n "3p" "$GIT_BASE/.switch-in-progress" 2>/dev/null || true)',
  '  switch_prev_branch=$(sed -n "4p" "$GIT_BASE/.switch-in-progress" 2>/dev/null || true)',
  '  if [ -n "$switch_target" ] && [ -d "$GIT_BASE/scopes/$switch_target" ]; then',
  '    prune_scope_checked_out "$GIT_BASE/scopes/$switch_target"',
  '  fi',
  '  if [ -n "$switch_prev" ] && [ -d "$GIT_BASE/scopes/$switch_prev" ] && [ -f "$GIT_BASE/scopes/$switch_prev/HEAD" ]; then',
  '    restore_scope_files "$GIT_BASE/scopes/$switch_prev" || { echo "A previous branch switch was interrupted and could not be restored automatically."; exit 1; }',
  '    printf "%s" "$switch_prev" > "$GIT_BASE/.active-key"',
  '    [ -n "$switch_prev_url" ] && printf "%s" "$switch_prev_url" > "$GIT_BASE/.active-url"',
  '    [ -n "$switch_prev_branch" ] && printf "%s" "$switch_prev_branch" > "$GIT_BASE/.active-branch"',
  '  fi',
  '  rm -f "$GIT_BASE/.switch-in-progress"',
  'fi',
]

/**
 * Shell script for one sync. Values come from the environment (gitSyncEnv), never from string
 * interpolation, so a branch or message cannot inject shell code. It always gives the workspace
 * back to the sandbox user, even when git fails.
 */
export function buildGitSyncScript(action: GitSyncAction): string {
  const common = [
    `[ ! -L ${TERMINAL_WORKSPACE_ROOT} ] && [ -d ${TERMINAL_WORKSPACE_ROOT} ] && cd ${TERMINAL_WORKSPACE_ROOT} || exit 1`,
    `finish() { rc=$?; chown -R -h -P ${TERMINAL_SANDBOX_USER}:${TERMINAL_SANDBOX_USER} . 2>/dev/null; exit $rc; }`,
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
    GIT_WS_HELPER,
    PRUNE_NUL_HELPER,
    ...RECOVER_INTERRUPTED_SWITCH_LINES,
    'PREV_KEY=$(cat "$GIT_BASE/.active-key" 2>/dev/null || true)',
    'PREV_URL=$(cat "$GIT_BASE/.active-url" 2>/dev/null || true)',
    'PREV_BRANCH=$(cat "$GIT_BASE/.active-branch" 2>/dev/null || true)',
    'PREV_DIR=""',
    'PREV_DIRTY=""',
    'if [ -n "$PREV_KEY" ] && [ "$PREV_KEY" != "$SCOPE_KEY" ] && [ -d "$GIT_BASE/scopes/$PREV_KEY" ]; then',
    '  PREV_DIR="$GIT_BASE/scopes/$PREV_KEY"',
    '  if [ -f "$PREV_DIR/MERGE_HEAD" ]; then echo "A merge is already in progress on $PREV_BRANCH. Finish resolving the conflicted files and push before switching."; echo "CAPGO_GIT_PENDING_MERGE"; exit 1; fi',
    '  if [ -f "$PREV_DIR/HEAD" ]; then',
    '    PREV_DIRTY=$(GIT_DIR="$PREV_DIR" g_ws status --porcelain 2>/dev/null || true)',
    ...(action === 'pull'
      ? ['    if [ -n "$PREV_DIRTY" ]; then echo "The workspace has uncommitted changes from branch $PREV_BRANCH. Push or clean them before switching to $CAPGO_GIT_BRANCH."; exit 1; fi']
      : []),
    '  fi',
    'fi',
    'ensure_repo() {',
    '  mkdir -p "$GIT_DIR" && chmod 700 "$GIT_DIR" || return 1',
    '  [ -f "$GIT_DIR/HEAD" ] || g_net init -q -b "$CAPGO_GIT_BRANCH" || return 1',
    '  if g_net remote get-url origin >/dev/null 2>&1; then g_net remote set-url origin "$CAPGO_GIT_REPOSITORY_URL"; else g_net remote add origin "$CAPGO_GIT_REPOSITORY_URL"; fi',
    '}',
    'mark_active() {',
    // Atomically commit the switch journal first so a crash before cleanup rolls forward instead of rolling back.
    '  printf "%s\\n%s\\n%s\\n" "$SCOPE_KEY" "$CAPGO_GIT_REPOSITORY_URL" "$CAPGO_GIT_BRANCH" > "$GIT_BASE/.switch-committed.tmp" && mv -f "$GIT_BASE/.switch-committed.tmp" "$GIT_BASE/.switch-committed"',
    '  printf "%s" "$SCOPE_KEY" > "$GIT_BASE/.active-key"',
    '  printf "%s" "$CAPGO_GIT_REPOSITORY_URL" > "$GIT_BASE/.active-url"',
    '  printf "%s" "$CAPGO_GIT_BRANCH" > "$GIT_BASE/.active-branch"',
    '  rm -f "$GIT_BASE/.switch-in-progress" "$GIT_BASE/.switch-committed"',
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
      'CREATED_FROM_PREV=0',
      'if [ -n "$PREV_DIR" ] && [ "$PREV_URL" = "$CAPGO_GIT_REPOSITORY_URL" ]; then',
      // Only allow creating a brand-new branch on the remote from the active workspace.
      // Run ls-remote from root-owned GIT_BASE (never from the sandbox-writable workspace) so a
      // workspace-planted .git is never discovered when GIT_DIR is unset.
      '  heads=$(cd "$GIT_BASE" && unset GIT_DIR GIT_WORK_TREE && g_net ls-remote --heads "$CAPGO_GIT_REPOSITORY_URL" 2>&1) || { echo "$heads"; echo "Could not read the repository: check that the saved token can still read it."; exit 1; }',
      '  if printf "%s\\n" "$heads" | cut -f2 | grep -qxF "refs/heads/$CAPGO_GIT_BRANCH"; then',
      '    if [ -n "$PREV_DIRTY" ]; then echo "The workspace has uncommitted changes from branch $PREV_BRANCH. Push or clean them before switching to $CAPGO_GIT_BRANCH."; exit 1; fi',
      '    echo "The workspace is currently on branch $PREV_BRANCH. Pull $CAPGO_GIT_BRANCH first before pushing to it."; exit 1',
      '  fi',
      '  if [ -f "$GIT_DIR/HEAD" ] && g_net rev-parse -q --verify HEAD >/dev/null 2>&1; then',
      '    echo "The workspace is currently on branch $PREV_BRANCH and this session already has local history for $CAPGO_GIT_BRANCH. Choose a new branch name or restore $CAPGO_GIT_BRANCH on the remote first."; exit 1',
      '  fi',
      '  CREATED_FROM_PREV=1',
      'elif [ -n "$PREV_DIR" ] && [ -f "$GIT_DIR/HEAD" ] && g_net rev-parse -q --verify HEAD >/dev/null 2>&1; then',
      // Returning to a previously synced repository requires pulling it first so files from another
      // repository are never committed onto this repository's cached HEAD.
      '  echo "The workspace currently holds files from another repository. Pull $CAPGO_GIT_BRANCH first before pushing to this cached repository."; exit 1',
      'fi',
      'cleanup_created() { if [ "$CREATED_FROM_PREV" = "1" ]; then rm -rf "$GIT_DIR"; fi; }',
      'ensure_repo || { cleanup_created; exit 1; }',
      'if [ "$CREATED_FROM_PREV" = "1" ] && [ -f "$PREV_DIR/HEAD" ] && (GIT_DIR="$PREV_DIR" g_net rev-parse -q --verify HEAD >/dev/null 2>&1); then',
      // Seed the new branch from the active branch's HEAD so it shares history instead of creating an orphan commit.
      '  g_net fetch -q --no-tags "$PREV_DIR" HEAD && g_net update-ref "refs/heads/$CAPGO_GIT_BRANCH" FETCH_HEAD && g_ws read-tree HEAD || { cleanup_created; exit 1; }',
      'fi',
      'sync_local_exclude || { cleanup_created; exit 1; }',
      'g_ws add -A || { cleanup_created; exit 1; }',
      'if [ ! -f "$GIT_DIR/MERGE_HEAD" ] && g_ws diff --cached --quiet 2>/dev/null && g_net rev-parse -q --verify HEAD >/dev/null; then echo "No changes to commit."; else g_ws commit -q -m "$CAPGO_GIT_MESSAGE" || { cleanup_created; exit 1; }; fi',
      // When creating a new branch from an active workspace, require the remote ref to still be absent
      // (empty expected lease value) so a concurrent branch creation is rejected instead of overwritten.
      'if [ "$CREATED_FROM_PREV" = "1" ]; then',
      '  push_out=$(g_net push "--force-with-lease=refs/heads/$CAPGO_GIT_BRANCH:" -u origin "HEAD:refs/heads/$CAPGO_GIT_BRANCH" 2>&1) || { printf "%s\\n" "$push_out"; if printf "%s\\n" "$push_out" | grep -qE "\\[rejected\\]|non-fast-forward|fetch first|stale info"; then echo "CAPGO_GIT_PUSH_REJECTED"; fi; cleanup_created; exit 1; }',
      'else',
      '  push_out=$(g_net push -u origin "HEAD:refs/heads/$CAPGO_GIT_BRANCH" 2>&1) || { printf "%s\\n" "$push_out"; if printf "%s\\n" "$push_out" | grep -qE "\\[rejected\\]|non-fast-forward|fetch first"; then echo "CAPGO_GIT_PUSH_REJECTED"; fi; cleanup_created; exit 1; }',
      'fi',
      'mark_active',
      'printf "%s\\n" "$push_out"',
      'echo "CAPGO_GIT_COMMIT=$(g_net rev-parse HEAD)"',
    ].join('\n')
  }
  return [
    ...common,
    'ensure_repo || exit 1',
    'sync_local_exclude || exit 1',
    'if [ -f "$GIT_DIR/MERGE_HEAD" ]; then echo "A merge is already in progress. Finish resolving the conflicted files and push to commit the merge."; echo "CAPGO_GIT_PENDING_MERGE"; exit 1; fi',
    // ls-remote tells an unreachable or unauthorized repository (failure) from a repository with
    // nothing pushed yet (no branches at all) and from a repository without this branch.
    'heads=$(g_net ls-remote --heads origin 2>&1) || { echo "$heads"; echo "Could not read the repository: check that the saved token can still read it."; exit 1; }',
    'if [ -z "$heads" ]; then echo "CAPGO_GIT_REMOTE_EMPTY"; exit 0; fi',
    'printf "%s\\n" "$heads" | cut -f2 | grep -qxF "refs/heads/$CAPGO_GIT_BRANCH" || { echo "CAPGO_GIT_BRANCH_MISSING"; exit 1; }',
    // Fetch the exact branch ref verified above (never a same-named tag).
    'g_net fetch -q --no-tags origin "+refs/heads/$CAPGO_GIT_BRANCH:refs/remotes/origin/$CAPGO_GIT_BRANCH" 2>&1 || exit 1',
    // Never overwrite untracked ignored local files (including file/directory ancestor/descendant collisions
    // and filenames with quotes or non-UTF-8 bytes) by comparing raw NUL-delimited Git path lists.
    '{ g_ws ls-files -z --others --ignored --exclude-standard 2>/dev/null || true; if [ -n "$PREV_DIR" ] && [ -f "$PREV_DIR/HEAD" ]; then (GIT_DIR="$PREV_DIR" g_ws ls-files -z --others --ignored --exclude-standard 2>/dev/null || true); fi; } > "$GIT_DIR/.capgo-ignored"',
    'if [ -s "$GIT_DIR/.capgo-ignored" ]; then',
    '  { g_net ls-tree -z -r --name-only FETCH_HEAD 2>/dev/null || true; if g_net rev-parse -q --verify HEAD >/dev/null 2>&1; then g_net ls-tree -z -r --name-only HEAD 2>/dev/null || true; fi; } > "$GIT_DIR/.capgo-target-files"',
    `  collisions=$(node -e '${IGNORED_COLLISION_NODE}' "$GIT_DIR/.capgo-ignored" "$GIT_DIR/.capgo-target-files" || true)`,
    '  rm -f "$GIT_DIR/.capgo-ignored" "$GIT_DIR/.capgo-target-files"',
    '  if [ -n "$collisions" ]; then echo "Pull aborted to avoid overwriting ignored local files:"; printf "%s\\n" "$collisions"; exit 1; fi',
    'else',
    '  rm -f "$GIT_DIR/.capgo-ignored"',
    'fi',
    // Transitioning cleanly from a previously active scope: persist a switch journal first so even
    // a SIGKILL mid-switch can restore both the previous scope's files and active metadata.
    'if [ -n "$PREV_DIR" ] && [ -f "$PREV_DIR/HEAD" ]; then',
    '  printf "%s\\n%s\\n%s\\n%s\\n" "$PREV_KEY" "$SCOPE_KEY" "$PREV_URL" "$PREV_BRANCH" > "$GIT_BASE/.switch-in-progress"',
    '  (GIT_DIR="$PREV_DIR" g_ws ls-files -z 2>/dev/null || true) | prune_nul',
    'fi',
    'restore_prev() {',
    '  if [ -n "$PREV_DIR" ] && [ -f "$PREV_DIR/HEAD" ]; then',
    '    prune_scope_checked_out "$GIT_DIR"',
    '    if restore_scope_files "$PREV_DIR"; then',
    '      printf "%s" "$PREV_KEY" > "$GIT_BASE/.active-key"',
    '      printf "%s" "$PREV_URL" > "$GIT_BASE/.active-url"',
    '      printf "%s" "$PREV_BRANCH" > "$GIT_BASE/.active-branch"',
    '      rm -f "$GIT_BASE/.switch-in-progress"',
    '    else',
    '      echo "Could not restore previous branch $PREV_BRANCH automatically because local files are blocking checkout; move or remove the conflicting files and retry."',
    '    fi',
    '  else',
    '    rm -f "$GIT_BASE/.switch-in-progress"',
    '  fi',
    '}',
    'if g_net rev-parse -q --verify HEAD >/dev/null; then',
    '  if [ -n "$PREV_DIR" ] && [ -f "$PREV_DIR/HEAD" ]; then g_ws read-tree HEAD && g_ws checkout-index -a || { restore_prev; exit 1; }; fi',
    // --allow-unrelated-histories lets a fresh workspace that committed before pulling merge with a repo initialized with a README.
    '  g_ws merge --no-edit --allow-unrelated-histories FETCH_HEAD 2>&1 || { if [ -f "$GIT_DIR/MERGE_HEAD" ]; then mark_active; echo "Conflicted files:"; g_ws diff --name-only --diff-filter=U; echo "CAPGO_GIT_MERGE_CONFLICT"; else restore_prev; fi; exit 1; }',
    'else',
    // A fresh sandbox: check out the branch without -f and with --no-overwrite-ignore so local files are never overwritten.
    '  g_ws checkout -q --no-overwrite-ignore -B "$CAPGO_GIT_BRANCH" FETCH_HEAD 2>&1 || { restore_prev; exit 1; }',
    'fi',
    'mark_active',
    'g_ws branch -q --set-upstream-to="origin/$CAPGO_GIT_BRANCH" 2>/dev/null',
    'echo "CAPGO_GIT_COMMIT=$(g_net rev-parse HEAD)"',
  ].join('\n')
}

/**
 * Restores any scope switch interrupted by SIGKILL/timeout and always restores sandbox user
 * ownership (even if recovery fails due to an obstruction) when the sync script's EXIT trap could not run.
 */
export function buildRepairWorkspaceOwnershipScript(): string {
  return [
    `[ ! -L ${TERMINAL_WORKSPACE_ROOT} ] && [ -d ${TERMINAL_WORKSPACE_ROOT} ] && cd ${TERMINAL_WORKSPACE_ROOT} || exit 0`,
    `finish() { rc=$?; chown -R -h -P ${TERMINAL_SANDBOX_USER}:${TERMINAL_SANDBOX_USER} ${TERMINAL_WORKSPACE_ROOT} 2>/dev/null || true; exit $rc; }`,
    'trap finish EXIT',
    `GIT_BASE="\${CAPGO_GIT_DIR:-${TERMINAL_GIT_DIR}}"; GIT_WORK_TREE="$PWD"; export GIT_WORK_TREE`,
    'if [ -f "$GIT_BASE/.switch-committed" ] || [ -f "$GIT_BASE/.switch-in-progress" ]; then',
    '  if command -v flock >/dev/null 2>&1; then exec 9>"${GIT_BASE}.lock" && flock 9 || exit 1; fi',
    GIT_WS_HELPER,
    PRUNE_NUL_HELPER,
    ...RECOVER_INTERRUPTED_SWITCH_LINES,
    'fi',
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
