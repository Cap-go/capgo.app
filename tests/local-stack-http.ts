import type { Context } from 'hono'
import type { GotrueAdmin, GotrueUser } from '../supabase/functions/_backend/utils/gotrue_admin.ts'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { Pool } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { cloudflareWorkerUrl } from '../scripts/cloudflare-test-config.ts'
import { gotrueAdmin } from '../supabase/functions/_backend/utils/gotrue_admin.ts'

/**
 * The non-PostgREST parts of a supabase-js client for tests, over plain fetch
 * to the local stack: GoTrue (`/auth/v1`), Storage (`/storage/v1`) and
 * `functions.invoke`, which calls the local API worker. Each sends the requests and headers supabase-js
 * sends and answers with the same `{ data, error }` shapes, so tests only swap
 * the client. `createClient` in ./sql-data-client puts them next to `from()` /
 * `rpc()`.
 */

export interface AuthSession {
  access_token: string
  refresh_token: string
  token_type: string
  expires_in: number
  expires_at?: number
  user: GotrueUser
}

/** Field-compatible with supabase-js `AuthApiError` / `StorageApiError` / `FunctionsHttpError`. */
export class LocalStackError extends Error {
  constructor(name: string, message: string, readonly status: number, readonly code?: string) {
    super(message)
    this.name = name
  }
}

type AuthResult
  = | { data: { user: GotrueUser | null, session: AuthSession | null }, error: null }
    | { data: { user: null, session: null }, error: LocalStackError }

interface Credentials {
  email: string
  password: string
}

interface RawResult {
  status: number
  payload: any
  error: LocalStackError | null
}

// Same precedence as auth-js / storage-js.
function errorMessage(payload: any, fallback: string): string {
  for (const key of ['msg', 'message', 'error_description', 'error']) {
    if (typeof payload?.[key] === 'string')
      return payload[key]
  }
  return fallback
}

function parseJson(text: string): any {
  try {
    return text ? JSON.parse(text) : null
  }
  catch {
    return null
  }
}

function responseError(errorName: string, response: Response, text: string): LocalStackError {
  const payload = parseJson(text)
  const code = typeof payload?.error_code === 'string' ? payload.error_code : typeof payload?.code === 'string' ? payload.code : undefined
  return new LocalStackError(errorName, errorMessage(payload, text || response.statusText), response.status, code)
}

// auth-js NETWORK_ERROR_CODES: answered as AuthRetryableFetchError, which callers retry.
const AUTH_RETRYABLE_STATUSES = new Set([500, 501, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 528, 529, 530])
const AUTH_RETRYABLE = 'AuthRetryableFetchError'

async function send(errorName: string, url: string, init: RequestInit): Promise<RawResult> {
  const auth = errorName === 'AuthApiError'
  let response: Response
  try {
    response = await fetch(url, init)
  }
  catch (error) {
    // auth-js returns a failed fetch as a retryable error with status 0.
    if (!auth)
      throw error
    return { status: 0, payload: null, error: new LocalStackError(AUTH_RETRYABLE, error instanceof Error ? error.message : String(error), 0) }
  }
  const text = await response.text()
  if (!response.ok) {
    const name = auth && AUTH_RETRYABLE_STATUSES.has(response.status) ? AUTH_RETRYABLE : errorName
    return { status: response.status, payload: null, error: responseError(name, response, text) }
  }
  return { status: response.status, payload: parseJson(text), error: null }
}

export interface LocalStackOptions {
  /** `global.headers` of the client: sent with every storage and functions request. */
  headers: Record<string, string>
}

// scripts/test-local-db-sql.sh sets SUPABASE_URL=http://127.0.0.1:9 (no GoTrue).
// Handle auth calls directly against Postgres auth.users + synthetic JWTs so
// SQL/RLS tests can run on the lightweight local Postgres container.
const LOCAL_DB_NO_API_BASE = 'http://127.0.0.1:9'
let localAuthPool: Pool | null = null
let localAuthPoolUrl = ''

