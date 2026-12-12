import { parse } from 'libpg-query'
import type { Client } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { Pool } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'

// Keep migration files out of the single-statement runtime API. PostgreSQL's
// parser provides UTF-8 byte offsets, including for dollar-quoted functions.
export async function runSqlScript(db: Client | Pool, sql: string) {
  const { stmts = [] } = await parse(sql)
  const bytes = Buffer.from(sql)
  const lease = db instanceof Pool ? await db.connect() : undefined
  const client = lease ?? db as Client
  const atomic = stmts.length > 1 && client.getTransactionStatus() === 'I' && !stmts.some(item => item.stmt && 'TransactionStmt' in item.stmt)
  try {
    if (atomic)
      await client.query('BEGIN')
    const results = []
    for (const { stmt_location = 0, stmt_len } of stmts) {
      const text = bytes.toString('utf8', stmt_location, stmt_len ? stmt_location + stmt_len : undefined)
      results.push(await client.query(text))
    }
    if (atomic)
      await client.query('COMMIT')
    return results
  }
  catch (error) {
    if (atomic || lease)
      await client.query('ROLLBACK').catch(() => lease?.release(true))
    throw error
  }
  finally {
    lease?.release()
  }
}
