import type { Client } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { appendFileSync } from 'node:fs'
import { S3Client } from '@bradenmacdonald/s3-lite-client'
import { getCanonicalAppVersionR2Path } from '../supabase/functions/_backend/utils/app_version_r2_path.ts'
import { connectScriptDb, getDatabaseUrl } from './script_db.ts'

interface Bundle {
  id: number
  app_id: string
  name: string
  owner_org: string
  r2_path: string
  created_at: string | null
  size: number | null
  event_size: number | null
  uploaded: string | null
}

type Head = (key: string) => Promise<{ size: number, lastModified: Date }>

export async function recoverBundle(row: Bundle, head: Head) {
  if (row.event_size !== null) {
    if (row.event_size <= 0 || !row.uploaded)
      throw new Error('closed-lifetime')
    if (row.size && row.size !== row.event_size)
      throw new Error('size-mismatch')
    return { size: row.event_size, uploaded: row.uploaded, addEvent: false }
  }
  if (row.r2_path !== getCanonicalAppVersionR2Path(row.owner_org, row.app_id, row.name)
    || /[/\\]/.test(row.name) || row.name.includes('..'))
    throw new Error('ambiguous-key')
  const created = row.created_at ? Date.parse(row.created_at) : Number.NaN
  if (!Number.isFinite(created))
    throw new Error('invalid-upload-time')
  const stat = await head(row.r2_path).catch(() => {
    throw new Error('head-failed')
  })
  if (!Number.isSafeInteger(stat.size) || stat.size <= 0 || (row.size && row.size !== stat.size))
    throw new Error('size-mismatch')
  // HTTP Last-Modified is precise only to the second.
  const time = stat.lastModified.getTime()
  if (!Number.isFinite(time) || time + 1000 <= created || time > Date.now())
    throw new Error('invalid-upload-time')
  return { size: stat.size, uploaded: stat.lastModified.toISOString(), addEvent: true }
}

// Each arm can seek directly into its partial lifetime index. A removal
// closes the upload in the same lifetime, even if written before it.
const latestEvent = `
  (SELECT lifetime, size, timestamp FROM public.version_meta
   WHERE app_id = v.app_id AND version_id = v.id AND size > 0
   ORDER BY lifetime DESC LIMIT 1)
  UNION ALL
  (SELECT lifetime, size, timestamp FROM public.version_meta
   WHERE app_id = v.app_id AND version_id = v.id AND size < 0
   ORDER BY lifetime DESC LIMIT 1)
  ORDER BY lifetime DESC, size ASC LIMIT 1`

// Bound the owning table first, including healthy rows in the cursor.
const scan = `
  WITH page AS MATERIALIZED (
    SELECT id, app_id, name, owner_org, r2_path, created_at, deleted, deleted_at, storage_provider
    FROM public.app_versions WHERE app_id = $1 AND id > $2 AND id <= $3
    ORDER BY id LIMIT 250
  )
  SELECT v.*, m.size, e.size AS event_size, e.timestamp AT TIME ZONE 'UTC' AS uploaded
  FROM page v LEFT JOIN public.app_versions_meta m ON m.id = v.id
  LEFT JOIN LATERAL (${latestEvent}) e ON true ORDER BY v.id`

// A concurrently deleted, replaced or moved version invalidates the batch.
const writeSizes = `
  WITH input AS (
    SELECT * FROM jsonb_to_recordset($2::jsonb)
      AS i(id bigint, size bigint, r2_path text, owner_org uuid, name text, event_size bigint)
  ), locked AS MATERIALIZED (
    SELECT v.*, i.size AS recovered FROM input i JOIN public.app_versions v USING (id)
    LEFT JOIN LATERAL (${latestEvent}) e ON true
    WHERE v.app_id = $1 AND v.owner_org = i.owner_org AND v.name = i.name
      AND v.r2_path IS NOT DISTINCT FROM i.r2_path AND NOT v.deleted AND v.deleted_at IS NULL AND v.storage_provider = 'r2'
      AND i.event_size IS NOT DISTINCT FROM e.size
    ORDER BY v.id FOR UPDATE OF v
  )
  INSERT INTO public.app_versions_meta AS m (id, app_id, owner_org, size, checksum)
  SELECT id, app_id, owner_org, recovered, coalesce(checksum, '') FROM locked
  ON CONFLICT (id) DO UPDATE SET size = excluded.size
  WHERE m.app_id = excluded.app_id AND m.owner_org = excluded.owner_org
    AND (m.size = 0 OR m.size = excluded.size)
  RETURNING id`

