import { describe, expect, it } from 'vitest'
import {
  classifyStaleConflicts,
  connectionConfig,
  ID_BUCKET_SIZE,
  idBucketForValue,
  idRangeForBucket,
  isIntegerRangePk,
  mergeIdBucketRanges,
  orderRepairTables,
  parseSinceIdArgs,
} from '../read_replicate/replicate_repair.ts'

describe('connectionConfig', () => {
  it.concurrent('splits credentials at the last @ when the password holds unencoded ? and @', () => {
    const config = connectionConfig('postgresql://repl:a?b@c#d@10.0.0.5:5432/postgres?sslmode=require&connect_timeout=10')
    expect(config).toMatchObject({
      user: 'repl',
      password: 'a?b@c#d',
      host: '10.0.0.5',
      port: 5432,
      database: 'postgres',
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 10_000,
    })
  })

  it.concurrent('decodes percent-encoded credentials', () => {
    const config = connectionConfig('postgres://postgres:p%40ss%3Fword@db.example.com:6543/postgres')
    expect(config).toMatchObject({ user: 'postgres', password: 'p@ss?word', port: 6543 })
  })

  it.concurrent('verifies the certificate for sslrootcert=system without sslmode, like libpq', () => {
    expect(connectionConfig('postgresql://u:p@h:5432/db?sslrootcert=system').ssl).toEqual({ rejectUnauthorized: true })
    expect(connectionConfig('postgresql://u:p@h:5432/db?sslmode=disable').ssl).toBe(false)
  })

  it.concurrent('rejects strings that are not postgres URLs', () => {
    expect(() => connectionConfig('host=h user=u')).toThrow(/unsupported connection string/)
  })
})

describe('isIntegerRangePk', () => {
  it.concurrent('matches single-column smallint, integer, and bigint primary keys', () => {
    expect(isIntegerRangePk([{ name: 'id', type: 'smallint' }])).toBe(true)
    expect(isIntegerRangePk([{ name: 'id', type: 'integer' }])).toBe(true)
    expect(isIntegerRangePk([{ name: 'app_version_id', type: 'bigint' }])).toBe(true)
  })

  it.concurrent('rejects composite and non-integer primary keys', () => {
    expect(isIntegerRangePk([{ name: 'app_id', type: 'character varying' }])).toBe(false)
    expect(isIntegerRangePk([{ name: 'id', type: 'uuid' }])).toBe(false)
    expect(isIntegerRangePk([{ name: 'a', type: 'bigint' }, { name: 'b', type: 'bigint' }])).toBe(false)
    expect(isIntegerRangePk([])).toBe(false)
  })
})

describe('mergeIdBucketRanges', () => {
  it.concurrent('returns empty array for empty input', () => {
    expect(mergeIdBucketRanges([])).toEqual([])
  })

  it.concurrent('sorts, deduplicates, and merges contiguous buckets into inclusive ranges', () => {
    expect(mergeIdBucketRanges(['102', '100', '101', '101', '500'])).toEqual([
      { lo: (100n * ID_BUCKET_SIZE).toString(), hi: (103n * ID_BUCKET_SIZE - 1n).toString() },
      { lo: (500n * ID_BUCKET_SIZE).toString(), hi: (501n * ID_BUCKET_SIZE - 1n).toString() },
    ])
  })

  it.concurrent('handles negative buckets and merges across zero', () => {
    expect(mergeIdBucketRanges(['0', '-1', '-2'])).toEqual([
      { lo: (-2n * ID_BUCKET_SIZE).toString(), hi: (ID_BUCKET_SIZE - 1n).toString() },
    ])
  })

  it.concurrent('preserves bigint precision and clamps to signed int64 bounds', () => {
    const maxBucket = ((1n << 63n) - 1n) / ID_BUCKET_SIZE
    const minBucket = -((-1n - -(1n << 63n)) / ID_BUCKET_SIZE + 1n)
    expect(mergeIdBucketRanges([maxBucket.toString(), minBucket.toString()])).toEqual([
      { lo: '-9223372036854775808', hi: ((minBucket + 1n) * ID_BUCKET_SIZE - 1n).toString() },
      { lo: (maxBucket * ID_BUCKET_SIZE).toString(), hi: '9223372036854775807' },
    ])
  })
})

describe('idBucketForValue / idRangeForBucket', () => {
  it.concurrent('maps positive, zero, negative, and int64 boundary values into exact inclusive ranges', () => {
    for (const value of [-(1n << 63n), -10_001n, -10_000n, -1n, 0n, 9_999n, 10_000n, (1n << 63n) - 1n]) {
      const bucket = idBucketForValue(value)
      const range = idRangeForBucket(bucket)
      expect(value >= BigInt(range.lo) && value <= BigInt(range.hi)).toBe(true)
    }
  })
})

describe('parseSinceIdArgs', () => {
  it.concurrent('parses table=id pairs and bare single-table shorthand', () => {
    expect(parseSinceIdArgs(undefined, [])).toEqual(new Map())
    expect(parseSinceIdArgs('delta_files=21500000,version_files=1800000', [])).toEqual(new Map([
      ['delta_files', 21_500_000n],
      ['version_files', 1_800_000n],
    ]))
    expect(parseSinceIdArgs('21500000', ['delta_files'])).toEqual(new Map([['delta_files', 21_500_000n]]))
  })

  it.concurrent('rejects bare IDs without a single --tables target or non-integer values', () => {
    expect(() => parseSinceIdArgs('21500000', [])).toThrow(/requires table=id pairs/)
    expect(() => parseSinceIdArgs('21500000', ['delta_files', 'version_files'])).toThrow(/requires table=id pairs/)
    expect(() => parseSinceIdArgs('delta_files=abc', [])).toThrow(/invalid --since-id/)
    expect(() => parseSinceIdArgs('=123', [])).toThrow(/invalid --since-id/)
  })
})

describe('classifyStaleConflicts', () => {
  it.concurrent('splits replica-present candidates into stale deletes vs differing rows and skips source-only inserts', () => {
    const candidates = [['100'], ['101'], ['102'], ['103']]
    const sourceHashes = new Map([
      ['["101"]', 'new-insert-hash'],
      ['["102"]', 'updated-hash'],
      ['["103"]', 'same-hash'],
    ])
    const replicaHashes = new Map([
      ['["100"]', 'stale-deleted-hash'],
      ['["102"]', 'old-hash'],
      ['["103"]', 'same-hash'],
    ])
    expect(classifyStaleConflicts(candidates, sourceHashes, replicaHashes)).toEqual({
      staleRemove: [['100']],
      staleChanged: [['102']],
    })
  })
})

describe('orderRepairTables', () => {
  it.concurrent('runs smaller tables ahead of delta_files while preserving relative order', () => {
    expect(orderRepairTables(['apps', 'delta_files', 'channel_devices', 'channels'])).toEqual([
      'apps',
      'channel_devices',
      'channels',
      'delta_files',
    ])
  })
})
