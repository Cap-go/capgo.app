// Repair a live read replica after its subscription lost changes (for example
// a replication slot invalidated with wal_removed and recreated at the current
// WAL position). Instead of truncating and reloading tables, it compares every
// row by primary key and an md5 of its columns, then fixes only the rows that
// differ, while the subscription keeps streaming:
//
// - missing on the replica: inserted (rows the stream never delivered);
// - different: overwritten with the source row (updates the stream missed);
// - only on the replica: deleted (deletes the stream missed).
//
// Each server returns one checksum per bucket of rows from one sequential scan
// (contiguous 10,000-ID blocks for single-column integer primary keys, or
// 4,096 buckets by md5 of the key otherwise); only rows of differing buckets
// are then compared (using the primary key index for ID-range tables), so
// memory and transfer stay proportional to the differences. Differences are
// then re-read on the source, the source WAL position is recorded, and the
// repair waits until the subscriber has applied that position before
// re-reading the replica. A row still missing after that was committed before
// the recorded position, so the stream will never deliver it: inserting it
// cannot collide with a later streamed INSERT. Each table's fixes commit in
// one transaction; readers never see an empty table.
//
// Dry run by default. Usage (via read_replicate/replicate_repair.sh):
//   bun run readreplicate:repair [--apply] [--tables a,b] [--skip a,b] [--since-id table=id,...]
// --since-id uses a fast Index Only Scan (count + sum + xor of PK) for integer
// buckets strictly below the cutoff and full row md5 hashing from the cutoff
// onward, cutting multi-million-row append-mostly tables from minutes to seconds.
// --unsubscribed skips the subscription checks (local tests only).
import process from 'node:process'
import { Client } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { googleReplicaPgClientConfig } from './google_replica_connection.ts'
import { connectionConfig } from './postgres_connection_config.ts'

const DEFAULT_SKIP: string[] = []
const BATCH = 1000
const ROW_PAGE_SIZE = 50_000
const SUM_BUCKET_BATCH = 200
const MAX_DIRECT_ID_BUCKETS = 50_000n
const CATCH_UP_TIMEOUT_MS = 120_000
const STALL_DETECT_MS = 12_000
const UNBLOCK_WAIT_MS = 15_000
const HASH_BUCKETS = 4096
export const ID_BUCKET_SIZE = 10_000n
const INT64_MIN = -(1n << 63n)
const INT64_MAX = (1n << 63n) - 1n
const INTEGER_PK_TYPES = new Set(['smallint', 'integer', 'bigint'])

export interface KeyColumn { name: string, type: string }
interface TableInfo { table: string, columns: string[], pk: KeyColumn[] }
export interface IdRange { lo: string, hi: string }
// Primary-key values as text, in key order.
type Key = string[]
interface Row { k: Key, h: string }

export function isIntegerRangePk(pk: KeyColumn[]): boolean {
  return pk.length === 1 && INTEGER_PK_TYPES.has(pk[0].type)
}

export function idBucketForValue(value: bigint, bucketSize = ID_BUCKET_SIZE): bigint {
  return value >= 0n ? value / bucketSize : -(((-1n - value) / bucketSize) + 1n)
}

export function idRangeForBucket(bucket: bigint, bucketSize = ID_BUCKET_SIZE): IdRange {
  const rawLo = bucket * bucketSize
  const rawHi = (bucket + 1n) * bucketSize - 1n
  const lo = rawLo < INT64_MIN ? INT64_MIN : rawLo
  const hi = rawHi > INT64_MAX ? INT64_MAX : rawHi
  return { lo: lo.toString(), hi: hi.toString() }
}

const INT_RE = /^-?\d+$/

export function classifyStaleConflicts(
  candidates: Key[],
  sourceHashes: Map<string, string>,
  replicaHashes: Map<string, string>,
): { staleRemove: Key[], staleChanged: Key[] } {
  const staleRemove: Key[] = []
  const staleChanged: Key[] = []
  for (const key of candidates) {
    const text = JSON.stringify(key)
    const replicaHash = replicaHashes.get(text)
    if (replicaHash === undefined)
      continue
    const sourceHash = sourceHashes.get(text)
    if (sourceHash === undefined)
      staleRemove.push(key)
    else if (sourceHash !== replicaHash)
      staleChanged.push(key)
  }
  return { staleRemove, staleChanged }
}

// Run smaller tables (including tables with secondary unique constraints such as
// channel_devices, channels, apps, app_versions) ahead of multi-million-row
// delta_files so any stale-row conflict blocking the apply worker is cleared first.
export function orderRepairTables(tables: string[]): string[] {
  const slow = new Set(['delta_files'])
  return [...tables.filter(t => !slow.has(t)), ...tables.filter(t => slow.has(t))]
}

