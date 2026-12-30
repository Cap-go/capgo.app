import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getAppByIdWithPlan,
  getAppOwner as getPluginAppOwner,
  getAppOwnerWithTrial,
  getAppVersionsWithPlan,
} from '../backend/functions/_backend/plugin_runtime/queries.generated.ts'
import {
  getAppByIdPg,
  getAppVersionsByAppIdPg as getPluginAppVersionsByAppIdPg,
  queryAppOwnerPostgres,
} from '../backend/functions/_backend/plugin_runtime/utils/pg.ts'
import { compileSql, sql } from '../backend/functions/_backend/plugin_runtime/utils/pg_sql.ts'
import { utcTodayDateString } from '../backend/functions/_backend/plugin_runtime/utils/plan_sql.ts'
import { isOrgPlanStillValid } from '../backend/functions/_backend/utils/notification_plan_check.ts'
import {
  buildPlanValidationExpression,
  getAppOwnerPostgres as getApiAppOwnerPostgres,
  getAppVersionsByAppIdPg as getApiAppVersionsByAppIdPg,
  getPgExecutor,
} from '../backend/functions/_backend/utils/pg.ts'
import { getAppPlanStatePg } from '../backend/functions/_backend/utils/pg_files.ts'
import { getAppOwner as getApiAppOwner } from '../backend/functions/_backend/utils/queries.generated.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const HOT_PATH_PLAN_SQL_FILES = [
  'backend/functions/_backend/plugin_runtime/queries/get_app_owner.sql',
  'backend/functions/_backend/plugin_runtime/queries/get_app_owner_with_trial.sql',
  'backend/functions/_backend/plugin_runtime/queries/get_app_by_id_with_plan.sql',
  'backend/functions/_backend/plugin_runtime/queries/get_app_versions_with_plan.sql',
  'backend/functions/_backend/utils/queries/pg/get_app_owner.sql',
] as const

const PLAN_SQL_SOURCE = 'backend/functions/_backend/plugin_runtime/utils/plan_sql.ts'

const fakeContext = {
  get: () => undefined,
  set: () => undefined,
  req: { raw: new Request('https://plugin.capgo.test/updates') },
} as any

function makeOwnerRow(planValid: boolean, includeRegions = true) {
  return {
    owner_org: 'org-1',
    channel_device_count: 0,
    manifest_bundle_count: 0,
    rollout_channel_count: 0,
    rollout_paused_version_names: [],
    expose_metadata: false,
    allow_device_custom_id: true,
    block_provider_infra_requests: false,
    device_data_collection: {},
    orgs: { created_by: 'user-1', id: 'org-1', management_email: 'owner@example.com' },
    ...(includeRegions
      ? {
          serving_regions: ['EU'],
          serving_region_mode: 'route',
          plan_trial_at: null,
        }
      : {}),
    plan_valid: planValid,
  }
}

