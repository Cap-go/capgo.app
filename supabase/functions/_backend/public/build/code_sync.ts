import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import type { RlsPrincipal } from '../../utils/pg_rls.ts'
import { getBuildCredentialsKeyring, openBuildCredentials, sealBuildCredentials } from '../../utils/build_credentials_crypto.ts'
import { quickError, simpleError } from '../../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import { withPgTransaction } from '../../utils/pg.ts'
import { getEnv } from '../../utils/utils.ts'
import { getAppOwnerOrg, requireAppPermission, withAdminPg } from './credentials.ts'
import { ensureStoredCredentialsPermission } from './stored_credentials_access.ts'
import { callerApikeyId, callTerminal, requireSessionId, resolveTerminalApp } from './terminal.ts'

/**
 * Code sync: the GitHub repository an app's cloud terminal pushes its code to and restores it
 * from, so a project built from a chat survives the end of a sandbox and lands in the user's
 * own repository.
 *
 * GET    /build/code-sync?app_id=         -> repository, branch, account (never the token)   (app.build_native)
 * PUT    /build/code-sync/session         -> save repository + token from the console        (app.update_settings, signed-in user)
 * DELETE /build/code-sync                 -> forget the repository and token                 (app.update_settings)
 * POST   /build/terminal/:id/git/push     -> commit the workspace and push it                (app.update_settings)
 * POST   /build/terminal/:id/git/pull     -> restore the workspace from the repository       (app.update_settings)
 *
 * The token is entered only in the Capgo console (never in chat or MCP arguments), stored
 * encrypted (AES-256-GCM, build credentials keyring, AAD bound to the app) and only ever sent
 * to the terminal worker, which gives it to git as root so sandbox commands cannot read it.
 */

const GITHUB_API = 'https://api.github.com'
const GITHUB_TIMEOUT_MS = 15_000
const REPOSITORY_RE = /^[\w.-]{1,100}\/[\w.-]{1,100}$/
const BRANCH_CHARS_RE = /^[\w./-]{1,200}$/
const TOKEN_RE = /^[\w-]{20,255}$/

export interface CodeSyncRow {
  app_id: string
  owner_org: string
  provider: string
  repository: string
  branch: string
  ciphertext: string
  key_version: string
  account_login: string | null
  updated_at: string
}

function trimTrailingSlashes(value: string): string {
  let end = value.length
  while (end > 0 && value[end - 1] === '/')
    end--
  return value.slice(0, end)
}

export function codeSyncSetupUrl(c: Context, appId: string): string {
  const base = trimTrailingSlashes(getEnv(c, 'WEBAPP_URL') || 'https://console.capgo.app')
  return `${base}/app/${encodeURIComponent(appId)}/builds/credentials#code-sync`
}

