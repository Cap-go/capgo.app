import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import type { Client, Pool } from 'pg'

type PgHandle = Client | Pool
type AccessMode = 'read only' | 'read write'
type RawQueryFn = (...args: unknown[]) => unknown
type QueryCallback = (error: unknown, result?: unknown) => void

interface ClientWithTxStatus {
  query: RawQueryFn
  getTransactionStatus: () => string | null
}

interface PoolWithConnectEvent {
  connect: (...args: unknown[]) => unknown
  on: (event: string, listener: (client: unknown) => void) => unknown
}

interface ClientRecoveryState {
  inFlight: number
  recovery: Promise<void> | null
  drainWaiters: Array<() => void>
}

const accessModes = new WeakMap<object, AccessMode>()
const wrappedQueryFns = new WeakSet<RawQueryFn>()
const wrappedPools = new WeakSet<object>()
const clientStates = new WeakMap<object, ClientRecoveryState>()

// Matches withPgTransaction. The postgres role has no idle-in-transaction
// timeout, so a transaction stalled on non-SQL work would otherwise pin its
// Hyperdrive origin connection indefinitely.
export const TRANSACTION_IDLE_TIMEOUT_MS = 15000

// One simple query so an abandoned request after BEGIN cannot leave a Hyperdrive
// origin connection idle in transaction with no timeout (postgres role has none).
export const BEGIN_WRITE_TRANSACTION_SQL = `BEGIN READ WRITE; SET LOCAL idle_in_transaction_session_timeout = ${TRANSACTION_IDLE_TIMEOUT_MS}`

// Used only when an autocommit write on a read-write client fails with 25006
// (leaked session default_transaction_read_only = on on a pooled backend).
// RESET heals that backend session on COMMIT so later autocommit writes stop
// hitting 25006 for the rest of the pooler's server_lifetime.
const RECOVER_READ_WRITE_BEGIN_SQL = `${BEGIN_WRITE_TRANSACTION_SQL}; RESET default_transaction_read_only`
const READ_ONLY_SQLSTATE = '25006'
const TX_CONTROL_SQL_RE = /^(?:BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|PREPARE|EXECUTE|DEALLOCATE|DISCARD|RESET|SET\s+(?:LOCAL\s+|SESSION\s+)?(?:TRANSACTION|CHARACTERISTICS))\b/i

function isDedicatedReadReplica(source: string) {
  return source.startsWith('HYPERDRIVE_CAPGO_READ_') || source === 'local_read_replica'
}

export function readOnlyStartupOptions(source: string, readOnly: boolean) {
  // Only dedicated read pools may carry a session default. A primary Hyperdrive
  // binding may itself point to a transaction pooler, regardless of its name.
  return readOnly && isDedicatedReadReplica(source) ? '-c default_transaction_read_only=on' : undefined
}

export function getPgAccessMode(client: object): AccessMode {
  return accessModes.get(client) ?? 'read write'
}

export function inheritPgAccessMode(owner: object, client: object) {
  accessModes.set(client, getPgAccessMode(owner))
}

function isReadOnlySqlState(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== 'object' || depth > 4)
    return false
  if ((error as { code?: unknown }).code === READ_ONLY_SQLSTATE)
    return true
  const cause = (error as { cause?: unknown }).cause
  return cause !== undefined && isReadOnlySqlState(cause, depth + 1)
}

function stripLeadingSqlComments(text: string): string {
  let i = 0
  const len = text.length
  while (i < len) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') {
      i++
    }
    else if (ch === '-' && text[i + 1] === '-') {
      const nl = text.indexOf('\n', i + 2)
      i = nl === -1 ? len : nl + 1
    }
    else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      if (end === -1)
        return ''
      i = end + 2
    }
    else {
      break
    }
  }
  return text.slice(i)
}

function extractQueryText(firstArg: unknown): string | null {
  if (typeof firstArg === 'string')
    return firstArg
  if (firstArg && typeof firstArg === 'object' && 'text' in firstArg && typeof (firstArg as { text?: unknown }).text === 'string')
    return (firstArg as { text: string }).text
  return null
}

function isTransactionControlSql(firstArg: unknown): boolean {
  const text = extractQueryText(firstArg)
  if (!text)
    return false
  return TX_CONTROL_SQL_RE.test(stripLeadingSqlComments(text))
}

function isSubmittableQuery(firstArg: unknown): boolean {
  return typeof firstArg === 'object' && firstArg !== null && typeof (firstArg as { submit?: unknown }).submit === 'function'
}

function isClientWithTxStatus(value: unknown): value is ClientWithTxStatus {
  return typeof value === 'object'
    && value !== null
    && typeof (value as { query?: unknown }).query === 'function'
    && typeof (value as { getTransactionStatus?: unknown }).getTransactionStatus === 'function'
}

function isPoolWithConnectEvent(value: unknown): value is PoolWithConnectEvent {
  return typeof value === 'object'
    && value !== null
    && !isClientWithTxStatus(value)
    && typeof (value as { connect?: unknown }).connect === 'function'
    && typeof (value as { on?: unknown }).on === 'function'
}

function splitQueryCallback(args: unknown[]): { queryArgs: unknown[], callback?: QueryCallback } {
  if (args.length > 1 && typeof args.at(-1) === 'function')
    return { queryArgs: args.slice(0, -1), callback: args.at(-1) as QueryCallback }

  const first = args[0]
  if (first && typeof first === 'object' && 'callback' in first && typeof (first as { callback?: unknown }).callback === 'function') {
    const config = first as Record<string, unknown> & { callback: QueryCallback }
    return { queryArgs: [{ ...config, callback: undefined }, ...args.slice(1)], callback: config.callback }
  }

  return { queryArgs: args }
}