// Use the original segment and cutoff, never today's owner or a midnight approximation.
const windows = `
  SELECT r.owner_org, r.segment_start::text AS segment, r.cycle_start, r.calculated_until,
    c.cycle_start AS starts, c.cycle_end AS ends,
    (SELECT max(prev.calculated_until) FROM public.daily_storage_hourly_refreshes prev
      WHERE prev.app_id=r.app_id AND prev.calculated_until < r.calculated_until) AS previous_cutoff,
    r.segment_start <> '-infinity'::timestamptz AND (
      EXISTS (SELECT 1 FROM public.daily_storage_hourly d
        WHERE d.app_id=r.app_id AND d.owner_org=r.owner_org AND d.cycle_start=r.cycle_start
          AND d.segment_start='-infinity'::timestamptz)
      OR EXISTS (SELECT 1 FROM public.daily_storage_hourly_refreshes legacy
        WHERE legacy.app_id=r.app_id AND legacy.owner_org=r.owner_org AND legacy.cycle_start=r.cycle_start
          AND legacy.segment_start='-infinity'::timestamptz)
    ) AS overlaps_legacy
  FROM public.daily_storage_hourly_refreshes r
  JOIN public.orgs o ON o.id = r.owner_org
  LEFT JOIN public.stripe_info s ON s.customer_id = o.customer_id
  CROSS JOIN LATERAL public.billing_cycle_for_anchor(s.subscription_anchor_start,
    s.subscription_anchor_end, r.calculated_until - interval '1 millisecond') c
  WHERE r.app_id = $1 AND r.calculated_until > $2
  ORDER BY r.calculated_until LIMIT 61`

const series = `
  WITH intervals AS (
    SELECT date_trunc('milliseconds', min(timestamp) FILTER (WHERE size > 0)) AS added,
      date_trunc('milliseconds', min(timestamp) FILTER (WHERE size < 0)) AS removed, max(size) AS bytes
    FROM public.version_meta WHERE app_id = $1 AND timestamp < $3::timestamp
    GROUP BY version_id, lifetime
  ), days AS (
    SELECT d, greatest(d, $2::timestamp) AS lo, least(d + interval '1 day', $3::timestamp) AS hi
    FROM generate_series(date_trunc('day', $2::timestamp), $3::timestamp, interval '1 day') d
    WHERE d < $3::timestamp
  )
  SELECT d::date AS date, sum(bytes * extract(epoch FROM
    (least(hi, removed) - greatest(lo, added))) / 3600)::float8 AS storage_byte_hours
  FROM days JOIN intervals ON added < hi AND coalesce(removed, hi) > greatest(lo, added)
  GROUP BY d ORDER BY d`

export const replaceCycleSql = `SELECT public.replace_app_storage_hourly($1, $2, $3::date, $3::date + 1,
        ($5::timestamptz)::date + 1, $4, $6, transaction_timestamp(), false, NULL, $5::timestamptz, NULL)`

