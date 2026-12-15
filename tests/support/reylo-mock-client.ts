import type { PgQueryOptions } from '../../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import type { SQL } from '../../supabase/functions/_backend/plugin_runtime/utils/pg_sql.ts'
import { compileSql } from '../../supabase/functions/_backend/plugin_runtime/utils/pg_sql.ts'

export const DRIZZLE_CONNECTION_SYMBOL = Symbol.for('@drizzle/postgres:Connection')

type RawQueryResult = { rows?: Record<string, unknown>[], rowCount?: number } | void
type MockQueryFn = (text: string, values?: readonly unknown[]) => Promise<RawQueryResult> | RawQueryResult

function pgArrayElement(value: unknown): string {
  if (value === null || value === undefined)
    return 'NULL'
  if (typeof value === 'boolean')
    return value ? 't' : 'f'
  if (typeof value === 'number' || typeof value === 'bigint')
    return String(value)
  if (value instanceof Date)
    return `"${value.toISOString()}"`
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

function inferOid(values: unknown[]): number {
  const sample = values.find(v => v !== null && v !== undefined)
  if (sample === undefined)
    return 25
  if (typeof sample === 'boolean')
    return 16
  if (typeof sample === 'bigint')
    return 20
  if (typeof sample === 'number')
    return Number.isInteger(sample) && sample >= -2147483648 && sample <= 2147483647 ? 23 : 701
  if (sample instanceof Date)
    return 1184
  if (sample instanceof Uint8Array)
    return 17
  if (Array.isArray(sample)) {
    const first = sample.find(v => v !== null && v !== undefined)
    if (typeof first === 'number')
      return Number.isInteger(first) ? 1007 : 1022
    if (typeof first === 'bigint')
      return 1016
    if (typeof first === 'boolean')
      return 1000
    if (typeof first === 'object')
      return 3802
    return 1009
  }
  if (typeof sample === 'object')
    return 3802
  return 25
}

function encodeCell(value: unknown, oid: number): Buffer | null {
  if (value === null || value === undefined)
    return null
  if (oid === 16 || typeof value === 'boolean')
    return Buffer.from(value ? 't' : 'f')
  if (value instanceof Date)
    return Buffer.from(value.toISOString())
  if (value instanceof Uint8Array)
    return Buffer.from(`\\x${Buffer.from(value).toString('hex')}`)
  if (oid === 3802)
    return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))
  if (Array.isArray(value))
    return Buffer.from(`{${value.map(pgArrayElement).join(',')}}`)
  if (typeof value === 'object')
    return Buffer.from(JSON.stringify(value))
  return Buffer.from(String(value))
}

export function encodeMockQueryResult(result: RawQueryResult, options?: PgQueryOptions) {
  if (options?.mode !== 'buffer')
    return result ?? { rows: [], rowCount: 0 }
  const rowObjects = Array.isArray(result?.rows) ? result.rows : []
  if (!rowObjects.length)
    return { rows: [], rowCount: result?.rowCount ?? 0, debug: { columns: [] } }
  const keys = Object.keys(rowObjects[0])
  const oids = keys.map(key => inferOid(rowObjects.map(row => row[key])))
  const columns = keys.map((name, i) => ({ name, oid: oids[i] }))
  const rows = rowObjects.map(row => keys.map((key, i) => encodeCell(row[key], oids[i])))
  return { rows, rowCount: result?.rowCount ?? rows.length, debug: { columns } }
}

/**
 * Wraps a test `query(sql, params)` mock so native Reylo `query.run(client, params)`
 * calls execute through the mock while preserving direct `client.query(...)` calls.
 */
export function mockPgClient<T extends MockQueryFn>(queryFn: T) {
  return {
    [DRIZZLE_CONNECTION_SYMBOL]: true,
    isPooled: false,
    query: async (text: string, values?: readonly unknown[], options?: PgQueryOptions) =>
      encodeMockQueryResult(await queryFn(text, values), options),
  }
}

/**
 * Wraps a test `query(sql, params)` mock as a `PgExecutor` / `PgTransaction` compatible
 * with both `query.run(exec, params)`, `exec.execute(sql\`...\`)`, and `exec.transaction(...)`.
 */
export function mockPgExecutor<T extends MockQueryFn>(queryFn: T) {
  const client = mockPgClient(queryFn)
  const execute = async (statement: SQL) => {
    const { sql, params } = compileSql(statement)
    return await client.query(sql, params)
  }
  const tx = {
    [DRIZZLE_CONNECTION_SYMBOL]: true as const,
    isPooled: false,
    $client: client,
    query: client.query,
    execute,
  }
  return {
    ...tx,
    transaction: async <R>(run: (txArg: typeof tx) => Promise<R>) => await run(tx),
  }
}
