import { TERMINAL_SANDBOX_HOME, TERMINAL_SANDBOX_USER, TERMINAL_WORKSPACE_ROOT } from './constants.ts'

/**
 * Code sync between the cloud terminal workspace and the app's GitHub repository.
 *
 * The API worker passes a saved GitHub token through process environment variables that the
 * shell script copies once, then unsets before any sandbox command runs. Network git (fetch,
 * push, ls-remote) touches only a root-owned bare mirror under GIT_BASE/mirrors. Workspace
 * git (add, commit, checkout, merge) uses a separate capgo-owned gitdir under GIT_BASE/scopes
 * with GIT_WORK_TREE in the workspace. Objects move between mirror and workspace through
 * bundle streams under root-owned GIT_BASE (capgo writes bundle bytes to stdout; root
 * materializes the file with mode 644). Never a cross-repo git fetch with credentials.
 * Full-history bundles on every sync may be optimized later; each sync currently bundles
 * the scope or mirror branch ref (see scope_to_mirror / mirror_to_scope).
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

/** Per-workspace git metadata root; parent dir is 0711 from sandbox bootstrap (see run_command.ts). */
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

/** Unpredictable per-sync value; root prefixes `CAPGO_GIT_SYNC` markers in script output with it. */
export function createGitSyncNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export function gitSyncNonceEnv(nonce: string): Record<string, string> {
  return { CAPGO_SYNC_NONCE: nonce }
}

/** Environment of the git process only: the token never appears in the script or on disk. */
export function gitSyncEnv(request: GitSyncRequest): Record<string, string> {
  const basic = btoa(`x-access-token:${request.token}`)
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    CAPGO_GIT_REPOSITORY_URL: `https://github.com/${request.repository}.git`,
    CAPGO_GIT_BRANCH: request.branch,
    CAPGO_GIT_MESSAGE: request.message?.trim() || 'Update from Capgo cloud terminal',
    CAPGO_GIT_AUTHOR_NAME: request.authorName?.trim() || 'Capgo cloud terminal',
    CAPGO_GIT_AUTHOR_EMAIL: request.authorEmail?.trim() || 'terminal@capgo.app',
  }
}

// Run as capgo. Reproduce checkout from the recorded tree in an empty worktree, so attributes
// survive pruning and recovery does not depend on the live index. Only hashes go back to root:
// one line per file with the checkout hash, plus the hash of the current workspace bytes when they
// differ but Git still converts them to the recorded blob (the same rule git status uses).
const CHECKOUT_HASHES_NODE = String.raw`
const fs=require("fs"),{execFileSync}=require("child_process");
const entries=fs.readFileSync(0,"latin1").split("\0").filter(e=>e.startsWith("100"));
const tmp=fs.mkdtempSync(require("os").tmpdir()+"/capgo-checkout-");
const git=(args,input,tree=tmp,stderr="inherit")=>execFileSync("git",["--no-replace-objects","-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false",...args],{
  cwd:tree,env:{...process.env,GIT_INDEX_FILE:tmp+"/index",GIT_WORK_TREE:tree},input,encoding:"latin1",stdio:["pipe","pipe",stderr]
});
const lines=[],changed=[];
// Copies a workspace file, so that the hashed bytes are the bytes Git checks below.
function copy(path,name){
  try{
    const file=Buffer.from(path,"latin1");
    if(!fs.lstatSync(file).isFile())return false;
    fs.copyFileSync(file,tmp+"/"+name);
    return true;
  }catch{return false}
}
// Keeps the changed files that Git finds clean against the recorded index. A failing clean filter accepts none.
function accept(files){
  if(!files.length)return;
  const tree=tmp+"/tree",at=f=>Buffer.from(tree+"/"+f.path,"latin1");
  for(const f of files){
    fs.mkdirSync(Buffer.from((tree+"/"+f.path).replace(/\/[^/]*$/,""),"latin1"),{recursive:true});
    fs.renameSync(tmp+"/"+f.name,at(f));
  }
  let dirty;
  try{
    git(["update-index","-q","--ignore-missing","--refresh"],"",tree,"ignore");
    dirty=new Set(git(["diff-files","-z","--name-only","--diff-filter=M"],"",tree,"ignore").split("\0"));
  }catch{}
  for(const f of files){
    if(dirty&&!dirty.has(f.path))lines[f.line]+=" "+f.hash;
    else fs.unlinkSync(at(f));
  }
}
try{
  git(["read-tree",process.argv[1]]);
  const autocrlf=git(["config","--default","false","--get","core.autocrlf"]).trim();
  for(let i=0;i<entries.length;i+=128){
    const batch=entries.slice(i,i+128);
    const paths=batch.map(e=>e.slice(e.indexOf("\t")+1));
    const input=Buffer.from(paths.join("\0")+"\0","latin1");
    // Avoid a second checkout for ordinary files without transformations.
    if(autocrlf==="false"&&!git(["check-attr","--cached","-z","--all","--stdin"],input)){
      for(const entry of batch)lines.push(entry.slice(0,entry.indexOf("\t")).split(" ")[2]);
      continue;
    }
    const files=git(["checkout-index","--temp","-z","--stdin"],input).split("\0");
    const names=paths.map((path,j)=>{
      const tab=files[j].indexOf("\t");
      if(tab<0||files[j].slice(tab+1)!==path)throw Error("Unexpected checkout path");
      return files[j].slice(0,tab);
    });
    const copies=paths.map((path,j)=>({path,name:"copy-"+(i+j),line:i+j})).filter(f=>copy(f.path,f.name));
    const hashes=git(["hash-object","--no-filters","--",...names,...copies.map(f=>f.name)]).trim().split("\n");
    lines.push(...hashes.slice(0,names.length));
    copies.forEach((f,j)=>{
      f.hash=hashes[names.length+j];
      if(f.hash===lines[f.line])fs.unlinkSync(tmp+"/"+f.name);
      else changed.push(f);
    });
    for(const name of names)fs.unlinkSync(tmp+"/"+name);
  }
  // Git reads attributes from the worktree first. Check those files alone, so edited rules cannot affect other files.
  const isRules=f=>/(^|\/)\.gitattributes$/.test(f.path);
  accept(changed.filter(isRules));
  accept(changed.filter(f=>!isRules(f)));
  process.stdout.write(lines.map(line=>line+"\n").join(""));
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
`

// Byte-preserving, workspace-confined removal of relative NUL-delimited paths.
// Uses raw Buffers (no UTF-8 loss) and opens every intermediate directory with
// O_RDONLY | O_DIRECTORY | O_NOFOLLOW (via /proc/self/fd on Linux) so a concurrent
// symlink swap in the sandbox cannot escape the workspace when git runs as root.
// The workspace parent is root-owned. Claim the file by rename before hashing it, then only
// unlink the claimed inode. Keep its raw path for crash recovery and never replace a new arrival.
// Gitlinks (submodules) have no blob to compare: only an empty directory is ever removed. A switch keeps a
// populated one if every target tree (argv 2 and up) has the same gitlink, otherwise it stops with that path.
const PRUNE_NODE_CORE = String.raw`
const fs=require("fs");
const F=fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW;
const linuxFd=process.platform==="linux"&&fs.existsSync("/proc/self/fd");
const rootPath=process.cwd();
const rootFd=fs.openSync(".",F);
const split=(b,sep)=>{
  const parts=[];
  let start=0;
  for(let i=0;i<=b.length;i++){
    if(i===b.length||b[i]===sep){
      if(i>start)parts.push(b.subarray(start,i));
      start=i+1;
    }
  }
  return parts;
};
const dot=Buffer.from("."),dotdot=Buffer.from("..");
const failed=[];
const holding=rootPath+".capgo-prune", held=holding+"/file", original=holding+"/path";
const rollback=process.argv[1]==="rollback", recover=process.argv[1]==="recover";
const chunk=Buffer.alloc(64*1024);
const targets=process.argv.slice(2).map(f=>new Set(split(fs.readFileSync(f),0).map(e=>e.toString("hex"))));
function matches(mode,oids){
  const st=fs.lstatSync(held,{bigint:true});
  const hash=require("crypto").createHash("sha1");
  if(st.isSymbolicLink()){
    if(mode!=="120000")return false;
    const link=fs.readlinkSync(held,{encoding:"buffer"});
    hash.update("blob "+link.length+"\0").update(link);
  }else{
    if(!st.isFile()||mode!==((st.mode&0o100n)?"100755":"100644"))return false;
    hash.update("blob "+st.size+"\0");
    const fd=fs.openSync(held,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try{
      let remaining=Number(st.size);
      while(remaining>0){
        const n=fs.readSync(fd,chunk,0,Math.min(chunk.length,remaining));
        if(!n)return false;
        hash.update(chunk.subarray(0,n));
        remaining-=n;
      }
      if(!unchanged(st,fs.fstatSync(fd,{bigint:true})))return false;
    }finally{fs.closeSync(fd)}
  }
  return oids.includes(hash.digest("hex"))&&st;
}
function unchanged(st,end){
  return end.ctimeNs===st.ctimeNs&&end.mtimeNs===st.mtimeNs&&end.size===st.size&&end.mode===st.mode;
}
function restore(base){
  try{fs.linkSync(held,base)}
  catch(e){
    if(e.code!=="EEXIST")throw e;
    const a=fs.lstatSync(held),b=fs.lstatSync(base);
    if(a.dev!==b.dev||a.ino!==b.ino)throw e;
  }
  fs.unlinkSync(held);
}
function removeEmptyParents(parts,fds){
  for(let i=parts.length-2;i>=0;i--){
    process.chdir(linuxFd?"/proc/self/fd/"+fds[i]:"..");
    try{fs.rmdirSync(parts[i])}catch{break}
  }
}
function removeGitlink(base,raw,entry){
  try{fs.rmdirSync(base);return true}
  catch(e){
    if(rollback&&e.code==="ENOTDIR")return false;
    if(e.code!=="ENOTEMPTY"&&e.code!=="EEXIST")throw e;
    const kept=rollback||(targets.length&&targets.every(t=>t.has(entry.toString("hex"))));
    if(!kept)failed.push(Buffer.concat([raw,Buffer.from(" (submodule directory is not empty)")]));
    return false;
  }
}
function visit(raw,mode,oids,entry){
  const parts=split(raw,0x2f);
  if(!parts.length||parts.some(p=>p.equals(dot)||p.equals(dotdot)))throw Error("Invalid prune path");
  const fds=[rootFd];
  try{
    for(const seg of parts.slice(0,-1)){
      // The cached tree can have a file where the remote tree has a directory (or vice versa).
      let fd;
      try{fd=fs.openSync(seg,F)}
      catch(e){if(rollback&&e.code==="ENOTDIR")return;throw e}
      fds.push(fd);
      process.chdir(linuxFd?"/proc/self/fd/"+fd:seg.toString("utf8"));
    }
    const base=parts.at(-1);
    if(recover){restore(base);return}
    if(mode==="160000"){if(removeGitlink(base,raw,entry))removeEmptyParents(parts,fds);return}
    if(fs.lstatSync(base).isDirectory()){
      if(!rollback)failed.push(raw);
      return;
    }
    fs.writeFileSync(original,raw);
    fs.renameSync(base,held);
    // Rename does not revoke open descriptors. Recheck after hashing. A writer can still race the unlink.
    let remove=false;
    try{
      const clean=matches(mode,oids);
      remove=clean&&unchanged(clean,fs.lstatSync(held,{bigint:true}));
    }finally{if(!remove)restore(base)}
    if(!remove){if(!rollback)failed.push(raw);return}
    fs.unlinkSync(held);
    removeEmptyParents(parts,fds);
  }catch(e){
    if(!rollback||e.code!=="ENOENT")failed.push(raw);
  }finally{
    for(const fd of fds.slice(1))fs.closeSync(fd);
    process.chdir(linuxFd?"/proc/self/fd/"+rootFd:rootPath);
  }
}
function pending(){
  try{fs.lstatSync(held);return true}catch(e){if(e.code!=="ENOENT")throw e;return false}
}
if(recover){
  if(pending())visit(fs.readFileSync(original));
}else{
  const entries=split(fs.readFileSync(0),0);
  const hashes=fs.readFileSync(3,"latin1").split("\n").filter(Boolean);
  if(hashes.length!==entries.filter(e=>e.subarray(0,3).toString()==="100").length||hashes.some(h=>!/^[0-9a-f]{40}( [0-9a-f]{40})?$/.test(h)))throw Error("Invalid checkout hashes");
  let index=0;
  fs.mkdirSync(holding,{mode:0o700});
  for(const entry of entries){
    const tab=entry.indexOf(9);
    const [mode,type,oid]=entry.subarray(0,tab).toString().split(" ");
    if(tab<0||type!==(mode==="160000"?"commit":"blob"))throw Error("Unsupported Git tree entry");
    const expected=mode.startsWith("100")?hashes[index++].split(" "):[oid];
    visit(entry.subarray(tab+1),mode,expected,entry);
    if(failed.length)break;
  }
}
if(!pending()){
  fs.rmSync(original,{force:true});
  fs.rmdirSync(holding);
}
if(failed.length){
  process.stderr.write("CAPGO_PRUNE_FAILED\n");
  for(const path of failed){process.stderr.write(path);process.stderr.write("\n")}
  process.exitCode=1;
}
fs.closeSync(rootFd);
`

