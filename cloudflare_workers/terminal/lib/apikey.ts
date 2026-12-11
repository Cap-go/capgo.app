import type { Connection, QueryResult } from 'drizzle-orm/postgres/client'
import { connect } from 'drizzle-orm/postgres/client'
import { sha256Hex } from './crypto.ts'

export { sha256Hex }

export interface PostgresHyperdrive {
  connectionString: string
}

export interface TerminalApiKeyContext {
  apikeyId: number
  userId: string
  rbacId: string
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const TERMINAL_APIKEY_MODES = ['write', 'all'] as const

function connectTerminalDb(hyperdrive: PostgresHyperdrive): Promise<Connection<{ pooled: false }>> {
  return connect({
    url: hyperdrive.connectionString,
    connectTimeout: 5000,
    int8: 'string',
    temporal: 'string',
  })
}

function queryObjects<R extends Record<string, unknown>>(
  client: Pick<Connection<{ pooled: false }>, 'query'>,
  sql: string,
  params: readonly unknown[],
): Promise<QueryResult<R>> {
  return client.query(sql, params, { mode: 'object' }) as Promise<QueryResult<R>>
}

export function assertTerminalApiKeyPolicy(allowedModes: boolean, appScoped: boolean): void {
  if (!allowedModes)
    throw new Error('apikey_app_forbidden')
  if (!appScoped)
    throw new Error('apikey_not_app_scoped')
}

export function assertApiKeyScopeExclusive(appScoped: boolean, orgScoped: boolean): void {
  if (appScoped && orgScoped)
    throw new Error('apikey_ambiguous_scope')
}

export async function validateApiKeyForApp(
  hyperdrive: PostgresHyperdrive,
  apiKey: string,
  rawOrgId: string,
  appId: string,
): Promise<TerminalApiKeyContext> {
  // PostgreSQL returns UUIDs in lowercase; compare one canonical spelling everywhere.
  const orgId = rawOrgId.toLowerCase()
  const client = await connectTerminalDb(hyperdrive)
  try {
    const keyRows = await queryObjects<{
      id: string
      user_id: string
      rbac_id: string
      expires_at: string | null
    }>(
      client,
      'SELECT id, user_id, rbac_id, expires_at FROM public.find_apikey_by_value($1::text)',
      [apiKey],
    )
    if (keyRows.rowCount !== 1)
      throw new Error('invalid_apikey')
    const row = keyRows.rows[0]!
    if (row.expires_at && new Date(row.expires_at) < new Date())
      throw new Error('apikey_expired')

    // Same permission as /build/terminal and native builds: a write key with other app
    // permissions (notifications, settings) may not start billed sandboxes.
    if (!UUID_RE.test(orgId))
      throw new Error('app_org_mismatch')

    // Pipeline the four independent read-only checks in a single round trip over Hyperdrive.
    // No now() in the scope read: Hyperdrive never caches a query with a volatile function, so
    // the binding expiries are returned and compared here instead.
    const [allowed, buildAllowed, scoped, orgRow] = await Promise.all([
      queryObjects<{ ok: boolean }>(
        client,
        `SELECT public.is_allowed_capgkey($1::text, $2::text[], $3::varchar) AS ok`,
        [apiKey, [...TERMINAL_APIKEY_MODES], appId],
      ),
      queryObjects<{ ok: boolean }>(
        client,
        `SELECT public.rbac_check_permission_direct('app.build_native', $1::uuid, $2::uuid, $3::varchar, NULL::bigint, $4::text) AS ok`,
        [row.user_id, orgId, appId, apiKey],
      ),
      queryObjects<BindingValidity & Record<string, unknown>>(
        client,
        `SELECT
          (SELECT bool_or(rb.expires_at IS NULL)
            FROM public.role_bindings AS rb
            INNER JOIN public.apps AS a ON a.id = rb.app_id
            WHERE rb.principal_type = public.rbac_principal_apikey()
              AND rb.principal_id = $1::uuid
              AND rb.scope_type = public.rbac_scope_app()
              AND a.app_id = $2::varchar) AS app_forever,
          (SELECT floor(extract(epoch FROM max(rb.expires_at)) * 1000)::bigint
            FROM public.role_bindings AS rb
            INNER JOIN public.apps AS a ON a.id = rb.app_id
            WHERE rb.principal_type = public.rbac_principal_apikey()
              AND rb.principal_id = $1::uuid
              AND rb.scope_type = public.rbac_scope_app()
              AND a.app_id = $2::varchar) AS app_until_ms,
          (SELECT bool_or(rb.expires_at IS NULL)
            FROM public.role_bindings AS rb
            WHERE rb.principal_type = public.rbac_principal_apikey()
              AND rb.principal_id = $1::uuid
              AND rb.scope_type = public.rbac_scope_org()
              AND rb.org_id = $3::uuid) AS org_forever,
          (SELECT floor(extract(epoch FROM max(rb.expires_at)) * 1000)::bigint
            FROM public.role_bindings AS rb
            WHERE rb.principal_type = public.rbac_principal_apikey()
              AND rb.principal_id = $1::uuid
              AND rb.scope_type = public.rbac_scope_org()
              AND rb.org_id = $3::uuid) AS org_until_ms`,
        [row.rbac_id, appId, orgId],
      ),
      queryObjects<{ owner_org: string }>(
        client,
        'SELECT owner_org FROM public.apps WHERE app_id = $1',
        [appId],
      ),
    ])

    if (!buildAllowed.rows[0]?.ok)
      throw new Error('apikey_missing_build_permission')

    const nowMs = Date.now()
    const appScoped = bindingValid(scoped.rows[0]?.app_forever, scoped.rows[0]?.app_until_ms, nowMs)
    const orgScoped = bindingValid(scoped.rows[0]?.org_forever, scoped.rows[0]?.org_until_ms, nowMs)
    assertTerminalApiKeyPolicy(Boolean(allowed.rows[0]?.ok), appScoped)
    assertApiKeyScopeExclusive(appScoped, orgScoped)

    if (orgRow.rowCount !== 1 || orgRow.rows[0]!.owner_org !== orgId)
      throw new Error('app_org_mismatch')

    return {
      apikeyId: Number(row.id),
      userId: row.user_id,
      rbacId: row.rbac_id,
    }
  }
  finally {
    await client.end().catch(() => {})
  }
}

/**
 * Runs a statement that calls a writing function inside BEGIN READ WRITE ... COMMIT.
 * Hyperdrive caches a bare `SELECT fn(...)` by query text and params (about 60s), so a
 * repeated call with the same params (a replayed ws token hash, a reserve after the
 * session ended, a finish retry) could be answered from cache and the write would never
 * reach the database. Queries inside a transaction are not cached.
 *
 * Uses Drizzle Postgres pipelinedTransaction so BEGIN READ WRITE, SET LOCAL statement_timeout,
 * the write statement, and COMMIT share a single round trip (rolling back automatically on error).
 */
export async function queryInWriteTransaction<R extends Record<string, unknown>>(
  client: Pick<Connection<{ pooled: false }>, 'pipelinedTransaction'>,
  sql: string,
  params: unknown[],
): Promise<{ rows: R[] }> {
  const [, result] = await client.pipelinedTransaction<QueryResult<Record<string, unknown>>>(
    { readOnly: false },
    tx => [
      tx.query('SET LOCAL statement_timeout = 10000', [], { mode: 'object' }),
      tx.query(sql, params, { mode: 'object' }),
    ],
  )
  return result as QueryResult<R>
}

interface BindingValidity {
  app_forever: boolean | null
  app_until_ms: string | number | null
  org_forever: boolean | null
  org_until_ms: string | number | null
}

/** A role binding scope is valid when one binding never expires or the latest expiry is ahead. */
export function bindingValid(forever: boolean | null | undefined, untilMs: unknown, nowMs: number): boolean {
  if (forever === true)
    return true
  const until = parseEpochMs(untilMs)
  return until !== undefined && until > nowMs
}

/** Shared expiry check for session status reads, done here so those reads stay cacheable. */
export function sessionLiveAt(row: { status: string, started_at_ms: string | number, max_duration_minutes: number } | undefined, nowMs: number): number | null {
  if (!row || row.status !== 'active')
    return null
  const startedAtMs = parseEpochMs(row.started_at_ms)
  if (startedAtMs === undefined || startedAtMs + row.max_duration_minutes * 60_000 <= nowMs)
    return null
  return startedAtMs
}

/** A session length from the DB: whole minutes in the table's 1..120 range. */
export function parseSessionMinutes(value: unknown): number | undefined {
  const minutes = typeof value === 'string' ? Number(value) : value
  return typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 1 && minutes <= 120 ? minutes : undefined
}

function parseEpochMs(value: unknown): number | undefined {
  const ms = typeof value === 'string' ? Number(value) : value
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : undefined
}

function reservedKeyIdOf(value: unknown): string | undefined {
  const id = Number(value)
  return value !== null && value !== undefined && Number.isSafeInteger(id) && id > 0 ? String(id) : undefined
}

export async function reserveTerminalSession(
  hyperdrive: PostgresHyperdrive,
  input: {
    sessionKey: string
    orgId: string
    appId: string
    apikeyId: number
    maxDurationMinutes: number
    maxConcurrency: number
  },
): Promise<{ ok: boolean, error?: string, reused?: boolean, created?: boolean, startedAtMs?: number, maxDurationMinutes?: number, reservedKeyId?: string }> {
  const client = await connectTerminalDb(hyperdrive)
  try {
    // A reused reservation returns the key id it was made with, from the write itself, so
    // the session knows which key may still become its creator.
    const result = await queryInWriteTransaction<{ result: { ok: boolean, error?: string, reused?: boolean, created?: boolean, started_at_ms?: number | string, max_duration_minutes?: number, apikey_id?: number | string | null } }>(
      client,
      `SELECT public.terminal_session_reserve(
      $1::text, $2::uuid, $3::text, $4::bigint, $5::integer, $6::integer
    ) AS result`,
      [
        input.sessionKey,
        input.orgId,
        input.appId,
        input.apikeyId,
        input.maxDurationMinutes,
        input.maxConcurrency,
      ],
    )
    const payload = result.rows[0]?.result
    if (!payload?.ok)
      return { ok: false, error: payload?.error ?? 'reserve_failed' }
    return {
      ok: true,
      reused: payload.reused === true,
      created: payload.created === true,
      startedAtMs: parseEpochMs(payload.started_at_ms),
      maxDurationMinutes: parseSessionMinutes(payload.max_duration_minutes),
      ...(reservedKeyIdOf(payload.apikey_id) ? { reservedKeyId: reservedKeyIdOf(payload.apikey_id) } : {}),
    }
  }
  finally {
    await client.end().catch(() => {})
  }
}

export async function setTerminalWsToken(
  hyperdrive: PostgresHyperdrive,
  sessionKey: string,
  tokenHash: string,
  ttlSeconds: number,
): Promise<boolean> {
  const client = await connectTerminalDb(hyperdrive)
  try {
    const result = await queryInWriteTransaction<{ ok: boolean }>(
      client,
      'SELECT public.terminal_session_set_ws_token($1::text, $2::text, $3::integer) AS ok',
      [sessionKey, tokenHash, ttlSeconds],
    )
    return Boolean(result.rows[0]?.ok)
  }
  finally {
    await client.end().catch(() => {})
  }
}

export async function consumeTerminalWsToken(
  hyperdrive: PostgresHyperdrive,
  sessionKey: string,
  tokenHash: string,
): Promise<number | null> {
  const client = await connectTerminalDb(hyperdrive)
  try {
    // The consume is a write, so its result (the live session's started_at) is never a
    // cached read; the upgrade relies on it instead of a separate status read.
    const result = await queryInWriteTransaction<{ started_at_ms: string | number | null }>(
      client,
      'SELECT public.terminal_session_consume_ws_token($1::text, $2::text) AS started_at_ms',
      [sessionKey, tokenHash],
    )
    return parseEpochMs(result.rows[0]?.started_at_ms) ?? null
  }
  finally {
    await client.end().catch(() => {})
  }
}

/**
 * Stored status of a session. No now() here: Hyperdrive caches this read (about 60s) only
 * without volatile functions, so the deadline is checked in the Worker. A cached read can
 * lag an end by up to the cache TTL; the session Durable Object stays authoritative and
 * refuses tools once it has ended, and every write runs in a transaction.
 */
async function readSessionStatus(client: Pick<Connection<{ pooled: false }>, 'query'>, sessionKey: string) {
  const result = await queryObjects<{ status: string, started_at_ms: string | number, max_duration_minutes: number }>(
    client,
    `SELECT t.status,
      floor(extract(epoch FROM t.started_at) * 1000)::bigint AS started_at_ms,
      t.max_duration_minutes
    FROM public.terminal_sessions t
    WHERE t.session_key = $1::text`,
    [sessionKey],
  )
  return result.rows[0]
}

/**
 * DB started_at (epoch ms) and reserved length of the active session, or null when it is not
 * active. Both seed a Durable Object that a request wakes before the start's arm reached it.
 */
export async function activeTerminalSession(
  hyperdrive: PostgresHyperdrive,
  sessionKey: string,
): Promise<{ startedAtMs: number, maxDurationMinutes?: number } | null> {
  const client = await connectTerminalDb(hyperdrive)
  try {
    const row = await readSessionStatus(client, sessionKey)
    const startedAtMs = sessionLiveAt(row, Date.now())
    if (startedAtMs === null)
      return null
    const maxDurationMinutes = parseSessionMinutes(row?.max_duration_minutes)
    return maxDurationMinutes === undefined ? { startedAtMs } : { startedAtMs, maxDurationMinutes }
  }
  finally {
    await client.end().catch(() => {})
  }
}

export async function finalizeTerminalSession(
  hyperdrive: PostgresHyperdrive,
  sessionKey: string,
  reason: string,
  endedAtMs?: number,
): Promise<{ billedMinutes: number, finalized: boolean, sessionExists: boolean }> {
  const client = await connectTerminalDb(hyperdrive)
  try {
    const endedAt = endedAtMs === undefined ? null : new Date(endedAtMs).toISOString()
    const result = await queryInWriteTransaction<{ minutes: number | null }>(
      client,
      'SELECT public.terminal_session_finish($1::text, $2::text, $3::timestamptz) AS minutes',
      [sessionKey, reason, endedAt],
    )
    // NULL means no session exists for the key (see terminal_session_finish).
    const minutes = result.rows[0]?.minutes
    return { billedMinutes: minutes ?? 0, finalized: true, sessionExists: minutes !== null && minutes !== undefined }
  }
  finally {
    await client.end().catch(() => {})
  }
}

export async function finishTerminalSession(
  hyperdrive: PostgresHyperdrive,
  sessionKey: string,
  reason: string,
): Promise<number> {
  const { billedMinutes } = await finalizeTerminalSession(hyperdrive, sessionKey, reason)
  return billedMinutes
}