export function parseSinceIdArgs(value: string | undefined, requestedTables: string[]): Map<string, bigint> {
  const result = new Map<string, bigint>()
  if (!value)
    return result
  for (const rawEntry of list(value)) {
    const eq = rawEntry.indexOf('=')
    if (eq < 0) {
      if (requestedTables.length !== 1)
        throw new Error(`--since-id "${rawEntry}" requires table=id pairs unless --tables names a single table`)
      if (!INT_RE.test(rawEntry))
        throw new Error(`invalid --since-id value: ${rawEntry}`)
      result.set(requestedTables[0], BigInt(rawEntry))
      continue
    }
    const table = rawEntry.slice(0, eq).trim()
    const idText = rawEntry.slice(eq + 1).trim()
    if (!table || !INT_RE.test(idText))
      throw new Error(`invalid --since-id entry: ${rawEntry}`)
    result.set(table, BigInt(idText))
  }
  return result
}

// Merge contiguous integer bucket indices into inclusive [lo, hi] bigint ranges
// so differing blocks can be fetched through the primary key B-tree index.
export function mergeIdBucketRanges(buckets: string[], bucketSize = ID_BUCKET_SIZE): IdRange[] {
  if (!buckets.length)
    return []
  const sorted = [...new Set(buckets.map(b => BigInt(b)))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const ranges: IdRange[] = []
  let start = sorted[0]
  let end = sorted[0]
  const push = () => {
    const rawLo = start * bucketSize
    const rawHi = (end + 1n) * bucketSize - 1n
    const lo = rawLo < INT64_MIN ? INT64_MIN : rawLo
    const hi = rawHi > INT64_MAX ? INT64_MAX : rawHi
    ranges.push({ lo: lo.toString(), hi: hi.toString() })
  }
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === end + 1n) {
      end = sorted[i]
    }
    else {
      push()
      start = sorted[i]
      end = sorted[i]
    }
  }
  push()
  return ranges
}

function arg(name: string): string | undefined {
  const prefix = `${name}=`
  for (let i = 0; i < process.argv.length; i++) {
    if (process.argv[i] === name)
      return process.argv[i + 1]
    if (process.argv[i].startsWith(prefix))
      return process.argv[i].slice(prefix.length)
  }
  return undefined
}

function list(value: string | undefined): string[] {
  return (value ?? '').split(',').map(item => item.trim()).filter(Boolean)
}

const unsubscribed = process.argv.includes('--unsubscribed')

export { connectionConfig } from './postgres_connection_config.ts'

async function connect(
  url: string | undefined,
  label: string,
  googleReplica = false,
): Promise<Client> {
  if (!url)
    throw new Error(`${label} URL is not set`)
  const base = googleReplica ? googleReplicaPgClientConfig(url) : connectionConfig(url)
  const client = new Client({ ...base, application_name: 'capgo_replica_repair' })
  await client.connect()
  try {
    // Same text output on both sides, so row hashes compare.
    await client.query(`SET TimeZone = 'UTC'`)
    await client.query(`SET DateStyle = 'ISO, YMD'`)
    await client.query(`SET IntervalStyle = 'postgres'`)
    await client.query('SET extra_float_digits = 1')
    await client.query(`SET bytea_output = 'hex'`)
    await client.query('SET statement_timeout = 0')
  }
  catch (error) {
    await client.end().catch(() => {})
    throw error
  }
  return client
}

async function columns(client: Client, table: string): Promise<string[]> {
  const result = await client.query<{ attname: string }>(
    `SELECT attname FROM pg_catalog.pg_attribute
     WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''`,
    [`public.${table}`],
  )
  return result.rows.map(row => row.attname)
}

async function tableInfo(source: Client, replica: Client, table: string): Promise<TableInfo> {
  const replicaColumns = new Set(await columns(replica, table))
  const shared = (await columns(source, table))
    .filter(column => replicaColumns.has(column))
    .sort((a, b) => a.localeCompare(b))
  const pk = await source.query<KeyColumn>(
    `SELECT a.attname AS name, pg_catalog.format_type(a.atttypid, a.atttypmod) AS type
     FROM pg_catalog.pg_index i
     JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
     WHERE i.indrelid = $1::regclass AND i.indisprimary
     ORDER BY array_position(i.indkey::int2[], a.attnum)`,
    [`public.${table}`],
  )
  if (!pk.rows.length || pk.rows.some(column => !shared.includes(column.name)))
    throw new Error(`${table}: needs a primary key present on both sides`)
  return { table, columns: shared, pk: pk.rows }
}