function getClientState(client: object): ClientRecoveryState {
  let state = clientStates.get(client)
  if (!state) {
    state = { inFlight: 0, recovery: null, drainWaiters: [] }
    clientStates.set(client, state)
  }
  return state
}

async function waitForInFlightDrain(state: ClientRecoveryState): Promise<void> {
  if (state.inFlight === 0)
    return
  await new Promise<void>((resolve) => {
    state.drainWaiters.push(resolve)
  })
}

async function runExclusiveRecovery<T>(state: ClientRecoveryState, run: () => Promise<T>): Promise<T> {
  const prev = state.recovery ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const current = prev.then(() => gate)
  state.recovery = current
  try {
    await prev
    await waitForInFlightDrain(state)
    return await run()
  }
  finally {
    if (state.recovery === current)
      state.recovery = null
    release()
  }
}

async function retryAutocommitWrite(
  client: ClientWithTxStatus,
  rawQuery: RawQueryFn,
  queryArgs: unknown[],
  originalError: unknown,
): Promise<unknown> {
  if (client.getTransactionStatus() !== 'I')
    throw originalError

  let txStarted = false
  try {
    await rawQuery(RECOVER_READ_WRITE_BEGIN_SQL)
    txStarted = true
    const result = await rawQuery(...queryArgs)
    await rawQuery('COMMIT')
    return result
  }
  catch (retryError) {
    if (client.getTransactionStatus() !== 'I')
      await Promise.resolve(rawQuery('ROLLBACK')).catch(() => {})
    throw txStarted ? retryError : originalError
  }
}

function releaseInFlight(state: ClientRecoveryState) {
  state.inFlight--
  if (state.inFlight === 0 && state.drainWaiters.length > 0) {
    const waiters = state.drainWaiters.splice(0)
    for (const wake of waiters)
      wake()
  }
}

function canRecoverFromReadOnlyError(
  client: ClientWithTxStatus,
  txStatusBefore: string | null,
  firstArg: unknown,
  error: unknown,
): boolean {
  return getPgAccessMode(client) !== 'read only'
    && txStatusBefore === 'I'
    && isReadOnlySqlState(error)
    && !isTransactionControlSql(firstArg)
}

async function executeWithReadWriteRecovery(
  client: ClientWithTxStatus,
  state: ClientRecoveryState,
  rawQuery: RawQueryFn,
  queryArgs: unknown[],
): Promise<unknown> {
  while (state.recovery)
    await state.recovery

  let inFlightTracked = true
  const txStatusBefore = client.getTransactionStatus()
  state.inFlight++
  try {
    return await rawQuery(...queryArgs)
  }
  catch (error) {
    if (!canRecoverFromReadOnlyError(client, txStatusBefore, queryArgs[0], error))
      throw error

    inFlightTracked = false
    releaseInFlight(state)
    return await runExclusiveRecovery(state, () => retryAutocommitWrite(client, rawQuery, queryArgs, error))
  }
  finally {
    if (inFlightTracked)
      releaseInFlight(state)
  }
}

function installClientReadWriteRecovery(client: ClientWithTxStatus) {
  if (wrappedQueryFns.has(client.query))
    return

  const rawQuery = client.query.bind(client) as RawQueryFn
  const state = getClientState(client)

  const wrappedQuery: RawQueryFn = (...args: unknown[]) => {
    if (args.length === 0 || args[0] == null || isSubmittableQuery(args[0]))
      return rawQuery(...args)

    const { queryArgs, callback } = splitQueryCallback(args)
    const promise = executeWithReadWriteRecovery(client, state, rawQuery, queryArgs)
    if (callback) {
      void promise.then(result => callback(undefined, result), error => callback(error))
      return undefined
    }
    return promise
  }

  wrappedQueryFns.add(wrappedQuery)
  client.query = wrappedQuery
}

export function setPgAccessMode<T extends PgHandle>(db: T, readOnly: boolean): T {
  // Primary fallback reads stay plain queries. Pinning a BEGIN READ ONLY across
  // the request held one Hyperdrive origin connection per in-flight request and
  // exhausted the primary pool. Explicit transactions declare READ WRITE, and
  // autocommit writes on read-write handles recover from a leaked session
  // default_transaction_read_only = on (25006) by retrying inside BEGIN READ
  // WRITE and resetting the poisoned backend session.
  accessModes.set(db, readOnly ? 'read only' : 'read write')
  if (!readOnly) {
    if (isClientWithTxStatus(db)) {
      installClientReadWriteRecovery(db)
    }
    else if (isPoolWithConnectEvent(db) && !wrappedPools.has(db)) {
      wrappedPools.add(db)
      db.on('connect', (client: unknown) => {
        if (isClientWithTxStatus(client)) {
          accessModes.set(client, 'read write')
          installClientReadWriteRecovery(client)
        }
      })
    }
  }
  return db
}

export function configureTransactionAccessMode<T extends NodePgDatabase>(database: T, client: object): T {
  const transaction = database.transaction.bind(database)
  database.transaction = (run, config) => {
    const mode = getPgAccessMode(client)
    if (mode === 'read only' && config?.accessMode === 'read write')
      return Promise.reject(new Error('Cannot start a read-write transaction on a read-only client'))
    return transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL idle_in_transaction_session_timeout = ${TRANSACTION_IDLE_TIMEOUT_MS}`))
      return run(tx)
    }, { ...config, accessMode: mode === 'read only' ? mode : config?.accessMode ?? mode })
  }
  return database
}
