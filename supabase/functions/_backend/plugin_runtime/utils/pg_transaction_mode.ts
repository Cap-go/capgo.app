import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import type { Client, Pool } from 'pg'

type PgHandle = Client | Pool
type AccessMode = 'read only' | 'read write'
const accessModes = new WeakMap<object, AccessMode>()
// Matches withPgTransaction. The postgres role has no idle-in-transaction
// timeout, so a transaction stalled on non-SQL work would otherwise pin its
// Hyperdrive origin connection indefinitely.
export const TRANSACTION_IDLE_TIMEOUT_MS = 15000

// One simple query so an abandoned request after BEGIN cannot leave a Hyperdrive
// origin connection idle in transaction with no timeout (postgres role has none).
export const BEGIN_WRITE_TRANSACTION_SQL = `BEGIN READ WRITE; SET LOCAL idle_in_transaction_session_timeout = ${TRANSACTION_IDLE_TIMEOUT_MS}`

const READ_ONLY_SQL_TRANSACTION_CODE = '25006'
const FEATURE_NOT_SUPPORTED_CODE = '0A000'
const RECOVERY_READ_ONLY_MESSAGE_RE = /during recovery|read-only mode|hot standby/i

interface QueryableClient {
  query: (...args: unknown[]) => unknown
  getTransactionStatus?: () => string | null
}

function readErrorField(error: unknown, key: string): unknown {
  return error && typeof error === 'object' ? (error as Record<string, unknown>)[key] : undefined
}

export function isLeakedReadOnlyTransactionError(error: unknown): boolean {
  if (readErrorField(error, 'code') !== READ_ONLY_SQL_TRANSACTION_CODE)
    return false
  const message = readErrorField(error, 'message')
  return typeof message !== 'string' || !RECOVERY_READ_ONLY_MESSAGE_RE.test(message)
}

function isPlainPromiseQuery(args: unknown[]): boolean {
  if (args.length === 0 || typeof args.at(-1) === 'function')
    return false
  const first = args[0]
  return !(first && typeof first === 'object' && 'submit' in first)
}

function isIdleClient(client: QueryableClient): boolean {
  return typeof client.getTransactionStatus !== 'function' || client.getTransactionStatus() === 'I'
}

async function runStandaloneWriteRecovery<T>(
  retryClient: QueryableClient,
  args: unknown[],
  originalError: unknown,
  onBroken?: () => void,
): Promise<T> {
  try {
    await retryClient.query(BEGIN_WRITE_TRANSACTION_SQL)
  }
  catch (beginError) {
    // On a true standby replica, BEGIN READ WRITE fails with 0A000; preserve the original 25006 error.
    if (readErrorField(beginError, 'code') === FEATURE_NOT_SUPPORTED_CODE)
      throw originalError
    onBroken?.()
    throw beginError
  }

  try {
    const result = await retryClient.query(...args) as T
    await retryClient.query('COMMIT')
    return result
  }
  catch (retryError) {
    try {
      await retryClient.query('ROLLBACK')
    }
    catch {
      onBroken?.()
    }
    throw retryError
  }
}

export function wrapPoolReadWriteQuery(pool: Pool, onRecover?: (error: unknown) => void): void {
  if (typeof pool.query !== 'function')
    return
  const rawQuery = pool.query.bind(pool) as (...args: unknown[]) => unknown
  pool.query = ((...args: unknown[]) => {
    if (!isPlainPromiseQuery(args))
      return rawQuery(...args)
    const pending = rawQuery(...args)
    if (!pending || typeof (pending as Promise<unknown>).then !== 'function')
      return pending
    return (pending as Promise<unknown>).catch(async (error) => {
      if (!isLeakedReadOnlyTransactionError(error))
        throw error
      onRecover?.(error)
      const client = await pool.connect()
      let broken: boolean | undefined
      try {
        return await runStandaloneWriteRecovery(client as unknown as QueryableClient, args, error, () => {
          broken = true
        })
      }
      finally {
        client.release(broken)
      }
    })
  }) as Pool['query']
}

export function wrapClientReadWriteQuery(
  client: Client,
  connectRetryClient: () => Promise<Client>,
  options?: {
    onRecover?: (error: unknown) => void
    onRetryClientDone?: (retryClient: Client, broken: boolean) => void
  },
): Client['query'] {
  if (typeof client.query !== 'function')
    return client.query
  const rawQuery = client.query.bind(client) as (...args: unknown[]) => unknown
  return ((...args: unknown[]) => {
    if (!isPlainPromiseQuery(args))
      return rawQuery(...args)
    const pending = rawQuery(...args)
    if (!pending || typeof (pending as Promise<unknown>).then !== 'function')
      return pending
    return (pending as Promise<unknown>).catch(async (error) => {
      if (!isLeakedReadOnlyTransactionError(error) || !isIdleClient(client as unknown as QueryableClient))
        throw error
      options?.onRecover?.(error)
      const retryClient = await connectRetryClient()
      let broken = false
      try {
        return await runStandaloneWriteRecovery(retryClient as unknown as QueryableClient, args, error, () => {
          broken = true
        })
      }
      finally {
        options?.onRetryClientDone?.(retryClient, broken)
      }
    })
  }) as Client['query']
}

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

export function setPgAccessMode<T extends PgHandle>(db: T, readOnly: boolean): T {
  // Primary fallback reads stay plain queries. Pinning a BEGIN READ ONLY across
  // the request held one Hyperdrive origin connection per in-flight request and
  // exhausted the primary pool. Explicit transactions declare READ WRITE, and
  // standalone read-write queries retry inside BEGIN READ WRITE if a pooled
  // backend leaks default_transaction_read_only=on.
  accessModes.set(db, readOnly ? 'read only' : 'read write')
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
