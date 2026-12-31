import type { CompatibilityEventRow } from '../src/services/compatibilityEvents'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearOrgProblemOccurrencesCache, compatibilityVersionLookup, dependencyDiffPath, expectedEventIds, groupCompatibilityEvents, isEventGatedByChannelStrategy, isResolved, isSameOccurrence, loadOrgProblemOccurrences, loadProblemOccurrences, occurrenceId, platformLabel, reasonLabel } from '../src/services/compatibilityEvents'
import { SESSION_STORAGE_KEY } from '../src/services/consoleAuth'
import { createConsoleClient } from '../src/services/consoleClient'
import { fakeJwt, memoryStorage } from './console-auth-fixtures'

function makeRow(overrides: Partial<CompatibilityEventRow> = {}): CompatibilityEventRow {
  return {
    id: 1,
    org_id: '00000000-0000-0000-0000-000000000000',
    app_id: 'com.demo.app',
    source: 'default_channel_version_changed',
    platform: 'ios',
    channel_id: 10,
    channel_name: 'production',
    current_version_id: 200,
    current_version_name: '2.0.0',
    previous_version_id: 100,
    previous_version_name: '1.2.2',
    offenders: ['@capacitor/camera'],
    change_occurred_at: '2026-06-03T00:00:00.000Z',
    created_at: '2026-06-03T00:00:00.000Z',
    resolved_at: null,
    resolved_by: null,
    resolution_kind: null,
    resolution_note: null,
    ...overrides,
  }
}

describe('compatibilityVersionLookup', () => {
  const resolved = makeRow({ platform: 'android', resolved_at: '2026-06-04T00:00:00.000Z' })

  it('keeps history and one-sided links without comparing IDs across events', () => {
    expect(compatibilityVersionLookup([
      resolved,
      makeRow({ current_version_id: 300, previous_version_id: null }),
      makeRow({ current_version_id: null, previous_version_id: 400 }),
    ])).toEqual({ versionIds: [200, 100, 300, 400], includePackages: false })
  })

  it('needs packages when any platform in a group is open, including after a refresh', () => {
    const open = makeRow({ id: 2, platform: 'ios' })
    const events = [resolved, open]
    expect(compatibilityVersionLookup(events)).toEqual({ versionIds: [200, 100], includePackages: true })
    expect(compatibilityVersionLookup([resolved, { ...open, resolved_at: resolved.resolved_at }]).includePackages).toBe(false)
    expect(compatibilityVersionLookup(events).includePackages).toBe(true)
  })

  it('skips the lookup when neither version survives', () => {
    expect(compatibilityVersionLookup([makeRow({ current_version_id: null, previous_version_id: null })]))
      .toEqual({ versionIds: [], includePackages: false })
  })
})

describe('platformLabel', () => {
  it.concurrent('maps known platforms to friendly names', () => {
    expect(platformLabel('ios')).toBe('iOS')
    expect(platformLabel('android')).toBe('Android')
    expect(platformLabel('electron')).toBe('Electron')
  })

  it.concurrent('falls back to the raw value for an unknown platform', () => {
    expect(platformLabel('harmony')).toBe('harmony')
  })
})

describe('isResolved', () => {
  it.concurrent('is false when resolved_at is null', () => {
    expect(isResolved(makeRow({ resolved_at: null }))).toBe(false)
  })

  it.concurrent('is true once resolved_at is set', () => {
    expect(isResolved(makeRow({ resolved_at: '2026-06-04T00:00:00.000Z' }))).toBe(true)
  })
})