describe('plan validation SQL', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.concurrent('keeps plan checks limited to succeeded subscriptions and parameterizes the UTC date', () => {
    const expression = buildPlanValidationExpression(['mau'], sql`apps.owner_org`, '2026-06-15')
    const { sql: sqlText, params } = compileSql(expression)

    expect(sqlText).toContain('= \'succeeded\'')
    expect(sqlText).not.toContain('past_due')
    expect(sqlText).toContain('mau_exceeded = false')
    expect(sqlText).toContain('trial_at::date > $1::date')
    expect(sqlText).not.toMatch(/\bCURRENT_DATE\b/i)
    expect(params).toEqual(['2026-06-15'])
  })

  it.concurrent('contains no CURRENT_DATE in any hot-path plan SQL file, plan_sql.ts, or generated Reylo query', () => {
    for (const file of HOT_PATH_PLAN_SQL_FILES) {
      const content = readFileSync(file, 'utf8')
      expect(content, file).not.toMatch(/\bCURRENT_DATE\b/i)
      expect(content, file).toContain(':todayDate::date')
    }

    const planSqlContent = readFileSync(PLAN_SQL_SOURCE, 'utf8')
    expect(planSqlContent, PLAN_SQL_SOURCE).not.toMatch(/\bCURRENT_DATE\b/i)

    const generatedQueries = [
      ['plugin_runtime/getAppOwner', getPluginAppOwner],
      ['plugin_runtime/getAppOwnerWithTrial', getAppOwnerWithTrial],
      ['plugin_runtime/getAppByIdWithPlan', getAppByIdWithPlan],
      ['plugin_runtime/getAppVersionsWithPlan', getAppVersionsWithPlan],
      ['utils/getAppOwner', getApiAppOwner],
    ] as const

    for (const [label, query] of generatedQueries) {
      expect(query.sql, `${label}.sql`).not.toMatch(/\bCURRENT_DATE\b/i)
      expect(query.sql, `${label}.sql`).toContain('trial_at::date > $1::date')
      expect(query.params, `${label}.params`).toContain('todayDate')
    }
  })

  it('formats UTC YYYY-MM-DD accurately across timezones, leap days, and midnight boundaries', () => {
    expect(utcTodayDateString(new Date('2026-12-30T00:00:00.000Z'))).toBe('2026-12-30')
    expect(utcTodayDateString(new Date('2026-12-30T23:59:59.999Z'))).toBe('2026-12-30')
    expect(utcTodayDateString(new Date('2026-12-31T00:00:00.000Z'))).toBe('2026-12-31')
    // Non-UTC offsets crossing midnight in both directions
    expect(utcTodayDateString(new Date('2026-03-01T23:30:00-05:00'))).toBe('2026-03-02')
    expect(utcTodayDateString(new Date('2026-03-02T01:30:00+09:00'))).toBe('2026-03-01')
    // Leap day boundary
    expect(utcTodayDateString(new Date('2028-02-29T23:59:59.999Z'))).toBe('2028-02-29')
    expect(utcTodayDateString(new Date('2028-03-01T00:00:00.000Z'))).toBe('2028-03-01')
    // Epoch ms input
    expect(utcTodayDateString(Date.UTC(2026, 0, 1, 0, 0, 0))).toBe('2026-01-01')

    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-04T23:59:59.999Z'))
    expect(utcTodayDateString()).toBe('2026-07-04')
    vi.setSystemTime(new Date('2026-07-05T00:00:00.000Z'))
    expect(utcTodayDateString()).toBe('2026-07-05')
  })

  it('passes todayDate from every hot-path caller and preserves plan_valid results', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-15T23:30:00.000Z'))
    const expectedDate = '2026-06-15'

    const calls: { label: string, text: string, values: readonly unknown[] | undefined }[] = []
    const makeExecutor = (label: string, rows: Record<string, unknown>[]) =>
      mockPgClient(async (text, values) => {
        calls.push({ label, text, values })
        return { rows }
      }) as any

    const pluginOwnerValid = await queryAppOwnerPostgres(
      fakeContext,
      'com.demo.app',
      makeExecutor('plugin:getAppOwner', [makeOwnerRow(true)]),
      ['mau'],
    )
    expect(pluginOwnerValid?.plan_valid).toBe(true)

    const pluginOwnerWithTrialInvalid = await queryAppOwnerPostgres(
      fakeContext,
      'com.demo.app',
      makeExecutor('plugin:getAppOwnerWithTrial', [makeOwnerRow(false)]),
      ['mau', 'storage'],
      { includeTrialAt: true },
    )
    expect(pluginOwnerWithTrialInvalid?.plan_valid).toBe(false)

    const pluginVersions = await getPluginAppVersionsByAppIdPg(
      fakeContext,
      'com.demo.app',
      '1.2.3',
      makeExecutor('plugin:getAppVersionsWithPlan', [{ id: 42, owner_org: 'org-1', name: '1.2.3', plan_valid: true }]),
      ['mau'],
    )
    expect(pluginVersions).toEqual([{ id: 42, owner_org: 'org-1', name: '1.2.3', plan_valid: true }])

    const pluginAppById = await getAppByIdPg(
      fakeContext,
      'com.demo.app',
      makeExecutor('plugin:getAppByIdWithPlan', [{ owner_org: 'org-1', plan_valid: false }]),
      ['storage'],
    )
    expect(pluginAppById).toEqual({ owner_org: 'org-1', plan_valid: false })

    const apiOwner = await getApiAppOwnerPostgres(
      fakeContext,
      'com.demo.app',
      makeExecutor('api:getAppOwner', [makeOwnerRow(true, false)]),
      ['mau'],
    )
    expect(apiOwner?.plan_valid).toBe(true)

    const apiVersions = await getApiAppVersionsByAppIdPg(
      fakeContext,
      'com.demo.app',
      '1.2.3',
      makeExecutor('api:getAppVersionsWithPlan', [{ id: 7, owner_org: 'org-1', name: '1.2.3', plan_valid: false }]),
      ['storage'],
    )
    expect(apiVersions).toEqual([{ id: 7, owner_org: 'org-1', name: '1.2.3', plan_valid: false }])

    const notifStatements: string[] = []
    const notifExecutor = getPgExecutor(mockPgClient(async (text, values) => {
      notifStatements.push(text)
      if (/^(?:BEGIN\b|COMMIT\b|ROLLBACK\b)/i.test(text.trimStart()))
        return { rows: [] }
      calls.push({ label: 'notif:getAppByIdWithPlan', text, values })
      return { rows: [{ owner_org: 'org-1', plan_valid: true }] }
    }) as any, { logger: false })

    const notifValid = await isOrgPlanStillValid(
      fakeContext,
      notifExecutor,
      'org-1',
      'com.demo.app',
    )
    expect(notifValid).toBe(true)
    expect(notifStatements[0]).toMatch(/^BEGIN READ ONLY\b/)
    expect(notifStatements.at(-1)).toBe('COMMIT')

    const filesClient = makeExecutor('files:getAppByIdWithPlan', [{ owner_org: 'org-1', plan_valid: true }])
    const filesPlan = await getAppPlanStatePg(fakeContext, 'com.demo.app', filesClient, ['mau'])
    expect(filesPlan).toEqual({ kind: 'ok', value: { owner_org: 'org-1', plan_valid: true } })

    expect(calls).toHaveLength(8)
    for (const call of calls) {
      expect(call.text, `${call.label} sql`).not.toMatch(/\bCURRENT_DATE\b/i)
      expect(call.values, `${call.label} params`).toContain(expectedDate)
    }
  })
})
