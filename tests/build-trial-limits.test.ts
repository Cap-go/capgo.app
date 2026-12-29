import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { insertTrialBuildRequest } from '../backend/functions/_backend/public/queries.generated.ts'
import { executeSQL, getPostgresClient, ORG_ID, resetAndSeedAppData, resetAppData, USER_ID } from './test-utils.ts'

const suffix = randomUUID().slice(0, 8)
const APP = `com.test.trial.${suffix}`
const OTHER_APPS = [1, 2, 3].map(n => `com.test.trial.other${n}.${suffix}`)
const NO_BUNDLE_APP = `com.test.trial.nobundle.${suffix}`

async function requestTrial(appId: string, platform: 'ios' | 'android') {
  const key = randomUUID()
  return insertTrialBuildRequest.run(await getPostgresClient(), {
    appId,
    ownerOrg: ORG_ID,
    requestedBy: USER_ID,
    platform,
    buildMode: 'debug',
    buildConfig: null,
    iosDependencyManager: null,
    builderJobId: `job-${key}`,
    uploadSessionKey: key,
    uploadPath: `orgs/${ORG_ID}/apps/${appId}/native-builds/${key}.zip`,
    uploadUrl: 'https://api.example/build/upload',
    uploadExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    queuePriority: 10,
    maxAttempts: 3,
    maxOrgApps: 3,
  })
}

async function finish(id: string | null, status: 'failed' | 'succeeded' | 'released') {
  await executeSQL('UPDATE public.build_requests SET status = $1 WHERE id = $2', [status, id])
}

describe('trial build limits', () => {
  beforeAll(async () => {
    await Promise.all([APP, NO_BUNDLE_APP, ...OTHER_APPS].map(app => resetAndSeedAppData(app)))
  })

  afterAll(async () => {
    await Promise.all([APP, NO_BUNDLE_APP, ...OTHER_APPS].map(app => resetAppData(app)))
  })

  it('refuses an app without a finished, live Live Update bundle', async () => {
    expect(await requestTrial(`com.test.trial.missing.${suffix}`, 'android')).toMatchObject({ has_bundle: false, id: null })

    // A deleted bundle and an upload that was prepared but never completed do not count.
    await executeSQL(`UPDATE public.app_versions SET deleted = true WHERE app_id = $1 AND name NOT IN ('builtin', 'unknown')`, [NO_BUNDLE_APP])
    await executeSQL(
      `INSERT INTO public.app_versions (app_id, name, owner_org, user_id, storage_provider, deleted)
       VALUES ($1, '9.9.9-unfinished', $2::uuid, $3::uuid, 'r2-direct', false)`,
      [NO_BUNDLE_APP, ORG_ID, USER_ID],
    )
    expect(await requestTrial(NO_BUNDLE_APP, 'android')).toMatchObject({ has_bundle: false, id: null })
  })

  it('allows one trial at a time, three attempts, and none after a success', async () => {
    const first = await requestTrial(APP, 'android')
    expect(first.id).toEqual(expect.any(String))
    const stored = await executeSQL('SELECT is_trial, uses_stored_credentials, status FROM public.build_requests WHERE id = $1', [first.id])
    expect(stored).toEqual([{ is_trial: true, uses_stored_credentials: false, status: 'pending' }])

    // Still pending: the unique index refuses another one, though the attempt count would allow it.
    expect(await requestTrial(APP, 'android')).toMatchObject({ attempts: 1, succeeded: false, id: null })

    await finish(first.id, 'failed')
    const second = await requestTrial(APP, 'android')
    await finish(second.id, 'failed')
    const third = await requestTrial(APP, 'android')
    await finish(third.id, 'failed')
    expect([second.id, third.id]).toEqual([expect.any(String), expect.any(String)])
    expect(await requestTrial(APP, 'android')).toMatchObject({ attempts: 3, id: null })

    // The other platform has its own trial; a success ends it.
    const ios = await requestTrial(APP, 'ios')
    expect(ios.id).toEqual(expect.any(String))
    await finish(ios.id, 'succeeded')
    expect(await requestTrial(APP, 'ios')).toMatchObject({ succeeded: true, id: null })
    // The index itself refuses a new trial after a success, whatever the request read before.
    await expect(executeSQL(
      `INSERT INTO public.build_requests (app_id, owner_org, requested_by, platform, upload_session_key, upload_path, upload_url, upload_expires_at, is_trial)
       VALUES ($1, $2, $3, 'ios', 'k', 'p', 'u', now(), true)`,
      [APP, ORG_ID, USER_ID],
    )).rejects.toThrow(/build_requests_one_live_trial/)
    await finish(ios.id, 'released')
    expect(await requestTrial(APP, 'ios')).toMatchObject({ succeeded: true, id: null })
  })

  it('refuses a fourth app of the same org', async () => {
    // APP used its trials in the test above: these two are the second and third apps.
    for (const app of OTHER_APPS.slice(0, 2)) {
      const row = await requestTrial(app, 'android')
      expect(row.id).toEqual(expect.any(String))
      await finish(row.id, 'failed')
    }
    expect(await requestTrial(OTHER_APPS[2], 'android')).toMatchObject({ has_bundle: true, other_trial_apps: 3, id: null })
  })
})
