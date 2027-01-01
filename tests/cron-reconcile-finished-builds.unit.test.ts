import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMigratedPgliteDatabase } from './pglite-migrated-snapshot.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const API_SECRET = 'reconcile-finished-secret'
const APP_ID = 'com.reconcile.finished.test'
const USER_ID = '6aa76066-55ef-4238-ade6-0b32334a4098'
const SECOND = 1000
const MINUTE = 60 * SECOND

const mocks = vi.hoisted(() => ({
  getPgClient: vi.fn(),
  checklist: vi.fn(async () => false),
  track: vi.fn(async (_c: unknown, _event: { event: string }) => {}),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>(),
  getPgClient: mocks.getPgClient,
  closeClient: vi.fn(),
  withPgTransaction: async (pg: unknown, run: (client: unknown) => unknown) => run(pg),
}))
vi.mock('../backend/functions/_backend/utils/builder_onboarding_checklist.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/builder_onboarding_checklist.ts')>(),
  persistBuilderBuildOutcome: mocks.checklist,
}))
vi.mock('../backend/functions/_backend/utils/tracking.ts', () => ({ sendEventToTracking: mocks.track }))

const { app, __reconcileTestUtils__ } = await import('../backend/functions/_backend/triggers/cron_reconcile_build_status.ts')
const { __queueConsumerTestUtils__ } = await import('../backend/functions/_backend/triggers/queue_consumer.ts')

type Database = Awaited<ReturnType<typeof createMigratedPgliteDatabase>>['database']
interface Job { status: string, started_at?: number | null, completed_at?: number | null }
interface Build { status: string, ageMs: number, idleMs: number, job?: Job | 'missing' | 'down' | 'hangs' }