function id(client: Client, name: string) {
  return client.escapeIdentifier(name)
}

function ids(client: Client, names: string[], prefix = '') {
  return names.map(name => prefix + id(client, name)).join(', ')
}

function pkNames(info: TableInfo) {
  return info.pk.map(column => column.name)
}

function tableSql(client: Client, info: TableInfo) {
  return `public.${id(client, info.table)}`
}

function rowTextSql(client: Client, names: string[], prefix = '') {
  return `ROW(${ids(client, names, prefix)})::text`
}

function selectList(client: Client, info: TableInfo) {
  const keyText = pkNames(info).map(name => `${id(client, name)}::text`).join(', ')
  return `ARRAY[${keyText}] AS k, md5(${rowTextSql(client, info.columns)}) AS h`
}

// Rows for an explicit key list, joined through the primary key index.
function keyJoin(client: Client, info: TableInfo, alias: string) {
  const definition = info.pk.map(column => `${id(client, column.name)} ${column.type}`).join(', ')
  const tableKeys = ids(client, pkNames(info), `${alias}.`)
  const listKeys = ids(client, pkNames(info), 'keys.')
  return `(${tableKeys}) IN (SELECT ${listKeys} FROM json_to_recordset($1::json) AS keys (${definition}))`
}

function keysJson(info: TableInfo, keys: Key[]) {
  return JSON.stringify(keys.map(key => Object.fromEntries(info.pk.map((column, index) => [column.name, key[index]]))))
}

function batches<T>(items: T[], size = BATCH): T[][] {
  const result: T[][] = []
  for (let offset = 0; offset < items.length; offset += size)
    result.push(items.slice(offset, offset + size))
  return result
}

async function rowsForBatch(client: Client, info: TableInfo, keys: Key[]): Promise<Row[]> {
  const result = await client.query<Row>(
    `SELECT ${selectList(client, info)} FROM ${tableSql(client, info)} AS t WHERE ${keyJoin(client, info, 't')}`,
    [keysJson(info, keys)],
  )
  return result.rows
}

async function rowsFor(client: Client, info: TableInfo, keys: Key[]): Promise<Map<string, string>> {
  const pages = await Promise.all(batches(keys).map(batch => rowsForBatch(client, info, batch)))
  return new Map(pages.flat().map(row => [JSON.stringify(row.k), row.h]))
}

function compare(source: Row[], replica: Row[]): Key[] {
  const differing: Key[] = []
  const replicaHashes = new Map(replica.map(row => [JSON.stringify(row.k), row.h]))
  for (const row of source) {
    const key = JSON.stringify(row.k)
    if (replicaHashes.get(key) !== row.h)
      differing.push(row.k)
    replicaHashes.delete(key)
  }
  for (const key of replicaHashes.keys())
    differing.push(JSON.parse(key) as Key)
  return differing
}

// Same hash bucket for a key on both servers: derived from md5 of its text.
function hashBucketSql(client: Client, info: TableInfo) {
  const keyHash = `md5(${rowTextSql(client, pkNames(info))})`
  return `(('x' || substr(${keyHash}, 1, 8))::bit(32)::bigint % ${HASH_BUCKETS})::int`
}

async function idExtents(client: Client, info: TableInfo): Promise<{ min: bigint, max: bigint } | null> {
  const pkCol = id(client, info.pk[0].name)
  const result = await client.query<{ min: string | null, max: string | null }>(
    `SELECT min(${pkCol})::bigint::text AS min, max(${pkCol})::bigint::text AS max FROM ${tableSql(client, info)}`,
  )
  const row = result.rows[0]
  if (!row?.min || !row.max)
    return null
  return { min: BigInt(row.min), max: BigInt(row.max) }
}

