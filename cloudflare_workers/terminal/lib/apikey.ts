import type { Connection, QueryResult } from 'drizzle-orm/postgres/client'
import { connect } from 'drizzle-orm/postgres/client'
import {
  checkAllowedCapgkey,
  checkBuildNativePermission,
  consumeTerminalWsToken as consumeTerminalWsTokenQuery,
  findApikeyByValue,
  finishTerminalSession as finishTerminalSessionQuery,
  finishTerminalSessionAt as finishTerminalSessionAtQuery,
  getApikeyScopeBindings,
  getAppOwnerOrg,
  getTerminalSessionStatus,
  reserveTerminalSession as reserveTerminalSessionQuery,
  setTerminalWsToken as setTerminalWsTokenQuery,
} from '../queries.generated.ts'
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
    const keyRows = await findApikeyByValue.run(client, { apiKey })
    if (keyRows.length !== 1)
      throw new Error('invalid_apikey')
    const row = keyRows[0]!
    if (row.id === null || !row.user_id || !row.rbac_id)
      throw new Error('invalid_apikey')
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
      checkAllowedCapgkey.run(client, { apiKey, modes: [...TERMINAL_APIKEY_MODES], appId }),
      checkBuildNativePermission.run(client, { userId: row.user_id, orgId, appId, apiKey }),
      getApikeyScopeBindings.run(client, { rbacId: row.rbac_id, appId, orgId }),
      getAppOwnerOrg.run(client, { appId }),
    ])

    if (!buildAllowed.ok)
      throw new Error('apikey_missing_build_permission')

    const nowMs = Date.now()
    const appScoped = bindingValid(scoped.app_forever, scoped.app_until_ms, nowMs)
    const orgScoped = bindingValid(scoped.org_forever, scoped.org_until_ms, nowMs)
    assertTerminalApiKeyPolicy(Boolean(allowed.ok), appScoped)
    assertApiKeyScopeExclusive(appScoped, orgScoped)

    if (!orgRow || orgRow.owner_org !== orgId)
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
 * Reylo can issue its query after an await. Drizzle's pipelinedTransaction requires
 * synchronous enqueueing, otherwise it rolls back before the write reaches the wire.
 */
async function runInWriteTransaction<T>(
  client: Pick<Connection<{ pooled: false }>, 'transaction'>,
  run: (tx: Connection<{ pooled: false }>) => Promise<T>,
): Promise<T> {
  let phase = 'begin'
  const started = Date.now()
  try {
    return await client.transaction({ readOnly: false }, async (tx) => {
      phase = 'set_timeout'
      await tx.query('SET LOCAL statement_timeout = 10000', [], { mode: 'object' })
      phase = 'write'
      const result = await run(tx)
      phase = 'commit'
      return result
    })
  }
  catch (error) {
    console.error(JSON.stringify({ event: 'terminal_transaction_failed', phase, elapsed_ms: Date.now() - started }))
    throw error
  }
}

export async function queryInWriteTransaction<R extends Record<string, unknown>>(
  client: Pick<Connection<{ pooled: false }>, 'transaction'>,
  sql: string,
  params: unknown[],
): Promise<{ rows: R[] }> {
  return await runInWriteTransaction(
    client,
    tx => tx.query(sql, params, { mode: 'object' }) as Promise<QueryResult<R>>,
  )
}

/** A role binding scope is valid when one binding never expires or the latest expiry is ahead. */
export function bindingValid(forever: boolean | null | undefined, untilMs: unknown, nowMs: number): boolean {
  if (forever === true)
    return true
  const until = parseEpochMs(untilMs)
  return until !== undefined && until > nowMs
}

/** Shared expiry check for session status reads, done here so those reads stay cacheable. */
export function sessionLiveAt(row: { status: string, started_at_ms: string | number | bigint, max_duration_minutes: number } | undefined, nowMs: number): number | null {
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
  const ms = typeof value === 'string' || typeof value === 'bigint' ? Number(value) : value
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
    const row = await runInWriteTransaction(
      client,
      tx => reserveTerminalSessionQuery.run(tx, {
        sessionKey: input.sessionKey,
        orgId: input.orgId,
        appId: input.appId,
        apikeyId: input.apikeyId,
        maxDurationMinutes: input.maxDurationMinutes,
        maxConcurrency: input.maxConcurrency,
      }),
    )
    const payload = row.result as { ok: boolean, error?: string, reused?: boolean, created?: boolean, started_at_ms?: number | string, max_duration_minutes?: number, apikey_id?: number | string | null } | null | undefined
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
    const result = await runInWriteTransaction(
      client,
      tx => setTerminalWsTokenQuery.run(tx, { sessionKey, tokenHash, ttlSeconds }),
    )
    return Boolean(result.ok)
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
    const result = await runInWriteTransaction(
      client,
      tx => consumeTerminalWsTokenQuery.run(tx, { sessionKey, tokenHash }),
    )
    return parseEpochMs(result.started_at_ms) ?? null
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
async function readSessionStatus(client: Connection<{ pooled: false }>, sessionKey: string) {
  return (await getTerminalSessionStatus.run(client, { sessionKey })) ?? undefined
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
    const result = await runInWriteTransaction(
      client,
      tx => endedAtMs === undefined
        ? finishTerminalSessionQuery.run(tx, { sessionKey, reason })
        : finishTerminalSessionAtQuery.run(tx, { sessionKey, reason, endedAt: new Date(endedAtMs).toISOString() }),
    )
    // NULL means no session exists for the key (see terminal_session_finish).
    const minutes = result.minutes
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
