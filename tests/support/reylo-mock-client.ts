import type { PgQueryOptions } from '../../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import type { SQL } from '../../backend/functions/_backend/plugin_runtime/utils/pg_sql.ts'
import { compileSql } from '../../backend/functions/_backend/plugin_runtime/utils/pg_sql.ts'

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

// Null-only columns have no JS type, and JS numbers don't distinguish int4
// from int8. Use hints for common mock fields, leaving opaque strings alone.
const jsonColumns = new Set([
  'foreign_keys', 'functions', 'abtests_enrolled', 'activation', 'app', 'billing_address', 'email_preferences', 'onboarding', 'page',
  'password_policy_config', 'price_amounts', 'regional_price_ids', 'response_headers', 'result', 'stripe_info',
])
const bigintColumns = new Set([
  'legacy_channel_id', 'resolved_bundle_id',
  'build_timeout_seconds', 'credit_step_id', 'app_until_ms', 'org_until_ms', 'ord', 'audit_log_id', 'channel_id', 'version_id', 'current_version_id', 'previous_version_id',
  'org_user_id', 'msg_id', 'rollout_version', 'file_size', 'size', 'estimated_bytes', 'total_send',
  'price_m', 'price_y', 'mau', 'storage', 'bandwidth', 'build_time_unit', 'terminal_time_unit',
  'observe_events', 'extra_mau', 'plan_usage', 'get', 'fail', 'install', 'uninstall', 'started_at_ms', 'version',
])
const decimalColumns = new Set([
  'primary_commit_lag_seconds', 'all_updates', 'failed_updates', 'update_checks', 'auto_pause_confidence',
  'auto_top_up_threshold', 'auto_top_up_monthly_limit', 'available_credits', 'total_credits',
  'credits_required', 'credits_applied', 'credits_remaining', 'credits_debited', 'credits_estimated',
  'overage_amount', 'overage_covered', 'overage_unpaid',
])
const timestampColumns = new Set([
  'added_at', 'removed_at', 'stats_updated_at', 'last_stats_updated_at', 'stats_refresh_requested_at', 'mark_org_stats_refreshed',
])
const zonedTimestamp = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/

function inferOid(key: string, values: unknown[], sql: string): number {
  const sample = values.find(v => v !== null && v !== undefined)
  const integer = Number.isSafeInteger(sample) || (typeof sample === 'string' && /^-?\d+$/.test(sample))
  // Some projections deliberately cast bigint IDs to JS numbers.
  if (key === 'upstream_lag_seconds' || (key === 'id' && /\bid::float8 AS id\b/i.test(sql))
    || (key.endsWith('_count') && sql.includes(`${key}::float8`)))
    return 701
  if (key === 'id' && integer && sql && !/\bpublic\.(?:tmp_users|stripe_info)\b/i.test(sql))
    return 20
  if (key === 'seconds' && sql.includes('get_org_terminal_time_unit'))
    return 20
  if ((key === 'amount' || key === 'balance_after') && sql.includes('public.usage_credit_transactions'))
    return 1700
  if (key === 'native_packages' || (key === 'value' && sql.includes('get_organization_cli_warnings')))
    return 3807
  if ((key === 'serving_regions' || key === 'serving_region_mode') && sql.includes(`to_jsonb(apps.${key})`))
    return 3802
  if (decimalColumns.has(key) && (sample === undefined || typeof sample === 'number' || typeof sample === 'string'))
    return 1700
  if (jsonColumns.has(key) && (sample === undefined || Array.isArray(sample)))
    return 3802
  if (bigintColumns.has(key) && (sample === undefined || integer))
    return 20
  if (['plan_trial_at', 'sent_at', 'bento_synced_at'].includes(key) || sql.endsWith(`${key}::text AS ${key}`))
    return 25
  const isTimestamp = sample === undefined || (typeof sample === 'string' && zonedTimestamp.test(sample) && Number.isFinite(Date.parse(sample)))
  if (isTimestamp && timestampColumns.has(key))
    return 1114
  if (isTimestamp && (key.endsWith('_at') || key.startsWith('subscription_anchor_')
    || ['deletedAt', 'cycle_start', 'cycle_end', 'calculated_until', 'next_expiration'].includes(key)))
    return 1184
  if (sample === undefined) {
    if (key.endsWith('_exceeded') || ['org_forever', 'is_paying', 'has_credits', 'is_good_plan', 'is_above_plan', 'app_allowed', 'org_allowed'].includes(key))
      return 16
    if (['tmp_user_id', 'trial_days', 'max_apikey_expiration_days', 'minutes', 'native_build_queue_priority'].includes(key))
      return 23
    if (key === 'paths' || key === 'serving_regions')
      return 1009
    return 25
  }
  if (typeof sample === 'string') {
    if (/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(sample))
      return 2950
    if (['date', 'billing_cycle_start', 'billing_cycle_end'].includes(key) && /^\d{4}-\d{2}-\d{2}$/.test(sample))
      return 1082
  }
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
  if (oid === 3802)
    return Buffer.from(JSON.stringify(value))
  if (oid === 3807 && Array.isArray(value)) {
    const elements = value.map(item => pgArrayElement(item == null ? null : JSON.stringify(item)))
    return Buffer.from(`{${elements.join(',')}}`)
  }
  if (oid === 16 || typeof value === 'boolean')
    return Buffer.from(value ? 't' : 'f')
  if (value instanceof Date)
    return Buffer.from(value.toISOString())
  if (value instanceof Uint8Array)
    return Buffer.from(`\\x${Buffer.from(value).toString('hex')}`)
  if (Array.isArray(value))
    return Buffer.from(`{${value.map(pgArrayElement).join(',')}}`)
  if (typeof value === 'object')
    return Buffer.from(JSON.stringify(value))
  return Buffer.from(String(value))
}

export function encodeMockQueryResult(result: RawQueryResult, options?: PgQueryOptions, sql = '') {
  if (options?.mode !== 'buffer')
    return result ?? { rows: [], rowCount: 0 }
  const rowObjects = Array.isArray(result?.rows) ? result.rows : []
  if (!rowObjects.length)
    return { rows: [], rowCount: result?.rowCount ?? 0, debug: { columns: [] } }
  const keys = Object.keys(rowObjects[0])
  const oids = keys.map(key => inferOid(key, rowObjects.map(row => row[key]), sql))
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
      encodeMockQueryResult(await queryFn(text, values), options, text),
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