// Fast PK-only checksum per contiguous ID bucket via Index Only Scan (zero
// heap reads, zero md5): detects any inserted or deleted keys below --since-id.
async function idKeyOnlyBucketSums(client: Client, info: TableInfo, bucketIds: bigint[]): Promise<Map<string, string>> {
  const pkCol = id(client, info.pk[0].name)
  const sums = new Map<string, string>()
  for (const group of batches(bucketIds, SUM_BUCKET_BATCH)) {
    const bs = group.map(b => b.toString())
    const ranges = group.map(b => idRangeForBucket(b))
    const result = await client.query<{ b: string, n: string, s: string, x: string }>(
      `SELECT r._bucket_id::text AS b, s.n, s.s, s.x
       FROM unnest($1::bigint[], $2::bigint[], $3::bigint[]) AS r(_bucket_id, _range_lo, _range_hi)
       CROSS JOIN LATERAL (
         SELECT
           count(*)::text AS n,
           sum(t.${pkCol}::numeric)::text AS s,
           COALESCE(bit_xor(t.${pkCol}::bigint), 0)::text AS x
         FROM ${tableSql(client, info)} AS t
         WHERE t.${pkCol} >= r._range_lo AND t.${pkCol} <= r._range_hi
       ) AS s
       WHERE s.n <> '0'`,
      [bs, ranges.map(r => r.lo), ranges.map(r => r.hi)],
    )
    for (const r of result.rows)
      sums.set(r.b, `k:${r.n}:${r.s}:${r.x}`)
  }
  return sums
}

// Compute checksums per contiguous ID bucket using LATERAL Index Scan + Aggregate
// (no GROUP BY / HashAggregate, so Postgres never spills to base/pgsql_tmp).
async function idBucketSums(client: Client, info: TableInfo, bucketIds: bigint[]): Promise<Map<string, string>> {
  const pkCol = id(client, info.pk[0].name)
  const rowHash = `md5(${rowTextSql(client, info.columns, 't.')})`
  const sums = new Map<string, string>()
  for (const group of batches(bucketIds, SUM_BUCKET_BATCH)) {
    const bs = group.map(b => b.toString())
    const ranges = group.map(b => idRangeForBucket(b))
    const result = await client.query<{ b: string, n: string, s: string }>(
      `SELECT r._bucket_id::text AS b, s.n, s.s
       FROM unnest($1::bigint[], $2::bigint[], $3::bigint[]) AS r(_bucket_id, _range_lo, _range_hi)
       CROSS JOIN LATERAL (
         SELECT count(*)::text AS n, sum(('x' || substr(${rowHash}, 1, 15))::bit(60)::bigint::numeric)::text AS s
         FROM ${tableSql(client, info)} AS t
         WHERE t.${pkCol} >= r._range_lo AND t.${pkCol} <= r._range_hi
       ) AS s
       WHERE s.n <> '0'`,
      [bs, ranges.map(r => r.lo), ranges.map(r => r.hi)],
    )
    for (const r of result.rows)
      sums.set(r.b, `${r.n}:${r.s}`)
  }
  return sums
}

async function combinedIdBucketSums(
  client: Client,
  info: TableInfo,
  olderBuckets: bigint[],
  recentBuckets: bigint[],
): Promise<Map<string, string>> {
  const [older, recent] = await Promise.all([
    olderBuckets.length ? idKeyOnlyBucketSums(client, info, olderBuckets) : Promise.resolve(new Map<string, string>()),
    recentBuckets.length ? idBucketSums(client, info, recentBuckets) : Promise.resolve(new Map<string, string>()),
  ])
  for (const [k, v] of recent)
    older.set(k, v)
  return older
}

// One sequential scan: row count and an order-independent checksum per hash bucket.
async function hashBucketSums(client: Client, info: TableInfo): Promise<Map<string, string>> {
  const rowHash = `md5(${rowTextSql(client, info.columns)})`
  const result = await client.query<{ b: string, n: string, s: string }>(
    `SELECT b::text AS b, count(*)::text AS n, sum(('x' || substr(h, 1, 15))::bit(60)::bigint::numeric)::text AS s
     FROM (SELECT ${hashBucketSql(client, info)} AS b, ${rowHash} AS h FROM ${tableSql(client, info)}) AS rows
     GROUP BY b`,
  )
  return new Map(result.rows.map(r => [r.b, `${r.n}:${r.s}`]))
}

async function bucketRows(client: Client, info: TableInfo, buckets: string[], useIdBuckets: boolean): Promise<Row[]> {
  if (useIdBuckets) {
    const ranges = mergeIdBucketRanges(buckets)
    const pkCol = id(client, info.pk[0].name)
    const rows: Row[] = []
    for (const range of ranges) {
      let cursor = BigInt(range.lo)
      const hi = BigInt(range.hi)
      while (cursor <= hi) {
        const result = await client.query<Row>(
          `SELECT ${selectList(client, info)}
           FROM ${tableSql(client, info)} AS t
           WHERE t.${pkCol} >= $1::bigint AND t.${pkCol} <= $2::bigint
           ORDER BY t.${pkCol}
           LIMIT $3`,
          [cursor.toString(), hi.toString(), ROW_PAGE_SIZE],
        )
        for (const row of result.rows)
          rows.push(row)
        if (result.rows.length < ROW_PAGE_SIZE)
          break
        const lastId = BigInt(result.rows[result.rows.length - 1].k[0])
        if (lastId >= hi)
          break
        cursor = lastId + 1n
      }
    }
    return rows
  }
  const result = await client.query<Row>(
    `SELECT ${selectList(client, info)} FROM ${tableSql(client, info)} WHERE ${hashBucketSql(client, info)} = ANY ($1::int[])`,
    [buckets.map(Number)],
  )
  return result.rows
}