// Real handler, SQL and cron messages on the real schema. Only the builder and event providers are fake.
describe('finished_only build reconciliation', () => {
  let database: Database
  let orgId: string
  let jobs: Record<string, Build['job']>
  let asked: string[]
  let cancelled: string[]
  let holdBuilderUntilAsked: number
  const bodies: Record<'reconcile_build_status' | 'reconcile_build_status_full', string> = { reconcile_build_status: '', reconcile_build_status_full: '' }

  beforeAll(async () => {
    vi.stubEnv('API_SECRET', API_SECRET)
    vi.stubEnv('BUILDER_URL', 'https://builder.test')
    vi.stubEnv('BUILDER_API_KEY', 'builder-key')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    ;({ database } = await createMigratedPgliteDatabase())
    mocks.getPgClient.mockImplementation(async () => mockPgClient(async (sql, params) => {
      const { rows, affectedRows } = await database.query<Record<string, unknown>>(sql, params ? [...params] : [])
      return { rows, rowCount: affectedRows || rows.length }
    }))
    await database.exec(`SET session_replication_role = replica`)
    await database.query(`INSERT INTO public.users (id, email) VALUES ($1, 'reconcile@example.com')`, [USER_ID])
    const { rows: [org] } = await database.query<{ id: string }>(
      `INSERT INTO public.orgs (created_by, name, management_email) VALUES ($1, 'Reconcile test', 'reconcile@example.com') RETURNING id`,
      [USER_ID],
    )
    orgId = org.id
    await database.query(`INSERT INTO public.apps (app_id, icon_url, owner_org, user_id, build_timeout_updated_at) VALUES ($1, '', $2, $3, '2026-01-01')`, [APP_ID, orgId, USER_ID])
    await database.exec(`SET request.jwt.claims = '{"role":"service_role"}'`)

    // The body each schedule really sends, as the queue consumer hands it to the trigger.
    const { rows } = await database.query<{ name: keyof typeof bodies, message: any }>(
      `SELECT name, COALESCE(payload, jsonb_build_object('function_name', target)) AS message
       FROM public.cron_tasks WHERE target = 'cron_reconcile_build_status'`,
    )
    expect(rows.map(row => row.name).sort()).toEqual(Object.keys(bodies))
    for (const { name, message } of rows)
      bodies[name] = JSON.stringify(__queueConsumerTestUtils__.extractMessageBody({ msg_id: 1, read_ct: 1, message }))
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await database?.close()
  })

  beforeEach(async () => {
    mocks.track.mockClear()
    mocks.checklist.mockClear()
    asked = []
    cancelled = []
    holdBuilderUntilAsked = 0
    await database.exec(`DELETE FROM public.build_requests; DELETE FROM public.build_logs;`)
    vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
      const [, jobId, cancel] = /\/jobs\/([^/]+)(\/cancel)?$/.exec(input)!
      if (cancel) {
        cancelled.push(jobId)
        return Response.json({})
      }
      asked.push(jobId)
      await vi.waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(holdBuilderUntilAsked))
      const job = jobs[jobId]
      if (job === 'missing')
        return Response.json({ error: 'job not found' }, { status: 500 })
      if (job === 'down')
        return new Response('bad gateway', { status: 502 })
      if (job === 'hangs')
        return await new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))))
      return Response.json({ job: { started_at: null, completed_at: null, error: null, ...job as Job }, machine: null })
    })
  })

  async function seed(builds: Record<string, Build>) {
    jobs = Object.fromEntries(Object.entries(builds).map(([name, build]) => [name, build.job]))
    for (const [name, build] of Object.entries(builds)) {
      await database.query(
        `INSERT INTO public.build_requests (app_id, owner_org, requested_by, platform, status, builder_job_id,
           upload_session_key, upload_path, upload_url, upload_expires_at, created_at, updated_at)
         VALUES ($1, $2, $3, 'ios', $4, $5, $6, '', '', now(), $7, $8)`,
        [APP_ID, orgId, USER_ID, build.status, build.job ? name : null, name, new Date(Date.now() - build.ageMs).toISOString(), new Date(Date.now() - build.idleMs).toISOString()],
      )
    }
  }

  async function rows() {
    const { rows } = await database.query<{ name: string, status: string, updated_at: Date }>(
      `SELECT upload_session_key AS name, status, updated_at FROM public.build_requests ORDER BY 1`,
    )
    return Object.fromEntries(rows.map(row => [row.name, { status: row.status, updatedAt: new Date(row.updated_at).getTime() }]))
  }

  async function tick(name: keyof typeof bodies) {
    const response = await app.request('http://local/', {
      method: 'POST',
      headers: { 'apisecret': API_SECRET, 'Content-Type': 'application/json' },
      body: bodies[name],
    })
    expect(response.status).toBe(200)
  }
  const finishedTick = () => tick('reconcile_build_status')
  const fullTick = () => tick('reconcile_build_status_full')
  const events = () => mocks.track.mock.calls.map(([, event]) => event.event)

  const running = (ms: number): Job => ({ status: 'running', started_at: Date.now() - ms })
  const succeeded = (ms: number): Job => ({ status: 'succeeded', started_at: Date.now() - ms, completed_at: Date.now() - MINUTE })

  it('records a finished build the full tick would not look at yet', async () => {
    await seed({ done: { status: 'running', ageMs: 4 * MINUTE, idleMs: 2 * MINUTE, job: succeeded(3 * MINUTE) } })

    await fullTick()
    expect(asked).toEqual([])

    await finishedTick()
    expect((await rows()).done.status).toBe('succeeded')
    expect(events()).toEqual(['Build Succeeded'])
    const { rows: logs } = await database.query(`SELECT build_id, build_time_unit::int AS seconds FROM public.build_logs`)
    expect(logs).toEqual([{ build_id: 'done', seconds: 120 }])
  })

  it('runs the full tick when the body is missing, malformed or not exactly finished_only: true', async () => {
    await seed({ done: { status: 'running', ageMs: 4 * MINUTE, idleMs: 2 * MINUTE, job: succeeded(3 * MINUTE) } })
    for (const body of [undefined, 'not json', 'null', '{"finished_only":"true"}', '{"finished_only":1}']) {
      const response = await app.request('http://local/', {
        method: 'POST',
        headers: { 'apisecret': API_SECRET, 'Content-Type': 'application/json' },
        body,
      })
      expect(response.status).toBe(200)
    }
    // The full tick waits 5 minutes of inactivity, so it does not ask about this build yet.
    expect(asked).toEqual([])
    expect((await rows()).done.status).toBe('running')
  })

  it('leaves every unfinished build untouched and only asks about recently started ones', async () => {
    const builds: Record<string, Build> = {
      // Being created or uploaded: writing the builder's `queued` here would take a concurrency slot.
      uploading: { status: 'pending', ageMs: 10 * MINUTE, idleMs: 10 * MINUTE, job: { status: 'queued' } },
      neverSubmitted: { status: 'pending', ageMs: 180 * MINUTE, idleMs: 180 * MINUTE },
      // Being started, or polled by the CLI, right now.
      justStarted: { status: 'starting', ageMs: 2 * MINUTE, idleMs: 20 * SECOND, job: { status: 'ready' } },
      starting: { status: 'starting', ageMs: 2 * MINUTE, idleMs: MINUTE, job: { status: 'ready' } },
      running: { status: 'running', ageMs: 5 * MINUTE, idleMs: 3 * MINUTE, job: running(3 * MINUTE) },
      overLimit: { status: 'running', ageMs: 50 * MINUTE, idleMs: 14 * MINUTE, job: running(40 * MINUTE) },
      recentMissing: { status: 'running', ageMs: 30 * MINUTE, idleMs: 14 * MINUTE, job: 'missing' },
      oldMissing: { status: 'running', ageMs: 90 * MINUTE, idleMs: 90 * MINUTE, job: 'missing' },
      oldRunning: { status: 'running', ageMs: 90 * MINUTE, idleMs: 90 * MINUTE, job: running(80 * MINUTE) },
    }
    await seed(builds)
    const before = await rows()

    await finishedTick()

    expect(asked.sort()).toEqual(['overLimit', 'recentMissing', 'running', 'starting'])
    expect(cancelled).toEqual([])
    expect(await rows()).toEqual(before)
    expect(events()).toEqual([])
  })

  it('does not change what the full tick cancels, times out or orphans', async () => {
    const builds: Record<string, Build> = {
      neverSubmitted: { status: 'pending', ageMs: 61 * MINUTE, idleMs: 61 * MINUTE },
      submittingLate: { status: 'pending', ageMs: 59 * MINUTE, idleMs: 59 * MINUTE },
      overLimit: { status: 'running', ageMs: 20 * MINUTE, idleMs: 6 * MINUTE, job: running(15 * MINUTE + SECOND) },
      underLimit: { status: 'running', ageMs: 20 * MINUTE, idleMs: 6 * MINUTE, job: running(14 * MINUTE) },
      overLimitButPolled: { status: 'running', ageMs: 20 * MINUTE, idleMs: 4 * MINUTE, job: running(16 * MINUTE) },
      missing: { status: 'running', ageMs: 61 * MINUTE, idleMs: 61 * MINUTE, job: 'missing' },
      recentMissing: { status: 'running', ageMs: 59 * MINUTE, idleMs: 59 * MINUTE, job: 'missing' },
    }
    await seed(builds)
    await finishedTick()
    await finishedTick()
    expect(cancelled).toEqual([])

    await fullTick()

    expect(cancelled).toEqual(['overLimit'])
    const after = await rows()
    expect(Object.fromEntries(Object.entries(after).map(([name, row]) => [name, row.status]))).toEqual({
      missing: 'failed',
      neverSubmitted: 'failed',
      overLimit: 'failed',
      overLimitButPolled: 'running',
      recentMissing: 'running',
      submittingLate: 'pending',
      underLimit: 'running',
    })
  })

  it('records a build that finished over its limit as timed out, like the full tick', async () => {
    const late: Build = { status: 'running', ageMs: 30 * MINUTE, idleMs: 6 * MINUTE, job: succeeded(20 * MINUTE) }
    const results = []
    for (const run of [finishedTick, fullTick]) {
      await database.exec(`DELETE FROM public.build_requests; DELETE FROM public.build_logs;`)
      await seed({ late })
      await run()
      const { rows: result } = await database.query(
        `SELECT status, last_error, completed_at - started_at AS runtime, (SELECT build_time_unit::int FROM public.build_logs) AS seconds FROM public.build_requests`,
      )
      results.push(result[0])
    }
    expect(results[0]).toMatchObject({ status: 'failed', last_error: 'Build exceeded configured timeout of 15 minutes', seconds: 900 })
    expect(results[1]).toEqual(results[0])
    expect(cancelled).toEqual([])
  })

  it('sends one event and stores one build time when runs overlap', async () => {
    await seed({ done: { status: 'running', ageMs: 12 * MINUTE, idleMs: 6 * MINUTE, job: succeeded(3 * MINUTE) } })

    // Every run reads the row and asks the builder before any of them writes.
    holdBuilderUntilAsked = 3
    await Promise.all([finishedTick(), finishedTick(), fullTick()])

    expect(asked).toEqual(['done', 'done', 'done'])
    expect(events()).toEqual(['Build Succeeded'])
    // The onboarding checklist is only written for apps in builder onboarding; never twice.
    expect(mocks.checklist.mock.calls.length).toBeLessThanOrEqual(1)
    const { rows: logs } = await database.query(`SELECT build_time_unit::int AS seconds FROM public.build_logs`)
    expect(logs).toEqual([{ seconds: 120 }])
  })

  it('gives up on a builder that hangs or is down, and records the build on the next tick', async () => {
    await seed({
      hangs: { status: 'running', ageMs: 4 * MINUTE, idleMs: 2 * MINUTE, job: 'hangs' },
      down: { status: 'running', ageMs: 4 * MINUTE, idleMs: 2 * MINUTE, job: 'down' },
      done: { status: 'running', ageMs: 4 * MINUTE, idleMs: 2 * MINUTE, job: succeeded(3 * MINUTE) },
    })
    const before = await rows()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const run = finishedTick()
      await vi.waitFor(() => expect(asked).toHaveLength(3))
      // Well under the queue's own limit for this trigger, so the message is not retried on top of new ticks.
      await vi.advanceTimersByTimeAsync(10_000)
      await run
      expect(vi.getTimerCount()).toBe(0)
    }
    finally {
      vi.useRealTimers()
    }
    expect(__queueConsumerTestUtils__.getQueueHttpTimeoutMs('cron_reconcile_build_status')).toBeGreaterThan(10_000)
    const after = await rows()
    expect(after.done.status).toBe('succeeded')
    expect(after.hangs).toEqual(before.hangs)
    expect(after.down).toEqual(before.down)

    jobs = { hangs: succeeded(3 * MINUTE), down: succeeded(3 * MINUTE) }
    await finishedTick()
    expect(Object.values(await rows()).map(row => row.status)).toEqual(['succeeded', 'succeeded', 'succeeded'])
    expect(events()).toHaveLength(3)
  })
})

