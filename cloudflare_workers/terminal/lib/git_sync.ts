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

const RECOVERY_ADVICE = 'Back up your local files, commits and any conflict resolution, then pull again in a fresh workspace and reapply your changes.'

// Run as capgo. Reproduce checkout from the recorded tree in an empty worktree, so attributes
// survive pruning without relying on the live index. Only hashes go back to root:
// one line per file with the checkout hash, plus the hash of the current workspace bytes when they
// differ but Git still converts them to the recorded blob (the same rule git status uses).
// A workspace .gitattributes that the recorded tree does not have (untracked or ignored) applies too, as in Git.
// An optional second tree names the commit that is checked out now: its .gitattributes files are not local rules.
const CHECKOUT_HASHES_NODE = String.raw`
const fs=require("fs"),{execFileSync}=require("child_process");
const entries=fs.readFileSync(0,"latin1").split("\0").filter(e=>e.startsWith("100"));
const tmp=fs.mkdtempSync(require("os").tmpdir()+"/capgo-checkout-");
const tree=tmp+"/tree";
fs.mkdirSync(tree);
const git=(args,input,stderr="inherit",cwd=tree)=>execFileSync("git",["--no-replace-objects","-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false",...args],{
  cwd,env:{...process.env,GIT_INDEX_FILE:tmp+"/index",GIT_WORK_TREE:cwd},input,encoding:"latin1",stdio:["pipe","pipe",stderr]
});
const lines=[],changed=[];
// Copies a workspace file, so that the hashed bytes are the bytes Git checks below.
function copy(path,name){
  try{
    const file=Buffer.from(path,"latin1");
    if(!fs.lstatSync(file).isFile())return false;
    fs.copyFileSync(file,Buffer.from(tmp+"/"+name,"latin1"));
    return true;
  }catch{return false}
}
// Leaves the last tree in the index.
function readRules(trees){
  return new Set(trees.flatMap(tree=>{
    git(["read-tree",tree]);
    return git(["ls-files","-z","--",":(glob)**/.gitattributes"]).split("\0");
  }));
}
function copyLocalRules(tracked){
  const dirs=new Set([""]);
  for(const entry of entries){
    const path=entry.slice(entry.indexOf("\t")+1);
    for(let i=path.lastIndexOf("/");i>0&&!dirs.has(path.slice(0,i+1));i=path.lastIndexOf("/",i-1))dirs.add(path.slice(0,i+1));
  }
  for(const dir of dirs){
    const rules=dir+".gitattributes";
    if(tracked.has(rules)||!fs.existsSync(Buffer.from(rules,"latin1")))continue;
    fs.mkdirSync(Buffer.from(tree+"/"+dir,"latin1"),{recursive:true});
    copy(rules,"tree/"+rules);
  }
}
// Keeps the changed files that Git finds clean against the recorded index. A failing clean filter accepts none.
function accept(files){
  if(!files.length)return;
  const at=f=>Buffer.from(tree+"/"+f.path,"latin1");
  for(const f of files){
    fs.mkdirSync(Buffer.from((tree+"/"+f.path).replace(/\/[^/]*$/,""),"latin1"),{recursive:true});
    fs.renameSync(tmp+"/"+f.name,at(f));
  }
  let dirty;
  try{
    git(["update-index","-q","--ignore-missing","--refresh"],"","ignore");
    dirty=new Set(git(["diff-files","-z","--name-only","--diff-filter=M"],"","ignore").split("\0"));
  }catch{}
  for(const f of files){
    if(dirty&&!dirty.has(f.path))lines[f.line]+=" "+f.hash;
    else fs.unlinkSync(at(f));
  }
}
try{
  copyLocalRules(readRules([process.argv[2],process.argv[1]].filter(Boolean)));
  const autocrlf=git(["config","--default","false","--get","core.autocrlf"]).trim();
  for(let i=0;i<entries.length;i+=128){
    const batch=entries.slice(i,i+128);
    const paths=batch.map(e=>e.slice(e.indexOf("\t")+1));
    const input=Buffer.from(paths.join("\0")+"\0","latin1");
    // Avoid a second checkout for ordinary files without transformations.
    if(autocrlf==="false"&&!git(["check-attr","-z","--all","--stdin"],input)){
      for(const entry of batch)lines.push(entry.slice(0,entry.indexOf("\t")).split(" ")[2]);
      continue;
    }
    const files=git(["checkout-index","--temp","-z","--stdin"],input).split("\0");
    const names=paths.map((path,j)=>{
      const tab=files[j].indexOf("\t");
      if(tab<0||files[j].slice(tab+1)!==path)throw Error("Unexpected checkout path");
      return "tree/"+files[j].slice(0,tab);
    });
    const copies=paths.map((path,j)=>({path,name:"copy-"+(i+j),line:i+j})).filter(f=>copy(f.path,f.name));
    const hashes=git(["hash-object","--no-filters","--",...names,...copies.map(f=>f.name)],"","inherit",tmp).trim().split("\n");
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
// The holding directory is root-owned but readable: after an interruption it can hold the only copy of a late save.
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
let interrupted=false;
const holding=rootPath+".capgo-prune", held=holding+"/file", original=holding+"/path";
const rollback=process.argv[1]==="rollback";
const chunk=Buffer.alloc(64*1024);
const targets=process.argv.slice(2).map(f=>new Set(split(fs.readFileSync(f),0).map(e=>e.toString("hex"))));
const blobHash=size=>require("crypto").createHash("sha1").update("blob "+size+"\0");
// Reads at explicit positions, so the descriptor offset stays at the start.
function fileOid(fd,size){
  const hash=blobHash(size);
  for(let at=0;at<Number(size);){
    const n=fs.readSync(fd,chunk,0,Math.min(chunk.length,Number(size)-at),at);
    if(!n)return "";
    hash.update(chunk.subarray(0,n));
    at+=n;
  }
  return hash.digest("hex");
}
function matches(mode,oids){
  const st=fs.lstatSync(held,{bigint:true});
  if(st.isSymbolicLink()){
    if(mode!=="120000")return false;
    const link=fs.readlinkSync(held,{encoding:"buffer"});
    return oids.includes(blobHash(link.length).update(link).digest("hex"))&&st;
  }
  if(!st.isFile()||mode!==((st.mode&0o100n)?"100755":"100644"))return false;
  const fd=fs.openSync(held,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{return oids.includes(fileOid(fd,st.size))&&unchanged(st,fs.fstatSync(fd,{bigint:true}))&&st}
  finally{fs.closeSync(fd)}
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
    if(mode==="160000"){if(removeGitlink(base,raw,entry))removeEmptyParents(parts,fds);return}
    if(fs.lstatSync(base).isDirectory()){
      if(!rollback)failed.push(raw);
      return;
    }
    fs.writeFileSync(original,raw);
    fs.renameSync(base,held);
    let clean;
    try{
      clean=matches(mode,oids);
      if(clean&&!unchanged(clean,fs.lstatSync(held,{bigint:true})))clean=false;
    }finally{if(!clean)restore(base)}
    if(!clean){if(!rollback)failed.push(raw);return}
    removeChecked(base,clean,raw,oids);
    removeEmptyParents(parts,fds);
  }catch(e){
    if(!rollback||e.code!=="ENOENT")failed.push(raw);
  }finally{
    for(const fd of fds.slice(1))fs.closeSync(fd);
    process.chdir(linuxFd?"/proc/self/fd/"+rootFd:rootPath);
  }
}
// Rename cannot revoke an open writer. Keep the inode readable across unlink and
// check it afterwards (unlink itself changes ctime). Hash it again, because a writer
// can keep the size and restore the timestamp. Writes after this check require cooperation
// from the writer or filesystem isolation.
function removeChecked(base,clean,raw,oids){
  if(clean.isSymbolicLink()){fs.unlinkSync(held);return}
  const fd=fs.openSync(held,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    fs.unlinkSync(held);
    const end=fs.fstatSync(fd,{bigint:true});
    if(clean.size===end.size&&clean.mtimeNs===end.mtimeNs&&clean.mode===end.mode&&oids.includes(fileOid(fd,end.size)))return;
    interrupted=true;
    const out=fs.openSync(held,"wx",Number(end.mode&0o777n));
    try{
      fs.fchownSync(out,Number(end.uid),Number(end.gid));
      for(let left=Number(end.size);left>0;){
        const n=fs.readSync(fd,chunk,0,Math.min(chunk.length,left));
        if(!n)throw Error("File changed during prune");
        fs.writeFileSync(out,chunk.subarray(0,n));
        left-=n;
      }
    }finally{fs.closeSync(out)}
    restore(base);
    failed.push(raw);
  }finally{fs.closeSync(fd)}
}
function pending(){
  try{fs.lstatSync(held);return true}catch(e){if(e.code!=="ENOENT")throw e;return false}
}
{
  const entries=split(fs.readFileSync(0),0);
  const hashes=fs.readFileSync(3,"latin1").split("\n").filter(Boolean);
  if(hashes.length!==entries.filter(e=>e.subarray(0,3).toString()==="100").length||hashes.some(h=>!/^[0-9a-f]{40}( [0-9a-f]{40})?$/.test(h)))throw Error("Invalid checkout hashes");
  let index=0;
  fs.mkdirSync(holding);
  fs.chmodSync(holding,0o755);
  for(const entry of entries){
    const tab=entry.indexOf(9);
    const [mode,type,oid]=entry.subarray(0,tab).toString().split(" ");
    if(tab<0||type!==(mode==="160000"?"commit":"blob"))throw Error("Unsupported Git tree entry");
    const expected=mode.startsWith("100")?hashes[index++].split(" "):[oid];
    visit(entry.subarray(tab+1),mode,expected,entry);
    if(failed.length)break;
  }
}
if(!interrupted&&!pending()){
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
  // Git lists a nested repository as one directory entry. With "directories", such an entry counts too.
  'const directories=process.argv[1]==="directories";',
  'const left=[...new Set(read(0))].filter(p=>{if(keep.has(p))return false;try{return !linked(p)&&(!fs.lstatSync(at(p)).isDirectory()||directories)}catch(e){if(e.code==="ENOENT"||e.code==="ENOTDIR")return false;throw e}});',
  'if(left.length){console.log("These files changed during the switch and are still in the workspace:");for(const p of left)process.stdout.write(at("  "+p+"\\n"));process.exitCode=1}',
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

// Describes one workspace path as "mode oid" of its raw bytes, "160000" for a directory, or an error code.
const WORKSPACE_ENTRY_NODE = String.raw`
const fs=require("fs"),{createHash}=require("crypto");
const list=fs.readFileSync(0,"latin1").split("\0").filter(Boolean).map(e=>[e.slice(0,e.indexOf("\t")).split(" "),e.slice(e.indexOf("\t")+1)]);
const oid=b=>createHash("sha1").update("blob "+b.length+"\0").update(b).digest("hex");
const fileMode=mode=>mode&0o100?"100755 ":"100644 ";
function describe(name){
  const path=Buffer.from(name,"latin1");
  try{
    const st=fs.lstatSync(path);
    if(st.isDirectory())return "160000";
    if(st.isSymbolicLink())return "120000 "+oid(fs.readlinkSync(path,{encoding:"buffer"}));
    return st.isFile()?fileMode(st.mode)+oid(fs.readFileSync(path)):"other";
  }catch(e){return e.code}
}
`

// Compares the workspace with the ls-tree entries (stdin) and their checkout hashes (fd 3).
const VERIFY_CHECKOUT_NODE = String.raw`${WORKSPACE_ENTRY_NODE}
const hashes=fs.readFileSync(3,"latin1").split("\n");
let index=0;
const wrong=list.filter(([[mode,,blob],name])=>{
  const expected=mode==="160000"?[mode]:mode==="120000"?[mode+" "+blob]:hashes[index++].split(" ").map(h=>fileMode(parseInt(mode,8))+h);
  return !expected.includes(describe(name));
});
if(wrong.length){
  console.log("These files do not match the pulled commit:");
  for(const [,name] of wrong.slice(0,20))process.stdout.write(Buffer.from("  "+name+"\n","latin1"));
  if(wrong.length>20)console.log("  and "+(wrong.length-20)+" more");
  process.exitCode=1;
}
`

// Regular files with the same ls-tree entry in both commits (stdin and fd 3).
const SHARED_FILES_NODE = [
  'const fs=require("fs"),read=f=>fs.readFileSync(f,"latin1").split("\\0");',
  'const other=new Set(read(3));',
  'process.stdout.write(Buffer.from(read(0).filter(e=>e.startsWith("100")&&other.has(e)).map(e=>e+"\\0").join(""),"latin1"));',
].join('')

// Of the shared entries (stdin), selects those whose workspace file still equals the checkout of the previous commit
// (hashes on fd 4) and not that of the pulled commit (fd 3). Prints the entries and writes their names to fd 5.
const STALE_CHECKOUT_NODE = String.raw`${WORKSPACE_ENTRY_NODE}
const pulled=fs.readFileSync(3,"latin1").split("\n"),previous=fs.readFileSync(4,"latin1").split("\n");
const stale=list.filter(([[mode],name],i)=>{
  const found=describe(name),equals=line=>line.split(" ").some(h=>fileMode(parseInt(mode,8))+h===found);
  return !equals(pulled[i])&&equals(previous[i]);
});
process.stdout.write(Buffer.from(stale.map(([entry,name])=>entry.join(" ")+"\t"+name+"\0").join(""),"latin1"));
fs.writeFileSync(5,Buffer.from(stale.map(([,name])=>name+"\0").join(""),"latin1"));
`

// One hash over the index entries, the target tree (both stdin), the untracked names (fd 3) and the contents of all listed paths.
const WORKSPACE_STATE_NODE = String.raw`${WORKSPACE_ENTRY_NODE}
const state=createHash("sha1").update(fs.readFileSync(3));
for(const [entry,name] of list)state.update(JSON.stringify([entry,name,describe(name)]));
console.log(state.digest("hex"));
`

const PRUNE_NUL_HELPER = [
  'scope_ws() {',
  '  scope_dir="$1"',
  '  shift',
  '  ( export GIT_DIR="$scope_dir"; g_ws "$@" )',
  '}',
  // Scope, recorded tree, ls-tree file, then optionally the commit that is checked out now.
  // Writes the expected workspace hashes of its regular files to $hashes.
  'checkout_hashes() {',
  '  hashes="$GIT_BASE/.capgo-prune-hashes-$$"',
  `  ( export GIT_DIR="$1"; run_as_capgo 'exec "$@"' "\${CAPGO_PRUNE_NODE:-node}" -e '${CHECKOUT_HASHES_NODE}' "$2" "$4" ) < "$3" > "$hashes"`,
  '}',
  // Mode, scope, recorded tree, ls-tree file, then optional gitlink targets.
  'prune_nul() {',
  '  prune_mode="$1"; prune_list="$4"',
  '  checkout_hashes "$2" "$3" "$prune_list" || return 1',
  '  shift 4; set -- "$prune_mode" "$@"',
  '  prune_hashed "$prune_list" "$@"',
  '}',
  // ls-tree file whose expected hashes are in $hashes, mode, then optional gitlink targets.
  'prune_hashed() {',
  '  prune_list="$1"; shift',
  `  "\${CAPGO_PRUNE_NODE:-node}" -e '${PRUNE_NODE_CORE}' "$@" < "$prune_list" 3< "$hashes"`,
  '}',
  // Compare with the recorded tree itself. Index flags and cached stat data cannot prove a file is unchanged.
  'prune_scope_checked_out() {',
  '  prune_all="$GIT_BASE/.capgo-prune-all-$$"',
  '  scope_ws "$1" --no-replace-objects ls-tree -r -z "$2" > "$prune_all" || return 1',
  '  prune_nul rollback "$1" "$2" "$prune_all"',
  '}',
  'check_leftovers() {',
  `  run_as_capgo 'exec "$@"' "\${CAPGO_PRUNE_NODE:-node}" -e '${LEFTOVER_NODE}' "$3" < "$1" 3< "$2"`,
  '}',
  // Files of the previous tree ($1 scope, $2 tree) that are back in the workspace but not in the target index ($3 scope).
  'check_previous_leftovers() {',
  '  previous_paths="$GIT_BASE/.capgo-prune-prev-$$"; target_index="$GIT_BASE/.capgo-prune-targets-$$"',
  '  scope_ws "$1" --no-replace-objects ls-tree -r -z --name-only "$2" > "$previous_paths" || return 1',
  '  scope_ws "$3" ls-files -z > "$target_index" || return 1',
  '  check_leftovers "$previous_paths" "$target_index"',
  '}',
  // Lists untracked files without the sandbox-writable settings, info/exclude or untracked cache of the scope ($1).
  // Without a .gitignore, sync_local_exclude hides the same two names.
  'untracked_files() {',
  '  untracked_dir="$1"; shift',
  '  [ -e .gitignore ] || [ -L .gitignore ] || set -- "$@" -x node_modules/ -x .DS_Store',
  '  scope_ws "$untracked_dir" -c core.ignoreCase=false ls-files --others --exclude-per-directory=.gitignore "$@"',
  '}',
  'scope_changes() {',
  '  scope_ws "$1" status --porcelain --untracked-files=no && untracked_files "$1"',
  '}',
  // Files that reached the workspace or the target index during the switch belong to neither branch.
  // Files that the previous branch ignored are in known_files and stay allowed. The commit or merge result holds all others.
  'check_arrivals() {',
  '  arrivals="$GIT_BASE/.capgo-prune-new-$$"',
  '  untracked_files "$GIT_DIR" -z > "$arrivals" && check_leftovers "$arrivals" "$known_files" directories || return 1',
  '  expected_tree=HEAD; expected_paths=/dev/null',
  '  if [ -f "$GIT_DIR/AUTO_MERGE" ] && [ -f "$GIT_DIR/MERGE_HEAD" ]; then expected_tree=AUTO_MERGE',
  // Older Git and strategies such as pull.twohead=resolve record no merge result. Then allow only paths of either side.
  '  elif [ -f "$GIT_DIR/MERGE_HEAD" ]; then',
  '    expected_paths="$GIT_BASE/.capgo-prune-all-$$"',
  '    g_ws --no-replace-objects ls-tree -r -z --name-only "$PULL_HEAD" > "$expected_paths" || return 1',
  '  fi',
  '  g_ws diff-index --cached -z --name-only --diff-filter=A "$expected_tree" -- > "$arrivals" && check_leftovers "$arrivals" "$expected_paths" directories',
  '}',
  // Git can exit 0 after it failed to write a file. Compare raw bytes with a fresh checkout of the commit ($1), so
  // converted files pass and the sandbox-writable index is not trusted.
  'verify_checkout() {',
  '  checked_out="$GIT_BASE/.capgo-prune-all-$$"',
  '  scope_ws "$GIT_DIR" --no-replace-objects ls-tree -r -z "$1" > "$checked_out" && checkout_hashes "$GIT_DIR" "$1" "$checked_out" || return 1',
  `  run_as_capgo 'exec "$@"' "\${CAPGO_PRUNE_NODE:-node}" -e '${VERIFY_CHECKOUT_NODE}' < "$checked_out" 3< "$hashes"`,
  '}',
  // A merge from commit $1 to $2 does not rewrite a file whose blob is unchanged, even if other .gitattributes rules now
  // apply to it. Check such files out again. Any other file stays as it is for verify_checkout to report.
  // The workspace already has the rules of $2. Those that $1 does not track never applied to the files of $1.
  'refresh_converted_files() {',
  `  if g_ws --no-replace-objects diff-tree -r --quiet "$1" "$2" -- ':(glob)**/.gitattributes'; then return 0; fi`,
  '  refresh_a="$GIT_BASE/.capgo-prune-all-$$"; refresh_b="$GIT_BASE/.capgo-prune-prev-$$"',
  '  refresh_shared="$GIT_BASE/.capgo-prune-targets-$$"; refresh_names="$GIT_BASE/.capgo-restore-z-$$"',
  '  g_ws --no-replace-objects ls-tree -r -z "$1" > "$refresh_a" && g_ws --no-replace-objects ls-tree -r -z "$2" > "$refresh_b" || return 1',
  `  run_as_capgo 'exec "$@"' "\${CAPGO_PRUNE_NODE:-node}" -e '${SHARED_FILES_NODE}' < "$refresh_b" 3< "$refresh_a" > "$refresh_shared" || return 1`,
  '  checkout_hashes "$GIT_DIR" "$2" "$refresh_shared" && mv -f "$hashes" "$refresh_a" && checkout_hashes "$GIT_DIR" "$1" "$refresh_shared" "$2" || return 1',
  `  run_as_capgo 'exec "$@"' "\${CAPGO_PRUNE_NODE:-node}" -e '${STALE_CHECKOUT_NODE}' < "$refresh_shared" 3< "$refresh_a" 4< "$hashes" > "$refresh_b" 5> "$refresh_names" || return 1`,
  '  [ -s "$refresh_b" ] || return 0',
  // The prune compares the bytes again and keeps a late save, which checkout-index then does not overwrite.
  '  checkout_hashes "$GIT_DIR" "$1" "$refresh_b" "$2" && prune_hashed "$refresh_b" rollback || return 1',
  '  g_ws checkout-index --ignore-skip-worktree-bits -u -z --stdin < "$refresh_names" || true',
  '}',
  // Covers every path that a merge of commit $1 can touch. Contents, not timestamps: a refused merge can rewrite local
  // edits with the same bytes.
  'workspace_state() {',
  '  state_paths="$GIT_BASE/.capgo-prune-all-$$"; state_untracked="$GIT_BASE/.capgo-prune-new-$$"',
  '  scope_ws "$GIT_DIR" ls-files -s -z > "$state_paths" && scope_ws "$GIT_DIR" ls-tree -r -z "$1" >> "$state_paths" && untracked_files "$GIT_DIR" -z > "$state_untracked" || return 1',
  `  run_as_capgo 'exec "$@"' "\${CAPGO_PRUNE_NODE:-node}" -e '${WORKSPACE_STATE_NODE}' < "$state_paths" 3< "$state_untracked"`,
  '}',
  // Removes the files of an unfinished switch: target scope, previous scope, previous tree, then the recorded remote
  // and local target commits. Fails when a target file that the previous tree does not have is still in the workspace.
  // Only prune CAPGO_CHECKED_OUT, the commit whose checkout or merge finished last. After a refused checkout, a file with the
  // same bytes as the target can be a late save, so keep it and stop.
  'prune_switch_target() {',
  '  target_dir="$1"',
  '  target_paths="$GIT_BASE/.capgo-prune-targets-$$"',
  '  target_keep="$GIT_BASE/.capgo-prune-prev-$$"',
  '  target_merged=""',
  '  [ -n "$4" ] || return 1',
  // A finished merge of exactly the recorded commits can hold file contents that neither commit has.
  '  target_head=$(scope_ws "$target_dir" rev-list --parents -n 1 HEAD 2>/dev/null || true)',
  '  if [ -n "$5" ] && [ "${target_head#* }" = "$5 $4" ]; then target_merged="${target_head%% *}"; CAPGO_CHECKED_OUT="$target_merged"; fi',
  '  : > "$target_paths" && : > "$target_keep" || return 1',
  '  for target_commit in "$4" "$5" "$target_merged"; do',
  '    [ -n "$target_commit" ] || continue',
  '    [ "$target_commit" != "$CAPGO_CHECKED_OUT" ] || prune_scope_checked_out "$target_dir" "$target_commit" || return 1',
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
  `    if [ -e "$lock" ] || [ -L "$lock" ]; then echo "Workspace git is locked by $lock. If a Git operation is still running, let it finish and sync again. If the lock stays: ${RECOVERY_ADVICE}"; return 1; fi`,
  '  done',
  '}',
  // Roll back only within the same invocation, with the original index tree still intact.
  // Select absent paths as capgo and update stat data only for files actually written.
  'restore_missing() {',
  '  [ -f "$1/index" ] && [ "$(scope_ws "$1" write-tree)" = "$2" ] || return 1',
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
  '  require_unlocked_scope "$scope_dir" && [ ! -f "$scope_dir/MERGE_HEAD" ] || return 1',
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
  '  rm -f "$GIT_BASE/.capgo-prune-all-$$" "$GIT_BASE/.capgo-prune-prev-$$" "$GIT_BASE/.capgo-prune-targets-$$" "$GIT_BASE/.capgo-prune-known-$$" "$GIT_BASE/.capgo-prune-new-$$" "$GIT_BASE/.capgo-prev-ignored-$$" 2>/dev/null',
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
  // A save can race the metadata writes. Reuse the pre-publication path lists before clearing the markers.
  '  if [ "$CAPGO_DID_SWITCH" = "1" ] && [ "$1" = "$SCOPE_KEY" ]; then check_leftovers "$previous_paths" "$target_index" && check_arrivals || return 1; fi',
  '  rm -f "$GIT_BASE/.switch-in-progress" && rm -f "$GIT_BASE/.switch-committed"',
  '}',
  'scope_key() { printf "%s\\n%s\\n" "$1" "$2" | (sha256sum 2>/dev/null || shasum -a 256) | awk \'{print $1}\'; }',
  'sync_interrupted() {',
  `  echo "Git sync was interrupted or the workspace metadata is inconsistent. ${RECOVERY_ADVICE}"`,
  '  if [ -f "$PWD.capgo-prune/file" ] || [ -L "$PWD.capgo-prune/file" ]; then',
  '    printf "A branch switch moved this file out of the project: %s\\nBack up its current contents from %s\\n" "$(cat "$PWD.capgo-prune/path" 2>/dev/null)" "$PWD.capgo-prune/file"',
  '  fi',
  // A push records its commit, branch and repository right before the network step. An empty marker means nothing was sent.
  '  for marker in "$GIT_BASE"/.scope-pending-*; do',
  '    [ -s "$marker" ] || continue',
  '    { read -r pushed_commit; read -r pushed_branch; read -r pushed_url; } < "$marker"',
  '    echo "GitHub may already have accepted commit $pushed_commit on branch $pushed_branch of $pushed_url. Check that branch before you reapply changes. If it has this commit, the fresh pull already includes it and only later edits are missing."',
  '  done',
  '  return 1',
  '}',
  'journal_failed() {',
  '  echo "Could not write the sync journal $GIT_BASE/.switch-in-progress."',
  '  sync_interrupted',
  '}',
  // Never infer a branch, index or deletion list from an interrupted operation.
  'require_consistent_workspace() {',
  '  for marker in "$PWD.capgo-prune" "$GIT_BASE/.switch-in-progress" "$GIT_BASE/.switch-committed" "$GIT_BASE"/.scope-pending-*; do',
  '    if [ -e "$marker" ] || [ -L "$marker" ]; then sync_interrupted; return 1; fi',
  '  done',
  '  if [ -e "$GIT_BASE/.active-key" ] || [ -e "$GIT_BASE/.active-url" ] || [ -e "$GIT_BASE/.active-branch" ]; then',
  '    PREV_KEY=$(cat "$GIT_BASE/.active-key") && PREV_URL=$(cat "$GIT_BASE/.active-url") && PREV_BRANCH=$(cat "$GIT_BASE/.active-branch") &&',
  '      [ -n "$PREV_KEY" ] && [ "$PREV_KEY" = "$(scope_key "$PREV_URL" "$PREV_BRANCH")" ] &&',
  '      [ -s "$GIT_BASE/scopes/$PREV_KEY/HEAD" ] && [ -s "$GIT_BASE/scopes/$PREV_KEY/index" ] || { sync_interrupted; return 1; }',
  '  else',
  '    PREV_KEY=""; PREV_URL=""; PREV_BRANCH=""',
  '  fi',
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
  'scope_is_new() {',
  '  if [ -d "$GIT_MIRROR" ] && g_net show-ref --verify --quiet "refs/heads/$CAPGO_GIT_BRANCH"; then return 1; fi',
  '  [ ! -d "$GIT_DIR" ]',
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
    GIT_HELPERS,
    'SCOPE_KEY=$(scope_key "$CAPGO_GIT_REPOSITORY_URL" "$CAPGO_GIT_BRANCH")',
    '[ -n "$SCOPE_KEY" ] || exit 1',
    'GIT_DIR="$GIT_BASE/scopes/$SCOPE_KEY"; export GIT_DIR',
    'GIT_MIRROR="$GIT_BASE/mirrors/$SCOPE_KEY"; export GIT_MIRROR',
    'NEW_SCOPE_DIR="$GIT_DIR"; NEW_GIT_MIRROR="$GIT_MIRROR"; SCOPE_PENDING="$GIT_BASE/.scope-pending-$SCOPE_KEY"',
    'CAPGO_BUNDLE=""; export CAPGO_BUNDLE',
    'CAPGO_IGNORED=""; CAPGO_TARGETS=""; CAPGO_TARGETS_PART=""; CAPGO_DID_SWITCH=0; CAPGO_CHECKED_OUT=""',
    'store_git_auth',
    PRUNE_NUL_HELPER,
    'ensure_git_base_layout || exit 1',
    'acquire_git_base_lock || exit 1',
    'require_consistent_workspace || exit 1',
    'repair_all_scopes_ownership || exit 1',
    'PREV_DIR=""',
    'PREV_DIRTY=""',
    'if [ -n "$PREV_KEY" ] && [ "$PREV_KEY" != "$SCOPE_KEY" ] && [ -d "$GIT_BASE/scopes/$PREV_KEY" ]; then',
    '  PREV_DIR="$GIT_BASE/scopes/$PREV_KEY"',
    'fi',
    'repair_active_scopes_ownership || exit 1',
    'if [ -n "$PREV_DIR" ]; then',
    '  if [ -f "$PREV_DIR/MERGE_HEAD" ]; then echo "A merge is already in progress on $PREV_BRANCH. Finish resolving the conflicted files and push before switching."; capgo_sync_line "PENDING_MERGE"; exit 1; fi',
    '  [ -f "$PREV_DIR/HEAD" ] || { sync_interrupted; exit 1; }',
    '  if ! PREV_DIRTY=$(scope_changes "$PREV_DIR" 2>/dev/null); then echo "Could not read workspace git status."; sync_interrupted; exit 1; fi',
    ...(action === 'pull'
      ? ['  if [ -n "$PREV_DIRTY" ]; then echo "The workspace has uncommitted changes from branch $PREV_BRANCH. Push or clean them before switching to $CAPGO_GIT_BRANCH."; exit 1; fi']
      : []),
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
    // A previous-only path can be saved again after pruning, and new files can arrive. Check even when the merge conflicted.
    '  if [ "$CAPGO_DID_SWITCH" = "1" ]; then',
    '    if ! check_previous_leftovers "$PREV_DIR" "$PREV_TREE" "$GIT_DIR" || ! check_arrivals; then',
    '      if [ ! -f "$GIT_DIR/MERGE_HEAD" ]; then restore_prev keep_edits || sync_interrupted; else sync_interrupted; fi',
    '      return 1',
    '    fi',
    '  fi',
    '  write_metadata .switch-committed "$SCOPE_KEY" "$CAPGO_GIT_REPOSITORY_URL" "$CAPGO_GIT_BRANCH" || { sync_interrupted; return 1; }',
    '  save_active "$SCOPE_KEY" "$CAPGO_GIT_REPOSITORY_URL" "$CAPGO_GIT_BRANCH" && rm -f "$SCOPE_PENDING" || sync_interrupted',
    '}',
    'sync_local_exclude() {',
    // Seed default ignores in the capgo-owned GIT_DIR/info/exclude without root reading workspace paths.
    String.raw`  run_as_capgo 'mkdir -p "$GIT_DIR/info" && if [ -e .gitignore ] || [ -L .gitignore ]; then : > "$GIT_DIR/info/exclude"; else printf "node_modules/\n.DS_Store\n" > "$GIT_DIR/info/exclude"; fi' || return 1`,
    '}',
  ]
  if (action === 'push') {
    return [
      ...common,
      'CREATED_FROM_PREV=0',
      'if [ -n "$PREV_DIR" ]; then require_unlocked_scope "$PREV_DIR" || exit 1; fi',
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
      '  if ! scope_is_new; then',
      '    echo "The workspace is currently on branch $PREV_BRANCH and this session already has local history for $CAPGO_GIT_BRANCH. Choose a new branch name or restore $CAPGO_GIT_BRANCH on the remote first."; exit 1',
      '  fi',
      '  CREATED_FROM_PREV=1',
      'elif [ -n "$PREV_DIR" ]; then',
      '  if ! scope_is_new; then',
      '    echo "The workspace currently holds files from another repository. Pull $CAPGO_GIT_BRANCH first before pushing to this cached repository."; exit 1',
      '  fi',
      'fi',
      // Record what this attempt creates; a failed attempt never deletes a scope or mirror that already existed.
      'OWN_SCOPE=0; [ -d "$GIT_DIR" ] || OWN_SCOPE=1',
      'OWN_MIRROR=0; [ -d "$GIT_MIRROR" ] || OWN_MIRROR=1',
      'PREPARED_COMMIT=""',
      // Removes the older snapshot commit $2 of this target from scope $1, and the loose objects that only it used.
      // Git's own index.lock keeps a git add from reusing one of those objects before it is deleted. If the lock is taken,
      // the snapshot stays until the next rejected push. Signals wait until the lock is released.
      'drop_unpublished() {',
      '  drop_signal=0; trap "drop_signal=1" HUP INT TERM',
      `  if run_as_capgo 'set -C; : > "$1/index.lock"' "$1" 2>/dev/null; then`,
      '    drop_locked_unpublished "$1" "$2"',
      `    run_as_capgo 'rm -f "$1/index.lock"' "$1"`,
      '  fi',
      '  trap - HUP INT TERM',
      '  [ "$drop_signal" = "0" ] || exit 1',
      '}',
      'drop_locked_unpublished() {',
      // git prune ignores the commits that an unfinished operation still needs, so keep the snapshot and its ref for now.
      '  for state in CHERRY_PICK_HEAD REVERT_HEAD MERGE_HEAD REBASE_HEAD sequencer rebase-merge rebase-apply; do',
      '    [ ! -e "$1/$state" ] || return 0',
      '  done',
      '  snapshot_objects="$GIT_BASE/.capgo-prune-all-$$"',
      '  scope_ws "$1" --no-replace-objects rev-list --objects --no-object-names "$2" > "$snapshot_objects" 2>/dev/null || : > "$snapshot_objects"',
      '  scope_ws "$1" update-ref -d "refs/capgo/unpublished/$SCOPE_KEY/$2" "$2" || return 1',
      // git prune lists the unreachable objects. Others among them can be the user's own work, so they stay.
      '  scope_ws "$1" prune -n --expire=now 2>/dev/null |',
      '    awk \'NR == FNR { old[$1]; next } $1 in old { print substr($1, 1, 2) "/" substr($1, 3) }\' "$snapshot_objects" - |',
      `    run_as_capgo 'cd "$1/objects" && xargs rm -f' "$1"`,
      '  echo "Removed the older unpublished commit $2."',
      '}',
      // The files can change before a retry, so keep the commit of a failed first push to a new target as a ref of the
      // active scope. It is not on any branch, so later syncs ignore it. No credentials are involved in this local fetch.
      // Each target keeps only its newest snapshot. Older ones that drop_unpublished had to skip go with the next rejected push.
      'keep_unpublished() {',
      '  [ "$OWN_SCOPE" = "1" ] && [ -f "$NEW_SCOPE_DIR/HEAD" ] || return 0',
      '  kept_commit="$PREPARED_COMMIT"',
      '  [ -n "$kept_commit" ] || kept_commit=$(scope_ws "$NEW_SCOPE_DIR" rev-parse -q --verify HEAD 2>/dev/null) || return 0',
      // A new branch starts at the commit of the active branch. Without a commit of its own there is nothing to save.
      '  if scope_ws "$PREV_DIR" merge-base --is-ancestor "$kept_commit" HEAD 2>/dev/null; then return 0; fi',
      '  kept_ref="refs/capgo/unpublished/$SCOPE_KEY/$kept_commit"',
      // Loose objects, never a pack, so drop_unpublished can remove them one by one.
      '  if ! scope_ws "$PREV_DIR" -c fetch.unpackLimit=2147483647 fetch -q --no-tags --no-auto-gc --no-recurse-submodules --no-write-fetch-head "$NEW_SCOPE_DIR" "$kept_commit:$kept_ref" ||',
      '    [ "$(scope_ws "$PREV_DIR" rev-parse -q --verify "$kept_ref^{commit}" 2>/dev/null)" != "$kept_commit" ]; then',
      '    echo "Could not save the unpublished commit $kept_commit. It is still in $NEW_SCOPE_DIR."; return 1',
      '  fi',
      '  echo "The unpublished commit $kept_commit was kept as $kept_ref in $PREV_DIR."',
      '  for kept_dir in "$GIT_BASE/scopes"/*; do',
      '    for old_commit in $(scope_ws "$kept_dir" for-each-ref --format="%(objectname)" "refs/capgo/unpublished/$SCOPE_KEY" 2>/dev/null); do',
      '      [ "$kept_dir/$old_commit" = "$PREV_DIR/$kept_commit" ] || drop_unpublished "$kept_dir" "$old_commit"',
      '    done',
      '  done',
      '}',
      // While another scope is active, a leftover scope or mirror ref makes scope_is_new refuse every retry.
      'cleanup_created() {',
      '  if [ -n "$PREV_DIR" ]; then',
      '    keep_unpublished || return 1',
      '    if [ "$OWN_SCOPE" = "1" ]; then rm -rf "$NEW_SCOPE_DIR" || return 1; fi',
      '    if [ "$OWN_MIRROR" = "1" ]; then rm -rf "$NEW_GIT_MIRROR"; else g_net update-ref -d "refs/heads/$CAPGO_GIT_BRANCH" 2>/dev/null; fi',
      '  fi',
      '  rm -f "$SCOPE_PENDING"',
      '  cleanup_capgo_temps',
      '}',
      ': > "$SCOPE_PENDING" || exit 1',
      'ensure_mirror || { cleanup_created; exit 1; }',
      'ensure_ws_repo || { cleanup_created; exit 1; }',
      'if [ "$CREATED_FROM_PREV" = "1" ]; then',
      // Seed the new branch from the active branch's HEAD so it shares history instead of creating an orphan commit.
      '  SAVED_GIT_DIR="$GIT_DIR"',
      '  GIT_DIR="$PREV_DIR"',
      '  export GIT_DIR',
      '  bundle_ws_to_capgo HEAD || { GIT_DIR="$SAVED_GIT_DIR"; export GIT_DIR; cleanup_created; exit 1; }',
      '  GIT_DIR="$SAVED_GIT_DIR"',
      '  export GIT_DIR',
      '  g_ws bundle unbundle "$CAPGO_BUNDLE" >/dev/null 2>&1 || { cleanup_created; exit 1; }',
      '  g_ws update-ref "refs/heads/$CAPGO_GIT_BRANCH" "$bundle_tip" 2>/dev/null || { cleanup_created; exit 1; }',
      '  g_ws symbolic-ref HEAD "refs/heads/$CAPGO_GIT_BRANCH" 2>/dev/null || { cleanup_created; exit 1; }',
      '  g_ws read-tree "$bundle_tip" 2>/dev/null || { cleanup_created; exit 1; }',
      '  rm -f "$CAPGO_BUNDLE"',
      'fi',
      'sync_local_exclude || { cleanup_created; exit 1; }',
      'g_ws add -A || { cleanup_created; exit 1; }',
      'PREPARED_COMMIT=$(g_ws rev-parse -q --verify HEAD 2>/dev/null || true)',
      'if [ ! -f "$GIT_DIR/MERGE_HEAD" ] && [ -n "$PREPARED_COMMIT" ] && g_ws diff --cached --quiet "$PREPARED_COMMIT" 2>/dev/null; then',
      '  echo "No changes to commit."',
      'else',
      // Take the new commit id from the summary of the commit command itself, because HEAD can move right after it.
      '  COMMIT_OUT=$(g_ws -c core.abbrev=40 commit -m "$CAPGO_GIT_MESSAGE") || { printf "%s\\n" "$COMMIT_OUT"; cleanup_created; exit 1; }',
      String.raw`  PREPARED_COMMIT=$(printf "%s\n" "$COMMIT_OUT" | LC_ALL=C sed -n '1s/^\[[^ ]* \(HEAD \)\{0,1\}\((root-commit) \)\{0,1\}\([0-9a-f]\{40\}\)\].*$/\3/p')`,
      '  [ -n "$PREPARED_COMMIT" ] || { echo "Could not read the prepared commit."; cleanup_created; exit 1; }',
      'fi',
      'scope_to_mirror || { cleanup_created; exit 1; }',
      '[ -n "$MIRROR_COMMIT" ] || { echo "Missing prepared commit after scope-to-mirror."; cleanup_created; exit 1; }',
      '[ "$(g_net rev-parse --verify "refs/heads/$CAPGO_GIT_BRANCH" 2>/dev/null)" = "$MIRROR_COMMIT" ] || { echo "Prepared commit does not match mirror tip."; cleanup_created; exit 1; }',
      // GitHub can accept the push before this script records the result, so keep what was sent for the recovery message.
      'write_metadata ".scope-pending-$SCOPE_KEY" "$MIRROR_COMMIT" "$CAPGO_GIT_BRANCH" "$CAPGO_GIT_REPOSITORY_URL" || { cleanup_created; exit 1; }',
      'echo "Pushing commit $MIRROR_COMMIT to branch $CAPGO_GIT_BRANCH."',
      // When creating a new branch from an active workspace, require the remote ref to still be absent
      // (empty expected lease value) so a concurrent branch creation is rejected instead of overwritten.
      'if [ "$CREATED_FROM_PREV" = "1" ]; then',
      '  push_out=$(g_net push "--force-with-lease=refs/heads/$CAPGO_GIT_BRANCH:" origin "$MIRROR_COMMIT:refs/heads/$CAPGO_GIT_BRANCH" 2>&1) || { printf "%s\\n" "$push_out"; if printf "%s\\n" "$push_out" | grep -qE "\\[rejected\\]|non-fast-forward|fetch first|stale info"; then capgo_sync_line "PUSH_REJECTED"; fi; cleanup_created; exit 1; }',
      'else',
      '  push_out=$(g_net push origin "$MIRROR_COMMIT:refs/heads/$CAPGO_GIT_BRANCH" 2>&1) || { printf "%s\\n" "$push_out"; if printf "%s\\n" "$push_out" | grep -qE "\\[rejected\\]|non-fast-forward|fetch first"; then capgo_sync_line "PUSH_REJECTED"; fi; cleanup_created; exit 1; }',
      'fi',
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
    '    if [ ! -f "$PREV_DIR/HEAD" ]; then sync_interrupted; return 1; fi',
    '    if ! prune_switch_target "$GIT_DIR" "$PREV_DIR" "$PREV_TREE" "$PULL_HEAD" "$LOCAL_HEAD"; then',
    '      sync_interrupted',
    '      return 1',
    '    fi',
    '    if [ "$1" = keep_edits ]; then',
    '      require_unlocked_scope "$PREV_DIR" && restore_missing "$PREV_DIR" "$PREV_TREE" || return 1',
    '    elif ! restore_scope_files "$PREV_DIR" "$PREV_TREE"; then',
    '      sync_interrupted',
    '      return 1',
    '    fi',
    '    save_active "$PREV_KEY" "$PREV_URL" "$PREV_BRANCH" || return 1',
    '  else',
    '    rm -f "$GIT_BASE/.switch-in-progress" || return 1',
    '  fi',
    '}',
    // An ordinary refusal (exit 1 or 2) can be rolled back. After a fatal error, a signal or with a lock left behind,
    // files may be missing that a later push would record as deletions, so keep the marker. A fast-forward can also
    // stop with exit 1 after it changed files, so without a switch the workspace must be exactly as before.
    'stop_checkout() {',
    '  if ! require_unlocked_scope "$GIT_DIR" || [ "$1" -ge 128 ]; then sync_interrupted',
    '  elif [ -n "$STATE_BEFORE" ] && [ "$(workspace_state "$PULL_HEAD")" != "$STATE_BEFORE" ]; then echo "The pull stopped after it changed the workspace."; sync_interrupted',
    '  else restore_prev; fi',
    '  exit 1',
    '}',
    'STATE_BEFORE=""',
    // Keep a marker through all workspace mutations, including a first checkout and a same-branch merge.
    'if [ -n "$PREV_DIR" ]; then',
    '  prune_prev_list="$GIT_BASE/.capgo-prune-prev-$$"',
    '  require_unlocked_scope "$PREV_DIR" || exit 1',
    '  if ! PREV_TREE=$(scope_ws "$PREV_DIR" write-tree 2>/dev/null) || ! scope_ws "$PREV_DIR" --no-replace-objects ls-tree -r -z "$PREV_TREE" 2>/dev/null > "$prune_prev_list"; then rm -f "$prune_prev_list"; echo "Could not list files from the previous branch before switching."; exit 1; fi',
    // List every untracked file before the clean check, so a file that arrives in between fails that check.
    '  known_files="$GIT_BASE/.capgo-prune-known-$$"',
    '  scope_ws "$PREV_DIR" ls-files -z --others > "$known_files" || { echo "Could not list untracked files before switching."; exit 1; }',
    // The index may have changed since the first clean check. Prune only a tree that is committed and matches the workspace now.
    '  if ! PREV_DIRTY=$(scope_changes "$PREV_DIR" 2>/dev/null) || [ -n "$PREV_DIRTY" ] || [ "$(scope_ws "$PREV_DIR" rev-parse -q --verify "HEAD^{tree}" 2>/dev/null)" != "$PREV_TREE" ]; then',
    '    rm -f "$prune_prev_list"; echo "The workspace changed while switching from branch $PREV_BRANCH. Push or clean the changes before switching to $CAPGO_GIT_BRANCH."; exit 1',
    '  fi',
    // Target trees for the gitlink check: the remote commit and, for a cached branch, the local one.
    '  prune_pull="$GIT_BASE/.capgo-prune-all-$$"; prune_local="$GIT_BASE/.capgo-prune-targets-$$"',
    '  if ! g_ws --no-replace-objects ls-tree -r -z "$PULL_HEAD" > "$prune_pull" || ! g_ws --no-replace-objects ls-tree -r -z "${LOCAL_HEAD:-$PULL_HEAD}" > "$prune_local"; then echo "Could not list files of $CAPGO_GIT_BRANCH before switching."; exit 1; fi',
    // No target files exist yet. A failed prune must never remove an edit that happens to match the target.
    '  write_metadata .switch-in-progress "$PREV_KEY" "" "$PREV_URL" "$PREV_BRANCH" "$PREV_TREE" || { journal_failed; exit 1; }',
    '  if ! prune_nul switch "$PREV_DIR" "$PREV_TREE" "$prune_prev_list" "$prune_pull" "$prune_local" 2> "$GIT_BASE/.capgo-prune-err-$$"; then',
    '    prune_err="$GIT_BASE/.capgo-prune-err-$$"',
    '    rm -f "$prune_prev_list"',
    '    if [ ! -d "$PWD.capgo-prune" ] && require_unlocked_scope "$PREV_DIR" && restore_missing "$PREV_DIR" "$PREV_TREE"; then rm -f "$GIT_BASE/.switch-in-progress"; fi',
    '    if [ -e "$GIT_BASE/.switch-in-progress" ]; then sync_interrupted; fi',
    '    echo "Could not prune files from the previous branch before switching:"',
    '    if [ -f "$prune_err" ]; then',
    '      sed "1d" "$prune_err" | while IFS= read -r p || [ -n "$p" ]; do [ -n "$p" ] && printf "  %s\\n" "$p"; done',
    '    fi',
    '    rm -f "$prune_err"',
    '    exit 1',
    '  fi',
    '  rm -f "$GIT_BASE/.capgo-prune-err-$$"',
    '  rm -f "$prune_prev_list"',
    '  write_metadata .switch-in-progress "$PREV_KEY" "$SCOPE_KEY" "$PREV_URL" "$PREV_BRANCH" "$PREV_TREE" "$PULL_HEAD" "$LOCAL_HEAD" || { journal_failed; exit 1; }',
    '  CAPGO_DID_SWITCH=1',
    '  require_unlocked_scope "$GIT_DIR" || { restore_prev; exit 1; }',
    'else',
    '  if [ "$LOCAL_HEAD" != "$PULL_HEAD" ]; then STATE_BEFORE=$(workspace_state "$PULL_HEAD") && [ -n "$STATE_BEFORE" ] || { echo "Could not read the workspace before the pull."; exit 1; }; fi',
    '  write_metadata .switch-in-progress "$SCOPE_KEY" || { journal_failed; exit 1; }',
    'fi',
    'if [ -z "$LOCAL_HEAD" ]; then',
    // A fresh sandbox: check out the branch without -f and with --no-overwrite-ignore so local files are never overwritten.
    '  g_ws checkout -q --no-overwrite-ignore -B "$CAPGO_GIT_BRANCH" "$PULL_HEAD" 2>&1 || stop_checkout "$?"',
    '  CAPGO_CHECKED_OUT="$PULL_HEAD"',
    'elif [ "$LOCAL_HEAD" != "$PULL_HEAD" ]; then',
    '  if [ "$CAPGO_DID_SWITCH" = "1" ]; then g_ws read-tree "$LOCAL_HEAD" && g_ws checkout-index -a || stop_checkout "$?"; CAPGO_CHECKED_OUT="$LOCAL_HEAD"; fi',
    // A normal conflict becomes active. An interrupted switch stays blocked.
    // --allow-unrelated-histories lets a fresh workspace that committed before pulling merge with a repo initialized with a README.
    '  g_ws merge --no-edit --allow-unrelated-histories "$PULL_HEAD" 2>&1 || { merge_rc=$?; if [ "$merge_rc" -lt 128 ] && [ -f "$GIT_DIR/MERGE_HEAD" ] && require_unlocked_scope "$GIT_DIR"; then mark_active || exit 1; echo "Conflicted files:"; g_ws diff --name-only --diff-filter=U; capgo_sync_line "MERGE_CONFLICT"; exit 1; fi; stop_checkout "$merge_rc"; }',
    // A fast-forward leaves exactly the remote tree. prune_switch_target recognizes a merge commit itself.
    '  [ "$(g_ws rev-parse -q --verify HEAD 2>/dev/null)" != "$PULL_HEAD" ] || CAPGO_CHECKED_OUT="$PULL_HEAD"',
    'else',
    '  if [ "$CAPGO_DID_SWITCH" = "1" ]; then',
    '    g_ws read-tree "$PULL_HEAD" 2>/dev/null || stop_checkout "$?"',
    '    g_ws checkout-index -a 2>/dev/null || stop_checkout "$?"',
    '    CAPGO_CHECKED_OUT="$PULL_HEAD"',
    '  elif ! g_ws diff-files --quiet 2>/dev/null; then',
    '    g_ws update-index -q --refresh 2>/dev/null || stop_checkout "$?"',
    '  fi',
    'fi',
    // The merge above starts from the commit HEAD points to, even when HEAD is detached or on another local branch.
    // Move the saved branch only now that HEAD holds both the local commits and the remote tip.
    'PULLED_COMMIT=$(g_ws rev-parse --verify HEAD) || { restore_prev; exit 1; }',
    'if [ -n "$LOCAL_HEAD" ] && [ "$CAPGO_DID_SWITCH" = "1" ]; then refresh_converted_files "$LOCAL_HEAD" "$PULLED_COMMIT" || { sync_interrupted; exit 1; }; fi',
    // A pull on the active branch keeps local edits. A first checkout or a switch must leave exactly the pulled files.
    'if [ -z "$LOCAL_HEAD" ] || [ "$CAPGO_DID_SWITCH" = "1" ]; then verify_checkout "$PULLED_COMMIT" || { sync_interrupted; exit 1; }; fi',
    'attach_scope_branch "$PULLED_COMMIT" || { restore_prev; echo "Could not reattach the workspace to $CAPGO_GIT_BRANCH. Local commits were kept."; exit 1; }',
    'mark_active || exit 1',
    'capgo_sync_line "COMMIT=$PULLED_COMMIT"',
  ].join('\n')
}

/** Restore ownership after a timeout. Never replay a sync or change workspace contents. */
export function buildRepairWorkspaceOwnershipScript(): string {
  return [
    `[ ! -L ${TERMINAL_WORKSPACE_ROOT} ] && [ -d ${TERMINAL_WORKSPACE_ROOT} ] && cd ${TERMINAL_WORKSPACE_ROOT} || exit 0`,
    `finish() { rc=$?; cleanup_capgo_temps; chown -R -h -P ${TERMINAL_SANDBOX_USER}:${TERMINAL_SANDBOX_USER} ${TERMINAL_WORKSPACE_ROOT} 2>/dev/null || true; exit $rc; }`,
    'trap finish EXIT',
    `GIT_BASE="\${CAPGO_GIT_DIR:-${TERMINAL_GIT_DIR}}"; GIT_WORK_TREE="$PWD"; export GIT_WORK_TREE`,
    'CAPGO_BUNDLE=""; CAPGO_IGNORED=""; CAPGO_TARGETS=""; CAPGO_TARGETS_PART=""',
    GIT_HELPERS,
    'store_git_auth',
    // Repair uses a shorter lock wait: sync holds the authoritative 60s flock; repair is best-effort on startup.
    'ensure_git_base_layout || exit 0',
    'acquire_git_base_lock 10 || exit 0',
    'require_consistent_workspace || exit 1',
    'repair_all_scopes_ownership || exit 1',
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
