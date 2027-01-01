import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getAppOwner, getAppOwnerWithTrial } from '../backend/functions/_backend/plugin_runtime/queries.generated.ts'
import { compileSql } from '../backend/functions/_backend/plugin_runtime/utils/pg_sql.ts'
import { ownerSql } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateSelects.ts'
import { parseServingPolicy, SERVING_REGIONS } from '../backend/functions/_backend/plugin_runtime/utils/servingRegions.ts'
import { encodeMockQueryResult } from './support/reylo-mock-client.ts'

const appId = 'com.example.regions'
const params = { appId, checkMau: true, checkStorage: true, todayDate: new Date().toISOString().slice(0, 10) }
const queries = [
  { name: 'owner', sql: getAppOwner.sql, params: getAppOwner['~standard'].query.encode(params) },
  { name: 'trial', sql: getAppOwnerWithTrial.sql, params: getAppOwnerWithTrial['~standard'].query.encode(params) },
  { name: 'snapshot', ...compileSql(ownerSql(appId)) },
]

let db: PGlite
beforeAll(async () => {
  db = await PGlite.create()
  await db.exec(`
    CREATE TABLE public.apps (
      app_id varchar PRIMARY KEY, owner_org uuid, channel_device_count bigint DEFAULT 1,
      manifest_bundle_count bigint DEFAULT 2, rollout_channel_count bigint DEFAULT 3,
      rollout_paused_version_names varchar[] DEFAULT '{}', expose_metadata boolean DEFAULT false,
      allow_device_custom_id boolean DEFAULT true, block_provider_infra_requests boolean DEFAULT true,
      device_data_collection jsonb DEFAULT '{}', serving_regions text[], serving_region_mode text
    );
    CREATE TABLE public.orgs (id uuid PRIMARY KEY, created_by uuid, management_email text, customer_id varchar, has_usage_credits boolean);
    CREATE TABLE public.stripe_info (customer_id varchar, trial_at timestamptz, status text, mau_exceeded boolean, storage_exceeded boolean);
    INSERT INTO public.orgs VALUES (gen_random_uuid(), gen_random_uuid(), 'owner@example.com', 'test', false);
    INSERT INTO public.stripe_info VALUES ('test', '2099-01-01', 'created', false, false);
    INSERT INTO public.apps (app_id, owner_org, serving_regions, serving_region_mode)
      SELECT '${appId}', id, ARRAY['NA'], 'block' FROM public.orgs;
  `)
}, 30_000)

afterAll(async () => db?.close())

it('omits the policy when a snapshot caller requests only owner fields', async () => {
  const { sql, params } = compileSql(ownerSql(appId, undefined, undefined, false))
  const { rows } = await db.query(sql, params)
  expect(rows[0]).toMatchObject({ channel_device_count: 1, manifest_bundle_count: 2, rollout_channel_count: 3 })
  expect(rows[0]).not.toHaveProperty('serving_regions')
  expect(rows[0]).not.toHaveProperty('serving_region_mode')
})

describe.each(queries)('$name serving policy', ({ name, sql, params }) => {
  it.each([
    ['restricted', '', true],
    ['missing regions', 'ALTER TABLE apps DROP COLUMN serving_regions', true],
    ['missing mode', 'ALTER TABLE apps DROP COLUMN serving_region_mode', true],
    ['both missing', 'ALTER TABLE apps DROP COLUMN serving_regions, DROP COLUMN serving_region_mode', true],
    ['JSONB columns', `ALTER TABLE apps
      ALTER COLUMN serving_regions TYPE jsonb USING to_jsonb(serving_regions),
      ALTER COLUMN serving_region_mode TYPE jsonb USING to_jsonb(serving_region_mode)`, true],
    ['wrong type', 'ALTER TABLE apps ALTER COLUMN serving_regions TYPE integer USING 42', false],
    ['null regions', 'UPDATE apps SET serving_regions = NULL', false],
    ['null mode', 'UPDATE apps SET serving_region_mode = NULL', false],
    ['empty', "UPDATE apps SET serving_regions = '{}'", false],
    ['duplicate', "UPDATE apps SET serving_regions = '{NA,NA}'", false],
    ['unknown region', "UPDATE apps SET serving_regions = '{unknown}'", false],
    ['unknown mode', "UPDATE apps SET serving_region_mode = 'unknown'", false],
  ] as const)('matches the whole-row projection for %s', async (_, change, valid) => {
    await db.exec('BEGIN')
    try {
      if (change)
        await db.exec(change)
      // -> returns SQL NULL for an absent key and JSON null for an explicit null.
      const legacy = await db.query<Record<string, unknown>>(`SELECT
        COALESCE(to_jsonb(apps)->'serving_regions', $1::jsonb) AS serving_regions,
        COALESCE(to_jsonb(apps)->'serving_region_mode', '"route"'::jsonb) AS serving_region_mode
        FROM public.apps`, [JSON.stringify(SERVING_REGIONS)])
      const result = await db.query<Record<string, unknown>>(`SELECT q.*,
        q.serving_regions IS NULL OR q.serving_region_mode IS NULL AS sql_null
        FROM (${sql}) q`, [...params])
      const row = result.rows[0]
      expect(row).toMatchObject({ ...legacy.rows[0], sql_null: false })
      expect(result.fields.filter(field => field.name.startsWith('serving_')).map(field => field.dataTypeID)).toEqual([3802, 3802])
      const parse = () => parseServingPolicy(row.serving_regions, row.serving_region_mode)
      if (valid)
        expect(parse).not.toThrow()
      else
        expect(parse).toThrow()
      if (name !== 'snapshot')
        expect(row).toMatchObject({ plan_valid: true, plan_trial_at: name === 'trial' ? expect.stringMatching(/^2099-01-01/) : null })
    }
    finally {
      await db.exec('ROLLBACK')
    }
  })

  it('returns no owner for a missing app and propagates missing required columns', async () => {
    await db.exec('BEGIN')
    try {
      await db.exec('DELETE FROM apps')
      expect((await db.query(sql, [...params])).rows).toEqual([])
      await db.exec('ALTER TABLE apps DROP COLUMN owner_org')
      await expect(db.query(sql, [...params])).rejects.toMatchObject({ code: '42703' })
    }
    finally {
      await db.exec('ROLLBACK')
    }
  })

  it('keeps both mock wire columns JSONB', () => {
    const rows = [{ serving_regions: ['NA'], serving_region_mode: 'block' }]
    expect(encodeMockQueryResult({ rows }, { mode: 'buffer' }, sql)).toMatchObject({
      debug: { columns: [{ oid: 3802 }, { oid: 3802 }] },
      rows: [[Buffer.from('["NA"]'), Buffer.from('"block"')]],
    })
  })
})