// Paths from the outgoing tree (stdin) that still exist as files outside the incoming tree (fd 3).
const LEFTOVER_NODE = [
  'const fs=require("fs");',
  'const read=f=>fs.readFileSync(f,"latin1").split("\\0").filter(Boolean);',
  'const keep=new Set(read(3));',
  'const at=p=>Buffer.from(p,"latin1");',
  // lstat follows parent symlinks. A path below one is a file of the link target, not a leftover.
  'const linked=p=>{for(let i=p.indexOf("/");i>0;i=p.indexOf("/",i+1))if(fs.lstatSync(at(p.slice(0,i))).isSymbolicLink())return true;return false};',
  'const left=[...new Set(read(0))].filter(p=>{if(keep.has(p))return false;try{return !linked(p)&&!fs.lstatSync(at(p)).isDirectory()}catch(e){if(e.code==="ENOENT"||e.code==="ENOTDIR")return false;throw e}});',
  'if(left.length){console.log("Files from the interrupted switch were changed and are still in the workspace; move or remove them and retry:");for(const p of left)process.stdout.write(at("  "+p+"\\n"));process.exitCode=1}',
].join('')

const MISSING_PATHS_NODE = String.raw`
const fs=require("fs");
for(const name of fs.readFileSync(0,"latin1").split("\0")){
  if(!name)continue;
  const path=Buffer.from(name,"latin1");
  try{fs.lstatSync(path)}
  catch(e){
    if(e.code!=="ENOENT")throw e;
    process.stdout.write(Buffer.from(name+"\0","latin1"));
  }
}
`

const PRUNE_NUL_HELPER = [
  'scope_ws() {',
  '  scope_dir="$1"',
  '  shift',
  '  ( export GIT_DIR="$scope_dir"; g_ws "$@" )',
  '}',
  // Mode, scope, recorded tree, ls-tree file, then optional gitlink targets. Recovery just restores the held file.
  'prune_nul() {',
  '  if [ "$1" != recover ]; then',
  '    prune_mode="$1"; prune_list="$4"; hashes="$GIT_BASE/.capgo-prune-hashes-$$"',
  `    ( export GIT_DIR="$2"; run_as_capgo 'exec "$@"' "\${CAPGO_PRUNE_NODE:-node}" -e '${CHECKOUT_HASHES_NODE}' "$3" ) < "$prune_list" > "$hashes" || return 1`,
  '    shift 4; set -- "$prune_mode" "$@"',
  '  else',
  '    prune_list=/dev/null; hashes=/dev/null',
  '  fi',
  `  "\${CAPGO_PRUNE_NODE:-node}" -e '${PRUNE_NODE_CORE}' "$@" < "$prune_list" 3< "$hashes"`,
  '}',
  // Compare with the recorded tree itself. Index flags and cached stat data cannot prove a file is unchanged.
  'prune_scope_checked_out() {',
  '  prune_all="$GIT_BASE/.capgo-prune-all-$$"',
  '  scope_ws "$1" --no-replace-objects ls-tree -r -z "$2" > "$prune_all" || return 1',
  '  prune_nul rollback "$1" "$2" "$prune_all"',
  '}',
  'check_leftovers() {',
  `  run_as_capgo 'exec "$@"' "\${CAPGO_PRUNE_NODE:-node}" -e '${LEFTOVER_NODE}' < "$1" 3< "$2"`,
  '}',
  // Files of the previous tree ($1 scope, $2 tree) that are back in the workspace but not in the target index ($3 scope).
  'check_previous_leftovers() {',
  '  previous_paths="$GIT_BASE/.capgo-prune-prev-$$"; target_index="$GIT_BASE/.capgo-prune-targets-$$"',
  '  scope_ws "$1" --no-replace-objects ls-tree -r -z --name-only "$2" > "$previous_paths" || return 1',
  '  scope_ws "$3" ls-files -z > "$target_index" || return 1',
  '  check_leftovers "$previous_paths" "$target_index"',
  '}',
  // True when scope $1 holds an uncommitted merge of exactly the root-recorded remote ($2) and local ($3) commits.
  'holds_recorded_merge() {',
  '  [ -n "$2" ] && [ -n "$3" ] && [ -f "$1/MERGE_HEAD" ] && [ -f "$1/index" ] || return 1',
  '  [ "$(scope_ws "$1" rev-parse -q --verify HEAD 2>/dev/null)" = "$3" ] || return 1',
  `  [ "$(export GIT_DIR="$1"; run_as_capgo 'cat "$GIT_DIR/MERGE_HEAD"' 2>/dev/null)" = "$2" ] || return 1`,
  '  merge_rc=0; scope_ws "$1" diff-index --cached --quiet HEAD -- || merge_rc=$?',
  '  [ "$merge_rc" -eq 1 ]',
  '}',
  // Removes the files of an unfinished switch: target scope, previous scope, previous tree, then the recorded remote
  // and local target commits. Fails when a target file that the previous tree does not have is still in the workspace.
  'prune_switch_target() {',
  '  target_dir="$1"',
  '  target_paths="$GIT_BASE/.capgo-prune-targets-$$"',
  '  target_keep="$GIT_BASE/.capgo-prune-prev-$$"',
  '  target_merged=""',
  '  [ -n "$4" ] || return 1',
  // A finished merge of exactly the recorded commits can hold file contents that neither commit has.
  '  target_head=$(scope_ws "$target_dir" rev-list --parents -n 1 HEAD 2>/dev/null || true)',
  '  if [ -n "$5" ] && [ "${target_head#* }" = "$5 $4" ]; then target_merged="${target_head%% *}"; fi',
  '  : > "$target_paths" && : > "$target_keep" || return 1',
  '  for target_commit in "$4" "$5" "$target_merged"; do',
  '    [ -n "$target_commit" ] || continue',
  '    prune_scope_checked_out "$target_dir" "$target_commit" || return 1',
  '    scope_ws "$target_dir" ls-tree -r -z --name-only "$target_commit" 2>/dev/null >> "$target_paths" || return 1',
  '  done',
  '  if [ -n "$2" ]; then scope_ws "$2" ls-tree -r -z --name-only "$3" 2>/dev/null > "$target_keep" || return 1; fi',
  '  check_leftovers "$target_paths" "$target_keep" || return 1',
  '  rm -f "$target_paths" "$target_keep"',
  // The files are gone, so the next checkout of this scope must not see them as local deletions.
  '  scope_ws "$target_dir" read-tree --empty 2>/dev/null',
  '}',
  // Only the Git operation that acquired a lock can safely remove it. A closed fd does not imply a stale lock.
  'require_unlocked_scope() {',
  '  for lock in "$1/index.lock" "$1/HEAD.lock"; do',
  '    if [ -e "$lock" ] || [ -L "$lock" ]; then echo "Workspace git is locked by ${lock##*/}. Finish the Git operation before syncing."; return 1; fi',
  '  done',
  '}',
  'prepare_scope_gitdir() {',
  '  scope_dir="$1"',
  '  require_unlocked_scope "$scope_dir" || return 1',
  '  if [ -f "$scope_dir/MERGE_HEAD" ]; then',
  // An abort can discard a resolution written after the interruption. Keep unmerged or staged work intact.
  '    scope_ws "$scope_dir" diff-index --cached --quiet HEAD -- || { echo "An interrupted merge has pending changes. Save the resolution and finish the merge before retrying."; return 1; }',
  '    scope_ws "$scope_dir" merge --quit || return 1',
  '  fi',
  '}',
  // Keep an existing index, including staged changes. ls-files --deleted hides missing skip-worktree paths.
  // Select absent paths as capgo and update stat data only for files actually written.
  'restore_missing() {',
  '  if [ ! -e "$1/index" ]; then scope_ws "$1" read-tree "$2" || return 1; fi',
  '  tracked="$GIT_BASE/.capgo-restore-list-$$"',
  '  missing="$GIT_BASE/.capgo-restore-z-$$"',
  '  scope_ws "$1" ls-files -z > "$tracked" || return 1',
  `  run_as_capgo 'exec "$@"' "\${CAPGO_PRUNE_NODE:-node}" -e '${MISSING_PATHS_NODE}' < "$tracked" > "$missing" || return 1`,
  '  scope_ws "$1" checkout-index --ignore-skip-worktree-bits -u -z --stdin < "$missing"',
  '}',
  // $2 is the root-recorded tree whose files were pruned. The scope index is sandbox-writable, so rebuild it from that tree.
  'restore_scope_files() {',
  '  scope_dir="$1"',
  '  restore_tree="$2"',
  '  [ -n "$restore_tree" ] || return 1',
  '  prepare_scope_gitdir "$scope_dir" || return 1',
  '  scope_ws "$scope_dir" read-tree "$restore_tree" 2>/dev/null || return 1',
  '  restore_list="$GIT_BASE/.capgo-restore-list-$$"',
  '  restore_z="$GIT_BASE/.capgo-restore-z-$$"',
  '  scope_ws "$scope_dir" update-index -q --refresh 2>/dev/null || { rm -f "$restore_list" "$restore_z"; return 1; }',
  '  scope_ws "$scope_dir" checkout-index -a 2>/dev/null || { rm -f "$restore_list" "$restore_z"; return 1; }',
  '  if ! scope_ws "$scope_dir" diff-files --quiet 2>/dev/null; then',
  '    scope_ws "$scope_dir" ls-files -z 2>/dev/null > "$restore_z" || { rm -f "$restore_list" "$restore_z"; return 1; }',
  `    tr '\\0' '\\n' < "$restore_z" > "$restore_list" || { rm -f "$restore_list" "$restore_z"; return 1; }`,
  '    rm -f "$restore_z"',
  '    while IFS= read -r restore_path || [ -n "$restore_path" ]; do',
  '      [ -n "$restore_path" ] || continue',
  '      [ -e "$restore_path" ] && continue',
  '      scope_ws "$scope_dir" checkout-index -f -- "$restore_path" 2>/dev/null || { rm -f "$restore_list"; return 1; }',
  '    done < "$restore_list"',
  '    rm -f "$restore_list"',
  '    scope_ws "$scope_dir" update-index -q --refresh 2>/dev/null || return 1',
  '  fi',
  '  scope_ws "$scope_dir" diff-files --quiet 2>/dev/null && scope_ws "$scope_dir" diff-index --quiet "$restore_tree" -- 2>/dev/null',
  '}',
].join('\n')

