import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Pool } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { insertTrialBuildRequest, lockOrgForUpdate } from '../backend/functions/_backend/public/queries.generated.ts'
import { executeSQL, getPostgresClient, ORG_ID, POSTGRES_URL, resetAndSeedAppData, resetAppData, USER_ID } from './test-utils.ts'

const suffix = randomUUID().slice(0, 8)
const APP = `com.test.trial.main.${suffix}`
const OTHER_APPS = [1, 2, 3].map(n => `com.test.trial.other${n}.${suffix}`)
const NO_BUNDLE_APP = `com.test.trial.nobundle.${suffix}`

type TrialClient = Parameters<typeof insertTrialBuildRequest.run>[0]

async function requestTrial(appId: string, platform: 'ios' | 'android', client?: TrialClient) {
  const key = randomUUID()
  return insertTrialBuildRequest.run(client ?? await getPostgresClient(), {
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

/** Resolves once PostgreSQL reports a statement containing `fragment` as waiting for a lock. */
async function waitUntilBlocked(client: { query: (text: string, values: unknown[]) => Promise<{ rows: unknown[] }> }, fragment: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const { rows } = await client.query(
      `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pid <> pg_backend_pid() AND query LIKE $1`,
      [`%${fragment}%`],
    )
    if (rows.length > 0)
      return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`No statement containing "${fragment}" is waiting for a lock`)
}

describe('trial build limits', () => {
  // Two connections of their own, for the cases where two transactions overlap.
  const pool = new Pool({ connectionString: POSTGRES_URL, max: 2 })

  // Trial attempts outlive their app on purpose, so the test removes its own.
  const forgetAttempts = () => executeSQL(`DELETE FROM public.build_trial_attempts WHERE app_id LIKE $1`, [`com.test.trial.%.${suffix}`])

  beforeAll(async () => {
    await Promise.all([APP, NO_BUNDLE_APP, ...OTHER_APPS].map(app => resetAndSeedAppData(app)))
  })

  afterAll(async () => {
    await pool.end()
    await forgetAttempts()
    await Promise.all([APP, NO_BUNDLE_APP, ...OTHER_APPS].map(app => resetAppData(app)))
  })

  it('refuses an app without a finished, live Live Update bundle', async () => {
    expect(await requestTrial(`com.test.trial.missing.${suffix}`, 'android')).toMatchObject({ has_bundle: false, id: null })

    // A deleted bundle and an upload that was prepared but never completed do not count.
    await executeSQL(`UPDATE public.app_versions SET deleted_at = now() WHERE app_id = $1 AND name NOT IN ('builtin', 'unknown')`, [NO_BUNDLE_APP])
    expect(await requestTrial(NO_BUNDLE_APP, 'android')).toMatchObject({ has_bundle: false, id: null })
    await executeSQL(`UPDATE public.app_versions SET deleted_at = NULL, deleted = true WHERE app_id = $1 AND name NOT IN ('builtin', 'unknown')`, [NO_BUNDLE_APP])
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
    // A request that arrives before the success is committed is refused too.
    const completing = await pool.connect()
    try {
      await completing.query('BEGIN')
      await completing.query(`UPDATE public.build_requests SET status = 'succeeded' WHERE id = $1`, [ios.id])
      // Sent before the commit, it waits for it. It read the trial as not succeeded
      // (succeeded: false proves the earlier snapshot), and the index still refuses it.
      const overlapping = requestTrial(APP, 'ios')
      await waitUntilBlocked(completing, 'INSERT INTO public.build_requests')
      await completing.query('COMMIT')
      expect(await overlapping).toMatchObject({ succeeded: false, id: null })
    }
    finally {
      completing.release()
    }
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

  it('admits only one of two apps that race for the last slot of the org', async () => {
    // APP used its trials in the test above: this one is the second app, one slot is left.
    const second = await requestTrial(OTHER_APPS[0], 'android')
    expect(second.id).toEqual(expect.any(String))
    await finish(second.id, 'failed')

    // The admission of request.ts: lock the org row, then check and insert, in one transaction.
    // The first transaction stays open after its insert, so the second one can only be right
    // if it waits for the org lock: reading the count earlier would admit it as well.
    const first = await pool.connect()
    const other = await pool.connect()
    try {
      await first.query('BEGIN')
      await lockOrgForUpdate.run(first, { orgId: ORG_ID })
      const admitted = await requestTrial(OTHER_APPS[1], 'android', first)
      expect(admitted.id).toEqual(expect.any(String))

      await other.query('BEGIN')
      const waiting = lockOrgForUpdate.run(other, { orgId: ORG_ID }).then(() => requestTrial(OTHER_APPS[2], 'android', other))
      await waitUntilBlocked(first, 'FROM public.orgs')
      await first.query('COMMIT')
      expect(await waiting).toMatchObject({ has_bundle: true, other_trial_apps: 3, id: null })
      await other.query('COMMIT')
    }
    finally {
      first.release()
      other.release()
    }

    // Deleting an app deletes its build requests, not the attempts it used: recreated,
    // it has no trial left, and it still counts as one of the org's three apps.
    await resetAppData(APP)
    expect(await executeSQL('SELECT 1 FROM public.build_requests WHERE app_id = $1', [APP])).toEqual([])
    await resetAndSeedAppData(APP)
    expect(await requestTrial(APP, 'android')).toMatchObject({ has_bundle: true, succeeded: false, attempts: 3, id: null })
    expect(await requestTrial(OTHER_APPS[2], 'android')).toMatchObject({ other_trial_apps: 3, id: null })
  })
})
