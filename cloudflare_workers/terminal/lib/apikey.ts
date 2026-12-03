import type { QueryResultRow } from 'pg'
import { Client } from 'pg'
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
  orgId: string,
  appId: string,
): Promise<TerminalApiKeyContext> {
  const client = new Client({ connectionString: hyperdrive.connectionString })
  await client.connect()
  try {
    const keyRows = await client.query<{
      id: string
      user_id: string
      rbac_id: string
      expires_at: string | null
    }>(
      'SELECT id, user_id, rbac_id, expires_at FROM public.find_apikey_by_value($1::text)',
      [apiKey],
    )
    if (keyRows.rowCount !== 1)
      throw new Error('invalid_apikey')
    const row = keyRows.rows[0]!
    if (row.expires_at && new Date(row.expires_at) < new Date())
      throw new Error('apikey_expired')

    const allowed = await client.query<{ ok: boolean }>(
      `SELECT public.is_allowed_capgkey($1::text, $2::text[], $3::varchar) AS ok`,
      [apiKey, [...TERMINAL_APIKEY_MODES], appId],
    )

    // Same permission as /build/terminal and native builds: a write key with other app
    // permissions (notifications, settings) may not start billed sandboxes.
    if (!UUID_RE.test(orgId))
      throw new Error('app_org_mismatch')
    const buildAllowed = await client.query<{ ok: boolean }>(
      `SELECT public.rbac_check_permission_direct('app.build_native', $1::uuid, $2::uuid, $3::varchar, NULL::bigint, $4::text) AS ok`,
      [row.user_id, orgId, appId, apiKey],
    )
    if (!buildAllowed.rows[0]?.ok)
      throw new Error('apikey_missing_build_permission')

    const scoped = await client.query<{ app_ok: boolean, org_ok: boolean }>(
      `SELECT
        EXISTS (
          SELECT 1
          FROM public.role_bindings AS rb
          INNER JOIN public.apps AS a ON a.id = rb.app_id
          WHERE rb.principal_type = public.rbac_principal_apikey()
            AND rb.principal_id = $1::uuid
            AND rb.scope_type = public.rbac_scope_app()
            AND a.app_id = $2::varchar
            AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
        ) AS app_ok,
        EXISTS (
          SELECT 1
          FROM public.role_bindings AS rb
          WHERE rb.principal_type = public.rbac_principal_apikey()
            AND rb.principal_id = $1::uuid
            AND rb.scope_type = public.rbac_scope_org()
            AND rb.org_id::text = $3::text
            AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.now())
        ) AS org_ok`,
      [row.rbac_id, appId, orgId],
    )
    const appScoped = Boolean(scoped.rows[0]?.app_ok)
    const orgScoped = Boolean(scoped.rows[0]?.org_ok)
    assertTerminalApiKeyPolicy(Boolean(allowed.rows[0]?.ok), appScoped)
    assertApiKeyScopeExclusive(appScoped, orgScoped)

    const orgRow = await client.query<{ owner_org: string }>(
      'SELECT owner_org FROM public.apps WHERE app_id = $1',
      [appId],
    )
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
 */
export async function queryInWriteTransaction<R extends QueryResultRow>(
  client: Pick<Client, 'query'>,
  sql: string,
  params: unknown[],
): Promise<{ rows: R[] }> {
  await client.query('BEGIN READ WRITE; SET LOCAL statement_timeout = 10000')
  try {
    const result = await client.query<R>(sql, params)
    await client.query('COMMIT')
    return result
  }
  catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  }
}

function parseEpochMs(value: unknown): number | undefined {
  const ms = typeof value === 'string' ? Number(value) : value
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : undefined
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
): Promise<{ ok: boolean, error?: string, reused?: boolean, created?: boolean, startedAtMs?: number }> {
  const client = new Client({ connectionString: hyperdrive.connectionString })
  await client.connect()
  try {
    const result = await queryInWriteTransaction<{ result: { ok: boolean, error?: string, reused?: boolean, created?: boolean, started_at_ms?: number | string } }>(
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
  const client = new Client({ connectionString: hyperdrive.connectionString })
  await client.connect()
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
): Promise<boolean> {
  const client = new Client({ connectionString: hyperdrive.connectionString })
  await client.connect()
  try {
    const result = await queryInWriteTransaction<{ ok: boolean }>(
      client,
      'SELECT public.terminal_session_consume_ws_token($1::text, $2::text) AS ok',
      [sessionKey, tokenHash],
    )
    return Boolean(result.rows[0]?.ok)
  }
  finally {
    await client.end().catch(() => {})
  }
}

/** DB started_at (epoch ms) of the active session, or null when it is not active. */
export async function activeTerminalSessionStartedAtMs(
  hyperdrive: PostgresHyperdrive,
  sessionKey: string,
): Promise<number | null> {
  const client = new Client({ connectionString: hyperdrive.connectionString })
  await client.connect()
  try {
    const result = await client.query<{ started_at_ms: string | number }>(
      `SELECT floor(extract(epoch FROM t.started_at) * 1000)::bigint AS started_at_ms
      FROM public.terminal_sessions t
      WHERE t.session_key = $1::text
        AND t.status = 'active'
        AND t.started_at + make_interval(mins => t.max_duration_minutes) > pg_catalog.now()`,
      [sessionKey],
    )
    const row = result.rows[0]
    if (!row)
      return null
    return parseEpochMs(row.started_at_ms) ?? null
  }
  finally {
    await client.end().catch(() => {})
  }
}

export async function isTerminalSessionActive(
  hyperdrive: PostgresHyperdrive,
  sessionKey: string,
): Promise<boolean> {
  const client = new Client({ connectionString: hyperdrive.connectionString })
  await client.connect()
  try {
    const result = await client.query<{ active: boolean }>(
      `SELECT EXISTS (
        SELECT 1 FROM public.terminal_sessions t
        WHERE t.session_key = $1::text
          AND t.status = 'active'
          AND t.started_at + make_interval(mins => t.max_duration_minutes) > pg_catalog.now()
      ) AS active`,
      [sessionKey],
    )
    return Boolean(result.rows[0]?.active)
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
): Promise<{ billedMinutes: number, finalized: boolean }> {
  const client = new Client({ connectionString: hyperdrive.connectionString })
  await client.connect()
  try {
    const endedAt = endedAtMs === undefined ? null : new Date(endedAtMs).toISOString()
    const result = await queryInWriteTransaction<{ minutes: number }>(
      client,
      'SELECT public.terminal_session_finish($1::text, $2::text, $3::timestamptz) AS minutes',
      [sessionKey, reason, endedAt],
    )
    const billedMinutes = result.rows[0]?.minutes ?? 0
    return { billedMinutes, finalized: true }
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