const GIT_CLI_COMMON = '-c core.hooksPath=/dev/null -c core.fsmonitor=false -c submodule.recurse=false -c protocol.ext.allow=never -c credential.helper= -c user.name="$CAPGO_GIT_AUTHOR_NAME" -c user.email="$CAPGO_GIT_AUTHOR_EMAIL"'

const GIT_HELPERS = [
  'store_git_auth() {',
  '  CAPGO_GIT_AUTH_HEADER="${GIT_CONFIG_VALUE_0:-}"',
  '  unset GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0',
  '}',
  'cleanup_capgo_temps() {',
  '  rm -f "$GIT_BASE/.capgo-prune-hashes-$$" 2>/dev/null',
  '  rm -f "$CAPGO_BUNDLE" 2>/dev/null',
  '  rm -f "$GIT_BASE/.capgo-prune-all-$$" "$GIT_BASE/.capgo-prune-prev-$$" "$GIT_BASE/.capgo-prune-targets-$$" "$GIT_BASE/.capgo-prev-ignored-$$" 2>/dev/null',
  '  rm -f "$GIT_BASE/.capgo-restore-list-$$" "$GIT_BASE/.capgo-restore-z-$$" 2>/dev/null',
  '  rm -f "$GIT_BASE/.capgo-bundle-ws-$$" "$GIT_BASE/.capgo-bundle-net-$$" 2>/dev/null',
  '  rm -f "$CAPGO_IGNORED" "$CAPGO_TARGETS" "$CAPGO_TARGETS_PART" "$GIT_BASE/.capgo-metadata-$$" 2>/dev/null',
  '}',
  'alloc_capgo_bundle() {',
  '  rm -f "$CAPGO_BUNDLE" 2>/dev/null',
  '  CAPGO_BUNDLE=$(mktemp -p "$GIT_BASE" .capgo-bundle.XXXXXX) || return 1',
  '  export CAPGO_BUNDLE',
  '}',
  'ensure_git_base_layout() {',
  '  parent="$(dirname "$GIT_BASE")"',
  '  mkdir -p "$parent" "$GIT_BASE/scopes" "$GIT_BASE/mirrors" || return 1',
  '  if [ "$(id -u)" -eq 0 ]; then',
  '    chown root:root "$parent" 2>/dev/null || true',
  '    chmod 711 "$parent" || return 1',
  '    chmod 711 "$GIT_BASE" "$GIT_BASE/scopes" || return 1',
  '    chmod 700 "$GIT_BASE/mirrors" || return 1',
  '  else',
  '    chmod 711 "$GIT_BASE" "$GIT_BASE/scopes" && chmod 700 "$GIT_BASE/mirrors" || return 1',
  '  fi',
  '}',
  'owner_uid() {',
  '  stat -c "%u" "$1" 2>/dev/null || stat -f "%u" "$1"',
  '}',
  'assert_mirror_clean() {',
  '  [ -d "$GIT_MIRROR" ] || return 0',
  '  mirror_uid=$(owner_uid "$GIT_MIRROR") || return 1',
  '  if [ "$(id -u)" -eq 0 ]; then',
  '    [ "$mirror_uid" = "0" ] || return 1',
  `    if id -u ${TERMINAL_SANDBOX_USER} >/dev/null 2>&1; then`,
  `      capgo_uid=$(id -u ${TERMINAL_SANDBOX_USER})`,
  '      [ "$mirror_uid" != "$capgo_uid" ] || return 1',
  '    fi',
  '    [ ! -e "$GIT_MIRROR/config" ] || [ "$(owner_uid "$GIT_MIRROR/config")" = "0" ] || return 1',
  '    [ ! -d "$GIT_MIRROR/hooks" ] || [ "$(owner_uid "$GIT_MIRROR/hooks")" = "0" ] || return 1',
  `  elif id -u ${TERMINAL_SANDBOX_USER} >/dev/null 2>&1; then`,
  `    capgo_uid=$(id -u ${TERMINAL_SANDBOX_USER})`,
  '    [ "$mirror_uid" != "$capgo_uid" ] || return 1',
  '    [ ! -e "$GIT_MIRROR/config" ] || [ "$(owner_uid "$GIT_MIRROR/config")" != "$capgo_uid" ] || return 1',
  '  fi',
  '}',
  'g_net() {',
  '  assert_mirror_clean || { echo "Git mirror metadata is not root-owned." >&2; return 1; }',
  '  ( exec 9<&-',
  '    unset GIT_WORK_TREE',
  '    export GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null',
  '    export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.https://github.com/.extraheader',
  '    export GIT_CONFIG_VALUE_0="$CAPGO_GIT_AUTH_HEADER"',
  `    git -c gc.autoDetach=false -c maintenance.autoDetach=false ${GIT_CLI_COMMON} --git-dir="$GIT_MIRROR" "$@"`,
  '  )',
  '}',
  'g_ws() {',
  '  rc=1',
  // Git sync already runs under buildRunCommandScript setsid; a nested setsid would escape timeout SIGKILL.
  `  if [ "$(id -u)" -eq 0 ] && command -v runuser >/dev/null 2>&1 && id -u ${TERMINAL_SANDBOX_USER} >/dev/null 2>&1; then`,
  '    ( exec 9<&-',
  `      env -i PATH="$PATH" runuser -u ${TERMINAL_SANDBOX_USER} -g ${TERMINAL_SANDBOX_USER} -- env -i \\`,
  `        HOME=${TERMINAL_SANDBOX_HOME} PATH="$PATH" USER=${TERMINAL_SANDBOX_USER} LOGNAME=${TERMINAL_SANDBOX_USER} \\`,
  '        GIT_DIR="$GIT_DIR" GIT_WORK_TREE="$GIT_WORK_TREE" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 \\',
  '        CAPGO_GIT_AUTHOR_NAME="$CAPGO_GIT_AUTHOR_NAME" CAPGO_GIT_AUTHOR_EMAIL="$CAPGO_GIT_AUTHOR_EMAIL" \\',
  `        git ${GIT_CLI_COMMON} "$@"`,
  '    )',
  '    rc=$?',
  '  elif [ "$(id -u)" -eq 0 ]; then',
  '    echo "Workspace git requires the capgo sandbox user." >&2',
  '  else',
  '    ( exec 9<&-',
  `      git ${GIT_CLI_COMMON} "$@"`,
  '    )',
  '    rc=$?',
  '  fi',
  '  return $rc',
  '}',
  'write_bundle_file() {',
  '  ( umask 022; cat > "$CAPGO_BUNDLE" ) || return 1',
  '  chmod 644 "$CAPGO_BUNDLE" 2>/dev/null || return 1',
  '}',
  'acquire_git_base_lock() {',
  '  lock_wait="${1:-60}"',
  '  command -v flock >/dev/null 2>&1 || return 0',
  '  old_umask=$(umask)',
  '  umask 077',
  '  exec 9>"${GIT_BASE}.lock" || { umask "$old_umask"; return 1; }',
  '  umask "$old_umask"',
  '  chmod 600 "${GIT_BASE}.lock" 2>/dev/null || return 1',
  '  flock -w "$lock_wait" 9 || { echo "Another git sync is still running on this workspace."; return 1; }',
  '  rm -f "$GIT_BASE"/.capgo-bundle* "$GIT_BASE"/.capgo-prune-err-* 2>/dev/null || true',
  '}',
  'bundle_ws_to_capgo() {',
  '  alloc_capgo_bundle || return 1',
  '  ref_1="$1"',
  '  bundle_tip=$(g_ws rev-parse --verify "$ref_1") || return 1',
  '  case "$bundle_tip" in ""|*[!0-9a-f]*) return 1 ;; esac',
  '  tmp="$GIT_BASE/.capgo-bundle-ws-$$"',
  '  rm -f "$tmp"',
  '  if g_ws bundle create - "$ref_1" 2>/dev/null > "$tmp"; then',
  '    write_bundle_file < "$tmp" || { rm -f "$tmp"; return 1; }',
  '  else',
  '    rm -f "$tmp"; return 1',
  '  fi',
  '  rm -f "$tmp"',
  // The ref can move during export. Check the single advertised tip using the root-owned file
  // even when the mirror already contains both commits. Never reselect the tip after import.
  '  bundle_heads=$(g_net bundle list-heads "$CAPGO_BUNDLE") || return 1',
  '  [ "$bundle_heads" = "$bundle_tip $ref_1" ] || { echo "Workspace git ref changed during export."; return 1; }',
  '}',
  'bundle_net_to_capgo() {',
  '  alloc_capgo_bundle || return 1',
  '  ref="$1"',
  '  tmp="$GIT_BASE/.capgo-bundle-net-$$"',
  '  rm -f "$tmp"',
  '  g_net bundle create - "$ref" 2>/dev/null > "$tmp" || { rm -f "$tmp"; return 1; }',
  '  write_bundle_file < "$tmp" || { rm -f "$tmp"; return 1; }',
  '  rm -f "$tmp"',
  '}',
  // The sync lock protects this root-only temporary file. Publish complete records by rename.
  'write_metadata() {',
  '  dest="$GIT_BASE/$1"; shift',
  '  [ ! -d "$dest" ] || return 1',
  '  if [ "$#" -eq 1 ]; then printf "%s" "$1"; else printf "%s\\n" "$@"; fi > "$GIT_BASE/.capgo-metadata-$$" || return 1',
  '  mv -f "$GIT_BASE/.capgo-metadata-$$" "$dest"',
  '}',
  'save_active() {',
  '  [ -n "$1" ] && [ -n "$2" ] && [ -n "$3" ] || return 1',
  '  write_metadata .active-url "$2" && write_metadata .active-branch "$3" && write_metadata .active-key "$1" || return 1',
  '  rm -f "$GIT_BASE/.switch-in-progress" && rm -f "$GIT_BASE/.switch-committed"',
  '}',
  // Before handing legacy scopes to capgo, pin the direct fetch result in the root-owned journal.
  // Never run Git as root against a scope or infer a deletion list from a sandbox-owned ref.
  'pin_legacy_fetch() {',
  '  journal="$GIT_BASE/.switch-in-progress"',
  '  [ -f "$journal" ] && [ ! -f "$GIT_BASE/.switch-committed" ] || return 0',
  '  legacy_target=$(sed -n "2p" "$journal") || return 1',
  '  [ -n "$legacy_target" ] && [ -d "$GIT_BASE/scopes/$legacy_target" ] && [ ! -d "$GIT_BASE/mirrors/$legacy_target" ] || return 0',
  '  recorded=$(sed -n "6p" "$journal") || return 1',
  '  [ -z "$recorded" ] || return 0',
  '  legacy_dir="$GIT_BASE/scopes/$legacy_target"',
  '  [ "$(find "$legacy_dir" -prune -type d -user root ! -perm -020 ! -perm -002 -print)" = "$legacy_dir" ] || return 1',
  '  [ "$(find "$legacy_dir/FETCH_HEAD" -prune -type f -user root ! -perm -020 ! -perm -002 -print)" = "$legacy_dir/FETCH_HEAD" ] || return 1',
  '  read -r fetched rest < "$legacy_dir/FETCH_HEAD" || return 1',
  '  case "$fetched" in ""|*[!0-9a-f]*) return 1 ;; esac',
  '  [ "${#fetched}" -eq 40 ] || return 1',
  '  legacy_prev=$(sed -n "1p" "$journal") && legacy_url=$(sed -n "3p" "$journal") && legacy_branch=$(sed -n "4p" "$journal") && legacy_tree=$(sed -n "5p" "$journal") || return 1',
  '  write_metadata .switch-in-progress "$legacy_prev" "$legacy_target" "$legacy_url" "$legacy_branch" "$legacy_tree" "$fetched" ""',
  '}',
  'repair_scope_ownership() {',
  '  scope_dir="$1"',
  `  [ "$(id -u)" -eq 0 ] && id -u ${TERMINAL_SANDBOX_USER} >/dev/null 2>&1 || return 0`,
  '  [ -d "$scope_dir" ] || return 0',
  `  chown -R -h -P ${TERMINAL_SANDBOX_USER}:${TERMINAL_SANDBOX_USER} "$scope_dir" 2>/dev/null || true`,
  '  chmod 700 "$scope_dir" || return 1',
  '}',
  'repair_active_scopes_ownership() {',
  '  repair_scope_ownership "$GIT_DIR" || return 1',
  '  if [ -n "$PREV_DIR" ]; then repair_scope_ownership "$PREV_DIR" || return 1; fi',
  '}',
  'repair_all_scopes_ownership() {',
  '  [ -d "$GIT_BASE/scopes" ] || return 0',
  `  for d in "$GIT_BASE/scopes"/*; do`,
  '    [ -d "$d" ] || continue',
  '    repair_scope_ownership "$d" || return 1',
  '  done',
  '}',
  'run_as_capgo() {',
  '  cmd="$1"; shift',
  `  if [ "$(id -u)" -eq 0 ] && command -v runuser >/dev/null 2>&1 && id -u ${TERMINAL_SANDBOX_USER} >/dev/null 2>&1; then`,
  `    env -i PATH="$PATH" runuser -u ${TERMINAL_SANDBOX_USER} -g ${TERMINAL_SANDBOX_USER} -- env -i \\`,
  `      HOME=${TERMINAL_SANDBOX_HOME} PATH="$PATH" USER=${TERMINAL_SANDBOX_USER} LOGNAME=${TERMINAL_SANDBOX_USER} \\`,
  '      GIT_DIR="$GIT_DIR" GIT_WORK_TREE="$GIT_WORK_TREE" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \\',
  '      sh -c "exec 9<&-; $cmd" sh "$@"',
  `  elif [ "$(id -u)" -eq 0 ]; then`,
  '    return 1',
  '  else',
  '    sh -c "exec 9<&-; $cmd" sh "$@"',
  '  fi',
  '}',
  'scope_to_mirror() {',
  '  assert_mirror_clean || return 1',
  // Commits land on HEAD, which may be detached or on another local branch. Export HEAD, not the branch ref.
  '  bundle_ws_to_capgo HEAD || { rm -f "$CAPGO_BUNDLE"; return 1; }',
  '  [ "$bundle_tip" = "$PREPARED_COMMIT" ] || { echo "Workspace git HEAD changed after the commit was prepared."; rm -f "$CAPGO_BUNDLE"; return 1; }',
  '  g_net bundle unbundle "$CAPGO_BUNDLE" >/dev/null 2>&1 || { rm -f "$CAPGO_BUNDLE"; return 1; }',
  '  g_net update-ref "refs/heads/$CAPGO_GIT_BRANCH" "$bundle_tip" || { rm -f "$CAPGO_BUNDLE"; return 1; }',
  '  MIRROR_COMMIT="$bundle_tip"',
  '  rm -f "$CAPGO_BUNDLE"',
  '}',
  // Reattach a detached or switched HEAD to the saved branch at the given synced commit, only as a fast-forward.
  // When the saved branch has commits of its own, both refs stay untouched so neither side loses history.
  // Holding Git's own HEAD.lock keeps other Git processes from moving HEAD between the check and the switch.
  'attach_scope_branch() {',
  '  [ "$(g_ws symbolic-ref -q HEAD 2>/dev/null)" != "refs/heads/$CAPGO_GIT_BRANCH" ] || return 0',
  `  run_as_capgo 'set -C; : > "$GIT_DIR/HEAD.lock"' 2>/dev/null || return 1`,
  '  HEAD_ATTACHED=0; attach_rc=0',
  '  attach_locked_head "$1" || attach_rc=$?',
  `  [ "$HEAD_ATTACHED" = "1" ] || run_as_capgo 'rm -f "$GIT_DIR/HEAD.lock"'`,
  '  return "$attach_rc"',
  '}',
  'attach_locked_head() {',
  '  attach_from=$(g_ws symbolic-ref -q HEAD 2>/dev/null || true)',
  '  [ "$(g_ws rev-parse -q --verify HEAD 2>/dev/null)" = "$1" ] || return 0',
  '  attach_old=$(g_ws rev-parse -q --verify "refs/heads/$CAPGO_GIT_BRANCH" 2>/dev/null || true)',
  '  if [ -n "$attach_old" ]; then',
  '    ancestor_rc=0',
  '    g_ws merge-base --is-ancestor "$attach_old" "$1" 2>/dev/null || ancestor_rc=$?',
  '    if [ "$ancestor_rc" -eq 1 ]; then echo "The local branch $CAPGO_GIT_BRANCH has commits that are not in the current HEAD. Both were kept; merge the local branch to combine them."; return 0; fi',
  '    [ "$ancestor_rc" -eq 0 ] || return 1',
  '  fi',
  // The expected old value (empty means the ref must not exist) rejects a branch that moved after the ancestry check.
  '  g_ws update-ref "refs/heads/$CAPGO_GIT_BRANCH" "$1" "$attach_old" || return 1',
  '  if write_locked_head "ref: refs/heads/$CAPGO_GIT_BRANCH"; then',
  // HEAD.lock does not stop writers of the saved branch. If it moved, put HEAD back where it was: the synced
  // commit stays checked out with its index and files, and the other commit stays on the saved branch.
  '    [ "$(g_ws rev-parse -q --verify "refs/heads/$CAPGO_GIT_BRANCH" 2>/dev/null)" != "$1" ] || return 0',
  '    echo "The local branch $CAPGO_GIT_BRANCH changed during the sync."',
  `    run_as_capgo 'set -C; : > "$GIT_DIR/HEAD.lock"' 2>/dev/null || return 1`,
  '    HEAD_ATTACHED=0',
  '    [ "$(g_ws symbolic-ref -q HEAD 2>/dev/null)" = "refs/heads/$CAPGO_GIT_BRANCH" ] || return 1',
  '    if [ -n "$attach_from" ]; then write_locked_head "ref: $attach_from"; else write_locked_head "$1"; fi',
  '    return 1',
  '  fi',
  '  if [ -n "$attach_old" ]; then g_ws update-ref "refs/heads/$CAPGO_GIT_BRANCH" "$attach_old" "$1"; else g_ws update-ref -d "refs/heads/$CAPGO_GIT_BRANCH" "$1"; fi',
  '  return 1',
  '}',
  // Replaces HEAD through the HEAD.lock that the caller holds, which also releases the lock.
  'write_locked_head() {',
  `  printf "%s\\n" "$1" | run_as_capgo 'cat > "$GIT_DIR/HEAD.lock" && mv -f "$GIT_DIR/HEAD.lock" "$GIT_DIR/HEAD"' || return 1`,
  '  HEAD_ATTACHED=1',
  '}',
  // Trust only root-owned evidence: the exact mirror ref (Git also finds packed refs) and the scopes entry.
  // A scopes entry with a pending marker belongs to a first push that has not been published yet.
  'scope_is_new() {',
  '  if [ -d "$GIT_MIRROR" ] && g_net show-ref --verify --quiet "refs/heads/$CAPGO_GIT_BRANCH"; then return 1; fi',
  '  [ ! -d "$GIT_DIR" ] || [ -f "$SCOPE_PENDING" ]',
  '}',
  'mirror_to_scope() {',
  '  assert_mirror_clean || return 1',
  '  bundle_net_to_capgo "refs/heads/$CAPGO_GIT_BRANCH" || { rm -f "$CAPGO_BUNDLE"; return 1; }',
  '  g_ws bundle unbundle "$CAPGO_BUNDLE" >/dev/null 2>&1 || { rm -f "$CAPGO_BUNDLE"; return 1; }',
  '  rm -f "$CAPGO_BUNDLE"',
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
// - Exception: a target with an uncommitted merge of the recorded commits can hold a resolution. A sync makes it
//   active and stops with PENDING_MERGE, so that the next push commits it. Repair cannot report that, so it only stops.
const recoverInterruptedSwitchLines = (mode: 'sync' | 'repair') => [
  'if [ -d "$PWD.capgo-prune" ]; then prune_nul recover || exit 1; fi',
  'if [ -f "$GIT_BASE/.switch-committed" ]; then',
  '  commit_key=$(sed -n "1p" "$GIT_BASE/.switch-committed" 2>/dev/null || true)',
  '  commit_url=$(sed -n "2p" "$GIT_BASE/.switch-committed" 2>/dev/null || true)',
  '  commit_branch=$(sed -n "3p" "$GIT_BASE/.switch-committed" 2>/dev/null || true)',
  '  save_active "$commit_key" "$commit_url" "$commit_branch" || exit 1',
  'elif [ -f "$GIT_BASE/.switch-in-progress" ]; then',
  '  switch_prev=$(sed -n "1p" "$GIT_BASE/.switch-in-progress" 2>/dev/null) || exit 1',
  '  switch_target=$(sed -n "2p" "$GIT_BASE/.switch-in-progress" 2>/dev/null) || exit 1',
  '  switch_prev_url=$(sed -n "3p" "$GIT_BASE/.switch-in-progress" 2>/dev/null) || exit 1',
  '  switch_prev_branch=$(sed -n "4p" "$GIT_BASE/.switch-in-progress" 2>/dev/null) || exit 1',
  '  switch_prev_tree=$(sed -n "5p" "$GIT_BASE/.switch-in-progress" 2>/dev/null) || exit 1',
  '  switch_target_pull=$(sed -n "6p" "$GIT_BASE/.switch-in-progress" 2>/dev/null) || exit 1',
  '  switch_target_local=$(sed -n "7p" "$GIT_BASE/.switch-in-progress") || exit 1',
  // Keep the journal and touch nothing if the recorded previous scope cannot be restored.
  '  if [ -n "$switch_prev" ] && [ ! -f "$GIT_BASE/scopes/$switch_prev/HEAD" ]; then',
  '    echo "A previous branch switch was interrupted and its previous workspace metadata is unavailable, so it could not be restored automatically."; exit 1',
  '  fi',
  '  if [ -n "$switch_prev" ]; then',
  // Journals from older versions have no tree. A switch requires a clean workspace, so the pruned files matched HEAD.
  '    [ -n "$switch_prev_tree" ] || switch_prev_tree=$(scope_ws "$GIT_BASE/scopes/$switch_prev" rev-parse -q --verify "HEAD^{tree}" 2>/dev/null || true)',
  '    scope_ws "$GIT_BASE/scopes/$switch_prev" cat-file -e "$switch_prev_tree^{tree}" 2>/dev/null || { echo "A previous branch switch was interrupted and its recorded files are unavailable, so it could not be restored automatically."; exit 1; }',
  '  fi',
  '  if [ -n "$switch_target" ] && { [ -n "$switch_target_pull" ] || [ -d "$GIT_BASE/scopes/$switch_target" ]; }; then',
  // Legacy targets use only the root mirror or the fetch pinned before ownership transfer.
  '    if [ -z "$switch_target_pull" ]; then',
  '      switch_target_pull=$(GIT_MIRROR="$GIT_BASE/mirrors/$switch_target"; g_net rev-parse -q --verify "HEAD^{commit}" 2>/dev/null) || exit 1',
  '    fi',
  '    [ "$(scope_ws "$GIT_BASE/scopes/$switch_target" --no-replace-objects cat-file -t "$switch_target_pull")" = commit ] || exit 1',
  '    require_unlocked_scope "$GIT_BASE/scopes/$switch_target" || exit 1',
  '    if holds_recorded_merge "$GIT_BASE/scopes/$switch_target" "$switch_target_pull" "$switch_target_local"; then',
  ...(mode === 'sync'
    ? [
        '      if [ -n "$switch_prev" ]; then check_previous_leftovers "$GIT_BASE/scopes/$switch_prev" "$switch_prev_tree" "$GIT_BASE/scopes/$switch_target" || exit 1; fi',
        // The journal has only the target key. Its root-owned mirror has the URL and, as HEAD, the branch.
        '      merge_url=$(GIT_MIRROR="$GIT_BASE/mirrors/$switch_target"; g_net config --get remote.origin.url) || exit 1',
        '      merge_branch=$(GIT_MIRROR="$GIT_BASE/mirrors/$switch_target"; g_net symbolic-ref --short HEAD) || exit 1',
        '      write_metadata .switch-committed "$switch_target" "$merge_url" "$merge_branch" && save_active "$switch_target" "$merge_url" "$merge_branch" || exit 1',
        '      echo "An interrupted merge on $merge_branch was kept and is active again. Resolve any conflicted files, then push to commit the merge."',
        '      echo "Conflicted files:"; scope_ws "$GIT_BASE/scopes/$switch_target" diff --name-only --diff-filter=U',
        '      capgo_sync_line "PENDING_MERGE"',
      ]
    : ['      echo "An interrupted merge has pending changes. The next sync will keep them."']),
  '      exit 1',
  '    fi',
  '    prepare_scope_gitdir "$GIT_BASE/scopes/$switch_target" || { echo "Could not prepare the interrupted switch target."; exit 1; }',
  '    prune_switch_target "$GIT_BASE/scopes/$switch_target" "${switch_prev:+$GIT_BASE/scopes/$switch_prev}" "$switch_prev_tree" "$switch_target_pull" "$switch_target_local" || { echo "Could not prune files from the interrupted branch switch."; exit 1; }',
  '    repair_scope_ownership "$GIT_BASE/scopes/$switch_target" || exit 1',
  '  fi',
  '  if [ -n "$switch_prev" ]; then',
  '    if [ -z "$switch_target" ]; then',
  // Interrupted during the initial prune. The previous index is still active and may have local edits.
  '      require_unlocked_scope "$GIT_BASE/scopes/$switch_prev" && restore_missing "$GIT_BASE/scopes/$switch_prev" "$switch_prev_tree" || exit 1',
  '    else',
  '      restore_scope_files "$GIT_BASE/scopes/$switch_prev" "$switch_prev_tree" || { echo "A previous branch switch was interrupted and could not be restored automatically."; exit 1; }',
  '    fi',
  '    repair_scope_ownership "$GIT_BASE/scopes/$switch_prev" || exit 1',
  '    save_active "$switch_prev" "$switch_prev_url" "$switch_prev_branch" || exit 1',
  '  else',
  '    rm -f "$GIT_BASE/.switch-in-progress" || exit 1',
  '  fi',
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
    `finish() { git_rc=$?; cleanup_capgo_temps; if id -u ${TERMINAL_SANDBOX_USER} >/dev/null 2>&1; then chown -R -h -P ${TERMINAL_SANDBOX_USER}:${TERMINAL_SANDBOX_USER} . 2>/dev/null; fi; exit "$git_rc"; }`,
    'trap finish EXIT',
    // GIT_BASE and scopes are 0711 so the capgo user can traverse to its scope gitdir; mirrors stay 0700 root-only.
    // Objects move through bundle files under GIT_BASE, not git fetch across repos.
    // A `.git` the sandbox user creates in the workspace is ignored by git (paths named .git are never added).
    // Each (repository, branch) pair gets its own mirror and scope gitdir
    // so switching repositories or branches never mixes history and never deletes unpublished commits
    // from a previous repository if the new target is unreachable.
    `GIT_BASE="\${CAPGO_GIT_DIR:-${TERMINAL_GIT_DIR}}"; GIT_WORK_TREE="$PWD"; export GIT_WORK_TREE`,
    'CAPGO_SYNC_NONCE="${CAPGO_SYNC_NONCE:-}"',
    '[ -n "$CAPGO_SYNC_NONCE" ] || { echo "Missing sync nonce."; exit 1; }',
    'capgo_sync_line() { printf "%s\\n" "CAPGO_GIT_SYNC:${CAPGO_SYNC_NONCE}:$1"; }',
    'SCOPE_KEY=$(printf "%s\\n%s\\n" "$CAPGO_GIT_REPOSITORY_URL" "$CAPGO_GIT_BRANCH" | (sha256sum 2>/dev/null || shasum -a 256) | awk \'{print $1}\')',
    '[ -n "$SCOPE_KEY" ] || exit 1',
    'GIT_DIR="$GIT_BASE/scopes/$SCOPE_KEY"; export GIT_DIR',
    'GIT_MIRROR="$GIT_BASE/mirrors/$SCOPE_KEY"; export GIT_MIRROR',
    'NEW_SCOPE_DIR="$GIT_DIR"; NEW_GIT_MIRROR="$GIT_MIRROR"; SCOPE_PENDING="$GIT_BASE/.scope-pending-$SCOPE_KEY"',
    'CAPGO_BUNDLE=""; export CAPGO_BUNDLE',
    'CAPGO_IGNORED=""; CAPGO_TARGETS=""; CAPGO_TARGETS_PART=""; CAPGO_DID_SWITCH=0',
    GIT_HELPERS,
    'store_git_auth',
    PRUNE_NUL_HELPER,
    'ensure_git_base_layout || exit 1',
    'acquire_git_base_lock || exit 1',
    'pin_legacy_fetch || { echo "Cannot verify the interrupted switch fetch. The workspace and journal were kept."; exit 1; }',
    'repair_all_scopes_ownership || exit 1',
    ...recoverInterruptedSwitchLines('sync'),
    'PREV_KEY=$(cat "$GIT_BASE/.active-key" 2>/dev/null || true)',
    'PREV_URL=$(cat "$GIT_BASE/.active-url" 2>/dev/null || true)',
    'PREV_BRANCH=$(cat "$GIT_BASE/.active-branch" 2>/dev/null || true)',
    'PREV_DIR=""',
    'PREV_DIRTY=""',
    'if [ -n "$PREV_KEY" ] && [ "$PREV_KEY" != "$SCOPE_KEY" ] && [ -d "$GIT_BASE/scopes/$PREV_KEY" ]; then',
    '  PREV_DIR="$GIT_BASE/scopes/$PREV_KEY"',
    'fi',
    'repair_active_scopes_ownership || exit 1',
    'if [ -n "$PREV_DIR" ]; then',
    '  if [ -f "$PREV_DIR/MERGE_HEAD" ]; then echo "A merge is already in progress on $PREV_BRANCH. Finish resolving the conflicted files and push before switching."; capgo_sync_line "PENDING_MERGE"; exit 1; fi',
    '  if [ -f "$PREV_DIR/HEAD" ]; then',
    '    if ! PREV_DIRTY=$(scope_ws "$PREV_DIR" status --porcelain 2>/dev/null); then echo "Could not read workspace git status."; exit 1; fi',
    ...(action === 'pull'
      ? [
          '    if [ -n "$PREV_DIRTY" ]; then echo "The workspace has uncommitted changes from branch $PREV_BRANCH. Push or clean them before switching to $CAPGO_GIT_BRANCH."; exit 1; fi',
          '  else',
          '    echo "The workspace metadata for branch $PREV_BRANCH is unavailable. Pull $PREV_BRANCH first before switching to $CAPGO_GIT_BRANCH."; exit 1',
        ]
      : []),
    '  fi',
    'fi',
    'ensure_mirror() {',
    '  mkdir -p "$GIT_MIRROR" && chmod 700 "$GIT_MIRROR" || return 1',
    '  [ -f "$GIT_MIRROR/HEAD" ] || env -u GIT_WORK_TREE GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git init -q --bare -b "$CAPGO_GIT_BRANCH" "$GIT_MIRROR" || return 1',
    '  assert_mirror_clean || return 1',
    '  if g_net remote get-url origin >/dev/null 2>&1; then g_net remote set-url origin "$CAPGO_GIT_REPOSITORY_URL"; else g_net remote add origin "$CAPGO_GIT_REPOSITORY_URL"; fi',
    '}',
    'ensure_ws_repo() {',
    '  mkdir -p "$GIT_DIR" && chmod 700 "$GIT_DIR" || return 1',
    '  repair_scope_ownership "$GIT_DIR" || return 1',
    '  require_unlocked_scope "$GIT_DIR" || return 1',
    '  if [ ! -f "$GIT_DIR/HEAD" ]; then',
    '    g_ws init -q -b "$CAPGO_GIT_BRANCH" || return 1',
    '  fi',
    '  [ -f "$GIT_DIR/HEAD" ] || [ "$CREATED_FROM_PREV" = "1" ] || return 1',
    '}',
    'mark_active() {',
    // A previous-only path can be saved again after pruning. Check even when the merge conflicted.
    '  if [ "$CAPGO_DID_SWITCH" = "1" ]; then',
    '    if ! check_previous_leftovers "$PREV_DIR" "$PREV_TREE" "$GIT_DIR"; then',
    '      if [ ! -f "$GIT_DIR/MERGE_HEAD" ]; then restore_prev keep_edits; fi',
    '      return 1',
    '    fi',
    '  fi',
    '  write_metadata .switch-committed "$SCOPE_KEY" "$CAPGO_GIT_REPOSITORY_URL" "$CAPGO_GIT_BRANCH" || return 1',
    '  save_active "$SCOPE_KEY" "$CAPGO_GIT_REPOSITORY_URL" "$CAPGO_GIT_BRANCH"',
    '}',
    'sync_local_exclude() {',
    // Seed default ignores in the capgo-owned GIT_DIR/info/exclude without root reading workspace paths.
    String.raw`  run_as_capgo 'mkdir -p "$GIT_DIR/info" && if [ -e .gitignore ] || [ -L .gitignore ]; then : > "$GIT_DIR/info/exclude"; else printf "node_modules/\n.DS_Store\n" > "$GIT_DIR/info/exclude"; fi' || return 1`,
    '}',
  ]
  if (action === 'push') {
    return [
      ...common,
      // Root-owned state of a first push that has not been published: "<commit or -> <seed scope key or -> <seed commit or ->".
      'PENDING_COMMIT="-"; PENDING_KEY="-"; PENDING_SEED="-"; RESUME_COMMIT=""; RESUME_EXACT=0',
      'if [ -s "$SCOPE_PENDING" ]; then read -r PENDING_COMMIT PENDING_KEY PENDING_SEED < "$SCOPE_PENDING" || exit 1; fi',
      'write_scope_pending() {',
      '  printf "%s %s %s\\n" "$1" "$PENDING_KEY" "$PENDING_SEED" > "$SCOPE_PENDING.tmp" && mv -f "$SCOPE_PENDING.tmp" "$SCOPE_PENDING"',
      '}',
      // The target either holds nothing of its own yet, or still holds exactly the recorded unpublished commit.
      // Later workspace edits may join that commit only when the push still starts from the same branch and commit.
      'scope_accepts_first_push() {',
      '  scope_head=""',
      '  if [ -f "$GIT_DIR/HEAD" ]; then scope_head=$(g_ws rev-parse -q --verify HEAD 2>/dev/null || true); fi',
      '  if [ "$PENDING_COMMIT" = "-" ]; then',
      '    [ "$PENDING_KEY" = "-" ] || [ "$PENDING_KEY" = "$PREV_KEY" ] || return 1',
      '    scope_is_new && { [ -z "$scope_head" ] || [ "$scope_head" = "$PENDING_SEED" ]; }',
      '    return',
      '  fi',
      '  [ "$scope_head" = "$PENDING_COMMIT" ] || return 1',
      '  mirror_tip=$(g_net rev-parse -q --verify "refs/heads/$CAPGO_GIT_BRANCH" 2>/dev/null || true)',
      '  [ -z "$mirror_tip" ] || [ "$mirror_tip" = "$PENDING_COMMIT" ] || return 1',
      '  RESUME_COMMIT="$PENDING_COMMIT"',
      '  [ "$PENDING_KEY $PENDING_SEED" = "$PREV_KEY $(scope_ws "$PREV_DIR" rev-parse -q --verify HEAD 2>/dev/null)" ] || RESUME_EXACT=1',
      '}',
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
      // The scope HEAD is sandbox-writable, so its absence never proves that the target is new.
      '  if ! scope_accepts_first_push; then',
      '    echo "The workspace is currently on branch $PREV_BRANCH and this session already has local history for $CAPGO_GIT_BRANCH. Choose a new branch name or restore $CAPGO_GIT_BRANCH on the remote first."; exit 1',
      '  fi',
      '  CREATED_FROM_PREV=1',
      'elif [ -n "$PREV_DIR" ]; then',
      '  if ! scope_accepts_first_push; then',
      '    echo "The workspace currently holds files from another repository. Pull $CAPGO_GIT_BRANCH first before pushing to this cached repository."; exit 1',
      '  fi',
      'fi',
      // Record what this attempt creates; a failed attempt never deletes a scope or mirror that already existed.
      'OWN_SCOPE=0; [ -d "$GIT_DIR" ] || OWN_SCOPE=1',
      'OWN_MIRROR=0; [ -d "$GIT_MIRROR" ] || OWN_MIRROR=1',
      'cleanup_created() {',
      '  if [ "$CREATED_FROM_PREV" = "1" ]; then',
      '    if [ "$OWN_SCOPE" = "1" ]; then rm -rf "$NEW_SCOPE_DIR" && rm -f "$SCOPE_PENDING"; fi',
      // An existing mirror had no such ref, or only the recorded unpublished commit that the kept scope still holds.
      '    if [ "$OWN_MIRROR" = "1" ]; then rm -rf "$NEW_GIT_MIRROR"; else g_net update-ref -d "refs/heads/$CAPGO_GIT_BRANCH" 2>/dev/null; fi',
      '  fi',
      '  cleanup_capgo_temps',
      '}',
      'if [ ! -f "$SCOPE_PENDING" ] && scope_is_new; then : > "$SCOPE_PENDING" || exit 1; fi',
      'ensure_mirror || { cleanup_created; exit 1; }',
      'ensure_ws_repo || { cleanup_created; exit 1; }',
      'if [ "$CREATED_FROM_PREV" = "1" ] && [ -z "$RESUME_COMMIT" ]; then',
      // Seed the new branch from the active branch's HEAD so it shares history instead of creating an orphan commit.
      '  SAVED_GIT_DIR="$GIT_DIR"',
      '  GIT_DIR="$PREV_DIR"',
      '  export GIT_DIR',
      '  bundle_ws_to_capgo HEAD || { GIT_DIR="$SAVED_GIT_DIR"; export GIT_DIR; cleanup_created; exit 1; }',
      '  GIT_DIR="$SAVED_GIT_DIR"',
      '  export GIT_DIR',
      '  PENDING_KEY="$PREV_KEY"; PENDING_SEED="$bundle_tip"',
      '  write_scope_pending - || { cleanup_created; exit 1; }',
      '  g_ws bundle unbundle "$CAPGO_BUNDLE" >/dev/null 2>&1 || { cleanup_created; exit 1; }',
      '  g_ws update-ref "refs/heads/$CAPGO_GIT_BRANCH" "$bundle_tip" 2>/dev/null || { cleanup_created; exit 1; }',
      '  g_ws symbolic-ref HEAD "refs/heads/$CAPGO_GIT_BRANCH" 2>/dev/null || { cleanup_created; exit 1; }',
      '  g_ws read-tree "$bundle_tip" 2>/dev/null || { cleanup_created; exit 1; }',
      '  rm -f "$CAPGO_BUNDLE"',
      'fi',
      'sync_local_exclude || { cleanup_created; exit 1; }',
      'g_ws add -A || { cleanup_created; exit 1; }',
      'PREPARED_COMMIT=$(g_ws rev-parse -q --verify HEAD 2>/dev/null || true)',
      'if [ "$RESUME_EXACT" = "1" ]; then',
      '  if [ "$PREPARED_COMMIT" != "$RESUME_COMMIT" ] || ! g_ws diff --cached --quiet "$RESUME_COMMIT" 2>/dev/null; then',
      '    echo "An unfinished first push to $CAPGO_GIT_BRANCH holds an earlier snapshot of the workspace. Restore those files and push again, or choose a new branch name."; exit 1',
      '  fi',
      'elif [ ! -f "$GIT_DIR/MERGE_HEAD" ] && [ -n "$PREPARED_COMMIT" ] && g_ws diff --cached --quiet "$PREPARED_COMMIT" 2>/dev/null; then',
      '  echo "No changes to commit."',
      'else',
      // Take the new commit id from the summary of the commit command itself, because HEAD can move right after it.
      '  COMMIT_OUT=$(g_ws -c core.abbrev=40 commit -m "$CAPGO_GIT_MESSAGE") || { printf "%s\\n" "$COMMIT_OUT"; cleanup_created; exit 1; }',
      String.raw`  PREPARED_COMMIT=$(printf "%s\n" "$COMMIT_OUT" | LC_ALL=C sed -n '1s/^\[[^ ]* \(HEAD \)\{0,1\}\((root-commit) \)\{0,1\}\([0-9a-f]\{40\}\)\].*$/\3/p')`,
      '  [ -n "$PREPARED_COMMIT" ] || { echo "Could not read the prepared commit."; cleanup_created; exit 1; }',
      'fi',
      'if [ -f "$SCOPE_PENDING" ]; then write_scope_pending "$PREPARED_COMMIT" || { cleanup_created; exit 1; }; fi',
      'scope_to_mirror || { cleanup_created; exit 1; }',
      '[ -n "$MIRROR_COMMIT" ] || { echo "Missing prepared commit after scope-to-mirror."; cleanup_created; exit 1; }',
      '[ "$(g_net rev-parse --verify "refs/heads/$CAPGO_GIT_BRANCH" 2>/dev/null)" = "$MIRROR_COMMIT" ] || { echo "Prepared commit does not match mirror tip."; cleanup_created; exit 1; }',
      // When creating a new branch from an active workspace, require the remote ref to still be absent
      // (empty expected lease value) so a concurrent branch creation is rejected instead of overwritten.
      'if [ "$CREATED_FROM_PREV" = "1" ]; then',
      '  push_out=$(g_net push "--force-with-lease=refs/heads/$CAPGO_GIT_BRANCH:" origin "$MIRROR_COMMIT:refs/heads/$CAPGO_GIT_BRANCH" 2>&1) || { printf "%s\\n" "$push_out"; if printf "%s\\n" "$push_out" | grep -qE "\\[rejected\\]|non-fast-forward|fetch first|stale info"; then capgo_sync_line "PUSH_REJECTED"; fi; cleanup_created; exit 1; }',
      'else',
      '  push_out=$(g_net push origin "$MIRROR_COMMIT:refs/heads/$CAPGO_GIT_BRANCH" 2>&1) || { printf "%s\\n" "$push_out"; if printf "%s\\n" "$push_out" | grep -qE "\\[rejected\\]|non-fast-forward|fetch first"; then capgo_sync_line "PUSH_REJECTED"; fi; cleanup_created; exit 1; }',
      'fi',
      'rm -f "$SCOPE_PENDING"',
      'attach_scope_branch "$MIRROR_COMMIT" || true',
      'mark_active || exit 1',
      'printf "%s\\n" "$push_out"',
      'capgo_sync_line "COMMIT=$MIRROR_COMMIT"',
    ].join('\n')
  }
  return [
    ...common,
    'ensure_mirror || exit 1',
    'if [ -f "$GIT_DIR/MERGE_HEAD" ]; then echo "A merge is already in progress. Finish resolving the conflicted files and push to commit the merge."; capgo_sync_line "PENDING_MERGE"; exit 1; fi',
    // ls-remote tells an unreachable or unauthorized repository (failure) from a repository with
    // nothing pushed yet (no branches at all) and from a repository without this branch.
    'heads=$(g_net ls-remote --heads origin 2>&1) || { echo "$heads"; echo "Could not read the repository: check that the saved token can still read it."; exit 1; }',
    'if [ -z "$heads" ]; then capgo_sync_line "REMOTE_EMPTY"; exit 0; fi',
    'printf "%s\\n" "$heads" | cut -f2 | grep -qxF "refs/heads/$CAPGO_GIT_BRANCH" || { capgo_sync_line "BRANCH_MISSING"; exit 1; }',
    // Fetch the exact branch ref verified above (never a same-named tag).
    'g_net fetch -q --no-tags origin "+refs/heads/$CAPGO_GIT_BRANCH:refs/heads/$CAPGO_GIT_BRANCH" 2>&1 || exit 1',
    'rm -f "$SCOPE_PENDING" || exit 1',
    // Probing an empty or missing remote branch must not leave a cached scope that blocks its first push.
    'ensure_ws_repo || exit 1',
    'sync_local_exclude || exit 1',
    'LOCAL_HEAD=$(g_ws rev-parse -q --verify HEAD 2>/dev/null || true)',
    'mirror_to_scope || exit 1',
    `PULL_HEAD=$(g_net rev-parse --verify "refs/heads/$CAPGO_GIT_BRANCH" 2>/dev/null) || { echo "Could not resolve the branch tip after sync."; exit 1; }`,
    // An unborn HEAD on another branch must not let the checkout below move a saved branch that has its own commits.
    'if [ -z "$LOCAL_HEAD" ] && g_ws show-ref --verify --quiet "refs/heads/$CAPGO_GIT_BRANCH" && ! g_ws merge-base --is-ancestor "refs/heads/$CAPGO_GIT_BRANCH" "$PULL_HEAD" 2>/dev/null; then',
    '  echo "The local branch $CAPGO_GIT_BRANCH has commits that are not on the remote, but the workspace HEAD is on a branch without commits. Switch back to $CAPGO_GIT_BRANCH, then pull again."; exit 1',
    'fi',
    // Never overwrite untracked ignored local files (including file/directory ancestor/descendant collisions
    // and filenames with quotes or non-UTF-8 bytes) by comparing raw NUL-delimited Git path lists.
    'CAPGO_IGNORED="$GIT_BASE/.capgo-ignored-$SCOPE_KEY"; CAPGO_TARGETS="$GIT_BASE/.capgo-target-files-$SCOPE_KEY"',
    'if ! g_ws ls-files -z --others --ignored --exclude-standard 2>/dev/null > "$CAPGO_IGNORED"; then echo "Could not list ignored workspace files."; exit 1; fi',
    'if [ -n "$PREV_DIR" ] && [ -f "$PREV_DIR/HEAD" ]; then',
    '  prev_ignored="$GIT_BASE/.capgo-prev-ignored-$$"',
    '  if ! scope_ws "$PREV_DIR" ls-files -z --others --ignored --exclude-standard 2>/dev/null > "$prev_ignored"; then rm -f "$prev_ignored"; echo "Could not list ignored files from the previous branch."; exit 1; fi',
    '  cat "$prev_ignored" >> "$CAPGO_IGNORED" || { rm -f "$prev_ignored"; exit 1; }',
    '  rm -f "$prev_ignored"',
    'fi',
    'CAPGO_TARGETS_PART="$GIT_BASE/.capgo-target-part-$SCOPE_KEY"',
    'if [ -s "$CAPGO_IGNORED" ]; then',
    '  if ! g_ws ls-tree -z -r --name-only "$PULL_HEAD" 2>/dev/null > "$CAPGO_TARGETS"; then echo "Could not read remote file list for pull."; exit 1; fi',
    '  if g_ws rev-parse -q --verify HEAD >/dev/null 2>&1; then',
    '    if ! g_ws ls-tree -z -r --name-only HEAD 2>/dev/null > "$CAPGO_TARGETS_PART"; then echo "Could not read local file list for pull."; exit 1; fi',
    '    cat "$CAPGO_TARGETS_PART" >> "$CAPGO_TARGETS" || { rm -f "$CAPGO_TARGETS_PART"; exit 1; }',
    '    rm -f "$CAPGO_TARGETS_PART"',
    '  fi',
    `  collisions=$("\${CAPGO_PRUNE_NODE:-node}" -e '${IGNORED_COLLISION_NODE}' "$CAPGO_IGNORED" "$CAPGO_TARGETS") || exit 1`,
    '  rm -f "$CAPGO_IGNORED" "$CAPGO_TARGETS"',
    '  if [ -n "$collisions" ]; then echo "Pull aborted to avoid overwriting ignored local files:"; printf "%s\\n" "$collisions"; exit 1; fi',
    'else',
    '  rm -f "$CAPGO_IGNORED"',
    'fi',
    'restore_prev() {',
    '  if [ "$CAPGO_DID_SWITCH" = "1" ]; then',
    '    if [ ! -f "$PREV_DIR/HEAD" ]; then echo "Could not restore previous branch $PREV_BRANCH: its workspace metadata is unavailable."; return; fi',
    '    if ! prune_switch_target "$GIT_DIR" "$PREV_DIR" "$PREV_TREE" "$PULL_HEAD" "$LOCAL_HEAD"; then',
    '      echo "Could not prune partial files from the branch switch.";',
    '      return',
    '    fi',
    '    if [ "$1" = keep_edits ]; then',
    '      require_unlocked_scope "$PREV_DIR" && restore_missing "$PREV_DIR" "$PREV_TREE" || return 1',
    '    elif ! restore_scope_files "$PREV_DIR" "$PREV_TREE"; then',
    '      echo "Could not restore previous branch $PREV_BRANCH automatically because local files are blocking checkout; move or remove the conflicting files and retry."',
    '      return 1',
    '    fi',
    '    save_active "$PREV_KEY" "$PREV_URL" "$PREV_BRANCH" || return 1',
    '  fi',
    '}',
    // Transitioning cleanly from a previously active scope: persist a switch journal first so even
    // a SIGKILL mid-switch can restore both the previous scope's files and active metadata.
    // The journal also records the tree that lists the pruned files and the target commits (remote, then local),
    // so recovery never depends on a scope index.
    'if [ -n "$PREV_DIR" ]; then',
    '  prune_prev_list="$GIT_BASE/.capgo-prune-prev-$$"',
    '  require_unlocked_scope "$PREV_DIR" || exit 1',
    '  if ! PREV_TREE=$(scope_ws "$PREV_DIR" write-tree 2>/dev/null) || ! scope_ws "$PREV_DIR" --no-replace-objects ls-tree -r -z "$PREV_TREE" 2>/dev/null > "$prune_prev_list"; then rm -f "$prune_prev_list"; echo "Could not list files from the previous branch before switching."; exit 1; fi',
    // The index may have changed since the first clean check. Prune only a tree that is committed and matches the workspace now.
    '  if ! PREV_DIRTY=$(scope_ws "$PREV_DIR" status --porcelain 2>/dev/null) || [ -n "$PREV_DIRTY" ] || [ "$(scope_ws "$PREV_DIR" rev-parse -q --verify "HEAD^{tree}" 2>/dev/null)" != "$PREV_TREE" ]; then',
    '    rm -f "$prune_prev_list"; echo "The workspace changed while switching from branch $PREV_BRANCH. Push or clean the changes before switching to $CAPGO_GIT_BRANCH."; exit 1',
    '  fi',
    // Target trees for the gitlink check: the remote commit and, for a cached branch, the local one.
    '  prune_pull="$GIT_BASE/.capgo-prune-all-$$"; prune_local="$GIT_BASE/.capgo-prune-targets-$$"',
    '  if ! g_ws --no-replace-objects ls-tree -r -z "$PULL_HEAD" > "$prune_pull" || ! g_ws --no-replace-objects ls-tree -r -z "${LOCAL_HEAD:-$PULL_HEAD}" > "$prune_local"; then echo "Could not list files of $CAPGO_GIT_BRANCH before switching."; exit 1; fi',
    // No target files exist yet. A failed prune must never remove an edit that happens to match the target.
    '  write_metadata .switch-in-progress "$PREV_KEY" "" "$PREV_URL" "$PREV_BRANCH" "$PREV_TREE" || exit 1',
    '  if ! prune_nul switch "$PREV_DIR" "$PREV_TREE" "$prune_prev_list" "$prune_pull" "$prune_local" 2> "$GIT_BASE/.capgo-prune-err-$$"; then',
    '    prune_err="$GIT_BASE/.capgo-prune-err-$$"',
    '    rm -f "$prune_prev_list"',
    '    if [ ! -d "$PWD.capgo-prune" ] && require_unlocked_scope "$PREV_DIR" && restore_missing "$PREV_DIR" "$PREV_TREE"; then rm -f "$GIT_BASE/.switch-in-progress"; fi',
    '    echo "Could not prune files from the previous branch before switching:"',
    '    if [ -f "$prune_err" ]; then',
    '      sed "1d" "$prune_err" | while IFS= read -r p || [ -n "$p" ]; do [ -n "$p" ] && printf "  %s\\n" "$p"; done',
    '    fi',
    '    rm -f "$prune_err"',
    '    exit 1',
    '  fi',
    '  rm -f "$GIT_BASE/.capgo-prune-err-$$"',
    '  rm -f "$prune_prev_list"',
    '  write_metadata .switch-in-progress "$PREV_KEY" "$SCOPE_KEY" "$PREV_URL" "$PREV_BRANCH" "$PREV_TREE" "$PULL_HEAD" "$LOCAL_HEAD" || exit 1',
    '  CAPGO_DID_SWITCH=1',
    '  prepare_scope_gitdir "$GIT_DIR" || { restore_prev; exit 1; }',
    // Restore from the local tip before merging. An existing empty index can mean intentional staged deletions.
    'elif [ -n "$LOCAL_HEAD" ] && [ ! -e "$GIT_DIR/index" ]; then',
    '  restore_missing "$GIT_DIR" "$LOCAL_HEAD" || exit 1',
    'fi',
    'if [ -z "$LOCAL_HEAD" ]; then',
    // A fresh sandbox: check out the branch without -f and with --no-overwrite-ignore so local files are never overwritten.
    '  g_ws checkout -q --no-overwrite-ignore -B "$CAPGO_GIT_BRANCH" "$PULL_HEAD" 2>&1 || { restore_prev; exit 1; }',
    'elif [ "$LOCAL_HEAD" != "$PULL_HEAD" ]; then',
    '  if [ "$CAPGO_DID_SWITCH" = "1" ]; then g_ws read-tree "$LOCAL_HEAD" && g_ws checkout-index -a || { restore_prev; exit 1; }; fi',
    // If a conflicted target cannot become active yet, the journal stays and the next sync rolls it forward.
    // --allow-unrelated-histories lets a fresh workspace that committed before pulling merge with a repo initialized with a README.
    '  g_ws merge --no-edit --allow-unrelated-histories "$PULL_HEAD" 2>&1 || { if [ -f "$GIT_DIR/MERGE_HEAD" ]; then mark_active || true; echo "Conflicted files:"; g_ws diff --name-only --diff-filter=U; capgo_sync_line "MERGE_CONFLICT"; else restore_prev; fi; exit 1; }',
    'else',
    '  if [ "$CAPGO_DID_SWITCH" = "1" ]; then',
    '    g_ws read-tree "$PULL_HEAD" 2>/dev/null || { restore_prev; exit 1; }',
    '    g_ws checkout-index -a 2>/dev/null || { restore_prev; exit 1; }',
    '  elif ! g_ws diff-files --quiet 2>/dev/null; then',
    '    g_ws update-index -q --refresh 2>/dev/null || { restore_prev; exit 1; }',
    '  fi',
    'fi',
    // The merge above starts from the commit HEAD points to, even when HEAD is detached or on another local branch.
    // Move the saved branch only now that HEAD holds both the local commits and the remote tip.
    'PULLED_COMMIT=$(g_ws rev-parse --verify HEAD) || { restore_prev; exit 1; }',
    'attach_scope_branch "$PULLED_COMMIT" || { restore_prev; echo "Could not reattach the workspace to $CAPGO_GIT_BRANCH. Local commits were kept."; exit 1; }',
    'mark_active || exit 1',
    'capgo_sync_line "COMMIT=$PULLED_COMMIT"',
  ].join('\n')
}