describe('reasonLabel', () => {
  it.concurrent('returns null for an unresolved event', () => {
    expect(reasonLabel(makeRow())).toBeNull()
  })

  it.concurrent('surfaces the generated note verbatim for an auto-compatible resolution', () => {
    const row = makeRow({
      resolved_at: '2026-06-04T00:00:00.000Z',
      resolution_kind: 'auto_compatible',
      resolution_note: 'Default channel returned to 1.3.0, which is compatible with 1.2.2.',
    })
    expect(reasonLabel(row)).toBe('Default channel returned to 1.3.0, which is compatible with 1.2.2.')
  })

  it.concurrent('falls back to a generic sentence when an auto resolution has no note', () => {
    const row = makeRow({
      resolved_at: '2026-06-04T00:00:00.000Z',
      resolution_kind: 'auto_compatible',
      resolution_note: '   ',
    })
    expect(reasonLabel(row)).toBe('Resolved automatically — the default became compatible again.')
  })

  it.concurrent('formats a manual accept with the accepting user and the note', () => {
    const row = makeRow({
      resolved_at: '2026-06-04T00:00:00.000Z',
      resolved_by: 'user-123',
      resolution_kind: 'accepted',
      resolution_note: 'Released native 2.0.0.',
    })
    expect(reasonLabel(row, 'jane@capgo.app')).toBe('Accepted by jane@capgo.app — Released native 2.0.0.')
  })

  it.concurrent('uses a generic actor when no accepting-user label is provided', () => {
    const row = makeRow({
      resolved_at: '2026-06-04T00:00:00.000Z',
      resolved_by: 'user-123',
      resolution_kind: 'accepted',
      resolution_note: 'Released native 2.0.0.',
    })
    expect(reasonLabel(row)).toBe('Accepted by a team member — Released native 2.0.0.')
  })

  it.concurrent('drops the em-dash and note when a manual accept somehow has no note', () => {
    const row = makeRow({
      resolved_at: '2026-06-04T00:00:00.000Z',
      resolved_by: 'user-123',
      resolution_kind: 'accepted',
      resolution_note: null,
    })
    expect(reasonLabel(row, 'jane@capgo.app')).toBe('Accepted by jane@capgo.app')
  })
})

describe('dependencyDiffPath', () => {
  it.concurrent('builds the diff link comparing current against previous', () => {
    const row = makeRow({ current_version_id: 200, previous_version_id: 100 })
    expect(dependencyDiffPath('com.demo.app', row)).toBe(
      '/app/com.demo.app/bundle/200/dependencies?compare=100',
    )
  })

  it.concurrent('returns null when the current bundle id was purged', () => {
    const row = makeRow({ current_version_id: null, previous_version_id: 100 })
    expect(dependencyDiffPath('com.demo.app', row)).toBeNull()
  })

  it.concurrent('returns null when the previous bundle id was purged', () => {
    const row = makeRow({ current_version_id: 200, previous_version_id: null })
    expect(dependencyDiffPath('com.demo.app', row)).toBeNull()
  })
})

describe('isEventGatedByChannelStrategy', () => {
  const event = (current: string, previous: string) => makeRow({ current_version_name: current, previous_version_name: previous })

  it.concurrent('treats a change the current strategy holds back as expected', () => {
    expect(isEventGatedByChannelStrategy(event('9.0.0', '8.0.54'), 'major', null)).toBe(true)
    expect(isEventGatedByChannelStrategy(event('8.1.0', '8.0.54'), 'minor', null)).toBe(true)
    expect(isEventGatedByChannelStrategy(event('8.0.55', '8.0.54'), 'version_number', '8.0.55')).toBe(true)
  })

  it.concurrent('keeps a change the current strategy lets through a problem', () => {
    expect(isEventGatedByChannelStrategy(event('8.0.55', '8.0.54'), 'major', null)).toBe(false)
    expect(isEventGatedByChannelStrategy(event('9.0.0', '8.0.54'), 'none', null)).toBe(false)
    expect(isEventGatedByChannelStrategy(event('8.0.55', '8.0.54'), 'version_number', '8.0.0')).toBe(false)
    // Fails closed without a strategy or a usable minimum.
    expect(isEventGatedByChannelStrategy(event('9.0.0', '8.0.54'), undefined, null)).toBe(false)
    expect(isEventGatedByChannelStrategy(event('8.0.55', '8.0.54'), 'version_number', null)).toBe(false)
  })
})

describe('expectedEventIds', () => {
  it.concurrent('follows each channel\'s current strategy and bundle minimum, open events only', () => {
    const events = [
      makeRow({ id: 1, channel_id: 10, current_version_id: 200, current_version_name: '9.0.0', previous_version_name: '8.0.54' }),
      makeRow({ id: 2, channel_id: 11, current_version_id: 201, current_version_name: '9.0.0', previous_version_name: '8.0.54' }),
      makeRow({ id: 3, channel_id: 12, current_version_id: 202, current_version_name: '8.0.55', previous_version_name: '8.0.54' }),
      makeRow({ id: 4, channel_id: 10, current_version_id: 200, current_version_name: '9.0.0', previous_version_name: '8.0.54', resolved_at: '2026-06-04T00:00:00.000Z' }),
      makeRow({ id: 5, channel_id: null, current_version_id: 200, current_version_name: '9.0.0', previous_version_name: '8.0.54' }),
    ]
    const ids = expectedEventIds(events, {
      strategyByChannel: new Map([[10, 'major'], [11, 'none'], [12, 'version_number']]),
      minUpdateVersionByBundle: new Map([[202, '8.0.55']]),
    })
    expect([...ids].sort()).toEqual([1, 3])
  })
})