function getLocalAuthPool(): Pool {
  const url = (process.env.SUPABASE_DB_URL ?? process.env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres')
    .replace('localhost', '127.0.0.1')
  if (!localAuthPool || localAuthPoolUrl !== url) {
    localAuthPool = new Pool({ connectionString: url, max: 1, idleTimeoutMillis: 2000 })
    localAuthPoolUrl = url
  }
  return localAuthPool
}

function base64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

function buildLocalJwt(user: { id: string, email: string }): { accessToken: string, expiresAt: number } {
  const now = Math.floor(Date.now() / 1000)
  const expiresAt = now + 3600
  const header = base64Url({ alg: 'HS256', typ: 'JWT' })
  const payload = base64Url({
    aud: 'authenticated',
    exp: expiresAt,
    iat: now,
    sub: user.id,
    email: user.email,
    role: 'authenticated',
    aal: 'aal1',
    amr: [{ method: 'password', timestamp: now }],
    session_id: randomUUID(),
  })
  return { accessToken: `${header}.${payload}.local-db-test-sig`, expiresAt }
}

function buildLocalGotrueUser(row: {
  id: string
  email: string | null
  email_confirmed_at: string | null
  raw_user_meta_data: Record<string, unknown> | null
  raw_app_meta_data: Record<string, unknown> | null
  created_at: string | null
  updated_at: string | null
}): GotrueUser {
  return {
    id: row.id,
    email: row.email ?? undefined,
    aud: 'authenticated',
    role: 'authenticated',
    email_confirmed_at: row.email_confirmed_at ?? undefined,
    user_metadata: row.raw_user_meta_data ?? {},
    app_metadata: row.raw_app_meta_data ?? { provider: 'email', providers: ['email'] },
    created_at: row.created_at ?? new Date().toISOString(),
    updated_at: row.updated_at ?? new Date().toISOString(),
  } as GotrueUser
}

function createLocalDbAuth() {
  let session: AuthSession | null = null

  async function insertLocalUser(input: {
    email?: string
    password?: string
    email_confirm?: boolean
    user_metadata?: Record<string, unknown>
    app_metadata?: Record<string, unknown>
  }): Promise<{ data: { user: GotrueUser | null }, error: LocalStackError | null }> {
    const email = (input.email ?? '').trim().toLowerCase()
    if (!email)
      return { data: { user: null }, error: new LocalStackError('AuthApiError', 'Email is required', 400) }
    const id = randomUUID()
    const password = input.password ?? randomUUID()
    const confirmedAt = input.email_confirm ? new Date().toISOString() : null
    const appMeta = { provider: 'email', providers: ['email'], ...(input.app_metadata ?? {}) }
    const userMeta = input.user_metadata ?? {}
    try {
      const { rows } = await getLocalAuthPool().query<{
        id: string
        email: string | null
        email_confirmed_at: string | null
        raw_user_meta_data: Record<string, unknown> | null
        raw_app_meta_data: Record<string, unknown> | null
        created_at: string | null
        updated_at: string | null
      }>(
        `INSERT INTO auth.users (
           id, instance_id, aud, role, email, encrypted_password,
           email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
           created_at, updated_at
         ) VALUES (
           $1::uuid, '00000000-0000-0000-0000-000000000000'::uuid,
           'authenticated', 'authenticated', $2,
           extensions.crypt($3, extensions.gen_salt('bf', 4)),
           $4::timestamptz, $5::jsonb, $6::jsonb, now(), now()
         )
         RETURNING id, email, email_confirmed_at::text, raw_user_meta_data, raw_app_meta_data, created_at::text, updated_at::text`,
        [id, email, password, confirmedAt, JSON.stringify(appMeta), JSON.stringify(userMeta)],
      )
      return { data: { user: buildLocalGotrueUser(rows[0]!) }, error: null }
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { data: { user: null }, error: new LocalStackError('AuthApiError', message, 422) }
    }
  }

  async function signInLocal(input: Credentials): Promise<AuthResult> {
    const email = input.email.trim().toLowerCase()
    const { rows } = await getLocalAuthPool().query<{
      id: string
      email: string | null
      encrypted_password: string | null
      email_confirmed_at: string | null
      raw_user_meta_data: Record<string, unknown> | null
      raw_app_meta_data: Record<string, unknown> | null
      created_at: string | null
      updated_at: string | null
      password_ok: boolean
    }>(
      `SELECT id, email, encrypted_password, email_confirmed_at::text,
              raw_user_meta_data, raw_app_meta_data, created_at::text, updated_at::text,
              (encrypted_password IS NOT NULL AND encrypted_password = extensions.crypt($2, encrypted_password)) AS password_ok
       FROM auth.users
       WHERE lower(email) = $1 AND deleted_at IS NULL
       LIMIT 1`,
      [email, input.password],
    )
    const row = rows[0]
    if (!row || !row.password_ok) {
      return { data: { user: null, session: null }, error: new LocalStackError('AuthApiError', 'Invalid login credentials', 400, 'invalid_credentials') }
    }
    const user = buildLocalGotrueUser(row)
    const { accessToken, expiresAt } = buildLocalJwt({ id: row.id, email: row.email ?? email })
    session = {
      access_token: accessToken,
      refresh_token: `local-refresh-${randomUUID()}`,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: expiresAt,
      user,
    }
    return { data: { user, session }, error: null }
  }

  const admin = {
    createUser: insertLocalUser,
    deleteUser: async (userId: string) => {
      try {
        await getLocalAuthPool().query('DELETE FROM auth.users WHERE id = $1::uuid', [userId])
        return { data: { user: null }, error: null }
      }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { data: { user: null }, error: new LocalStackError('AuthApiError', message, 500) }
      }
    },
    getUserById: async (userId: string) => {
      const { rows } = await getLocalAuthPool().query(
        `SELECT id, email, email_confirmed_at::text, raw_user_meta_data, raw_app_meta_data, created_at::text, updated_at::text
         FROM auth.users WHERE id = $1::uuid LIMIT 1`,
        [userId],
      )
      if (!rows[0])
        return { data: { user: null }, error: new LocalStackError('AuthApiError', 'User not found', 404) }
      return { data: { user: buildLocalGotrueUser(rows[0]) }, error: null }
    },
    updateUserById: async (userId: string, attrs: { email?: string, password?: string, email_confirm?: boolean, user_metadata?: Record<string, unknown>, app_metadata?: Record<string, unknown> }) => {
      const sets: string[] = ['updated_at = now()']
      const params: unknown[] = [userId]
      if (attrs.email !== undefined) {
        params.push(attrs.email.trim().toLowerCase())
        sets.push(`email = $${params.length}`)
      }
      if (attrs.password !== undefined) {
        params.push(attrs.password)
        sets.push(`encrypted_password = extensions.crypt($${params.length}, extensions.gen_salt('bf', 4))`)
      }
      if (attrs.email_confirm)
        sets.push('email_confirmed_at = COALESCE(email_confirmed_at, now())')
      if (attrs.user_metadata !== undefined) {
        params.push(JSON.stringify(attrs.user_metadata))
        sets.push(`raw_user_meta_data = $${params.length}::jsonb`)
      }
      if (attrs.app_metadata !== undefined) {
        params.push(JSON.stringify(attrs.app_metadata))
        sets.push(`raw_app_meta_data = $${params.length}::jsonb`)
      }
      const { rows } = await getLocalAuthPool().query(
        `UPDATE auth.users SET ${sets.join(', ')} WHERE id = $1::uuid
         RETURNING id, email, email_confirmed_at::text, raw_user_meta_data, raw_app_meta_data, created_at::text, updated_at::text`,
        params,
      )
      if (!rows[0])
        return { data: { user: null }, error: new LocalStackError('AuthApiError', 'User not found', 404) }
      return { data: { user: buildLocalGotrueUser(rows[0]) }, error: null }
    },
  } as unknown as GotrueAdmin

  const auth = {
    signUp: async (input: Credentials): Promise<AuthResult> => {
      const created = await insertLocalUser({ ...input, email_confirm: true })
      if (created.error || !created.data.user)
        return { data: { user: null, session: null }, error: created.error! }
      return signInLocal(input)
    },
    signInWithPassword: signInLocal,
    signOut: async ({ scope }: { scope?: 'global' | 'local' | 'others' } = {}): Promise<{ error: LocalStackError | null }> => {
      if (scope !== 'others')
        session = null
      return { error: null }
    },
    getSession: async (): Promise<{ data: { session: AuthSession | null }, error: null }> => ({ data: { session }, error: null }),
    admin,
  }

  return { auth, session: () => session }
}