/** Accepts `owner/name`, `https://github.com/owner/name(.git)` and `git@github.com:owner/name.git`. */
export function parseRepository(input: unknown): string | null {
  if (typeof input !== 'string')
    return null
  let value = input.trim()
  value = trimTrailingSlashes(value.replace(/^git@github\.com:/i, '').replace(/^https?:\/\/(?:www\.)?github\.com\//i, ''))
  if (value.toLowerCase().endsWith('.git'))
    value = value.slice(0, -4)
  value = trimTrailingSlashes(value)
  if (!REPOSITORY_RE.test(value) || value.split('/').some(part => part === '.' || part === '..'))
    return null
  return value
}

export function parseBranch(input: unknown): string | null {
  if (input === undefined || input === null || input === '')
    return 'main'
  if (typeof input !== 'string')
    return null
  const branch = input.trim()
  if (!BRANCH_CHARS_RE.test(branch))
    return null
  if (branch === '@' || branch.startsWith('-') || branch.startsWith('/') || branch.endsWith('/') || branch.endsWith('.'))
    return null
  if (branch.includes('..') || branch.includes('//'))
    return null
  return branch.split('/').every(part => part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock')) ? branch : null
}

type GithubFetch = (input: string, init?: RequestInit) => Promise<Response>

async function github(fetchImpl: GithubFetch, token: string, path: string, init?: RequestInit): Promise<{ status: number, body: any }> {
  const response = await fetchImpl(`${GITHUB_API}${path}`, {
    ...init,
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${token}`,
      'User-Agent': 'capgo-code-sync',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    },
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  })
  const text = await response.text()
  let body: any = null
  try {
    body = text ? JSON.parse(text) : null
  }
  catch {
    body = null
  }
  return { status: response.status, body }
}

/**
 * Checks the token can push to the repository, creating it (private) when asked and missing.
 * Returns the GitHub login of the token and whether the repository was created.
 */
export async function verifyGithubAccess(input: { token: string, repository: string, create: boolean, fetchImpl?: GithubFetch }): Promise<{ login: string, created: boolean, defaultBranch?: string }> {
  const fetchImpl = input.fetchImpl ?? fetch
  const user = await github(fetchImpl, input.token, '/user')
  if (user.status === 401)
    quickError(400, 'github_token_invalid', 'GitHub rejected this token (expired, revoked or mistyped). Create a new token and save it again.', {}, undefined, { alert: false })
  if (user.status !== 200 || typeof user.body?.login !== 'string')
    quickError(502, 'github_unavailable', `GitHub did not confirm the token (HTTP ${user.status}). Try again in a moment.`, {}, undefined, { alert: false })
  const login = user.body.login as string
  const [owner, name] = input.repository.split('/') as [string, string]
  const repo = await github(fetchImpl, input.token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`)
  if (repo.status === 200) {
    if (repo.body?.permissions && repo.body.permissions.push !== true)
      quickError(400, 'github_no_push_access', `This token cannot push to ${input.repository}. Give it "Contents: Read and write" on this repository (fine-grained token) or the "repo" scope (classic token).`, {}, undefined, { alert: false })
    return { login, created: false, defaultBranch: typeof repo.body?.default_branch === 'string' ? repo.body.default_branch : undefined }
  }
  if (repo.status !== 404)
    quickError(502, 'github_unavailable', `GitHub did not answer for ${input.repository} (HTTP ${repo.status}). Try again in a moment.`, {}, undefined, { alert: false })
  if (!input.create)
    quickError(404, 'github_repository_not_found', `${input.repository} does not exist or this token cannot see it. Create it on GitHub, give the token access to it, or tick "Create the repository".`, {}, undefined, { alert: false })
  const isUser = owner.toLowerCase() === login.toLowerCase()
  const created = await github(fetchImpl, input.token, isUser ? '/user/repos' : `/orgs/${encodeURIComponent(owner)}/repos`, {
    method: 'POST',
    body: JSON.stringify({ name, private: true, auto_init: false, description: 'App built with Capgo' }),
  })
  if (created.status !== 201)
    quickError(400, 'github_create_failed', `GitHub could not create ${input.repository} (HTTP ${created.status}${created.body?.message ? `: ${created.body.message}` : ''}). Create it on GitHub, or give the token permission to create repositories ("Administration: Read and write" for fine-grained tokens, "repo" scope for classic tokens).`, {}, undefined, { alert: false })
  return { login, created: true }
}

async function loadRow(c: Context, appId: string): Promise<CodeSyncRow | null> {
  // Cast updated_at::text so node-postgres does not truncate PostgreSQL microseconds into a JS Date.
  return withAdminPg(c, async pg => (await pg.query<ReyloRows['loadRow']>(
    'SELECT app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at FROM public.app_code_sync WHERE app_id = $1',
    [appId],
  )).rows[0] ?? null)
}

async function writeAudit(c: Context, input: { orgId: string, appId: string, userId: string, operation: 'INSERT' | 'UPDATE' | 'DELETE', oldRecord: Record<string, unknown> | null, newRecord: Record<string, unknown> | null }) {
  try {
    await withAdminPg(c, pg => pg.query(
      `INSERT INTO public.audit_logs (table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id, old_record, new_record)
       VALUES ('app_code_sync', $1, $2, $3, $4, 'user', $4, $5::jsonb, $6::jsonb)`,
      [input.appId, input.operation, input.orgId, input.userId, input.oldRecord ? JSON.stringify(input.oldRecord) : null, input.newRecord ? JSON.stringify(input.newRecord) : null],
    ))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Code sync audit log insert failed', app_id: input.appId, error })
  }
}

function publicStatus(c: Context, appId: string, row: CodeSyncRow | null) {
  return {
    app_id: appId,
    configured: !!row,
    provider: row?.provider ?? 'github',
    repository: row?.repository ?? null,
    repository_url: row ? `https://github.com/${row.repository}` : null,
    branch: row?.branch ?? null,
    account_login: row?.account_login ?? null,
    updated_at: row?.updated_at ?? null,
    setup_url: codeSyncSetupUrl(c, appId),
  }
}

async function resealCodeSyncRow(c: Context, secret: string, row: Pick<CodeSyncRow, 'app_id' | 'key_version'>, token: string) {
  try {
    const sealed = await sealBuildCredentials({ secret, appId: row.app_id, platform: 'code_sync', credentials: { token } })
    await withAdminPg(c, pg => pg.query(
      'UPDATE public.app_code_sync SET ciphertext = $3, key_version = $4 WHERE app_id = $1 AND key_version = $2',
      [row.app_id, row.key_version, sealed.ciphertext, sealed.keyVersion],
    ))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Code sync token reseal failed', app_id: row.app_id, error: (error as Error)?.message })
  }
}

/** Opens a stored code-sync token and re-seals it under the current key when rotated. */
export async function openCodeSyncToken(c: Context, row: Pick<CodeSyncRow, 'app_id' | 'ciphertext' | 'key_version'>, options: { reseal?: boolean } = {}): Promise<string | undefined> {
  const keyring = getBuildCredentialsKeyring(c)
  const opened = await openBuildCredentials({ keyring, appId: row.app_id, platform: 'code_sync', ciphertext: row.ciphertext, keyVersion: row.key_version })
  const token = opened.credentials.token
  if (options.reseal !== false && opened.needsReseal && token)
    await resealCodeSyncRow(c, keyring.current, row, token)
  return token
}

export async function getCodeSync(c: Context, appIdInput: unknown): Promise<Response> {
  const appId = typeof appIdInput === 'string' ? appIdInput.trim() : ''
  if (!appId)
    quickError(400, 'missing_parameter', 'app_id is required', {}, undefined, { alert: false })
  await requireAppPermission(c, 'app.build_native', appId)
  const [ownerOrg, row] = await Promise.all([getAppOwnerOrg(c, appId), loadRow(c, appId)])
  // After an app transfer, the previous organization's token is deactivated until the new owner saves its own.
  const activeRow = row && row.owner_org === ownerOrg ? row : null
  return c.json(publicStatus(c, appId, activeRow))
}

export async function putCodeSync(c: Context, userId: string, body: Record<string, unknown>, fetchImpl?: GithubFetch): Promise<Response> {
  const appId = typeof body.app_id === 'string' ? body.app_id.trim() : ''
  if (!appId)
    quickError(400, 'missing_parameter', 'app_id is required', {}, undefined, { alert: false })
  await requireAppPermission(c, 'app.update_settings', appId)
  const repository = parseRepository(body.repository)
  if (!repository)
    quickError(400, 'invalid_repository', 'repository must be a GitHub repository: owner/name or its https://github.com/owner/name URL.', {}, undefined, { alert: false })
  const branch = parseBranch(body.branch)
  if (!branch)
    quickError(400, 'invalid_branch', 'branch is not a valid git branch name.', {}, undefined, { alert: false })
  const ownerOrg = await getAppOwnerOrg(c, appId)
  // Bind the permission check directly to the exact ownerOrg captured for the locked write so a
  // transfer between the initial check and getAppOwnerOrg cannot authorize a write under the new owner.
  await requireAppPermission(c, 'app.update_settings', appId, ownerOrg)
  const existing = await loadRow(c, appId)
  const keyring = getBuildCredentialsKeyring(c)
  const tokenInput = typeof body.token === 'string' ? body.token.trim() : ''
  const branchOnlySave = !tokenInput && existing?.repository === repository && existing.owner_org === ownerOrg
  let token = tokenInput
  if (branchOnlySave && existing) {
    // Changing only the branch keeps the saved token without rewriting it.
    try {
      token = (await openCodeSyncToken(c, existing, { reseal: false })) ?? ''
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Code sync token cannot be decrypted', app_id: appId, error: (error as Error)?.message })
      quickError(409, 'code_sync_token_unreadable', `The saved GitHub token cannot be read. Enter a new token and save again at ${codeSyncSetupUrl(c, appId)}.`, { app_id: appId }, undefined, { alert: false })
    }
    if (!token)
      quickError(409, 'code_sync_token_unreadable', `The saved GitHub token cannot be read. Enter a new token and save again at ${codeSyncSetupUrl(c, appId)}.`, { app_id: appId }, undefined, { alert: false })
  }
  if (!TOKEN_RE.test(token))
    quickError(400, 'invalid_token', 'token must be a GitHub personal access token (fine-grained "github_pat_..." or classic "ghp_...").', {}, undefined, { alert: false })
  const access = await verifyGithubAccess({ token, repository, create: body.create === true, fetchImpl })
  let row: CodeSyncRow
  if (branchOnlySave && existing) {
    // Update only the branch when the app owner and verified settings revision (`updated_at`) are
    // unchanged. Locking the app row serializes against concurrent app transfers.
    const updated = await withAdminPg(c, pg => withPgTransaction(pg, async (client) => {
      const appRow = (await client.query<ReyloRows['putCodeSync.appRow']>(
        'SELECT owner_org FROM public.apps WHERE app_id = $1 FOR UPDATE',
        [appId],
      )).rows[0]
      if (!appRow || appRow.owner_org !== ownerOrg)
        return null
      return (await client.query<ReyloRows['putCodeSync.updated']>(
        `UPDATE public.app_code_sync
         SET branch = $5, account_login = $6, updated_by = $7,
           updated_at = GREATEST(now(), public.app_code_sync.updated_at + interval '1 microsecond')
         WHERE app_id = $1 AND owner_org = $2 AND repository = $3 AND updated_at = $4::timestamptz
         RETURNING app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at`,
        [appId, ownerOrg, repository, existing.updated_at, branch, access.login, userId],
      )).rows[0] ?? null
    }))
    if (!updated)
      quickError(409, 'code_sync_conflict', 'Code sync settings changed while saving the branch; reload and try again.', { app_id: appId }, undefined, { alert: false })
    row = updated
  }
  else {
    const sealed = await sealBuildCredentials({ secret: keyring.current, appId, platform: 'code_sync', credentials: { token } })
    // Lock the app row and recheck its owner inside the same transaction as the upsert so a save
    // that paused during GitHub verification before an app transfer cannot overwrite the new owner's row.
    const saved = await withAdminPg(c, pg => withPgTransaction(pg, async (client) => {
      const appRow = (await client.query<ReyloRows['putCodeSync.appRow.2']>(
        'SELECT owner_org FROM public.apps WHERE app_id = $1 FOR UPDATE',
        [appId],
      )).rows[0]
      if (!appRow || appRow.owner_org !== ownerOrg)
        return null
      return (await client.query<ReyloRows['putCodeSync.saved']>(
        `INSERT INTO public.app_code_sync (app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, created_by, updated_by)
         VALUES ($1, $2, 'github', $3, $4, $5, $6, $7, $8, $8)
         ON CONFLICT (app_id) DO UPDATE SET owner_org = EXCLUDED.owner_org, repository = EXCLUDED.repository, branch = EXCLUDED.branch,
           ciphertext = EXCLUDED.ciphertext, key_version = EXCLUDED.key_version, account_login = EXCLUDED.account_login,
           updated_by = EXCLUDED.updated_by,
           updated_at = GREATEST(now(), public.app_code_sync.updated_at + interval '1 microsecond')
         RETURNING app_id, owner_org, provider, repository, branch, ciphertext, key_version, account_login, updated_at::text AS updated_at`,
        [appId, ownerOrg, repository, branch, sealed.ciphertext, sealed.keyVersion, access.login, userId],
      )).rows[0] ?? null
    }))
    if (!saved)
      quickError(409, 'code_sync_conflict', 'App ownership changed while saving code sync settings; reload and try again.', { app_id: appId }, undefined, { alert: false })
    row = saved
  }
  // Never copy a former organization's repository/branch/login metadata into the destination org's audit log.
  const sameOwnerExisting = existing?.owner_org === ownerOrg ? existing : null
  await writeAudit(c, {
    orgId: ownerOrg,
    appId,
    userId,
    operation: sameOwnerExisting ? 'UPDATE' : 'INSERT',
    oldRecord: sameOwnerExisting ? { repository: sameOwnerExisting.repository, branch: sameOwnerExisting.branch, account_login: sameOwnerExisting.account_login } : null,
    newRecord: { repository, branch, account_login: access.login },
  })
  cloudlog({ requestId: c.get('requestId'), message: 'Code sync saved', app_id: appId, created_repository: access.created })
  return c.json({ ...publicStatus(c, appId, row), created_repository: access.created })
}

export async function deleteCodeSync(c: Context, userId: string, appIdInput: unknown): Promise<Response> {
  const appId = typeof appIdInput === 'string' ? appIdInput.trim() : ''
  if (!appId)
    quickError(400, 'missing_parameter', 'app_id is required', {}, undefined, { alert: false })
  await requireAppPermission(c, 'app.update_settings', appId)
  const deleted = await withAdminPg(c, async pg => (await pg.query<ReyloRows['deleteCodeSync.deleted']>(
    // Audited under the app's current organization: owner_org on the row is not updated by app transfers.
    `DELETE FROM public.app_code_sync AS cs WHERE cs.app_id = $1
     RETURNING cs.owner_org AS row_owner_org,
       COALESCE((SELECT a.owner_org FROM public.apps AS a WHERE a.app_id = cs.app_id), cs.owner_org) AS current_owner_org,
       cs.repository, cs.branch`,
    [appId],
  )).rows[0])
  if (!deleted)
    quickError(404, 'code_sync_not_found', 'No repository is saved for this app.', { app_id: appId }, undefined, { alert: false })
  const sameOwner = deleted.row_owner_org === deleted.current_owner_org
  await writeAudit(c, {
    orgId: deleted.current_owner_org,
    appId,
    userId,
    operation: 'DELETE',
    oldRecord: sameOwner ? { repository: deleted.repository, branch: deleted.branch } : null,
    newRecord: null,
  })
  return c.json({ app_id: appId, deleted: true })
}

async function authorFor(c: Context, userId: string): Promise<{ name?: string, email?: string }> {
  try {
    const row = await withAdminPg(c, async pg => (await pg.query<ReyloRows['authorFor.row']>(
      'SELECT first_name, last_name, email FROM public.users WHERE id = $1',
      [userId],
    )).rows[0])
    const name = [row?.first_name, row?.last_name].filter(Boolean).join(' ').trim()
    return { name: name || undefined, email: row?.email || undefined }
  }
  catch {
    return {}
  }
}

const GIT_STATUS_MESSAGES: Record<string, string> = {
  push_rejected: 'GitHub refused the push: the repository has commits this workspace does not have. Run capgo_terminal_git_pull (merges them), fix any conflict, then push again.',
  merge_conflict: 'The repository changes conflict with the workspace. The output lists the conflicted files: edit each one to remove the <<<<<<< / ======= / >>>>>>> markers, then call capgo_terminal_git_push, which commits the merge.',
  pending_merge: 'A merge is already in progress in this terminal workspace. Finish resolving the conflicted files, then call capgo_terminal_git_push to commit the merge.',
  branch_missing: 'The repository has no branch with this name. Push first (capgo_terminal_git_push creates it), or save another branch in the Capgo console.',
  failed: 'git failed; see output. If the repository cannot be read, the saved token may be revoked or expired: save a new one in the Capgo console.',
}

/** POST /build/terminal/:id/git/push and /git/pull. */
export async function terminalGitSync(c: Context, action: 'push' | 'pull', rawSessionId: string | undefined, body: { app_id?: string, message?: string }, userId: string, principal: RlsPrincipal): Promise<Response> {
  const sessionId = requireSessionId(rawSessionId)
  const { appId, orgId } = await resolveTerminalApp(c, body, userId, principal)
  // The token pushes with the rights of whoever saved it: same rule as stored signing secrets.
  await ensureStoredCredentialsPermission(c, appId, userId)
  const row = await loadRow(c, appId)
  if (!row) {
    quickError(409, 'code_sync_not_configured', `No GitHub repository is saved for this app. Open ${codeSyncSetupUrl(c, appId)} on the phone (or any browser), signed in to Capgo, and save a repository and a GitHub token under "Code sync". Never paste the token in chat.`, { app_id: appId, setup_url: codeSyncSetupUrl(c, appId) }, undefined, { alert: false })
  }
  if (row.owner_org !== orgId) {
    quickError(409, 'code_sync_owner_changed', `This app moved to a different organization, so the previous organization's GitHub token is disabled. Save a repository and GitHub token under the current organization at ${codeSyncSetupUrl(c, appId)}.`, { app_id: appId, setup_url: codeSyncSetupUrl(c, appId) }, undefined, { alert: false })
  }
  let token: string | undefined
  try {
    token = await openCodeSyncToken(c, row)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Code sync token cannot be decrypted', app_id: appId, error: (error as Error)?.message })
  }
  if (!token)
    quickError(409, 'code_sync_token_unreadable', `The saved GitHub token cannot be read. Save it again at ${codeSyncSetupUrl(c, appId)}.`, { app_id: appId }, undefined, { alert: false })
  if (body.message !== undefined && (typeof body.message !== 'string' || body.message.length > 2000))
    throw simpleError('invalid_request', 'message must be a string of at most 2000 characters.')
  const author = await authorFor(c, userId)
  const result = await callTerminal(c, '/internal/git', {
    org_id: orgId,
    app_id: appId,
    session_id: sessionId,
    apikey_id: callerApikeyId(c),
    action,
    repository: row.repository,
    branch: row.branch,
    token,
    message: body.message,
    authorName: author.name,
    authorEmail: author.email,
  })
  const status = typeof result.status === 'string' ? result.status : 'failed'
  cloudlog({ requestId: c.get('requestId'), message: 'Terminal code sync', app_id: appId, action, status })
  return c.json({
    data: {
      session_id: sessionId,
      action,
      ok: result.ok === true,
      status,
      repository: row.repository,
      repository_url: `https://github.com/${row.repository}`,
      branch: row.branch,
      commit: typeof result.commit === 'string' ? result.commit : null,
      output: typeof result.output === 'string' ? result.output.slice(-8000) : '',
      ...(GIT_STATUS_MESSAGES[status] && result.ok !== true ? { hint: GIT_STATUS_MESSAGES[status] } : {}),
    },
  })
}
