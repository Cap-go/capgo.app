import type { Client, PoolClient, QueryResult, QueryResultRow } from './pg_driver.ts'
import { Pool } from './pg_driver.ts'
import type { SQL } from './pg_sql.ts'
import { compileSql } from './pg_sql.ts'
import { getPgAccessMode, inheritPgAccessMode, TRANSACTION_IDLE_TIMEOUT_MS } from './pg_transaction_mode.ts'

// Preserve driver error identity and SQLSTATE, including for failures
// without protocol metadata such as a client-side statement timeout.
const queryFailures = new WeakSet<object>()
export function isQueryFailure(error: object) {
  return queryFailures.has(error)
}

interface Logger {
  logQuery: (text: string, params: unknown[]) => void
}

type Handle = Client | PoolClient | Pool
type TransactionOptions = { accessMode?: 'read only' | 'read write', isolationLevel?: 'read committed' | 'repeatable read' | 'serializable' }

export interface PgExecutor {
  $client: Handle
  execute: <R extends QueryResultRow = QueryResultRow>(statement: SQL) => Promise<QueryResult<R>>
  transaction: <R>(run: (tx: PgTransaction) => Promise<R>, options?: TransactionOptions) => Promise<R>
}

function transactionStart(client: Handle, options?: TransactionOptions) {
  const mode = getPgAccessMode(client)
  if (mode === 'read only' && options?.accessMode === 'read write')
    throw new Error('Cannot start a read-write transaction on a read-only client')
  const readOnly = mode === 'read only' || options?.accessMode === 'read only'
  let prefix = 'BEGIN'
  switch (options?.isolationLevel) {
    case 'serializable': prefix += ' ISOLATION LEVEL SERIALIZABLE'; break
    case 'repeatable read': prefix += ' ISOLATION LEVEL REPEATABLE READ'; break
    case 'read committed': prefix += ' ISOLATION LEVEL READ COMMITTED'; break
  }
  return prefix + (readOnly ? ' READ ONLY' : ' READ WRITE')
}

async function rollback(connection: Client | PoolClient) {
  try {
    await connection.query('ROLLBACK')
  }
  catch (error) {
    return error instanceof Error ? error : new Error('Rollback failed')
  }
}

export function pgExecutor(client: Handle, logger?: Logger): PgExecutor {
  return {
    $client: client,
    async execute<R extends QueryResultRow = QueryResultRow>(statement: SQL) {
      const { sql, params } = compileSql(statement)
      logger?.logQuery(sql, params)
      try {
        return await client.query<R>(sql, params)
      }
      catch (error) {
        if (error && typeof error === 'object')
          queryFailures.add(error)
        throw error
      }
    },
    async transaction<R>(run: (tx: PgTransaction) => Promise<R>, options?: TransactionOptions): Promise<R> {
      const begin = transactionStart(client, options)
      const pooled = client instanceof Pool ? await client.connect() : undefined
      const connection = pooled ?? client as Client | PoolClient
      let failure: Error | undefined
      const onError = (error: Error) => { failure = error }
      if (pooled) {
        inheritPgAccessMode(client, pooled)
        pooled.on('error', onError)
      }
      try {
        await connection.query(`${begin}; SET LOCAL idle_in_transaction_session_timeout = ${TRANSACTION_IDLE_TIMEOUT_MS}`)
        const result = await run({ $client: connection, execute: pgExecutor(connection, logger).execute })
        if (failure)
          throw failure
        await connection.query('COMMIT')
        return result
      }
      catch (error) {
        if (!failure)
          failure = await rollback(connection)
        throw error
      }
      finally {
        if (pooled) {
          pooled.off('error', onError)
          pooled.release(failure)
        }
      }
    },
  }
}

type PgTransaction = Pick<PgExecutor, 'execute'> & { $client: Client | PoolClient }
