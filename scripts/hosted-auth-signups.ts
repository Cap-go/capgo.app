// Production deploy job sync_hosted_auth_signups: applies the private.settings switch
// SUPABASE_HOSTED_GOTRUE_NEW_SIGNUPS_ENABLED to the hosted Supabase Auth through the
// Management API.
//   skip_dont_read  no Management API call
//   skip            log the token's role and the current value, change nothing
//   true / false    turn sign-ups on / off, only with an Owner or Administrator token
// Missing or unknown value: one warning, no API call.
//
// The logs are public. Never log a response body (GET /config/auth holds Auth secrets),
// the token, or the user behind it. Problems are `::warning::` lines with the HTTP status
// only. It never fails a deploy: main never throws and the CLI always exits 0.
import process from 'node:process'

export const SETTING_NAME = 'SUPABASE_HOSTED_GOTRUE_NEW_SIGNUPS_ENABLED'
const API = 'https://api.supabase.com'
const REQUEST_TIMEOUT_MS = 20_000
const ADMIN_ROLES = new Set(['owner', 'administrator'])

export interface Deps {
  env: Record<string, string | undefined>
  fetch: typeof fetch
  readSetting: (databaseUrl: string) => Promise<string | null>
  log: (line: string) => void
}

class Stop extends Error {}

export async function main(deps: Deps): Promise<void> {
  const token = deps.env.SUPABASE_TOKEN?.trim()
  const ref = deps.env.SUPABASE_PROJECT_ID_PROD?.trim()

  const info = (message: string): void => {
    deps.log(`hosted-auth-signups: ${message}`)
  }
  const warn = (message: string): void => {
    deps.log(`::warning::hosted-auth-signups: ${message}`)
  }
  const stop = (message: string): never => {
    warn(message)
    throw new Stop()
  }

  async function call(method: 'GET' | 'PATCH', path: string, what: string, body?: unknown): Promise<Response> {
    let res: Response
    try {
      res = await deps.fetch(`${API}${path}`, {
        method,
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    }
    catch (error) {
      return stop(`${what} failed (${errorName(error)})`)
    }
    if (!res.ok)
      stop(`${what} failed (HTTP ${res.status})`)
    return res
  }

  async function readJson<T>(res: Response, what: string): Promise<T> {
    try {
      return await res.json() as T
    }
    catch {
      return stop(`${what} returned an unreadable response`)
    }
  }

  async function readRole(): Promise<string> {
    try {
      const profile = await readJson<{ gotrue_id?: string }>(await call('GET', '/v1/profile', 'GET /v1/profile'), 'GET /v1/profile')
      const project = await readJson<{ organization_slug?: string }>(await call('GET', `/v1/projects/${ref}`, 'GET /v1/projects/{ref}'), 'GET /v1/projects/{ref}')
      if (!project.organization_slug)
        return 'unknown'
      const members = await readJson<{ user_id?: string, role_name?: string }[]>(
        await call('GET', `/v1/organizations/${encodeURIComponent(project.organization_slug)}/members`, 'GET /v1/organizations/{slug}/members'),
        'GET /v1/organizations/{slug}/members',
      )
      const member = Array.isArray(members) && profile.gotrue_id ? members.find(m => m.user_id === profile.gotrue_id) : undefined
      return member?.role_name ?? 'not a member'
    }
    catch (error) {
      if (error instanceof Stop)
        return 'unknown'
      throw error
    }
  }

  async function readSignupsDisabled(): Promise<boolean> {
    const config = await readJson<{ disable_signup?: unknown }>(await call('GET', `/v1/projects/${ref}/config/auth`, 'GET /config/auth'), 'GET /config/auth')
    // Keep only this one field: the rest of the response is Auth secrets.
    const disabled = config?.disable_signup
    if (typeof disabled !== 'boolean')
      stop('GET /config/auth has no disable_signup')
    return disabled as boolean
  }

  try {
    const databaseUrl = deps.env.DATABASE_URL_PROD?.trim()
    if (!databaseUrl)
      stop('DATABASE_URL_PROD is not set, nothing done')
    let value: string | null
    try {
      value = await deps.readSetting(databaseUrl!)
    }
    catch (error) {
      return stop(`reading ${SETTING_NAME} failed (${errorName(error)}), nothing done`)
    }
    const setting = value?.trim()
    if (setting === undefined)
      stop(`${SETTING_NAME} is missing from private.settings, nothing done`)
    if (setting === 'skip_dont_read')
      return info(`${SETTING_NAME}=skip_dont_read, no Management API call`)
    if (setting !== 'skip' && setting !== 'true' && setting !== 'false')
      stop(`${SETTING_NAME} has an unknown value (expected skip_dont_read, skip, true or false), nothing done`)
    if (!token)
      stop('SUPABASE_TOKEN is not set, nothing done')
    if (!ref)
      stop('SUPABASE_PROJECT_ID_PROD is not set, nothing done')

    const role = await readRole()
    info(`Management API token role: ${role}`)
    const disabled = await readSignupsDisabled()
    info(`hosted Auth sign-ups: ${disabled ? 'disabled' : 'enabled'}`)

    if (setting === 'skip')
      return info(`${SETTING_NAME}=skip, nothing changed`)
    const wantDisabled = setting === 'false'
    if (!ADMIN_ROLES.has(role.toLowerCase()))
      stop(`${SETTING_NAME}=${setting} needs an Owner or Administrator token (role: ${role}), nothing changed`)
    if (disabled === wantDisabled)
      return info(`${SETTING_NAME}=${setting}, already set, nothing changed`)

    await call('PATCH', `/v1/projects/${ref}/config/auth`, 'PATCH /config/auth', { disable_signup: wantDisabled })
    if (await readSignupsDisabled() !== wantDisabled)
      stop(`PATCH /config/auth succeeded but sign-ups are still ${disabled ? 'disabled' : 'enabled'}`)
    info(`hosted Auth sign-ups changed to ${wantDisabled ? 'disabled' : 'enabled'}`)
  }
  catch (error) {
    if (!(error instanceof Stop))
      warn(`unexpected error (${errorName(error)}), nothing more done`)
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error'
}

async function readSettingFromDb(databaseUrl: string): Promise<string | null> {
  // Imported here so a load failure is caught by main instead of failing the job.
  const { connectScriptDb } = await import('./script_db.ts')
  const client = await connectScriptDb(databaseUrl)
  try {
    const { rows } = await client.query<{ value: string }>('SELECT value FROM private.settings WHERE name = $1', [SETTING_NAME])
    return rows[0]?.value ?? null
  }
  finally {
    await client.end()
  }
}

if (import.meta.main) {
  main({ env: process.env, fetch: globalThis.fetch, readSetting: readSettingFromDb, log: line => console.log(line) })
    .catch(() => console.log('::warning::hosted-auth-signups: unexpected error, nothing more done'))
    .finally(() => process.exit(0))
}
