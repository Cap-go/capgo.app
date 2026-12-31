import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const API_SECRET = 'testsecret'
const HOUR = 60 * 60 * 1000

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  checklist: vi.fn(),
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  emit: vi.fn(),
  recordBuildTime: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/builder_onboarding_checklist.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/builder_onboarding_checklist.ts')>(),
  persistBuilderBuildOutcome: mocks.checklist,
}))
vi.mock('../backend/functions/_backend/utils/build_tracking.ts', () => ({ emitBuildTransitionEvent: mocks.emit }))
vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({ cloudlog: mocks.cloudlog, cloudlogErr: mocks.cloudlogErr }))
vi.mock('../backend/functions/_backend/utils/supabase.ts', () => ({
  recordBuildTime: mocks.recordBuildTime,
}))
vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient: vi.fn(),
  getPgClient: vi.fn(async () => mockPgClient((sql, values) => mocks.query(sql, values ? [...values] : []))),
}))
vi.mock('../backend/functions/_backend/utils/utils.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/utils.ts')>(),
  getEnv: (_c: unknown, key: string) => ({ API_SECRET, BUILDER_URL: 'https://builder.test', BUILDER_API_KEY: 'builder-key' } as Record<string, string>)[key] ?? '',
}))

function uuid(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
}

function parsePgTextArray(value: unknown): string[] {
  if (Array.isArray(value))
    return value.map(String)
  if (typeof value !== 'string' || !value.startsWith('{') || !value.endsWith('}'))
    throw new Error(`Expected Postgres array literal, got: ${String(value)}`)
  const inner = value.slice(1, -1)
  if (!inner)
    return []
  return inner.split(',').map(item => item.replace(/^"|"$/g, ''))
}

function activeBuilderOnboarding(iosStatus = 'pending', androidStatus = 'pending') {
  const step = (status: string) => status === 'pending'
    ? { status }
    : { status, at: '2026-01-01T00:00:00.000Z' }
  return {
    setup: {
      todo_list_version: 4,
      builder_todo_list_version: '1',
      paths: ['builder'],
      outcome: 'in_progress',
      steps: {
        builder: {
          ios: { successful_cloud_build: step(iosStatus) },
          android: { successful_cloud_build: step(androidStatus) },
        },
      },
    },
  }
}

function makeBuild(overrides: Partial<{
  id: string
  builder_job_id: string | null
  app_id: string
  owner_org: string
  requested_by: string
  platform: 'ios' | 'android'
  build_mode: string
  is_trial: boolean
  status: string
  created_at: string
}> = {}) {
  return {
    id: overrides.id ?? uuid(1),
    builder_job_id: overrides.builder_job_id === undefined ? 'job-1' : overrides.builder_job_id,
    app_id: overrides.app_id ?? 'com.test.app',
    owner_org: overrides.owner_org ?? '11111111-1111-4111-8111-111111111111',
    requested_by: overrides.requested_by ?? '22222222-2222-4222-8222-222222222222',
    platform: overrides.platform ?? 'ios',
    build_mode: overrides.build_mode ?? 'release',
    is_trial: overrides.is_trial ?? false,
    status: overrides.status ?? 'running',
    created_at: overrides.created_at ?? new Date(Date.now() - 2 * HOUR).toISOString(),
  }
}

function makeAppRow(appId: string, onboarding: unknown = {}, timeoutSeconds = 900n) {
  return {
    app_id: appId,
    build_timeout_seconds: timeoutSeconds,
    build_timeout_updated_at: '2026-01-01T00:00:00.000Z',
    onboarding,
  }
}

async function runReconcile() {
  const { app } = await import('../backend/functions/_backend/triggers/cron_reconcile_build_status.ts')
  return await app.request('http://local/', { method: 'POST', headers: { apisecret: API_SECRET } })
}