describe('loadProblemOccurrences', () => {
  // Minimal PostgREST-like client: each table answers from the given result.
  function fakeClient(results: Record<string, { data: unknown, error: unknown }>) {
    return {
      from(table: string) {
        const result = results[table]
        const query: any = {
          select: () => query,
          eq: () => query,
          in: () => query,
          is: () => query,
          then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(result).then(resolve, reject),
        }
        return query
      },
    } as any
  }
  const majorBump = makeRow({ id: 1, channel_id: 10, current_version_id: 200, current_version_name: '9.0.0', previous_version_name: '8.0.54' })

  it.concurrent('shares only pending lookups for the same client, app and session', async () => {
    const client = fakeClient({
      compatibility_events: { data: [majorBump], error: null },
      channels: { data: [{ id: 10, disable_auto_update: 'major' }], error: null },
      app_versions: { data: [{ id: 200, min_update_version: null }], error: null },
    })
    const reads = vi.spyOn(client, 'from')
    await Promise.all([loadProblemOccurrences(client, 'first', 1), loadProblemOccurrences(client, 'first', 1)])
    expect(reads).toHaveBeenCalledTimes(3)
    reads.mockClear()
    await Promise.all([loadProblemOccurrences(client, 'first', 1), loadProblemOccurrences(client, 'second', 1), loadProblemOccurrences(client, 'first', 2)])
    expect(reads).toHaveBeenCalledTimes(9)
  })

  it.concurrent('retries failed reads and isolates independent clients', async () => {
    const results = { compatibility_events: { data: [], error: new Error('offline') as Error | null } }
    const client = fakeClient(results)
    const other = fakeClient({ compatibility_events: { data: [], error: null } })
    await Promise.all([
      expect(loadProblemOccurrences(client, 'first', 1)).rejects.toThrow('offline'),
      expect(loadProblemOccurrences(other, 'first', 1)).resolves.toEqual([]),
    ])
    results.compatibility_events.error = null
    expect(await loadProblemOccurrences(client, 'first', 1)).toEqual([])
  })

  it.concurrent('leaves out an event the current strategy holds back', async () => {
    const client = fakeClient({
      compatibility_events: { data: [majorBump], error: null },
      channels: { data: [{ id: 10, disable_auto_update: 'major' }], error: null },
      app_versions: { data: [{ id: 200, min_update_version: null }], error: null },
    })
    expect(await loadProblemOccurrences(client, 'com.demo.app', 1)).toHaveLength(0)
  })

  it.concurrent('keeps every open event a problem when the channel lookup fails', async () => {
    const client = fakeClient({
      compatibility_events: { data: [majorBump], error: null },
      channels: { data: null, error: new Error('replica timeout') },
      app_versions: { data: [], error: null },
    })
    expect(await loadProblemOccurrences(client, 'com.demo.app', 1)).toHaveLength(1)
  })
})

describe('occurrenceId', () => {
  it('does not change when platform rows join or resolve', () => {
    const ios = makeRow({ id: 40, platform: 'ios', change_occurred_at: '2026-06-09T12:00:00.000Z' })
    const android = makeRow({ id: 41, platform: 'android', change_occurred_at: '2026-06-09T12:00:00.000Z' })
    const [before] = groupCompatibilityEvents([ios])
    const [joined] = groupCompatibilityEvents([ios, android])
    const [afterResolve] = groupCompatibilityEvents([android])
    expect(occurrenceId(joined)).toBe(occurrenceId(before))
    expect(occurrenceId(afterResolve)).toBe(occurrenceId(before))
  })

  it('matches backfilled rows a few seconds apart, not a later re-occurrence', () => {
    const [cleared] = groupCompatibilityEvents([makeRow({ id: 40, change_occurred_at: '2026-06-09T12:00:00.000Z' })])
    const [shifted] = groupCompatibilityEvents([makeRow({ id: 41, platform: 'android', change_occurred_at: '2026-06-09T12:00:02.000Z' })])
    const [later] = groupCompatibilityEvents([makeRow({ id: 90, change_occurred_at: '2026-06-10T12:00:00.000Z' })])
    const [otherChannel] = groupCompatibilityEvents([makeRow({ id: 91, channel_id: 11, change_occurred_at: '2026-06-09T12:00:00.000Z' })])
    expect(isSameOccurrence(occurrenceId(cleared), occurrenceId(shifted))).toBe(true)
    expect(isSameOccurrence(occurrenceId(cleared), occurrenceId(later))).toBe(false)
    expect(isSameOccurrence(occurrenceId(cleared), occurrenceId(otherChannel))).toBe(false)
  })
})

