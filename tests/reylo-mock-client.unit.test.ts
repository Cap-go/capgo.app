import { expect, it } from 'vitest'
import { encodeMockQueryResult } from './support/reylo-mock-client.ts'

it('preserves typed nulls, timestamps, UUIDs, JSON and PostgreSQL arrays in buffer mode', () => {
  const instant = '2026-01-02T03:04:05.123456Z'
  const result = encodeMockQueryResult({ rows: [{
    deleted_at: null,
    created_at: instant,
    user_id: '00000000-0000-4000-8000-000000000001',
    regional_price_ids: null,
    payload: { count: 2 },
    entries: [{ name: 'one' }],
    tags: ['one', 'two'],
    version_id: '9007199254740993',
  }] }, { mode: 'buffer' })
  expect(result).toMatchObject({
    debug: { columns: [1184, 1184, 2950, 3802, 3802, 3802, 1009, 20].map(oid => ({ oid })) },
    rows: [[null, Buffer.from(instant), expect.any(Buffer), null, Buffer.from('{"count":2}'),
      Buffer.from('[{"name":"one"}]'), Buffer.from('{"one","two"}'), Buffer.from('9007199254740993')]],
  })
})

it('distinguishes projected float ids from int4 and int8 ids', () => {
  for (const [sql, oid] of [
    ['SELECT c.id::float8 AS id FROM public.channels c', 701],
    ['SELECT * FROM public.tmp_users', 23],
    ['SELECT id FROM public.app_versions', 20],
  ] as const) {
    expect(encodeMockQueryResult({ rows: [{ id: 1 }] }, { mode: 'buffer' }, sql))
      .toMatchObject({ debug: { columns: [{ name: 'id', oid }] } })
  }
})

it('keeps jsonb documents distinct from PostgreSQL arrays of JSON values', () => {
  const values = [{ name: 'one' }, 'a"b\\c']
  const expectedJsonArray = Buffer.from('{"{\\"name\\":\\"one\\"}","\\"a\\\\\\"b\\\\\\\\c\\""}')
  expect(encodeMockQueryResult({ rows: [{ native_packages: values, payload: values, abtests_enrolled: [] }] }, { mode: 'buffer' }))
    .toMatchObject({
      debug: { columns: [{ oid: 3807 }, { oid: 3802 }, { oid: 3802 }] },
      rows: [[expectedJsonArray, Buffer.from(JSON.stringify(values)), Buffer.from('[]')]],
    })
})