export function createLocalStackHttp(url: string, key: string, options: LocalStackOptions) {
  const base = url.replace(/\/+$/, '')
  if (base === LOCAL_DB_NO_API_BASE) {
    const localDb = createLocalDbAuth()
    const storage = { from: (bucket: string) => storageBucket(base, bucket, () => ({})) }
    const functions = {
      invoke: async () => ({
        data: null,
        error: new LocalStackError('FunctionsHttpError', 'Edge Functions are unavailable in local-db-only mode', 503),
        response: undefined,
      }),
    }
    return { auth: localDb.auth, storage, functions, session: localDb.session }
  }
  // Kept in memory only, like supabase-js with `persistSession: false`.
  let session: AuthSession | null = null

  const gotrue = (method: string, path: string, body?: unknown, jwt?: string) => send('AuthApiError', `${base}/auth/v1/${path}`, {
    method,
    headers: {
      'apikey': key,
      'Authorization': `Bearer ${jwt ?? key}`,
      'X-Supabase-Api-Version': '2024-01-01',
      'Content-Type': 'application/json;charset=UTF-8',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  // auth-js `_sessionResponse`: a token answer is a session, otherwise the body is the user.
  const sessionResult = ({ payload, error }: RawResult): AuthResult => {
    if (error)
      return { data: { user: null, session: null }, error }
    const next: AuthSession | null = payload?.access_token ? payload : null
    if (next)
      session = next
    const user: GotrueUser | null = payload?.user ?? (typeof payload?.id === 'string' ? payload : null)
    return { data: { user, session: next }, error: null }
  }

  const credentials = ({ email, password }: Credentials) => ({ email, password, gotrue_meta_security: {} })

  // Like supabase-js: the global headers first, then apikey, then the session's token or the key.
  const stackHeaders = (extra: Record<string, string> = {}): Record<string, string> => {
    const headers: Record<string, string> = { ...options.headers, ...extra }
    const has = (name: string) => Object.keys(headers).some(header => header.toLowerCase() === name)
    if (!has('apikey'))
      headers.apikey = key
    if (!has('authorization'))
      headers.Authorization = `Bearer ${session?.access_token ?? key}`
    return headers
  }

  const auth = {
    signUp: async (input: Credentials): Promise<AuthResult> =>
      sessionResult(await gotrue('POST', 'signup', { ...credentials(input), data: {}, code_challenge: null, code_challenge_method: null })),
    signInWithPassword: async (input: Credentials): Promise<AuthResult> => {
      const result = sessionResult(await gotrue('POST', 'token?grant_type=password', credentials(input)))
      if (result.error || result.data.session)
        return result
      return { data: { user: null, session: null }, error: new LocalStackError('AuthSessionMissingError', 'Auth session or user missing', 400) }
    },
    // Like supabase-js, a 401/403/404 (session already gone) still signs out.
    signOut: async ({ scope }: { scope?: 'global' | 'local' | 'others' } = {}): Promise<{ error: LocalStackError | null }> => {
      const token = session?.access_token
      if (scope !== 'others')
        session = null
      if (!token)
        return { error: null }
      const { error } = await gotrue('POST', `logout?scope=${scope ?? 'global'}`, undefined, token)
      return { error: error && ![401, 403, 404].includes(error.status) ? error : null }
    },
    getSession: async (): Promise<{ data: { session: AuthSession | null }, error: null }> => ({ data: { session }, error: null }),
    admin: localGotrueAdmin(base, key),
  }

  const storage = {
    from: (bucket: string) => storageBucket(base, bucket, stackHeaders),
  }

  const functions = {
    invoke: async (name: string, init: { body?: unknown, headers?: Record<string, string>, method?: string } = {}) => {
      const { status, payload, error } = await send('FunctionsHttpError', `${cloudflareWorkerUrl('CLOUDFLARE_API_URL', 8787)}/${name}`, {
        method: init.method ?? 'POST',
        headers: stackHeaders({ 'Content-Type': 'application/json', ...init.headers }),
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      })
      return error ? { data: null, error, response: undefined } : { data: payload, error: null, response: { status } }
    },
  }

  return { auth, storage, functions, session: () => session }
}

/**
 * A `GOTRUE` binding for backend code run in-process under Node (`app.request`): what the
 * local GoTrue Worker does for the local Workers, it sends `https://gotrue/<path>` to the
 * local stack's GoTrue. `key`, when given, replaces the caller's credentials.
 */
export function localGotrueBinding(base: string, key?: string) {
  return {
    fetch: (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers)
      if (key) {
        headers.set('apikey', key)
        headers.set('Authorization', `Bearer ${key}`)
      }
      return fetch(url.replace(/^https:\/\/gotrue\//, `${base}/auth/v1/`), { ...init, headers })
    },
  }
}

/**
 * `gotrueAdmin()` from the backend with this client's URL and key. Under Node,
 * the backend's getEnv reads process.env, not the context, so the request goes
 * through the context's GOTRUE binding and the binding sets the key, as
 * supabase-js does with the client's key.
 */
function localGotrueAdmin(base: string, key: string): GotrueAdmin {
  const GOTRUE = localGotrueBinding(base, key)
  return gotrueAdmin({ env: { GOTRUE } } as unknown as Context)
}

type StorageResult<T> = { data: T, error: null } | { data: null, error: LocalStackError }

function storageResult<T>({ payload, error }: RawResult, data: (payload: any) => T): StorageResult<T> {
  return error ? { data: null, error } : { data: data(payload), error: null }
}

// storage-js `_removeEmptyFolders` and `_getFinalPath`.
function cleanPath(path: string): string {
  return path.replace(/^\/|\/$/g, '').replace(/\/+/g, '/')
}

function storageBucket(base: string, bucket: string, headers: (extra?: Record<string, string>) => Record<string, string>) {
  const root = `${base}/storage/v1`
  const objectPath = (path: string) => `${bucket}/${path.replace(/^\/+/, '')}`
  const json = (method: string, path: string, body: unknown) => send('StorageApiError', `${root}/${path}`, {
    method,
    headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  })

  return {
    download: async (path: string): Promise<StorageResult<Blob>> => {
      const response = await fetch(`${root}/object/${objectPath(path)}`, { headers: headers() })
      if (!response.ok)
        return { data: null, error: responseError('StorageApiError', response, await response.text()) }
      return { data: await response.blob(), error: null }
    },
    list: async (path: string, options: { search?: string, limit?: number, offset?: number } = {}): Promise<StorageResult<Array<{ name: string, [key: string]: unknown }>>> =>
      storageResult(await json('POST', `object/list/${bucket}`, { limit: 100, offset: 0, sortBy: { column: 'name', order: 'asc' }, ...options, prefix: path }), payload => payload),
    remove: async (paths: string[]): Promise<StorageResult<Array<{ name: string, [key: string]: unknown }>>> =>
      storageResult(await json('DELETE', `object/${bucket}`, { prefixes: paths }), payload => payload),
    // Like storage-js for a Blob: sent as form data, so the Blob's own type wins over `contentType`.
    upload: async (path: string, file: Blob, options: { upsert?: boolean, contentType?: string } = {}): Promise<StorageResult<{ path: string, id: string, fullPath: string }>> => {
      const clean = cleanPath(path)
      const body = new FormData()
      body.append('cacheControl', '3600')
      body.append('', file)
      const result = await send('StorageApiError', `${root}/object/${objectPath(clean)}`, {
        method: 'POST',
        headers: headers({ 'x-upsert': String(options.upsert ?? false) }),
        body,
      })
      return storageResult(result, payload => ({ path: clean, id: payload?.Id, fullPath: payload?.Key }))
    },
    createSignedUploadUrl: async (path: string): Promise<StorageResult<{ signedUrl: string, path: string, token: string }>> => {
      const result = await json('POST', `object/upload/sign/${objectPath(path)}`, {})
      if (result.error)
        return { data: null, error: result.error }
      const signed = new URL(`${root}${result.payload.url}`)
      const token = signed.searchParams.get('token')
      if (!token)
        return { data: null, error: new LocalStackError('StorageError', 'No token returned by API', 0) }
      return { data: { signedUrl: signed.toString(), path, token }, error: null }
    },
  }
}

export type LocalStackHttp = Omit<ReturnType<typeof createLocalStackHttp>, 'session'>