describe('loadOrgProblemOccurrences', () => {
  it.concurrent('paginates past expected strategy-gated events to surface older genuine problems', async () => {
    // 200 recent unresolved events that are expected under channel 10 (`major` strategy)
    const expectedRows = Array.from({ length: 200 }, (_, index) => makeRow({
      id: 1000 - index,
      app_id: 'com.demo.expected',
      channel_id: 10,
      current_version_id: 200,
      current_version_name: '9.0.0',
      previous_version_name: '8.0.54',
      created_at: `2026-06-10T00:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}.000Z`,
    }))
    // Older unresolved genuine problem on channel 11 (`none` strategy)
    const genuineProblem = makeRow({
      id: 500,
      app_id: 'com.demo.problem',
      channel_id: 11,
      current_version_id: 201,
      current_version_name: '9.0.0',
      previous_version_name: '8.0.54',
      created_at: '2026-06-09T12:00:00.000Z',
    })
    const allRows = [...expectedRows, genuineProblem]

    const client = {
      from(table: string) {
        let ltId: number | null = null
        let limitCount = Number.POSITIVE_INFINITY
        let inIds: number[] | null = null
        const query: any = {
          select: () => query,
          in: (col: string, vals: any[]) => {
            if (col === 'id')
              inIds = vals
            return query
          },
          is: () => query,
          order: () => query,
          lt: (_col: string, val: number) => {
            ltId = val
            return query
          },
          limit: (n: number) => {
            limitCount = n
            return query
          },
          then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
            if (table === 'compatibility_events') {
              const filtered = allRows
                .filter(row => ltId === null || row.id < ltId)
                .slice(0, limitCount)
              return Promise.resolve({ data: filtered, error: null }).then(resolve, reject)
            }
            if (table === 'channels') {
              const rows = [
                { id: 10, disable_auto_update: 'major' },
                { id: 11, disable_auto_update: 'none' },
              ].filter(row => !inIds || inIds.includes(row.id))
              return Promise.resolve({ data: rows, error: null }).then(resolve, reject)
            }
            if (table === 'app_versions') {
              const rows = [
                { id: 200, min_update_version: null },
                { id: 201, min_update_version: null },
              ].filter(row => !inIds || inIds.includes(row.id))
              return Promise.resolve({ data: rows, error: null }).then(resolve, reject)
            }
            return Promise.resolve({ data: [], error: null }).then(resolve, reject)
          },
        }
        return query
      },
    } as any

    const alerts = await loadOrgProblemOccurrences(client, ['com.demo.expected', 'com.demo.problem'])
    expect(alerts).toEqual([
      { appId: 'com.demo.problem', count: 1, latestAt: '2026-06-09T12:00:00.000Z', occurrenceIds: [occurrenceId({ events: [genuineProblem] })] },
    ])
  })

  function makeOrgClient(
    getRows: (call: number) => CompatibilityEventRow[],
    options: { error?: () => Error | null, gate?: (call: number) => Promise<void> } = {},
  ) {
    let eventQueries = 0
    const client = {
      from(table: string) {
        const query: any = {
          select: () => query,
          in: () => query,
          is: () => query,
          order: () => query,
          lt: () => query,
          limit: () => query,
          then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
            const run = async () => {
              if (table === 'compatibility_events') {
                const call = ++eventQueries
                if (options.gate)
                  await options.gate(call)
                const err = options.error?.() ?? null
                return { data: err ? null : getRows(call), error: err }
              }
              if (table === 'channels')
                return { data: [{ id: 10, disable_auto_update: 'none' }], error: null }
              if (table === 'app_versions')
                return { data: [{ id: 200, min_update_version: null }], error: null }
              return { data: [], error: null }
            }
            return run().then(resolve, reject)
          },
        }
        return query
      },
    } as any
    return { client, getEventQueries: () => eventQueries }
  }

  describe('in-flight deduplication and cache clearing', () => {
    afterEach(() => {
      clearOrgProblemOccurrencesCache()
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    })

    it('deduplicates concurrent in-flight calls regardless of appIds order or duplicates', async () => {
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const rowA = makeRow({ id: 10, app_id: 'com.demo.a', created_at: '2026-06-10T10:00:00.000Z' })
      const rowB = makeRow({ id: 11, app_id: 'com.demo.b', created_at: '2026-06-10T12:00:00.000Z' })
      const { client, getEventQueries } = makeOrgClient(() => [rowA, rowB], { gate: () => gate })

      const first = loadOrgProblemOccurrences(client, ['com.demo.b', 'com.demo.a'])
      const second = loadOrgProblemOccurrences(client, ['com.demo.a', 'com.demo.b', 'com.demo.a'])
      expect(first).toBe(second)

      release()
      const [resA, resB] = await Promise.all([first, second])
      expect(getEventQueries()).toBe(1)
      expect(resA).toEqual(resB)
      // Pre-parsed created_at descending order: rowB (12:00) before rowA (10:00).
      expect(resA.map(alert => alert.appId)).toEqual(['com.demo.b', 'com.demo.a'])
    })

    it('fetches fresh data on subsequent calls after a lookup completes (no post-completion TTL)', async () => {
      let currentRows = [makeRow({ id: 1, app_id: 'com.demo.a', created_at: '2026-06-10T10:00:00.000Z' })]
      const { client, getEventQueries } = makeOrgClient(() => currentRows)

      const first = await loadOrgProblemOccurrences(client, ['com.demo.a'])
      expect(first).toHaveLength(1)
      expect(getEventQueries()).toBe(1)

      // Immediate follow-up after completion must observe newly resolved events.
      currentRows = []
      const second = await loadOrgProblemOccurrences(client, ['com.demo.a'])
      expect(second).toEqual([])
      expect(getEventQueries()).toBe(2)
    })

    it('does not retain rejected org lookups and isolates independent clients', async () => {
      let err: Error | null = new Error('transient outage')
      const { client, getEventQueries } = makeOrgClient(() => [], { error: () => err })
      const { client: otherClient } = makeOrgClient(() => [makeRow({ id: 9, app_id: 'com.demo.a' })])

      await expect(loadOrgProblemOccurrences(client, ['com.demo.a'])).rejects.toThrow('transient outage')
      expect(await loadOrgProblemOccurrences(otherClient, ['com.demo.a'])).toHaveLength(1)

      err = null
      expect(await loadOrgProblemOccurrences(client, ['com.demo.a'])).toEqual([])
      expect(getEventQueries()).toBe(2)
    })

    it('clearOrgProblemOccurrencesCache drops in-flight lookups across clients (logout / account switch)', async () => {
      let releaseStale1!: () => void
      const staleGate1 = new Promise<void>((resolve) => {
        releaseStale1 = resolve
      })
      let releaseFresh1!: () => void
      const freshGate1 = new Promise<void>((resolve) => {
        releaseFresh1 = resolve
      })
      let releaseStale2!: () => void
      const staleGate2 = new Promise<void>((resolve) => {
        releaseStale2 = resolve
      })
      const { client: client1, getEventQueries: getQueries1 } = makeOrgClient(
        call => (call === 1 ? [makeRow({ id: 1, app_id: 'com.demo.a' })] : []),
        { gate: call => (call === 1 ? staleGate1 : freshGate1) },
      )
      const { client: client2, getEventQueries: getQueries2 } = makeOrgClient(
        call => (call === 1 ? [makeRow({ id: 2, app_id: 'com.demo.b' })] : []),
        { gate: call => (call === 1 ? staleGate2 : Promise.resolve()) },
      )

      const stale1 = loadOrgProblemOccurrences(client1, ['com.demo.a'])
      const stale2 = loadOrgProblemOccurrences(client2, ['com.demo.b'])
      await Promise.resolve()
      expect(getQueries1()).toBe(1)
      expect(getQueries2()).toBe(1)

      // Logout / account switch clears all in-flight entries immediately.
      clearOrgProblemOccurrencesCache()

      const fresh1 = loadOrgProblemOccurrences(client1, ['com.demo.a'])
      expect(fresh1).not.toBe(stale1)
      await Promise.resolve()
      expect(getQueries1()).toBe(2)

      // Completing the pre-clear request discards its superseded result and must not evict the new in-flight entry.
      releaseStale1()
      expect(await stale1).toEqual([])
      const fresh1Dup = loadOrgProblemOccurrences(client1, ['com.demo.a'])
      expect(fresh1Dup).toBe(fresh1)
      expect(getQueries1()).toBe(2)

      releaseFresh1()
      expect(await fresh1).toEqual([])

      const fresh2 = await loadOrgProblemOccurrences(client2, ['com.demo.b'])
      expect(fresh2).toEqual([])
      expect(getQueries2()).toBe(2)

      releaseStale2()
      expect(await stale2).toEqual([])
    })

    it('clears pending org alerts and discards superseded results on cross-tab account switch with the real console client', async () => {
      const storage = memoryStorage()
      const fakeWindow = Object.assign(new EventTarget(), {
        location: { hostname: 'web.capgo.app', origin: 'https://web.capgo.app' },
      })
      const makeSession = (userId: string, tokenSuffix = '') => ({
        access_token: fakeJwt({ sub: userId, email: `${userId}@example.com`, suffix: tokenSuffix }),
        refresh_token: `refresh-${userId}`,
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        token_type: 'bearer',
        user: { id: userId, email: `${userId}@example.com`, factors: [] },
      })
      const user1Session = makeSession('user-1')
      const user2Session = makeSession('user-2')
      storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user1Session))

      vi.stubEnv('VITE_API_HOST', 'https://api.example.com')
      vi.stubGlobal('localStorage', storage)
      vi.stubGlobal('window', fakeWindow)

      let releaseUser1Events!: (value: Response) => void
      const user1EventsResponse = new Promise<Response>((resolve) => {
        releaseUser1Events = resolve
      })
      const eventAuthHeaders: Array<string | null> = []
      const queriedTables: string[] = []
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { name?: string }
        const authHeader = new Headers(init?.headers).get('Authorization')
        queriedTables.push(body.name ?? '')
        if (body.name === 'compatibility_events') {
          eventAuthHeaders.push(authHeader)
          if (authHeader === `Bearer ${user1Session.access_token}`)
            return user1EventsResponse
          return new Response(JSON.stringify({ data: [], error: null, count: null, status: 200 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ data: [], error: null, count: null, status: 200 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      })
      vi.stubGlobal('fetch', fetchMock)

      const client = createConsoleClient()
      try {
        // User 1 starts a pending org alerts lookup.
        const first = loadOrgProblemOccurrences(client, ['com.demo.a'])
        await vi.waitFor(() => expect(eventAuthHeaders).toEqual([`Bearer ${user1Session.access_token}`]))

        // Another tab switches accounts via storage event (emits SIGNED_IN without calling clearOrgProblemOccurrencesCache).
        storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user2Session))
        fakeWindow.dispatchEvent(Object.assign(new Event('storage'), { key: SESSION_STORAGE_KEY }))

        // Loading the same apps on the same client starts a fresh request for user 2 instead of joining user 1's promise.
        const second = loadOrgProblemOccurrences(client, ['com.demo.a'])
        expect(second).not.toBe(first)
        expect(await second).toEqual([])
        expect(eventAuthHeaders).toEqual([
          `Bearer ${user1Session.access_token}`,
          `Bearer ${user2Session.access_token}`,
        ])

        // Releasing user 1's late response discards the superseded alert and does not query channels/app_versions for it.
        releaseUser1Events(new Response(JSON.stringify({
          data: [makeRow({ id: 77, app_id: 'com.demo.a' })],
          error: null,
          count: null,
          status: 200,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        expect(await first).toEqual([])
        expect(queriedTables).toEqual(['compatibility_events', 'compatibility_events'])
      }
      finally {
        client.auth.dispose()
      }
    })

    it('discards superseded results on cross-tab sign-out while keeping deduplication across INITIAL_SESSION and TOKEN_REFRESHED', async () => {
      const storage = memoryStorage()
      const fakeWindow = Object.assign(new EventTarget(), {
        location: { hostname: 'web.capgo.app', origin: 'https://web.capgo.app' },
      })
      const makeSession = (userId: string, tokenSuffix = '') => ({
        access_token: fakeJwt({ sub: userId, email: `${userId}@example.com`, suffix: tokenSuffix }),
        refresh_token: `refresh-${userId}`,
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        token_type: 'bearer',
        user: { id: userId, email: `${userId}@example.com`, factors: [] },
      })
      const user1Session = makeSession('user-1', 'v1')
      const user1Refreshed = makeSession('user-1', 'v2')
      storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user1Session))

      vi.stubEnv('VITE_API_HOST', 'https://api.example.com')
      vi.stubGlobal('localStorage', storage)
      vi.stubGlobal('window', fakeWindow)

      let releaseEvents!: (value: Response) => void
      let callCount = 0
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        if (String(_url).includes('grant_type=password'))
          return Response.json(user1Refreshed)
        const body = JSON.parse(String(init?.body ?? '{}')) as { name?: string }
        if (body.name === 'compatibility_events') {
          callCount += 1
          return new Promise<Response>((resolve) => {
            releaseEvents = resolve
          })
        }
        if (body.name === 'channels')
          return new Response(JSON.stringify({ data: [{ id: 10, disable_auto_update: 'none' }], error: null, count: null, status: 200 }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        return new Response(JSON.stringify({ data: [{ id: 200, min_update_version: null }], error: null, count: null, status: 200 }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      })
      vi.stubGlobal('fetch', fetchMock)

      const client = createConsoleClient()
      try {
        const first = loadOrgProblemOccurrences(client, ['com.demo.a'])
        // Allow INITIAL_SESSION microtask to fire and emit TOKEN_REFRESHED for the same user.
        await Promise.resolve()
        await Promise.resolve()
        storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user1Refreshed))
        fakeWindow.dispatchEvent(Object.assign(new Event('storage'), { key: SESSION_STORAGE_KEY }))

        // Password changes reauthenticate with SIGNED_IN for the same user.
        const { error } = await client.auth.signInWithPassword({ email: user1Session.user.email, password: 'example' })
        expect(error).toBeNull()
        const second = loadOrgProblemOccurrences(client, ['com.demo.a'])
        expect(second).toBe(first)
        await vi.waitFor(() => expect(callCount).toBe(1))

        releaseEvents(new Response(JSON.stringify({
          data: [makeRow({ id: 88, app_id: 'com.demo.a' })],
          error: null,
          count: null,
          status: 200,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        expect(await first).toHaveLength(1)

        // Now verify cross-tab sign-out (SIGNED_OUT) supersedes an in-flight lookup and discards its alerts.
        const third = loadOrgProblemOccurrences(client, ['com.demo.a'])
        await vi.waitFor(() => expect(callCount).toBe(2))
        storage.removeItem(SESSION_STORAGE_KEY)
        fakeWindow.dispatchEvent(Object.assign(new Event('storage'), { key: SESSION_STORAGE_KEY }))

        releaseEvents(new Response(JSON.stringify({
          data: [makeRow({ id: 89, app_id: 'com.demo.a' })],
          error: null,
          count: null,
          status: 200,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        expect(await third).toEqual([])
      }
      finally {
        client.auth.dispose()
      }
    })
  })
})

describe('groupCompatibilityEvents ordering and clustering', () => {
  it.concurrent('clusters rows within 5s, splits later occurrences, and sorts newest first', () => {
    const oldIos = makeRow({
      id: 1,
      platform: 'ios',
      change_occurred_at: '2026-06-01T10:00:00.000Z',
      created_at: '2026-06-01T10:00:01.000Z',
    })
    const oldAndroid = makeRow({
      id: 2,
      platform: 'android',
      change_occurred_at: '2026-06-01T10:00:04.000Z',
      created_at: '2026-06-01T10:00:04.000Z',
    })
    const repeatIos = makeRow({
      id: 3,
      platform: 'ios',
      change_occurred_at: '2026-06-01T10:00:10.000Z',
      created_at: '2026-06-01T10:00:10.000Z',
    })
    const newestOtherChannel = makeRow({
      id: 4,
      channel_id: 11,
      platform: 'ios',
      change_occurred_at: '2026-06-02T08:00:00.000Z',
      created_at: '2026-06-02T08:00:00.000Z',
    })

    // Pass events in scrambled order to verify both intra-cluster and group sorting.
    const groups = groupCompatibilityEvents([repeatIos, oldAndroid, newestOtherChannel, oldIos])
    expect(groups).toHaveLength(3)
    expect(groups[0].representative.id).toBe(4)
    expect(groups[1].representative.id).toBe(3)
    expect(groups[2].platforms).toEqual(['android', 'ios'])
    expect(groups[2].events.map(event => event.id)).toEqual([2, 1])
  })
})
