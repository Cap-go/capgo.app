// Direct Postgres access for admin scripts that used to go through PostgREST.
import { readFileSync } from 'node:fs'
import * as pg from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'

const DB_URL_ENV_KEYS = ['MAIN_SUPABASE_DB_URL', 'DATABASE_URL', 'SUPABASE_DB_URL', 'SUPABASE_DB_DIRECT_URL'] as const

const INT8_OID = 20
const NUMERIC_OID = 1700
const DATE_OID = 1082
const TIMESTAMP_OID = 1114
const TIMESTAMPTZ_OID = 1184

// Keep the row shapes PostgREST returned: bigint and numeric as numbers,
// dates as 'YYYY-MM-DD' and timestamps as ISO strings, instead of pg's
// strings and Date objects.
function toIsoTimestamp(value: string) {
  return value.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00')
}

const postgrestLikeTypes = {
  [INT8_OID]: (value: Buffer) => Number(value.toString()),
  [NUMERIC_OID]: (value: Buffer) => Number(value.toString()),
  [DATE_OID]: (value: Buffer) => value.toString(),
  [TIMESTAMP_OID]: (value: Buffer) => toIsoTimestamp(value.toString()),
  [TIMESTAMPTZ_OID]: (value: Buffer) => toIsoTimestamp(value.toString()),
}

export function getDatabaseUrl(env: Record<string, string | undefined>): string {
  for (const key of DB_URL_ENV_KEYS) {
    const value = env[key]?.trim()
    if (value)
      return value
  }
  throw new Error(`Missing Postgres URL. Set one of: ${DB_URL_ENV_KEYS.join(', ')}`)
}

// Supabase's database and pooler certificates are signed by Supabase's own root
// CA (Dashboard > Database > SSL), so remote connections verify against it.
// `sslmode` is dropped from the URL because pg lets it override `ssl`.
const SUPABASE_CA = readFileSync(new URL('./supabase-prod-ca-2021.crt', import.meta.url), 'utf8')

function scriptDbConfig(databaseUrl: string): pg.ClientConfig {
  const url = new URL(databaseUrl)
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)
  url.searchParams.delete('sslmode')
  return {
    connectionString: url.toString(),
    ssl: local ? false : { ca: SUPABASE_CA },
    types: postgrestLikeTypes,
  }
}

export async function connectScriptDb(databaseUrl: string): Promise<pg.Client> {
  const client = new pg.Client(scriptDbConfig(databaseUrl))
  await client.connect()
  return client
}

// Give concurrent script operations independent connections.
export async function connectScriptDbPool(databaseUrl: string, max = 8): Promise<pg.Pool> {
  const pool = new pg.Pool({ ...scriptDbConfig(databaseUrl), max })
  // Fail on a bad URL or credentials now, like connectScriptDb does.
  await pool.query('SELECT 1')
  return pool
}
