import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executeSQL, ORG_ID, resetAndSeedAppData, resetAppData, USER_ID } from './test-utils.ts'

const APP = `com.test.trialsim.${randomUUID().slice(0, 8)}`

async function openSession(trialBuildRequestId: string | null, status = 'in-progress') {
  const [row] = await executeSQL(
    `INSERT INTO public.simulator_sessions (owner_org, app_id, platform, status, requested_by, started_at, trial_build_request_id)
     VALUES ($1, $2, 'ios', $3, $4, now() - interval '5 minutes', $5) RETURNING id`,
    [ORG_ID, APP, status, USER_ID, trialBuildRequestId],
  )
  return row.id as string
}

const logged = (sessionId: string) => executeSQL('SELECT billable_seconds FROM public.build_logs WHERE build_id = $1', [sessionId])

describe('free simulator session of a trial build', () => {
  beforeAll(() => resetAndSeedAppData(APP))
  afterAll(async () => {
    await executeSQL('DELETE FROM public.build_logs WHERE app_id = $1', [APP])
    await executeSQL('DELETE FROM public.simulator_sessions WHERE app_id = $1', [APP])
    await resetAppData(APP)
  })

  it('is one per trial build, unless it failed to start', async () => {
    const trial = randomUUID()
    await openSession(trial, 'errored')
    await openSession(trial)
    await expect(openSession(trial)).rejects.toThrow(/simulator_sessions_one_per_trial_build/)
  })

  it('is never billed, whichever path writes the build log', async () => {
    const free = await openSession(randomUUID())
    const paid = await openSession(null)
    // The explicit stop writes the log itself; the expiry sweep writes it for a stopped device.
    const log = `INSERT INTO public.build_logs (org_id, user_id, build_id, platform, build_time_unit, billable_seconds, app_id)
                 VALUES ($1, $2, $3, 'ios', 60, 120, $4)`
    await executeSQL(log, [ORG_ID, USER_ID, free, APP])
    await executeSQL('UPDATE public.simulator_sessions SET device_stopped_at = now() WHERE id = ANY($1::uuid[])', [[free, paid]])
    await executeSQL('SELECT public.expire_simulator_sessions($1)', [ORG_ID])

    expect(await logged(free)).toEqual([])
    expect(await logged(paid)).toHaveLength(1)
    expect(await executeSQL('SELECT status FROM public.simulator_sessions WHERE id = $1', [free])).toEqual([{ status: 'stopped' }])
  })
})