// Every key whose row differs or exists on one side only: compare bucket
// checksums from both servers in parallel, then rows of differing buckets only.
async function differingKeys(source: Client, replica: Client, info: TableInfo, sinceId?: bigint): Promise<Key[]> {
  let useIdBuckets = false
  const idBucketList: bigint[] = []
  if (isIntegerRangePk(info.pk)) {
    const [sourceExt, replicaExt] = await Promise.all([idExtents(source, info), idExtents(replica, info)])
    if (!sourceExt && !replicaExt) {
      console.log(`[${info.table}] 0 of 0 ID buckets differ`)
      return []
    }
    const minId = sourceExt && replicaExt ? (sourceExt.min < replicaExt.min ? sourceExt.min : replicaExt.min) : (sourceExt ?? replicaExt)!.min
    const maxId = sourceExt && replicaExt ? (sourceExt.max > replicaExt.max ? sourceExt.max : replicaExt.max) : (sourceExt ?? replicaExt)!.max
    const minBucket = idBucketForValue(minId)
    const maxBucket = idBucketForValue(maxId)
    if (maxBucket - minBucket <= MAX_DIRECT_ID_BUCKETS) {
      useIdBuckets = true
      for (let b = minBucket; b <= maxBucket; b++)
        idBucketList.push(b)
    }
  }

  let sourceSums: Map<string, string>
  let replicaSums: Map<string, string>
  let summarySuffix = ''

  if (useIdBuckets && sinceId !== undefined) {
    const cutoffBucket = idBucketForValue(sinceId)
    const olderBuckets = idBucketList.filter(b => b < cutoffBucket)
    const recentBuckets = idBucketList.filter(b => b >= cutoffBucket)
    ;[sourceSums, replicaSums] = await Promise.all([
      combinedIdBucketSums(source, info, olderBuckets, recentBuckets),
      combinedIdBucketSums(replica, info, olderBuckets, recentBuckets),
    ])
    summarySuffix = ` (${olderBuckets.length} key-only + ${recentBuckets.length} full-hash from id >= ${sinceId})`
  }
  else {
    if (sinceId !== undefined)
      console.log(`[${info.table}] ignoring --since-id=${sinceId}: requires contiguous integer-PK buckets`)
    ;[sourceSums, replicaSums] = useIdBuckets
      ? await Promise.all([idBucketSums(source, info, idBucketList), idBucketSums(replica, info, idBucketList)])
      : await Promise.all([hashBucketSums(source, info), hashBucketSums(replica, info)])
  }

  const buckets = new Set<string>()
  for (const [bucket, sum] of sourceSums) {
    if (replicaSums.get(bucket) !== sum)
      buckets.add(bucket)
  }
  for (const bucket of replicaSums.keys()) {
    if (!sourceSums.has(bucket))
      buckets.add(bucket)
  }
  const totalBuckets = useIdBuckets ? new Set([...sourceSums.keys(), ...replicaSums.keys()]).size : HASH_BUCKETS
  console.log(`[${info.table}] ${buckets.size} of ${totalBuckets} ${useIdBuckets ? 'ID' : 'hash'} buckets differ${summarySuffix}`)
  if (!buckets.size)
    return []
  const list = [...buckets]
  const [sourceRows, replicaRows] = await Promise.all([
    bucketRows(source, info, list, useIdBuckets),
    bucketRows(replica, info, list, useIdBuckets),
  ])
  return compare(sourceRows, replicaRows)
}

class SubscriberStallError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SubscriberStallError'
  }
}

async function activeSubscriptionSlot(replica: Client): Promise<string> {
  const subscription = await replica.query<{ slot: string }>('SELECT subslotname AS slot FROM pg_catalog.pg_subscription WHERE subenabled LIMIT 1')
  const slot = subscription.rows[0]?.slot
  if (!slot)
    throw new Error('no enabled subscription on the replica')
  return slot
}