describe('cron_reconcile_build_status batching, onboarding pre-filter, and bounded fetches', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.checklist.mockResolvedValue(true)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('batches 60 orphan build updates into 1 CAS query and skips already-settled rows cleanly', async () => {
    const orphans = Array.from({ length: 60 }, (_, idx) =>
      makeBuild({
        id: uuid(60 - idx), // intentionally unsorted to verify deterministic ID sorting
        builder_job_id: null,
        app_id: idx < 5 ? 'com.test.active-orphan' : idx === 5 ? 'com.test.cas-lost' : `com.test.non-onboarding-${idx}`,
        platform: idx % 2 === 0 ? 'ios' : 'android',
        status: idx % 3 === 0 ? 'pending' : 'uploading',
        created_at: new Date(Date.now() - 3 * HOUR).toISOString(),
      }))

    // Mark 10 specific IDs as CAS-lost (already settled by another writer),
    // including the single build for com.test.cas-lost.
    const casLostBuild = orphans[5]!
    const casLostIds = new Set<string>([
      casLostBuild.id,
      ...orphans.slice(10, 19).map(build => build.id),
    ])

    const batchUpdates: Array<{ sql: string, values: unknown[] }> = []
    let appQueryCount = 0
    let singleUpdateCount = 0

    mocks.query.mockImplementation(async (text: string, values: unknown[] = []) => {
      if (text.includes('UPDATE public.build_requests') && text.includes('unnest')) {
        batchUpdates.push({ sql: text, values })
        const ids = parsePgTextArray(values[0])
        return { rows: ids.filter(id => !casLostIds.has(id)).map(id => ({ id })) }
      }
      if (text.includes('FROM public.build_requests'))
        return { rows: orphans }
      if (text.includes('FROM public.apps')) {
        appQueryCount++
        return {
          rows: [
            makeAppRow('com.test.active-orphan', activeBuilderOnboarding()),
            makeAppRow('com.test.cas-lost', activeBuilderOnboarding()),
            ...Array.from({ length: 54 }, (_, i) => makeAppRow(`com.test.non-onboarding-${i + 6}`, {})),
          ],
        }
      }
      if (text.includes('UPDATE public.build_requests')) {
        singleUpdateCount++
        return { rows: [] }
      }
      throw new Error(`Unexpected query: ${text}`)
    })

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const response = await runReconcile()

    expect(response.status).toBe(200)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(appQueryCount).toBe(1)
    expect(singleUpdateCount).toBe(0)
    expect(batchUpdates).toHaveLength(1)
    expect(batchUpdates[0]!.sql).toContain('ORDER BY id')
    expect(batchUpdates[0]!.sql).toContain('FOR UPDATE')

    const [rawIds, status, lastError, updatedAt, rawPreviousStatuses] = batchUpdates[0]!.values as [unknown, string, string, string, unknown]
    const ids = parsePgTextArray(rawIds)
    const previousStatuses = parsePgTextArray(rawPreviousStatuses)
    expect(status).toBe('failed')
    expect(lastError).toBe('Build request was never submitted to builder')
    expect(Number.isNaN(Date.parse(updatedAt))).toBe(false)
    expect(ids).toHaveLength(60)
    expect(previousStatuses).toHaveLength(60)
    expect(ids).toEqual([...ids].sort((a, b) => a.localeCompare(b)))

    const expectedStatusById = new Map(orphans.map(build => [build.id, build.status]))
    expect(previousStatuses).toEqual(ids.map(id => expectedStatusById.get(id)))

    // Active-onboarding app had 5 orphan builds across both ios and android ->
    // deduplicated to 1 call per platform (2 calls total).
    // cas-lost app lost CAS -> 0 calls.
    // 54 non-onboarding apps -> 0 calls.
    expect(mocks.checklist).toHaveBeenCalledTimes(2)
    expect(mocks.checklist).toHaveBeenCalledWith(expect.anything(), { appId: 'com.test.active-orphan', platform: 'ios', status: 'failed' })
    expect(mocks.checklist).toHaveBeenCalledWith(expect.anything(), { appId: 'com.test.active-orphan', platform: 'android', status: 'failed' })
    expect(mocks.emit).not.toHaveBeenCalled()
    expect(mocks.recordBuildTime).not.toHaveBeenCalled()
    expect(mocks.cloudlog).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Build status reconciliation completed',
      total: 60,
      orphaned: 50,
      reconciled: 0,
      deferred: 0,
      errors: 0,
    }))
  })

  it('skips persistBuilderBuildOutcome for non-onboarding apps and runs it only for active onboarding apps', async () => {
    const startedAt = Date.now() - 10 * 60 * 1000
    const completedAt = Date.now() - 5 * 60 * 1000
    const builds = [
      makeBuild({ id: uuid(1), builder_job_id: 'job-non-onboarding', app_id: 'com.test.plain', platform: 'ios' }),
      makeBuild({ id: uuid(2), builder_job_id: 'job-done-onboarding', app_id: 'com.test.already-done', platform: 'ios' }),
      makeBuild({ id: uuid(3), builder_job_id: 'job-active-fail-1', app_id: 'com.test.active', platform: 'ios' }),
      makeBuild({ id: uuid(4), builder_job_id: 'job-active-succeed', app_id: 'com.test.active', platform: 'android' }),
    ]

    let appsQueried: string[] = []
    mocks.query.mockImplementation(async (text: string, values: unknown[] = []) => {
      if (text.includes('FROM public.build_requests'))
        return { rows: builds }
      if (text.includes('FROM public.apps')) {
        appsQueried = parsePgTextArray(values[0])
        return {
          rows: [
            makeAppRow('com.test.plain', {}),
            makeAppRow('com.test.already-done', activeBuilderOnboarding('done', 'done')),
            makeAppRow('com.test.active', activeBuilderOnboarding('pending', 'pending')),
          ],
        }
      }
      if (text.includes('UPDATE public.build_requests'))
        return { rows: [{ id: values[8] }] }
      throw new Error(`Unexpected query: ${text}`)
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      const status = url.endsWith('job-active-fail-1') ? 'failed' : 'succeeded'
      return new Response(JSON.stringify({
        job: { status, started_at: startedAt, completed_at: completedAt, error: status === 'failed' ? 'boom' : null },
        machine: null,
      }), { status: 200 })
    })

    const response = await runReconcile()

    expect(response.status).toBe(200)
    expect(new Set(appsQueried)).toEqual(new Set(['com.test.plain', 'com.test.already-done', 'com.test.active']))
    expect(mocks.checklist).toHaveBeenCalledTimes(2)
    expect(mocks.checklist).toHaveBeenCalledWith(expect.anything(), { appId: 'com.test.active', platform: 'ios', status: 'failed' })
    expect(mocks.checklist).toHaveBeenCalledWith(expect.anything(), { appId: 'com.test.active', platform: 'android', status: 'succeeded' })
    expect(mocks.emit).toHaveBeenCalledTimes(4)
    expect(mocks.recordBuildTime).toHaveBeenCalledTimes(4)
  })

  it('deduplicates repeated failed onboarding writes while still persisting a later succeeded build in the same run', async () => {
    const startedAt = Date.now() - 10 * 60 * 1000
    const completedAt = Date.now() - 5 * 60 * 1000
    const builds = [
      makeBuild({ id: uuid(1), builder_job_id: null, app_id: 'com.test.active-mixed', platform: 'ios', status: 'pending', created_at: new Date(Date.now() - 2 * HOUR).toISOString() }),
      makeBuild({ id: uuid(2), builder_job_id: 'job-fail-after-orphan', app_id: 'com.test.active-mixed', platform: 'ios', status: 'running' }),
      makeBuild({ id: uuid(3), builder_job_id: 'job-succeed-after-fail', app_id: 'com.test.active-mixed', platform: 'ios', status: 'running' }),
    ]

    let appsQueries = 0
    mocks.query.mockImplementation(async (text: string, values: unknown[] = []) => {
      if (text.includes('UPDATE public.build_requests') && text.includes('unnest')) {
        const ids = parsePgTextArray(values[0])
        return { rows: ids.map(id => ({ id })) }
      }
      if (text.includes('FROM public.build_requests'))
        return { rows: builds }
      if (text.includes('FROM public.apps')) {
        appsQueries++
        return { rows: [makeAppRow('com.test.active-mixed', activeBuilderOnboarding('pending', 'pending'))] }
      }
      if (text.includes('UPDATE public.build_requests'))
        return { rows: [{ id: values[8] }] }
      throw new Error(`Unexpected query: ${text}`)
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      const status = url.endsWith('job-fail-after-orphan') ? 'failed' : 'succeeded'
      return new Response(JSON.stringify({
        job: { status, started_at: startedAt, completed_at: completedAt, error: status === 'failed' ? 'err' : null },
        machine: null,
      }), { status: 200 })
    })

    const response = await runReconcile()

    expect(response.status).toBe(200)
    expect(appsQueries).toBe(1)
    // 1st failed orphan transitions pending -> warning; 2nd failed builder build is skipped as already warning;
    // 3rd succeeded builder build transitions warning -> done.
    expect(mocks.checklist).toHaveBeenCalledTimes(2)
    expect(mocks.checklist).toHaveBeenNthCalledWith(1, expect.anything(), { appId: 'com.test.active-mixed', platform: 'ios', status: 'failed' })
    expect(mocks.checklist).toHaveBeenNthCalledWith(2, expect.anything(), { appId: 'com.test.active-mixed', platform: 'ios', status: 'succeeded' })
  })

  it('bounds builder status fetches to max concurrency 5 and clears every fetch timeout in finally', async () => {
    const builds = Array.from({ length: 18 }, (_, i) =>
      makeBuild({ id: uuid(i + 1), builder_job_id: `job-${i}`, app_id: 'com.test.concurrent' }))

    mocks.query.mockImplementation(async (text: string, values: unknown[] = []) => {
      if (text.includes('FROM public.build_requests'))
        return { rows: builds }
      if (text.includes('FROM public.apps'))
        return { rows: [makeAppRow('com.test.concurrent', {})] }
      if (text.includes('UPDATE public.build_requests'))
        return { rows: [{ id: values[8] }] }
      throw new Error(`Unexpected query: ${text}`)
    })

    const activeTimers = new Set<unknown>()
    const origSetTimeout = globalThis.setTimeout
    const origClearTimeout = globalThis.clearTimeout
    const fetchTimerDelays: number[] = []
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      const id = origSetTimeout(fn, ms, ...args)
      if (ms === 4_000) {
        activeTimers.add(id)
        fetchTimerDelays.push(ms)
      }
      return id
    }) as typeof setTimeout)
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((id?: unknown) => {
      if (id !== undefined)
        activeTimers.delete(id)
      return origClearTimeout(id as ReturnType<typeof setTimeout>)
    }) as typeof clearTimeout)

    let inFlight = 0
    let maxInFlight = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => origSetTimeout(resolve, 10))
      inFlight--
      return new Response(JSON.stringify({
        job: { status: 'running', started_at: Date.now() - 60_000, completed_at: null, error: null },
        machine: null,
      }), { status: 200 })
    })

    const response = await runReconcile()

    expect(response.status).toBe(200)
    expect(maxInFlight).toBe(5)
    expect(fetchTimerDelays).toHaveLength(18)
    expect(activeTimers.size).toBe(0)
    expect(mocks.cloudlog).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Build status reconciliation completed',
      reconciled: 18,
      deferred: 0,
      errors: 0,
    }))
  })

  it('aborts slow builder fetches after 4_000ms and clears the AbortController timer cleanly in finally', async () => {
    vi.useFakeTimers()
    const builds = [
      makeBuild({ id: uuid(1), builder_job_id: 'job-slow', app_id: 'com.test.slow' }),
      makeBuild({ id: uuid(2), builder_job_id: 'job-fast', app_id: 'com.test.slow' }),
    ]

    mocks.query.mockImplementation(async (text: string, values: unknown[] = []) => {
      if (text.includes('FROM public.build_requests'))
        return { rows: builds }
      if (text.includes('FROM public.apps'))
        return { rows: [makeAppRow('com.test.slow', {})] }
      if (text.includes('UPDATE public.build_requests'))
        return { rows: [{ id: values[8] }] }
      throw new Error(`Unexpected query: ${text}`)
    })

    const signals: AbortSignal[] = []
    let markSlowFetchStarted!: () => void
    const slowFetchStarted = new Promise<void>((resolve) => {
      markSlowFetchStarted = resolve
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input)
      const signal = init?.signal as AbortSignal
      signals.push(signal)
      if (url.endsWith('job-slow')) {
        markSlowFetchStarted()
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted', 'AbortError'))
          }, { once: true })
        })
      }
      return Promise.resolve(new Response(JSON.stringify({
        job: { status: 'succeeded', started_at: Date.now() - 60_000, completed_at: Date.now(), error: null },
        machine: null,
      }), { status: 200 }))
    })

    const runPromise = runReconcile()
    await slowFetchStarted
    await vi.advanceTimersByTimeAsync(4_000)
    const response = await runPromise

    expect(response.status).toBe(200)
    expect(signals).toHaveLength(2)
    expect(signals[0]!.aborted).toBe(true)
    expect(signals[1]!.aborted).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(mocks.cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Error reconciling build',
      buildId: uuid(1),
      jobId: 'job-slow',
    }))
    expect(mocks.cloudlog).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Build status reconciliation completed',
      reconciled: 1,
      deferred: 0,
      errors: 1,
    }))
  })

  it('stops launching new builder fetches after the 10_000ms run deadline so remaining builds defer to the next tick', async () => {
    vi.useFakeTimers()
    // Pin to a 15-minute boundary divisible by 12 so rotationOffset is 0 for 12 builds.
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const builds = Array.from({ length: 12 }, (_, i) =>
      makeBuild({ id: uuid(i + 1), builder_job_id: `job-${i}`, app_id: 'com.test.deadline' }))

    mocks.query.mockImplementation(async (text: string, values: unknown[] = []) => {
      if (text.includes('FROM public.build_requests'))
        return { rows: builds }
      if (text.includes('FROM public.apps'))
        return { rows: [makeAppRow('com.test.deadline', {})] }
      if (text.includes('UPDATE public.build_requests'))
        return { rows: [{ id: values[8] }] }
      throw new Error(`Unexpected query: ${text}`)
    })

    const startedJobs: string[] = []
    const resolvers: Array<() => void> = []
    let markWave1Started!: () => void
    const wave1Started = new Promise<void>((resolve) => {
      markWave1Started = resolve
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const jobId = String(input).split('/').pop()!
      startedJobs.push(jobId)
      if (startedJobs.length === 5)
        markWave1Started()
      return new Promise<Response>((resolve) => {
        resolvers.push(() => resolve(new Response(JSON.stringify({
          job: { status: 'running', started_at: Date.now() - 60_000, completed_at: null, error: null },
          machine: null,
        }), { status: 200 })))
      })
    })

    const runPromise = runReconcile()
    // Wait until the first wave of 5 workers has launched its fetches.
    await wave1Started
    expect(startedJobs).toEqual(['job-0', 'job-1', 'job-2', 'job-3', 'job-4'])

    // Advance wall clock past the 10_000ms deadline without triggering the 4_000ms
    // fetch timeouts (setSystemTime moves Date.now() cleanly, then resolve wave 1).
    vi.setSystemTime(Date.now() + 10_000)
    for (const resolve of resolvers)
      resolve()

    const response = await runPromise

    expect(response.status).toBe(200)
    expect(startedJobs).toEqual(['job-0', 'job-1', 'job-2', 'job-3', 'job-4'])
    expect(vi.getTimerCount()).toBe(0)
    expect(mocks.cloudlog).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Build status reconciliation completed',
      total: 12,
      reconciled: 5,
      deferred: 7,
      errors: 0,
    }))
  })

  it('rotates builder build start offset across ticks so hanging builds at the front cannot starve builds behind them', async () => {
    vi.useFakeTimers()
    const FIFTEEN_MIN_MS = 15 * 60_000
    // 1_963_600 is divisible by 25, so tick 0 starts at rotationOffset = 0.
    const tick0Time = 1_963_600 * FIFTEEN_MIN_MS
    vi.setSystemTime(tick0Time)

    // 15 persistently hanging builds at the front + 10 healthy builds behind them (total 25).
    const builds = [
      ...Array.from({ length: 15 }, (_, i) =>
        makeBuild({ id: uuid(i + 1), builder_job_id: `hang-${i}`, app_id: 'com.test.rotate' })),
      ...Array.from({ length: 10 }, (_, i) =>
        makeBuild({ id: uuid(i + 16), builder_job_id: `ok-${i}`, app_id: 'com.test.rotate' })),
    ]

    const updatedBuildIds: string[] = []
    mocks.query.mockImplementation(async (text: string, values: unknown[] = []) => {
      if (text.includes('FROM public.build_requests'))
        return { rows: builds }
      if (text.includes('FROM public.apps'))
        return { rows: [makeAppRow('com.test.rotate', {})] }
      if (text.includes('UPDATE public.build_requests')) {
        const id = values[8] as string
        updatedBuildIds.push(id)
        return { rows: [{ id }] }
      }
      throw new Error(`Unexpected query: ${text}`)
    })

    const fetchedJobsByTick: string[][] = [[], []]
    let currentTick = 0
    let markWave1Started!: () => void
    let wave1Started = new Promise<void>((resolve) => {
      markWave1Started = resolve
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const jobId = String(input).split('/').pop()!
      fetchedJobsByTick[currentTick]!.push(jobId)
      if (fetchedJobsByTick[currentTick]!.length === 5)
        markWave1Started()
      if (jobId.startsWith('hang-')) {
        const signal = init?.signal as AbortSignal
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted', 'AbortError'))
          }, { once: true })
        })
      }
      return Promise.resolve(new Response(JSON.stringify({
        job: { status: 'succeeded', started_at: Date.now() - 60_000, completed_at: Date.now(), error: null },
        machine: null,
      }), { status: 200 }))
    })

    // Tick 0 (offset 0): the 15 leading hanging builds consume 3 x 4s waves and exhaust the 10s deadline.
    const tick0Promise = runReconcile()
    await wave1Started
    await vi.advanceTimersByTimeAsync(4_000)
    await vi.advanceTimersByTimeAsync(4_000)
    await vi.advanceTimersByTimeAsync(4_000)
    const tick0Response = await tick0Promise

    expect(tick0Response.status).toBe(200)
    expect(vi.getTimerCount()).toBe(0)
    expect(fetchedJobsByTick[0]!.filter(job => job.startsWith('ok-'))).toEqual([])
    expect(updatedBuildIds).toEqual([])
    expect(mocks.cloudlog).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Build status reconciliation completed',
      total: 25,
      reconciled: 0,
      deferred: 10,
      errors: 15,
    }))

    // Tick 1 (+15 min, offset 5): starts past the first 5 hanging builds, reaches all 10 healthy builds
    // behind them at t=8s before the 10s deadline, and reconciles every one of them.
    currentTick = 1
    wave1Started = new Promise<void>((resolve) => {
      markWave1Started = resolve
    })
    mocks.cloudlog.mockClear()
    vi.setSystemTime(tick0Time + FIFTEEN_MIN_MS)

    const tick1Promise = runReconcile()
    await wave1Started
    await vi.advanceTimersByTimeAsync(4_000)
    await vi.advanceTimersByTimeAsync(4_000)
    await vi.advanceTimersByTimeAsync(4_000)
    const tick1Response = await tick1Promise

    expect(tick1Response.status).toBe(200)
    expect(vi.getTimerCount()).toBe(0)
    expect(new Set(fetchedJobsByTick[1]!.filter(job => job.startsWith('ok-')))).toEqual(
      new Set(Array.from({ length: 10 }, (_, i) => `ok-${i}`)),
    )
    expect(updatedBuildIds).toHaveLength(10)
    expect(mocks.cloudlog).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Build status reconciliation completed',
      total: 25,
      reconciled: 10,
      deferred: 0,
      errors: 15,
    }))
  })

  it('still completes orphan cleanup and falls back to unconditional onboarding persistence when apps prefetch fails', async () => {
    const builds = [
      makeBuild({
        id: uuid(2),
        builder_job_id: null,
        app_id: 'com.test.orphan-a',
        platform: 'ios',
        status: 'pending',
        created_at: new Date(Date.now() - 2 * HOUR).toISOString(),
      }),
      makeBuild({
        id: uuid(1),
        builder_job_id: null,
        app_id: 'com.test.orphan-a',
        platform: 'ios',
        status: 'uploading',
        created_at: new Date(Date.now() - 3 * HOUR).toISOString(),
      }),
      makeBuild({
        id: uuid(3),
        builder_job_id: null,
        app_id: 'com.test.orphan-b',
        platform: 'android',
        status: 'pending',
        created_at: new Date(Date.now() - 2 * HOUR).toISOString(),
      }),
      makeBuild({
        id: uuid(4),
        builder_job_id: 'job-builder-1',
        app_id: 'com.test.builder-c',
        platform: 'ios',
        status: 'running',
      }),
    ]

    let batchUpdateCount = 0
    mocks.query.mockImplementation(async (text: string, values: unknown[] = []) => {
      if (text.includes('UPDATE public.build_requests') && text.includes('unnest')) {
        batchUpdateCount++
        const ids = parsePgTextArray(values[0])
        return { rows: ids.map(id => ({ id })) }
      }
      if (text.includes('FROM public.build_requests'))
        return { rows: builds }
      if (text.includes('FROM public.apps'))
        throw new Error('transient apps read failure')
      throw new Error(`Unexpected query: ${text}`)
    })

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const response = await runReconcile()

    expect(response.status).toBe(200)
    expect(batchUpdateCount).toBe(1)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(mocks.cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Failed to query app build timeouts',
      error: 'transient apps read failure',
    }))
    // Falls back to calling persistBuilderBuildOutcome unconditionally (deduplicated per app+platform).
    expect(mocks.checklist).toHaveBeenCalledTimes(2)
    expect(mocks.checklist).toHaveBeenCalledWith(expect.anything(), { appId: 'com.test.orphan-a', platform: 'ios', status: 'failed' })
    expect(mocks.checklist).toHaveBeenCalledWith(expect.anything(), { appId: 'com.test.orphan-b', platform: 'android', status: 'failed' })
    expect(mocks.cloudlog).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Build status reconciliation completed',
      total: 4,
      orphaned: 3,
      reconciled: 0,
      deferred: 1,
      errors: 0,
    }))
  })

  it('skips recordBuildTime for terminal trial builds while still reconciling status, onboarding, and events', async () => {
    const startedAt = Date.now() - 10 * 60 * 1000
    const completedAt = Date.now() - 5 * 60 * 1000
    const builds = [
      makeBuild({ id: uuid(1), builder_job_id: 'job-trial', app_id: 'com.test.trial', platform: 'ios', is_trial: true }),
      makeBuild({ id: uuid(2), builder_job_id: 'job-paid', app_id: 'com.test.trial', platform: 'android', is_trial: false }),
    ]

    mocks.query.mockImplementation(async (text: string, values: unknown[] = []) => {
      if (text.includes('FROM public.build_requests'))
        return { rows: builds }
      if (text.includes('FROM public.apps'))
        return { rows: [makeAppRow('com.test.trial', activeBuilderOnboarding('pending', 'pending'))] }
      if (text.includes('UPDATE public.build_requests'))
        return { rows: [{ id: values[8] }] }
      throw new Error(`Unexpected query: ${text}`)
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      job: { status: 'succeeded', started_at: startedAt, completed_at: completedAt, error: null },
      machine: null,
    }), { status: 200 }))

    const response = await runReconcile()

    expect(response.status).toBe(200)
    expect(mocks.checklist).toHaveBeenCalledTimes(2)
    expect(mocks.emit).toHaveBeenCalledTimes(2)
    expect(mocks.recordBuildTime).toHaveBeenCalledTimes(1)
    expect(mocks.recordBuildTime).toHaveBeenCalledWith(
      expect.anything(),
      builds[1]!.owner_org,
      builds[1]!.requested_by,
      'job-paid',
      'android',
      300,
      completedAt,
      'com.test.trial',
    )
  })
})