describe('builder request rotation', () => {
  const { rotateBuilderBuilds, FINISHED_ONLY_ROTATION_INTERVAL_MS, RECONCILE_ROTATION_INTERVAL_MS } = __reconcileTestUtils__
  // 40 builds, more than the 15 that hanging builder requests can burn in one 10s deadline.
  const builds = Array.from({ length: 40 }, (_, i) => i)
  const base = 1_000 * RECONCILE_ROTATION_INTERVAL_MS

  it('starts consecutive finished_only ticks at different offsets', () => {
    const starts = Array.from({ length: 7 }, (_, tick) =>
      rotateBuilderBuilds(builds, base + tick * FINISHED_ONLY_ROTATION_INTERVAL_MS, FINISHED_ONLY_ROTATION_INTERVAL_MS)[0])
    expect(new Set(starts).size).toBe(7)
    // After enough ticks every build has been at the front of a worker wave once.
    const fronts = new Set<number>()
    for (let tick = 0; tick < 8; tick++) {
      const ordered = rotateBuilderBuilds(builds, base + tick * FINISHED_ONLY_ROTATION_INTERVAL_MS, FINISHED_ONLY_ROTATION_INTERVAL_MS)
      ordered.slice(0, 5).forEach(b => fronts.add(b))
    }
    expect(fronts.size).toBe(40)
  })

  it('keeps the full tick on its 15-minute rotation and never drops or repeats a build', () => {
    const a = rotateBuilderBuilds(builds, base, RECONCILE_ROTATION_INTERVAL_MS)
    const b = rotateBuilderBuilds(builds, base + 2 * 60_000, RECONCILE_ROTATION_INTERVAL_MS)
    expect(b).toEqual(a)
    expect([...a].sort((x, y) => x - y)).toEqual(builds)
    expect(rotateBuilderBuilds([1, 2, 3], base, FINISHED_ONLY_ROTATION_INTERVAL_MS)).toEqual([1, 2, 3])
  })
})