async function subscriptionApplyErrorCount(replica: Client, slot: string): Promise<bigint> {
  const stats = await replica.query<{ apply_error_count: string }>(
    `SELECT apply_error_count::text
     FROM pg_catalog.pg_stat_subscription_stats
     WHERE subname = (SELECT subname FROM pg_catalog.pg_subscription WHERE subslotname = $1 LIMIT 1)`,
    [slot],
  ).catch(() => ({ rows: [] as Array<{ apply_error_count: string }> }))
  return BigInt(stats.rows[0]?.apply_error_count ?? '0')
}

async function confirmedFlushLsn(source: Client, slot: string): Promise<string | null> {
  const state = await source.query<{ lsn: string | null }>(
    'SELECT confirmed_flush_lsn::text AS lsn FROM pg_catalog.pg_replication_slots WHERE slot_name = $1',
    [slot],
  )
  return state.rows[0]?.lsn ?? null
}

async function subscriberCaughtUp(source: Client, slot: string, lsn: string) {
  const state = await source.query<{ caught_up: boolean | null }>(
    'SELECT confirmed_flush_lsn >= $1::pg_lsn AS caught_up FROM pg_catalog.pg_replication_slots WHERE slot_name = $2',
    [lsn, slot],
  )
  return state.rows[0]?.caught_up === true
}