async function checkHistory(db: Client, app: string, since: string, rebuild: boolean, uploads: string[]) {
  const { rows } = await db.query(windows, [app, since])
  if (rows.length > 60)
    throw new Error('too-many-segments')
  const latestUpload = uploads.at(-1)
  const firstUpload = uploads.length ? Date.parse(uploads[0]) : Number.POSITIVE_INFINITY
  if (latestUpload) {
    const cutoff = Date.parse(rows.at(-1)?.calculated_until)
    if (!Number.isFinite(cutoff) || cutoff <= Date.parse(latestUpload))
      throw new Error('no-refresh-cutoff')
    // The live refresh RPC removes legacy rows when replacing a finite segment.
    if (rows.some(row => Date.parse(row.calculated_until) > firstUpload && row.overlaps_legacy))
      throw new Error('ambiguous-legacy-segment')
  }
  const segments: { key: string[], expected: UsageDay[] }[] = []
  let covered = Date.parse(since)
  let days = 0
  let differences = 0
  const mismatchedCycles: string[] = []
  for (const w of rows) {
    const start = Math.max(Date.parse(w.starts), w.segment === '-infinity' ? -Infinity : Date.parse(w.segment))
    if (!Number.isFinite(start) || w.starts.slice(0, 10) !== w.cycle_start || start > covered + 1 || Date.parse(w.ends) < Date.parse(w.calculated_until))
      throw new Error('unverified-cycle-or-gap')
    // A date key cannot establish an intraday anchor. Even identical old
    // totals prove nothing if no bytes were stored near that boundary.
    if (Date.parse(w.calculated_until) > firstUpload) {
      const previous = Date.parse(w.previous_cutoff)
      const boundaryMatters = uploads[0].slice(0, 10) <= w.cycle_start
      if ((boundaryMatters && previous !== start) || previous > start || (covered > firstUpload && start !== covered))
        throw new Error('ambiguous-cycle-boundary')
    }
    covered = Math.max(covered, Date.parse(w.calculated_until))
    const { rows: expected } = await db.query(series, [app, new Date(start).toISOString(), w.calculated_until])
    const key = [app, w.owner_org, w.cycle_start, w.segment]
    if (rebuild) {
      // Restrict replacement to this exact cycle key, even if an anchor moved.
      await db.query(replaceCycleSql,
        [...key, w.calculated_until, JSON.stringify(expected.map(r => ({ ...r, cycle_start: w.cycle_start })))])
    }
    segments.push({ key, expected })
  }
  // Verify only after every replacement, including later segments of the same owner.
  for (const { key, expected } of segments) {
    const { rows: actual } = await db.query(`SELECT date, storage_byte_hours FROM public.daily_storage_hourly
      WHERE app_id=$1 AND owner_org=$2 AND cycle_start=$3 AND segment_start=$4 ORDER BY date`, key)
    days += expected.length
    const mismatches = compareDays(expected, actual)
    if (mismatches)
      mismatchedCycles.push(key[2])
    differences += mismatches
  }
  return { days, differences, mismatchedCycles, through: rows.at(-1)?.calculated_until ?? null }
}

interface UsageDay {
  date: string
  storage_byte_hours: number
}

function compareDays(expected: UsageDay[], actual: UsageDay[]) {
  let differences = 0
  const values = new Map(actual.map(r => [r.date, r.storage_byte_hours]))
  for (const row of expected) {
    const value = values.get(row.date)
    if (value === undefined || Math.abs(value - row.storage_byte_hours) > Math.max(0.01, row.storage_byte_hours * 1e-10))
      differences++
    values.delete(row.date)
  }
  return differences + values.size
}

export function storageEndpoint(env: Record<string, string | undefined>) {
  const endpoint = env.S3_ENDPOINT?.trim()
  if (!endpoint)
    throw new Error('Missing S3_ENDPOINT')
  const protocol = env.S3_SSL === 'false' ? 'http' : 'https'
  return {
    endPoint: endpoint.includes('://') ? endpoint : `${protocol}://${endpoint}`,
    region: env.S3_REGION?.trim() || 'us-east-1',
  }
}

function storageHead(): Head {
  const client = new S3Client({
    ...storageEndpoint(process.env),
    pathStyle: true,
    bucket: process.env.S3_BUCKET!,
    accessKey: process.env.S3_ACCESS_KEY_ID!,
    secretKey: process.env.S3_SECRET_ACCESS_KEY!,
  })
  return key => client.statObject(key, { headers: { 'Accept-Encoding': 'identity' } })
}

async function collectRepairs(rows: (Bundle & { deleted: boolean, deleted_at: string | null, storage_provider: string })[], head: Head) {
  const repairs: (Bundle & { size: number, uploaded: string, addEvent: boolean })[] = []
  const failures: { id: number, reason: string }[] = []
  for (const row of rows) {
    if (row.deleted || row.deleted_at != null || row.storage_provider !== 'r2' || ((row.size ?? 0) > 0 && row.size === row.event_size))
      continue
    try {
      repairs.push({ ...row, ...await recoverBundle(row, head) })
    }
    catch (error) {
      failures.push({ id: row.id, reason: error instanceof Error ? error.message : 'HEAD failed' })
    }
  }
  return { repairs, failures }
}