/**
 * Restores any scope switch interrupted by SIGKILL/timeout and always restores sandbox user
 * ownership (even if recovery fails due to an obstruction) when the sync script's EXIT trap could not run.
 */
export function buildRepairWorkspaceOwnershipScript(): string {
  return [
    `[ ! -L ${TERMINAL_WORKSPACE_ROOT} ] && [ -d ${TERMINAL_WORKSPACE_ROOT} ] && cd ${TERMINAL_WORKSPACE_ROOT} || exit 0`,
    `finish() { rc=$?; cleanup_capgo_temps; chown -R -h -P ${TERMINAL_SANDBOX_USER}:${TERMINAL_SANDBOX_USER} ${TERMINAL_WORKSPACE_ROOT} 2>/dev/null || true; exit $rc; }`,
    'trap finish EXIT',
    `GIT_BASE="\${CAPGO_GIT_DIR:-${TERMINAL_GIT_DIR}}"; GIT_WORK_TREE="$PWD"; export GIT_WORK_TREE`,
    'SCOPE_KEY=$(cat "$GIT_BASE/.active-key" 2>/dev/null || true)',
    'GIT_DIR=""',
    'if [ -n "$SCOPE_KEY" ] && [ -d "$GIT_BASE/scopes/$SCOPE_KEY" ]; then GIT_DIR="$GIT_BASE/scopes/$SCOPE_KEY"; export GIT_DIR; fi',
    'CAPGO_BUNDLE=""; CAPGO_IGNORED=""; CAPGO_TARGETS=""; CAPGO_TARGETS_PART=""',
    GIT_HELPERS,
    'store_git_auth',
    PRUNE_NUL_HELPER,
    // Repair uses a shorter lock wait: sync holds the authoritative 60s flock; repair is best-effort on startup.
    'ensure_git_base_layout || exit 0',
    'acquire_git_base_lock 10 || exit 0',
    'pin_legacy_fetch || { echo "Cannot verify the interrupted switch fetch. The workspace and journal were kept."; exit 1; }',
    'repair_all_scopes_ownership || exit 1',
    'if [ -f "$GIT_BASE/.switch-committed" ] || [ -f "$GIT_BASE/.switch-in-progress" ]; then',
    '  GIT_MIRROR="$GIT_BASE/mirrors/$(cat "$GIT_BASE/.active-key" 2>/dev/null || true)"; export GIT_MIRROR',
    ...recoverInterruptedSwitchLines('repair'),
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

export function summarizeGitSync(action: GitSyncAction, exitCode: number, rawOutput: string, token: string, syncNonce: string): GitSyncResult {
  const output = scrubGitOutput(rawOutput, token)
  const lines = output.split('\n')
  const syncPrefix = `CAPGO_GIT_SYNC:${syncNonce}:`
  const hasSyncMarker = (marker: string) => lines.some(line => line.trim() === `${syncPrefix}${marker}`)
  const commit = lines
    .map(line => new RegExp(`^${syncPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}COMMIT=([0-9a-f]{7,64})$`).exec(line.trim())?.[1])
    .find(Boolean)
  const clean = lines.filter(line => !line.startsWith('CAPGO_GIT_SYNC:') && !line.startsWith('CAPGO_GIT_')).join('\n').trim()
  const missingVerifiedResult = { ok: false, action, status: 'failed' as const, output: clean || 'Sync finished without a verified result.' }
  if (exitCode === 0 && hasSyncMarker('REMOTE_EMPTY'))
    return { ok: true, action, status: 'remote_empty', output: clean }
  if (hasSyncMarker('BRANCH_MISSING'))
    return { ok: false, action, status: 'branch_missing', output: clean || 'The repository has no branch with this name. Push to create it, or save another branch in the Capgo console.' }
  if (hasSyncMarker('PUSH_REJECTED'))
    return { ok: false, action, status: 'push_rejected', output: clean }
  if (hasSyncMarker('PENDING_MERGE'))
    return { ok: false, action, status: 'pending_merge', output: clean }
  if (hasSyncMarker('MERGE_CONFLICT'))
    return { ok: false, action, status: 'merge_conflict', output: clean }
  if (exitCode !== 0)
    return { ok: false, action, status: 'failed', output: clean }
  if (action === 'push' && !commit)
    return missingVerifiedResult
  if (action === 'pull' && !commit)
    return missingVerifiedResult
  return { ok: true, action, commit, status: action === 'push' ? 'pushed' : 'pulled', output: clean }
}