async function waitForSubscriberWindow(source: Client, slot: string, lsn: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (!(await subscriberCaughtUp(source, slot, lsn))) {
    if (Date.now() > deadline)
      return false
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  return true
}

async function deleteReplicaKeys(replica: Client, info: TableInfo, keys: Key[]) {
  if (!keys.length)
    return
  const target = tableSql(replica, info)
  await replica.query('BEGIN')
  try {
    for (const batch of batches(keys))
      await replica.query(`DELETE FROM ${target} AS t WHERE ${keyJoin(replica, info, 't')}`, [keysJson(info, batch)])
    await replica.query('COMMIT')
  }
  catch (error) {
    await replica.query('ROLLBACK')
    throw error
  }
}

// Wait for the subscriber to apply `lsn`. When `apply` is enabled and the
// subscriber is stalled with apply errors (for example a stale replica row
// whose DELETE was missed during an upgrade now blocks a streamed INSERT on a
// unique constraint), clear stale rows in two stages so the apply worker can
// advance:
//   1) Pass 1: delete rows absent on source (zero reader disruption).
//   2) Pass 2 (`allowClearChanged`): if still stalled after every table cleared
//      absent rows, delete differing replica rows so blocked WAL can apply;
//      lostChanges() + writeFixes() restores them right after catch-up.
async function waitForSubscriber(
  source: Client,
  replica: Client,
  info: TableInfo,
  candidates: Key[],
  sourceHashes: Map<string, string>,
  lsn: string,
  apply: boolean,
  allowClearChanged: boolean,
) {
  const slot = await activeSubscriptionSlot(replica)
  const [initialErrors, initialFlush] = await Promise.all([
    subscriptionApplyErrorCount(replica, slot),
    confirmedFlushLsn(source, slot),
  ])
  if (await waitForSubscriberWindow(source, slot, lsn, apply ? STALL_DETECT_MS : CATCH_UP_TIMEOUT_MS))
    return

  let [currentErrors, currentFlush] = await Promise.all([
    subscriptionApplyErrorCount(replica, slot),
    confirmedFlushLsn(source, slot),
  ])
  if (!apply) {
    const hint = currentErrors > 0n
      ? ` (subscription has ${currentErrors} apply errors; check replica logs for duplicate-key conflicts)`
      : ''
    throw new Error(`subscriber did not apply ${lsn} within ${CATCH_UP_TIMEOUT_MS / 1000} s${hint}`)
  }

  const isStalled = () => currentErrors > initialErrors || (currentErrors > 0n && currentFlush === initialFlush)

  if (isStalled()) {
    const replicaBefore = await rowsFor(replica, info, candidates)
    const { staleRemove, staleChanged } = classifyStaleConflicts(candidates, sourceHashes, replicaBefore)

    if (staleRemove.length) {
      const stillPresent = await rowsFor(source, info, staleRemove)
      const gone = staleRemove.filter(key => !stillPresent.has(JSON.stringify(key)))
      if (gone.length) {
        console.log(`[${info.table}] subscriber stalled (apply_error_count=${currentErrors}); deleting ${gone.length} stale replica rows to clear conflicts`)
        await deleteReplicaKeys(replica, info, gone)
      }
    }

    if (await waitForSubscriberWindow(source, slot, lsn, UNBLOCK_WAIT_MS))
      return

    ;[currentErrors, currentFlush] = await Promise.all([
      subscriptionApplyErrorCount(replica, slot),
      confirmedFlushLsn(source, slot),
    ])
    if (allowClearChanged && isStalled() && staleChanged.length) {
      console.log(`[${info.table}] subscriber still stalled (apply_error_count=${currentErrors}); clearing ${staleChanged.length} differing replica rows so blocked WAL can apply`)
      await deleteReplicaKeys(replica, info, staleChanged)
      if (await waitForSubscriberWindow(source, slot, lsn, UNBLOCK_WAIT_MS))
        return
      ;[currentErrors, currentFlush] = await Promise.all([
        subscriptionApplyErrorCount(replica, slot),
        confirmedFlushLsn(source, slot),
      ])
    }

    if (isStalled()) {
      throw new SubscriberStallError(
        `subscriber still stalled at ${lsn} (apply_error_count=${currentErrors}); another table may hold a conflicting stale row`,
      )
    }
  }

  const remainingMs = Math.max(1000, CATCH_UP_TIMEOUT_MS - STALL_DETECT_MS)
  if (await waitForSubscriberWindow(source, slot, lsn, remainingMs))
    return

  currentErrors = await subscriptionApplyErrorCount(replica, slot)
  const hint = currentErrors > 0n
    ? ` (subscription has ${currentErrors} apply errors; check replica logs for duplicate-key conflicts)`
    : ''
  throw new Error(`subscriber did not apply ${lsn} within ${CATCH_UP_TIMEOUT_MS / 1000} s${hint}`)
}

// Classify candidates after the subscriber has applied everything the source
// had committed when it was read: what still differs is what the stream lost.
async function lostChanges(
  source: Client,
  replica: Client,
  info: TableInfo,
  candidates: Key[],
  apply: boolean,
  allowClearChanged: boolean,
) {
  const sourceHashes = await rowsFor(source, info, candidates)
  if (!unsubscribed) {
    const position = await source.query<{ lsn: string }>('SELECT pg_catalog.pg_current_wal_lsn()::text AS lsn')
    await waitForSubscriber(source, replica, info, candidates, sourceHashes, position.rows[0].lsn, apply, allowClearChanged)
  }
  const replicaHashes = await rowsFor(replica, info, candidates)
  const replace: Key[] = []
  const remove: Key[] = []
  for (const key of candidates) {
    const text = JSON.stringify(key)
    const sourceHash = sourceHashes.get(text)
    if (sourceHash === undefined && replicaHashes.has(text))
      remove.push(key)
    else if (sourceHash !== undefined && replicaHashes.get(text) !== sourceHash)
      replace.push(key)
  }
  return { replace, remove }
}

// Current source rows as JSON text: parsed into JavaScript, numeric and bigint
// values would lose precision. Keys deleted since are absent.
async function sourceRowsJson(source: Client, info: TableInfo, keys: Key[]): Promise<string | null> {
  const result = await source.query<{ rows: string | null }>(
    `SELECT json_agg(t)::text AS rows FROM (SELECT ${ids(source, info.columns, 't.')}
     FROM ${tableSql(source, info)} AS t WHERE ${keyJoin(source, info, 't')}) AS t`,
    [keysJson(info, keys)],
  )
  return result.rows[0]?.rows ?? null
}

// One transaction per table. Stale versions of replaced rows are deleted
// before the current ones are inserted, so a unique value moving between two
// rows (for example the public channel of an app) is released first.
// Readers keep seeing the old rows until COMMIT.
async function writeFixes(source: Client, replica: Client, info: TableInfo, replace: Key[], remove: Key[]) {
  // Still absent on the source right now: a key re-inserted meanwhile is left
  // to the stream.
  const present = await rowsFor(source, info, remove)
  const gone = remove.filter(key => !present.has(JSON.stringify(key)))
  const rowsJson = await Promise.all(batches(replace).map(batch => sourceRowsJson(source, info, batch)))
  const target = tableSql(replica, info)
  const columnList = ids(replica, info.columns)

  await replica.query('BEGIN')
  try {
    for (const batch of batches([...gone, ...replace]))
      await replica.query(`DELETE FROM ${target} AS t WHERE ${keyJoin(replica, info, 't')}`, [keysJson(info, batch)])
    for (const json of rowsJson.filter(Boolean)) {
      await replica.query(
        `INSERT INTO ${target} (${columnList}) OVERRIDING SYSTEM VALUE
         SELECT ${columnList} FROM json_populate_recordset(NULL::${target}, $1::json)`,
        [json],
      )
    }
    await replica.query('COMMIT')
  }
  catch (error) {
    await replica.query('ROLLBACK')
    throw error
  }
}

async function repair(
  source: Client,
  replica: Client,
  table: string,
  apply: boolean,
  sinceId?: bigint,
  allowClearChanged = false,
) {
  const info = await tableInfo(source, replica, table)
  const candidates = await differingKeys(source, replica, info, sinceId)
  if (!candidates.length) {
    console.log(`[${table}] in sync`)
    return
  }
  const { replace, remove } = await lostChanges(source, replica, info, candidates, apply, allowClearChanged)
  const mode = apply ? '' : ' (dry run)'
  console.log(`[${table}] ${replace.length} rows to insert or overwrite, ${remove.length} rows to delete${mode}`)
  if (!apply || (!replace.length && !remove.length))
    return

  await writeFixes(source, replica, info, replace, remove)
  const touched = [...replace, ...remove]
  const [sourceAfter, replicaAfter] = await Promise.all([rowsFor(source, info, touched), rowsFor(replica, info, touched)])
  const still = touched.filter(key => sourceAfter.get(JSON.stringify(key)) !== replicaAfter.get(JSON.stringify(key))).length
  console.log(`[${table}] repaired; ${still} rows still differ (changed during the repair; rerun to settle)`)
}

const CONCURRENCY = 6

// Each table gets its own pair of connections so tables repair in parallel.
async function repairTable(table: string, apply: boolean, sinceId?: bigint, allowClearChanged = false) {
  const started = Date.now()
  let source: Client | undefined
  let replica: Client | undefined
  try {
    source = await connect(process.env.SOURCE_DB_URL, 'SOURCE_DB_URL')
    replica = await connect(process.env.REPLICA_TARGET_DB_URL, 'REPLICA_TARGET_DB_URL', true)
    await repair(source, replica, table, apply, sinceId, allowClearChanged)
    console.log(`[${table}] done in ${((Date.now() - started) / 1000).toFixed(1)} s`)
  }
  finally {
    await Promise.all([source?.end(), replica?.end()])
  }
}

async function main() {
  const apply = process.argv.includes('--apply')
  const requested = list(arg('--tables'))
  const sinceIds = parseSinceIdArgs(arg('--since-id'), requested)
  const replica = await connect(process.env.REPLICA_TARGET_DB_URL, 'REPLICA_TARGET_DB_URL', true)
  try {
    const skip = new Set(arg('--skip') === undefined ? DEFAULT_SKIP : list(arg('--skip')))
    // Only tables the subscription has finished copying: a table still in its
    // initial sync is filled by the sync worker.
    const ready = await replica.query<{ relname: string }>(
      `SELECT c.relname FROM pg_catalog.pg_subscription_rel AS r
       JOIN pg_catalog.pg_class AS c ON c.oid = r.srrelid
       JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND r.srsubstate = 'r' ORDER BY c.relname`,
    )
    const readyTables = ready.rows.map(row => row.relname)
    const tables = (requested.length ? requested : readyTables).filter(table => !skip.has(table))
    const queue = orderRepairTables(tables.filter((table) => {
      if (unsubscribed || readyTables.includes(table))
        return true
      console.log(`[${table}] skipped: not a subscribed table in state r`)
      return false
    }))
    const started = Date.now()
    const failures: string[] = []
    let pending = queue
    // Pass 1 clears stale replica rows absent on source if the subscriber is stalled.
    // Pass 2 retries deferred tables and allows clearing differing rows if still stalled.
    // Pass 3 finishes any tables deferred while another table cleared its conflict in pass 2.
    for (let pass = 1; pass <= 3 && pending.length; pass++) {
      const stalled: string[] = []
      const work = [...pending]
      const allowClearChanged = pass >= 2
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, work.length) }, async () => {
        for (let table = work.shift(); table; table = work.shift()) {
          await repairTable(table, apply, sinceIds.get(table), allowClearChanged).catch((error: unknown) => {
            if (pass < 3 && error instanceof SubscriberStallError) {
              stalled.push(table)
              console.warn(`[${table}] deferred on pass ${pass} after subscriber stall; retrying once conflicts clear`)
              return
            }
            failures.push(table)
            console.error(`[${table}] failed: ${error instanceof Error ? error.message : String(error)}`)
          })
        }
      }))
      pending = stalled
    }
    const failed = failures.length ? `; failed: ${failures.join(', ')}` : ''
    console.log(`All tables in ${((Date.now() - started) / 1000).toFixed(1)} s${failed}`)
    if (failures.length)
      process.exitCode = 1
  }
  finally {
    await replica.end()
  }
}

if (import.meta.main)
  await main()