export async function repairPage(db: Client, app: string, after: number, until: number, apply: boolean, head: Head, refreshesPaused = false) {
  const { rows } = await db.query(scan, [app, after, until])
  const { repairs, failures } = await collectRepairs(rows, head)
  const events = repairs.filter(r => r.addEvent)
  // An in-flight refresh could have read the old ledger and still win the
  // written_at comparison after commit. Row locks cannot protect that read.
  if (apply && events.length && !refreshesPaused)
    throw new Error('pause-and-drain-storage-refreshes')
  const uploads = events.map(r => r.uploaded).sort()
  const since = repairs.map(r => new Date(r.uploaded).toISOString()).sort()[0]
  await db.query(apply ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN READ ONLY')
  try {
    // Reproduce stored days before adding any events. A changed intraday
    // anchor can still have the same date key but produce different totals.
    let history = since ? await checkHistory(db, app, since, false, uploads) : null
    if (apply && history?.differences)
      throw new Error(`existing-history-mismatch ${history.mismatchedCycles.join(',')}`)
    if (apply && repairs.length) {
      const { rowCount } = await db.query(writeSizes, [app, JSON.stringify(repairs)])
      if (rowCount !== repairs.length)
        throw new Error('bundle-changed')
      const result = await db.query(`SELECT public.upsert_version_meta($1, i.id, i.size, i.uploaded) AS added
        FROM jsonb_to_recordset($2::jsonb) i(id bigint, size bigint, uploaded timestamptz)`, [app, JSON.stringify(events)])
      if (result.rows.some(r => !r.added))
        throw new Error('event-changed')
    }
    if (apply && events.length) {
      history = await checkHistory(db, app, uploads[0], true, uploads)
      if (history.differences)
        throw new Error('rebuilt-history-mismatch')
    }
    await db.query('COMMIT')
    return { cursor: rows.at(-1)?.id ?? after, scanned: rows.length, repairs: repairs.length, events: events.length, since, history, failures }
  }
  catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}

export async function configureRepairSession(db: Client) {
  await db.query("SET timezone='UTC'")
  await db.query("SET statement_timeout='15s'")
  await db.query("SET lock_timeout='2s'")
}

if (import.meta.main) {
  const [app, from, to, report, flag, maintenance, ...extra] = process.argv.slice(2)
  let cursor = Number(from)
  const until = Number(to)
  if (!app || !report || !Number.isSafeInteger(cursor) || cursor < 0 || !Number.isSafeInteger(until) || until <= cursor || (flag !== undefined && flag !== '--apply') || (maintenance !== undefined && maintenance !== '--refreshes-paused') || extra.length)
    throw new Error('Usage: repair_bundle_sizes.ts APP AFTER_ID THROUGH_ID REPORT.jsonl [--apply [--refreshes-paused]]')
  const db = await connectScriptDb(getDatabaseUrl(process.env))
  try {
    await configureRepairSession(db)
    let head: Head | undefined
    do {
      const result = await repairPage(db, app, cursor, until, flag === '--apply', key => (head ??= storageHead())(key), maintenance === '--refreshes-paused')
      appendFileSync(report, `${JSON.stringify({ after: cursor, apply: !!flag, ...result })}\n`, { mode: 0o600 })
      if (result.failures.length || result.history?.differences)
        process.exitCode = 1
      cursor = result.cursor
      if (result.scanned < 250)
        break
    } while (cursor < until)
  }
  catch (error) {
    const reason = error instanceof Error && /^(existing-history-mismatch |no-refresh-cutoff$|ambiguous-legacy-segment$|ambiguous-cycle-boundary$|pause-and-drain-storage-refreshes$)/.test(error.message) ? error.message : 'page-failed'
    appendFileSync(report, `${JSON.stringify({ after: cursor, failed: true, reason })}\n`, { mode: 0o600 })
    throw error
  }
  finally {
    await db.end()
  }
}
