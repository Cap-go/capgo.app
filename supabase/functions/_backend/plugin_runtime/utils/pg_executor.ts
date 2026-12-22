import type { Client, PgQueryOptions, QueryResult, QueryResultRow } from './pg_client.ts'
import type { Pool, PoolClient } from './pg_driver.ts'
import { DRIZZLE_CONNECTION, DRIZZLE_POOL, isQueryFailure, recordQueryFailure } from './pg_client.ts'
import type { SQL } from './pg_sql.ts'
import { compileSql } from './pg_sql.ts'
import { getPgAccessMode, inheritPgAccessMode, TRANSACTION_IDLE_TIMEOUT_MS } from './pg_transaction_mode.ts'

export { isQueryFailure }

function isPoolHandle(client: Handle): client is Pool {
  return DRIZZLE_POOL in client
}

interface Logger {
  logQuery: (text: string, params: unknown[]) => void
}

type Handle = Client | PoolClient | Pool
type TransactionOptions = { accessMode?: 'read only' | 'read write', isolationLevel?: 'read committed' | 'repeatable read' | 'serializable' }

export interface PgExecutor {
  readonly [DRIZZLE_CONNECTION]: true
  readonly isPooled: boolean
  $client: Handle
  query: <R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[], options?: PgQueryOptions) => Promise<QueryResult<R>>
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
  async function query<R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[], options?: PgQueryOptions) {
    logger?.logQuery(text, params ?? [])
    try {
      return await client.query<R>(text, params, options)
    }
    catch (error) {
      recordQueryFailure(error)
      throw error
    }
  }

  return {
    [DRIZZLE_CONNECTION]: true,
    isPooled: isPoolHandle(client) ? true : (client as { isPooled?: boolean }).isPooled ?? false,
    $client: client,
    query,
    async execute<R extends QueryResultRow = QueryResultRow>(statement: SQL) {
      const { sql, params } = compileSql(statement)
      return await query<R>(sql, params)
    },
    async transaction<R>(run: (tx: PgTransaction) => Promise<R>, options?: TransactionOptions): Promise<R> {
      const begin = transactionStart(client, options)
      const pooled = isPoolHandle(client) ? await client.connect() : undefined
      const connection = pooled ?? client as Client | PoolClient
      let failure: Error | undefined
      const onError = (error: Error) => { failure = error }
      if (pooled) {
        inheritPgAccessMode(client, pooled)
        pooled.on('error', onError)
      }
      try {
        await connection.query(`${begin}; SET LOCAL idle_in_transaction_session_timeout = ${TRANSACTION_IDLE_TIMEOUT_MS}`)
        const txExecutor = pgExecutor(connection, logger)
        const result = await run({
          [DRIZZLE_CONNECTION]: true,
          isPooled: false,
          $client: connection,
          query: txExecutor.query,
          execute: txExecutor.execute,
        })
        if (failure)
          throw failure
        await connection.query('COMMIT')
        return result
      }
      catch (error) {
        failure ??= await rollback(connection)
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

export type PgTransaction = Pick<PgExecutor, typeof DRIZZLE_CONNECTION | 'isPooled' | 'query' | 'execute'> & { $client: Client | PoolClient }
