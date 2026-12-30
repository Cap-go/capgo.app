import type { MiddlewareKeyVariables } from '../backend/functions/_backend/utils/hono.ts'
import { Hono } from 'hono/tiny'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginStateAppKey, pluginStateDeviceKey, pluginStateVersionKey } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { drainPluginStateSync } from '../backend/functions/_backend/triggers/plugin_state_sync.ts'
import { publicationProviders } from './plugin-state-publication-fixture.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

interface Connection { route: 'primary' | 'eu' }
interface Statement { sql: string, params: unknown[] }

function parsePgTextArray(value: unknown): string[] {
  if (Array.isArray(value))
    return value as string[]
  if (typeof value === 'string' && value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1)
    if (!inner)
      return []
    return inner.split(',').map(part => part.replace(/^"|"$/g, ''))
  }
  return []
}

const provider = vi.hoisted(() => ({
  connect: vi.fn(),
  execute: vi.fn(),
  marker: vi.fn(),
  inventory: vi.fn(),
  owner: vi.fn(),
  channels: vi.fn(),
  channelListIds: vi.fn(),
  log: vi.fn(),
}))

const barrier = '2026-12-30 00:00:00.123456+00'
const fixtureOrg = '00000000-0000-4000-8000-000000000001'

function wrapClient(client: Connection) {
  return Object.assign(client, mockPgClient(async (sql: string, values?: readonly unknown[]) => {
    const statement: Statement = { sql, params: values ? [...values] : [] }
    if (statement.sql.includes('FROM public.read_replica_commit_marker'))
      return provider.marker(client, statement)
    if (statement.sql.includes('prepare_plugin_state_inventory'))
      return provider.inventory(client, statement)
    const result = await provider.execute(client, statement)
    if (
      (!result?.rows || result.rows.length === 0)
      && (statement.sql.includes('ack_plugin_state_sync_progress')
        || statement.sql.includes('ack_serving_policy_sync')
        || statement.sql.includes('defer_serving_policy_sync')
        || statement.sql.includes('ack_plugin_state_gc')
        || statement.sql.includes('enqueue_plugin_state_full_sync')
        || statement.sql.includes('commit_plugin_state_inventory'))
    )
      return { rows: [{ ok: null }] }
    return result
  }))
}

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: async (...args: unknown[]) => wrapClient(await provider.connect(...args)),
  getPgExecutor: (client: Connection) => wrapClient(client),
  withPgTransaction: async <T>(client: Connection, run: (client: Connection) => Promise<T>) => run(client),
  closeClient: vi.fn(),
}))
vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: provider.log,
  cloudlogErr: provider.log,
  serializeError: (error: unknown) => error,
}))
vi.mock('../backend/functions/_backend/plugin_runtime/utils/pluginStateSelects.ts', () => ({
  selectPluginStateOwner: provider.owner,
  selectPluginStateChannels: provider.channels,
  selectPluginStateChannelListIds: provider.channelListIds,
}))

beforeEach(() => {
  vi.resetAllMocks()
  provider.connect.mockImplementation(async (_context: unknown, route?: boolean | 'eu-replica') => ({ route: route === 'eu-replica' ? 'eu' : 'primary' }))
  provider.marker.mockResolvedValue({ rows: [{ ready: true }] })
  provider.inventory.mockResolvedValue({ rows: [{ page: null }] })
  provider.owner.mockResolvedValue(null)
  provider.channels.mockResolvedValue([])
  provider.channelListIds.mockResolvedValue([])
})

afterEach(() => {
  vi.restoreAllMocks()
})

function argument(statement: Statement, name: string) {
  const match = new RegExp(`${name}\\s*=>\\s*\\$(\\d+)(::text\\[\\])?`).exec(statement.sql)
  if (!match)
    throw new Error(`Missing SQL argument ${name}`)
  const raw = statement.params[Number(match[1]) - 1]
  return match[2] ? parsePgTextArray(raw) : raw
}

function seedPointer(
  storage: ReturnType<typeof publicationProviders>,
  key: string,
  options: { generation?: string, withMetadata?: boolean, kvKey?: string | null } = {},
) {
  const generation = options.generation ?? '1'
  const kvKey = options.kvKey === undefined ? `kv:${key}` : options.kvKey
  storage.objects.set(key, {
    body: JSON.stringify({ f: 1, generation, kvKey }),
    etag: `seed-etag-${storage.objects.size + 1}`,
    customMetadata: options.withMetadata === false ? undefined : { generation, digest: 'a'.repeat(64) },
  })
}

function totalProviderOps(storage: ReturnType<typeof publicationProviders>) {
  return storage.namespace.get.mock.calls.length
    + storage.namespace.put.mock.calls.length
    + storage.namespace.delete.mock.calls.length
    + storage.namespace.list.mock.calls.length
    + storage.pointers.get.mock.calls.length
    + storage.pointers.put.mock.calls.length
    + storage.pointers.list.mock.calls.length
}

async function runDrain(storage: ReturnType<typeof publicationProviders>) {
  const app = new Hono<MiddlewareKeyVariables>()
  app.post('/', async c => c.json(await drainPluginStateSync(c)))
  const response = await app.request('/', { method: 'POST' }, {
    PLUGIN_STATE: storage.namespace,
    PLUGIN_STATE_POINTERS: storage.pointers,
  })
  expect(response.status).toBe(200)
  return response.json<{ claims: number, apps: number, failed: number }>()
}

describe('plugin_state_sync fullSync cleanup paging', () => {
  it('pages clean_versions and clean_devices at 1,000 keys per page and tombstones only orphans', async () => {
    const appId = 'com.example.large-cleanup'
    const storage = publicationProviders()
    const knownVersions = new Set<string>()
    const knownDevices = new Set<string>()

    for (let i = 0; i < 1250; i++) {
      const name = `v-${String(i).padStart(4, '0')}`
      if (i < 1225)
        knownVersions.add(name)
      seedPointer(storage, await pluginStateVersionKey(appId, name))
    }
    for (let i = 0; i < 1100; i++) {
      const id = `dev-${String(i).padStart(4, '0')}`
      if (i < 1085)
        knownDevices.add(id)
      seedPointer(storage, await pluginStateDeviceKey(appId, id))
    }

    provider.owner.mockResolvedValue({ owner_org: fixtureOrg })
    const acks: Statement[] = []
    const queriedVersionBatchSizes: number[] = []
    const queriedDeviceBatchSizes: number[] = []
    let claims = 0

    provider.execute.mockImplementation(async (_client: Connection, statement: Statement) => {
      if (statement.sql.includes('claim_serving_policy_sync_source'))
        return { rows: [] }
      if (statement.sql.includes('plugin_state_sync_enabled'))
        return { rows: [{ enabled: true }] }
      if (statement.sql.includes('claim_plugin_state_sync(')) {
        if (++claims === 1) {
          return { rows: [{ result: {
            status: 'ok',
            lease_token: 'lease-1',
            generation: '2',
            has_more: false,
            apps: [{ app_id: appId, jobs: [{ kind: 'full', ref: JSON.stringify({ p: 'clean_versions', cursor: null }) }], attempts: 1, required_commit_at: barrier }],
          } }] }
        }
        return { rows: [{ result: { status: 'empty' } }] }
      }
      if (statement.sql.includes('claim_plugin_state_gc'))
        return { rows: [{ result: null }] }
      if (statement.sql.includes('SELECT 1 AS found'))
        return { rows: [{ found: 1 }] }
      if (statement.sql.includes('av.name = ANY')) {
        const names = parsePgTextArray(statement.params[1])
        queriedVersionBatchSizes.push(names.length)
        return { rows: names.filter(name => knownVersions.has(name)).map(name => ({ name })) }
      }
      if (statement.sql.includes('cd.device_id = ANY')) {
        const ids = parsePgTextArray(statement.params[1])
        queriedDeviceBatchSizes.push(ids.length)
        return { rows: ids.filter(id => knownDevices.has(id)).map(device_id => ({ device_id })) }
      }
      if (statement.sql.includes('FROM public.orgs'))
        return { rows: [{ customer_id: null, has_credits: true }] }
      if (statement.sql.includes('FROM public.channel_devices'))
        return { rows: [] }
      if (statement.sql.includes('ack_plugin_state_sync_progress')) {
        acks.push(statement)
        return { rows: [] }
      }
      throw new Error(`Unexpected SQL: ${statement.sql}`)
    })

    expect(await runDrain(storage)).toEqual({ claims: 1, apps: 1, failed: 0 })
    expect(storage.pointers.list).toHaveBeenCalledTimes(4)
    expect(storage.pointers.list.mock.calls.every(([opts]) => opts.limit === 1000)).toBe(true)
    expect(queriedVersionBatchSizes).toEqual([1000, 250])
    expect(queriedDeviceBatchSizes).toEqual([1000, 100])
    // 25 stale versions + 15 stale devices + 1 final app snapshot = 41 pointer writes
    expect(storage.pointers.put).toHaveBeenCalledTimes(41)
    expect(argument(acks[0], 'p_full_done')).toEqual([appId])
    expect(JSON.parse(storage.objects.get(await pluginStateVersionKey(appId, 'v-0000'))!.body)).toMatchObject({ generation: '1' })
    expect(JSON.parse(storage.objects.get(await pluginStateVersionKey(appId, 'v-1249'))!.body)).toMatchObject({ generation: '2', kvKey: null })
    expect(JSON.parse(storage.objects.get(await pluginStateDeviceKey(appId, 'dev-0000'))!.body)).toMatchObject({ generation: '1' })
    expect(JSON.parse(storage.objects.get(await pluginStateDeviceKey(appId, 'dev-1099'))!.body)).toMatchObject({ generation: '2', kvKey: null })
  })

  it('skips Postgres known-key lookups when cleanup pages are empty', async () => {
    const appId = 'com.example.empty-cleanup'
    const storage = publicationProviders()
    provider.owner.mockResolvedValue({ owner_org: fixtureOrg })
    const acks: Statement[] = []
    let knownQueries = 0
    let claims = 0

    provider.execute.mockImplementation(async (_client: Connection, statement: Statement) => {
      if (statement.sql.includes('claim_serving_policy_sync_source'))
        return { rows: [] }
      if (statement.sql.includes('plugin_state_sync_enabled'))
        return { rows: [{ enabled: true }] }
      if (statement.sql.includes('claim_plugin_state_sync(')) {
        if (++claims === 1) {
          return { rows: [{ result: {
            status: 'ok',
            lease_token: 'lease-empty',
            generation: '2',
            has_more: false,
            apps: [{ app_id: appId, jobs: [{ kind: 'full', ref: JSON.stringify({ p: 'clean_versions', cursor: null }) }], attempts: 1, required_commit_at: barrier }],
          } }] }
        }
        return { rows: [{ result: { status: 'empty' } }] }
      }
      if (statement.sql.includes('claim_plugin_state_gc'))
        return { rows: [{ result: null }] }
      if (statement.sql.includes('SELECT 1 AS found'))
        return { rows: [{ found: 1 }] }
      if (statement.sql.includes('= ANY')) {
        knownQueries++
        return { rows: [] }
      }
      if (statement.sql.includes('FROM public.orgs'))
        return { rows: [{ customer_id: null, has_credits: true }] }
      if (statement.sql.includes('FROM public.channel_devices'))
        return { rows: [] }
      if (statement.sql.includes('ack_plugin_state_sync_progress')) {
        acks.push(statement)
        return { rows: [] }
      }
      throw new Error(`Unexpected SQL: ${statement.sql}`)
    })

    expect(await runDrain(storage)).toEqual({ claims: 1, apps: 1, failed: 0 })
    expect(storage.pointers.list).toHaveBeenCalledTimes(2)
    expect(knownQueries).toBe(0)
    expect(argument(acks[0], 'p_full_done')).toEqual([appId])
  })

  it.each([
    { label: 'metadata pointers (1 op/key)', count: 2000, withMetadata: true },
    { label: 'legacy pointers without metadata (2 ops/key)', count: 900, withMetadata: false },
  ])('bounds deleted-app cleanup strictly within PROVIDER_OPERATION_BUDGET and resumes cursors cleanly ($label)', async ({ count, withMetadata }) => {
    const appId = `com.example.deleted-${count}`
    const storage = publicationProviders()
    for (let i = 0; i < count; i++)
      seedPointer(storage, await pluginStateVersionKey(appId, `v-${String(i).padStart(4, '0')}`), { withMetadata })

    let cursor: string | undefined = ''
    let invocations = 0
    const opsPerInvocation: number[] = []

    while (cursor !== undefined && invocations < 10) {
      invocations++
      const opsBefore = totalProviderOps(storage)
      let currentAck: Statement | null = null
      let claimedOnce = false
      const claimCursor = cursor

      provider.execute.mockImplementation(async (_client: Connection, statement: Statement) => {
        if (statement.sql.includes('claim_serving_policy_sync_source'))
          return { rows: [] }
        if (statement.sql.includes('plugin_state_sync_enabled'))
          return { rows: [{ enabled: true }] }
        if (statement.sql.includes('claim_plugin_state_sync(')) {
          if (!claimedOnce) {
            claimedOnce = true
            return { rows: [{ result: {
              status: 'ok',
              lease_token: `del-lease-${invocations}`,
              generation: String(invocations + 1),
              has_more: false,
              apps: [{ app_id: appId, jobs: [{ kind: 'full', ref: claimCursor }], attempts: 1, required_commit_at: barrier }],
            } }] }
          }
          return { rows: [{ result: { status: 'empty' } }] }
        }
        if (statement.sql.includes('claim_plugin_state_gc'))
          return { rows: [{ result: null }] }
        if (statement.sql.includes('SELECT 1 AS found'))
          return { rows: [] }
        if (statement.sql.includes('ack_plugin_state_sync_progress')) {
          currentAck = statement
          return { rows: [] }
        }
        throw new Error(`Unexpected SQL: ${statement.sql}`)
      })

      expect(await runDrain(storage)).toEqual({ claims: 1, apps: 1, failed: 0 })
      const invOps = totalProviderOps(storage) - opsBefore
      opsPerInvocation.push(invOps)
      expect(invOps).toBeLessThanOrEqual(800)

      const removed = argument(currentAck!, 'p_removed') as string[]
      if (removed.includes(appId)) {
        cursor = undefined
        break
      }
      const continuations = JSON.parse(String(argument(currentAck!, 'p_continuations')))
      cursor = continuations[appId]
      expect(typeof cursor).toBe('string')
    }

    expect(cursor).toBeUndefined()
    // Zero wasted pointer writes: exact count of version tombstones + 1 final app tombstone.
    expect(storage.pointers.put).toHaveBeenCalledTimes(count + 1)
    for (let i = 0; i < count; i++) {
      const pointer = JSON.parse(storage.objects.get(await pluginStateVersionKey(appId, `v-${String(i).padStart(4, '0')}`))!.body)
      expect(pointer.kvKey).toBeNull()
    }
    expect(storage.publishedValue(await pluginStateAppKey(appId))).toMatchObject({ exists: false })
  })

  it('sub-pages an existing app when a 1,000-key page holds more orphans than PROVIDER_OPERATION_BUDGET', async () => {
    const appId = 'com.example.dense-orphans'
    const storage = publicationProviders()
    const knownVersions = new Set<string>()
    for (let i = 0; i < 1000; i++) {
      const name = `v-${String(i).padStart(4, '0')}`
      if (i < 100)
        knownVersions.add(name)
      seedPointer(storage, await pluginStateVersionKey(appId, name))
    }
    provider.owner.mockResolvedValue({ owner_org: fixtureOrg })

    let cursor: string | undefined = JSON.stringify({ p: 'clean_versions', cursor: null })
    let invocations = 0

    while (cursor !== undefined && invocations < 10) {
      invocations++
      const opsBefore = totalProviderOps(storage)
      let currentAck: Statement | null = null
      let claimedOnce = false
      const claimCursor = cursor

      provider.execute.mockImplementation(async (_client: Connection, statement: Statement) => {
        if (statement.sql.includes('claim_serving_policy_sync_source'))
          return { rows: [] }
        if (statement.sql.includes('plugin_state_sync_enabled'))
          return { rows: [{ enabled: true }] }
        if (statement.sql.includes('claim_plugin_state_sync(')) {
          if (!claimedOnce) {
            claimedOnce = true
            return { rows: [{ result: {
              status: 'ok',
              lease_token: `orphan-lease-${invocations}`,
              generation: String(invocations + 1),
              has_more: false,
              apps: [{ app_id: appId, jobs: [{ kind: 'full', ref: claimCursor }], attempts: 1, required_commit_at: barrier }],
            } }] }
          }
          return { rows: [{ result: { status: 'empty' } }] }
        }
        if (statement.sql.includes('claim_plugin_state_gc'))
          return { rows: [{ result: null }] }
        if (statement.sql.includes('SELECT 1 AS found'))
          return { rows: [{ found: 1 }] }
        if (statement.sql.includes('av.name = ANY')) {
          const names = parsePgTextArray(statement.params[1])
          return { rows: names.filter(name => knownVersions.has(name)).map(name => ({ name })) }
        }
        if (statement.sql.includes('FROM public.orgs'))
          return { rows: [{ customer_id: null, has_credits: true }] }
        if (statement.sql.includes('FROM public.channel_devices'))
          return { rows: [] }
        if (statement.sql.includes('ack_plugin_state_sync_progress')) {
          currentAck = statement
          return { rows: [] }
        }
        throw new Error(`Unexpected SQL: ${statement.sql}`)
      })

      expect(await runDrain(storage)).toEqual({ claims: 1, apps: 1, failed: 0 })
      expect(totalProviderOps(storage) - opsBefore).toBeLessThanOrEqual(800)

      const fullDone = argument(currentAck!, 'p_full_done') as string[]
      if (fullDone.includes(appId)) {
        cursor = undefined
        break
      }
      cursor = JSON.parse(String(argument(currentAck!, 'p_continuations')))[appId]
    }

    expect(cursor).toBeUndefined()
    expect(invocations).toBeLessThanOrEqual(3)
    for (let i = 0; i < 100; i++)
      expect(JSON.parse(storage.objects.get(await pluginStateVersionKey(appId, `v-${String(i).padStart(4, '0')}`))!.body).kvKey).not.toBeNull()
    for (let i = 100; i < 1000; i++)
      expect(JSON.parse(storage.objects.get(await pluginStateVersionKey(appId, `v-${String(i).padStart(4, '0')}`))!.body).kvKey).toBeNull()
  })

  it('preserves cursor and fails cleanly on transient R2 list errors, then recovers on retry', async () => {
    const appId = 'com.example.list-error'
    const storage = publicationProviders()
    seedPointer(storage, await pluginStateVersionKey(appId, 'v-stale'))
    provider.owner.mockResolvedValue({ owner_org: fixtureOrg })

    storage.pointers.list.mockRejectedValueOnce(new Error('transient R2 list outage'))
    const startCursor = JSON.stringify({ p: 'clean_versions', cursor: null })
    const acks: Statement[] = []
    let claimCount = 0

    const mockDb = async (_client: Connection, statement: Statement) => {
      if (statement.sql.includes('claim_serving_policy_sync_source'))
        return { rows: [] }
      if (statement.sql.includes('plugin_state_sync_enabled'))
        return { rows: [{ enabled: true }] }
      if (statement.sql.includes('claim_plugin_state_sync(')) {
        if (claimCount++ === 0) {
          return { rows: [{ result: {
            status: 'ok',
            lease_token: `err-lease-${claimCount}`,
            generation: String(claimCount + 1),
            has_more: false,
            apps: [{ app_id: appId, jobs: [{ kind: 'full', ref: startCursor }], attempts: 1, required_commit_at: barrier }],
          } }] }
        }
        return { rows: [{ result: { status: 'empty' } }] }
      }
      if (statement.sql.includes('claim_plugin_state_gc'))
        return { rows: [{ result: null }] }
      if (statement.sql.includes('SELECT 1 AS found'))
        return { rows: [{ found: 1 }] }
      if (statement.sql.includes('av.name = ANY'))
        return { rows: [] }
      if (statement.sql.includes('FROM public.orgs'))
        return { rows: [{ customer_id: null, has_credits: true }] }
      if (statement.sql.includes('FROM public.channel_devices'))
        return { rows: [] }
      if (statement.sql.includes('ack_plugin_state_sync_progress')) {
        acks.push(statement)
        return { rows: [] }
      }
      throw new Error(`Unexpected SQL: ${statement.sql}`)
    }

    provider.execute.mockImplementation(mockDb)
    expect(await runDrain(storage)).toEqual({ claims: 1, apps: 0, failed: 1 })
    expect(argument(acks[0], 'p_failed')).toEqual([appId])
    expect(argument(acks[0], 'p_continuations')).toBe('{}')
    expect(JSON.parse(storage.objects.get(await pluginStateVersionKey(appId, 'v-stale'))!.body).kvKey).not.toBeNull()

    // Retry from the preserved cursor succeeds.
    claimCount = 0
    expect(await runDrain(storage)).toEqual({ claims: 1, apps: 1, failed: 0 })
    expect(argument(acks[1], 'p_full_done')).toEqual([appId])
    expect(JSON.parse(storage.objects.get(await pluginStateVersionKey(appId, 'v-stale'))!.body).kvKey).toBeNull()
  })

  it.each([
    { label: '3 deleted apps x 600 keys', appCount: 3, keysPerApp: 600, exists: false, withMetadata: true },
    { label: '4 deleted apps x 600 keys', appCount: 4, keysPerApp: 600, exists: false, withMetadata: true },
    { label: '2 deleted apps x 600 legacy keys', appCount: 2, keysPerApp: 600, exists: false, withMetadata: false },
    { label: '4 existing apps x 600 orphans', appCount: 4, keysPerApp: 600, exists: true, withMetadata: true },
  ])('completes concurrent multi-app cleanup without shared-budget livelock ($label)', async ({ appCount, keysPerApp, exists, withMetadata }) => {
    const storage = publicationProviders()
    const appIds = Array.from({ length: appCount }, (_, index) => `com.example.concurrent-${exists ? 'existing' : 'deleted'}-${withMetadata ? 'meta' : 'legacy'}-${index}`)

    for (const appId of appIds) {
      for (let i = 0; i < keysPerApp; i++)
        seedPointer(storage, await pluginStateVersionKey(appId, `v-${String(i).padStart(4, '0')}`), { withMetadata })
    }

    // Inject real async latency on R2 operations so all claimed apps overlap
    // concurrently against the single shared PROVIDER_OPERATION_BUDGET.
    const delay = () => new Promise<void>(resolve => setTimeout(resolve, 1))
    const origGet = storage.pointers.get.getMockImplementation()!
    const origPut = storage.pointers.put.getMockImplementation()!
    const origList = storage.pointers.list.getMockImplementation()!
    storage.pointers.get.mockImplementation(async (...args) => {
      await delay()
      return origGet(...args)
    })
    storage.pointers.put.mockImplementation(async (...args) => {
      await delay()
      return origPut(...args)
    })
    storage.pointers.list.mockImplementation(async (...args) => {
      await delay()
      return origList(...args)
    })

    if (exists)
      provider.owner.mockResolvedValue({ owner_org: fixtureOrg })

    const startCursor = exists ? JSON.stringify({ p: 'clean_versions', cursor: null }) : ''
    const pendingCursors = new Map<string, string>(appIds.map(appId => [appId, startCursor]))
    let invocations = 0

    while (pendingCursors.size > 0 && invocations < 10) {
      invocations++
      const opsBefore = totalProviderOps(storage)
      let currentAck: Statement | null = null
      let claimedOnce = false
      const claimedBatch = [...pendingCursors.entries()].map(([app_id, ref]) => ({
        app_id,
        jobs: [{ kind: 'full' as const, ref }],
        attempts: 1,
        required_commit_at: barrier,
      }))

      provider.execute.mockImplementation(async (_client: Connection, statement: Statement) => {
        if (statement.sql.includes('claim_serving_policy_sync_source'))
          return { rows: [] }
        if (statement.sql.includes('plugin_state_sync_enabled'))
          return { rows: [{ enabled: true }] }
        if (statement.sql.includes('claim_plugin_state_sync(')) {
          if (!claimedOnce) {
            claimedOnce = true
            return { rows: [{ result: {
              status: 'ok',
              lease_token: `concurrent-lease-${invocations}`,
              generation: String(invocations + 1),
              has_more: false,
              apps: claimedBatch,
            } }] }
          }
          return { rows: [{ result: { status: 'empty' } }] }
        }
        if (statement.sql.includes('claim_plugin_state_gc'))
          return { rows: [{ result: null }] }
        if (statement.sql.includes('SELECT 1 AS found'))
          return { rows: exists ? [{ found: 1 }] : [] }
        if (statement.sql.includes('av.name = ANY'))
          return { rows: [] }
        if (statement.sql.includes('FROM public.orgs'))
          return { rows: [{ customer_id: null, has_credits: true }] }
        if (statement.sql.includes('FROM public.channel_devices'))
          return { rows: [] }
        if (statement.sql.includes('ack_plugin_state_sync_progress')) {
          currentAck = statement
          return { rows: [] }
        }
        throw new Error(`Unexpected SQL: ${statement.sql}`)
      })

      const drain = await runDrain(storage)
      expect(drain).toEqual({ claims: 1, apps: claimedBatch.length, failed: 0 })
      expect(totalProviderOps(storage) - opsBefore).toBeLessThanOrEqual(800)

      const settledKey = exists ? 'p_full_done' : 'p_removed'
      const settled = argument(currentAck!, settledKey) as string[]
      for (const appId of settled)
        pendingCursors.delete(appId)

      const continuations = JSON.parse(String(argument(currentAck!, 'p_continuations'))) as Record<string, string>
      for (const [appId, nextCursor] of Object.entries(continuations))
        pendingCursors.set(appId, nextCursor)

      // Every invocation must make forward progress (never preserve all null cursors).
      if (invocations === 1) {
        const stillInitial = [...pendingCursors.values()].filter(cursor => cursor === startCursor || cursor === JSON.stringify({ p: 'clean_versions', cursor: null }))
        expect(stillInitial.length).toBeLessThan(appCount)
      }
    }

    expect(pendingCursors.size).toBe(0)
    expect(invocations).toBeLessThanOrEqual(5)
    // Zero wasted tombstone rewrites: exact key tombstones + 1 final app document per app.
    expect(storage.pointers.put).toHaveBeenCalledTimes(appCount * keysPerApp + appCount)
    for (const appId of appIds) {
      for (let i = 0; i < keysPerApp; i++) {
        const pointer = JSON.parse(storage.objects.get(await pluginStateVersionKey(appId, `v-${String(i).padStart(4, '0')}`))!.body)
        expect(pointer.kvKey).toBeNull()
      }
      expect(storage.publishedValue(await pluginStateAppKey(appId))).toMatchObject({ exists })
    }
  })

  it('leaves headroom for an ordinary app job running alongside deleted-app cleanup', async () => {
    const deletedApp = 'com.example.deleted-heavy'
    const ordinaryApp = 'com.example.ordinary-neighbor'
    const storage = publicationProviders()
    for (let i = 0; i < 1200; i++)
      seedPointer(storage, await pluginStateVersionKey(deletedApp, `v-${String(i).padStart(4, '0')}`))

    // Hold the 3rd cleanup list call (where remaining budget previously dropped to ~1
    // without headroom) until the ordinary app finishes reading its owner and publishing.
    let listCalls = 0
    let releaseOrdinary!: () => void
    const ordinaryCanProceed = new Promise<void>((resolve) => {
      releaseOrdinary = resolve
    })
    let releaseCleanupList!: () => void
    const cleanupListCanResume = new Promise<void>((resolve) => {
      releaseCleanupList = resolve
    })

    const origList = storage.pointers.list.getMockImplementation()!
    storage.pointers.list.mockImplementation(async (...args) => {
      listCalls++
      if (listCalls === 3) {
        releaseOrdinary()
        await cleanupListCanResume
      }
      return origList(...args)
    })

    provider.owner.mockImplementation(async (_db: unknown, appId: string) => {
      if (appId !== ordinaryApp)
        return null
      await ordinaryCanProceed
      return { owner_org: fixtureOrg }
    })

    const origPut = storage.pointers.put.getMockImplementation()!
    const ordinaryAppKey = await pluginStateAppKey(ordinaryApp)
    storage.pointers.put.mockImplementation(async (...args) => {
      const result = await origPut(...args)
      if (args[0] === ordinaryAppKey)
        releaseCleanupList()
      return result
    })

    const acks: Statement[] = []
    let claims = 0
    provider.execute.mockImplementation(async (_client: Connection, statement: Statement) => {
      if (statement.sql.includes('claim_serving_policy_sync_source'))
        return { rows: [] }
      if (statement.sql.includes('plugin_state_sync_enabled'))
        return { rows: [{ enabled: true }] }
      if (statement.sql.includes('claim_plugin_state_sync(')) {
        if (++claims === 1) {
          return { rows: [{ result: {
            status: 'ok',
            lease_token: 'headroom-lease-1',
            generation: '2',
            has_more: false,
            apps: [
              { app_id: deletedApp, jobs: [{ kind: 'full', ref: '' }], attempts: 1, required_commit_at: barrier },
              { app_id: ordinaryApp, jobs: [{ kind: 'app', ref: '' }], attempts: 1, required_commit_at: barrier },
            ],
          } }] }
        }
        return { rows: [{ result: { status: 'empty' } }] }
      }
      if (statement.sql.includes('FROM pg_catalog.unnest'))
        return { rows: [{ app_id: ordinaryApp, fully_synced: true, pending_full: false, archived_full: false }] }
      if (statement.sql.includes('claim_plugin_state_gc'))
        return { rows: [{ result: null }] }
      if (statement.sql.includes('SELECT 1 AS found'))
        return { rows: [] }
      if (statement.sql.includes('FROM public.orgs'))
        return { rows: [{ customer_id: null, has_credits: true }] }
      if (statement.sql.includes('FROM public.channel_devices'))
        return { rows: [] }
      if (statement.sql.includes('ack_plugin_state_sync_progress')) {
        acks.push(statement)
        return { rows: [] }
      }
      throw new Error(`Unexpected SQL: ${statement.sql}`)
    })

    const drain = await runDrain(storage)
    expect(drain).toEqual({ claims: 1, apps: 2, failed: 0 })
    expect(totalProviderOps(storage)).toBeLessThanOrEqual(800)
    expect(argument(acks[0], 'p_deferred')).toEqual([])
    expect(argument(acks[0], 'p_done')).toContain(ordinaryApp)
    expect(argument(acks[0], 'p_app_published')).toContain(ordinaryApp)
    expect(storage.publishedValue(ordinaryAppKey)).toMatchObject({ exists: true })
    const continuations = JSON.parse(String(argument(acks[0], 'p_continuations'))) as Record<string, string>
    expect(typeof continuations[deletedApp]).toBe('string')
  })

  it.each([
    { label: 'direct page reservation (20 orphans)', orphanCount: 20, conflictIndex: 5, maxInvocations: 1 },
    { label: 'subpage reservation (900 orphans)', orphanCount: 900, conflictIndex: 10, maxInvocations: 2 },
  ])('retries an ETag write conflict on existing-app cleanup without replaying the page ($label)', async ({ orphanCount, conflictIndex, maxInvocations }) => {
    const appId = `com.example.conflict-${orphanCount}`
    const storage = publicationProviders()
    for (let i = 0; i < orphanCount; i++)
      seedPointer(storage, await pluginStateVersionKey(appId, `v-${String(i).padStart(4, '0')}`))
    provider.owner.mockResolvedValue({ owner_org: fixtureOrg })

    const conflictKey = await pluginStateVersionKey(appId, `v-${String(conflictIndex).padStart(4, '0')}`)
    let injectedConflict = false
    const origPut = storage.pointers.put.getMockImplementation()!
    storage.pointers.put.mockImplementation(async (key, body, options) => {
      if (key === conflictKey && !injectedConflict) {
        injectedConflict = true
        // Simulate a concurrent write changing the ETag while staying at an older generation.
        const current = storage.objects.get(key)!
        storage.objects.set(key, { ...current, etag: 'concurrent-etag-conflict' })
      }
      return origPut(key, body, options)
    })

    let cursor: string | undefined = JSON.stringify({ p: 'clean_versions', cursor: null })
    let invocations = 0

    while (cursor !== undefined && invocations < 5) {
      invocations++
      const opsBefore = totalProviderOps(storage)
      let currentAck: Statement | null = null
      let claimedOnce = false
      const claimCursor = cursor

      provider.execute.mockImplementation(async (_client: Connection, statement: Statement) => {
        if (statement.sql.includes('claim_serving_policy_sync_source'))
          return { rows: [] }
        if (statement.sql.includes('plugin_state_sync_enabled'))
          return { rows: [{ enabled: true }] }
        if (statement.sql.includes('claim_plugin_state_sync(')) {
          if (!claimedOnce) {
            claimedOnce = true
            return { rows: [{ result: {
              status: 'ok',
              lease_token: `conflict-lease-${invocations}`,
              generation: String(invocations + 1),
              has_more: false,
              apps: [{ app_id: appId, jobs: [{ kind: 'full', ref: claimCursor }], attempts: 1, required_commit_at: barrier }],
            } }] }
          }
          return { rows: [{ result: { status: 'empty' } }] }
        }
        if (statement.sql.includes('claim_plugin_state_gc'))
          return { rows: [{ result: null }] }
        if (statement.sql.includes('SELECT 1 AS found'))
          return { rows: [{ found: 1 }] }
        if (statement.sql.includes('av.name = ANY'))
          return { rows: [] }
        if (statement.sql.includes('FROM public.orgs'))
          return { rows: [{ customer_id: null, has_credits: true }] }
        if (statement.sql.includes('FROM public.channel_devices'))
          return { rows: [] }
        if (statement.sql.includes('ack_plugin_state_sync_progress')) {
          currentAck = statement
          return { rows: [] }
        }
        throw new Error(`Unexpected SQL: ${statement.sql}`)
      })

      expect(await runDrain(storage)).toEqual({ claims: 1, apps: 1, failed: 0 })
      expect(totalProviderOps(storage) - opsBefore).toBeLessThanOrEqual(800)

      const fullDone = argument(currentAck!, 'p_full_done') as string[]
      if (fullDone.includes(appId)) {
        cursor = undefined
        break
      }
      const nextCursor = JSON.parse(String(argument(currentAck!, 'p_continuations')))[appId]
      // Cursor must advance even when a key in the page hits an ETag conflict.
      expect(nextCursor).not.toBe(claimCursor)
      cursor = nextCursor
    }

    expect(injectedConflict).toBe(true)
    expect(cursor).toBeUndefined()
    expect(invocations).toBe(maxInvocations)
    // Exact puts: orphanCount tombstones + 1 failed CAS put before retry + 1 final app doc.
    expect(storage.pointers.put).toHaveBeenCalledTimes(orphanCount + 2)
    expect(JSON.parse(storage.objects.get(conflictKey)!.body)).toMatchObject({ kvKey: null })
  })

  it('stops claiming in drainPluginStateSync when leftover budget is below CLEANUP_MIN_RESERVATION', async () => {
    const appId = 'com.example.deleted-no-tail-claims'
    const storage = publicationProviders()
    for (let i = 0; i < 2000; i++)
      seedPointer(storage, await pluginStateVersionKey(appId, `v-${String(i).padStart(4, '0')}`))

    // Simulate a live queue where an acknowledged continuation is immediately re-claimable
    // within the same drain invocation.
    let pendingCursor: string | undefined = ''
    let generation = 1
    const claimsPerInvocation: number[] = []
    let invocations = 0

    provider.execute.mockImplementation(async (_client: Connection, statement: Statement) => {
      if (statement.sql.includes('claim_serving_policy_sync_source'))
        return { rows: [] }
      if (statement.sql.includes('plugin_state_sync_enabled'))
        return { rows: [{ enabled: true }] }
      if (statement.sql.includes('claim_plugin_state_sync(')) {
        if (pendingCursor === undefined)
          return { rows: [{ result: { status: 'empty' } }] }
        const ref = pendingCursor
        generation++
        return { rows: [{ result: {
          status: 'ok',
          lease_token: `tail-lease-${generation}`,
          generation: String(generation),
          has_more: false,
          apps: [{ app_id: appId, jobs: [{ kind: 'full', ref }], attempts: 1, required_commit_at: barrier }],
        } }] }
      }
      if (statement.sql.includes('claim_plugin_state_gc'))
        return { rows: [{ result: null }] }
      if (statement.sql.includes('SELECT 1 AS found'))
        return { rows: [] }
      if (statement.sql.includes('ack_plugin_state_sync_progress')) {
        const removed = argument(statement, 'p_removed') as string[]
        if (removed.includes(appId)) {
          pendingCursor = undefined
        }
        else {
          const continuations = JSON.parse(String(argument(statement, 'p_continuations'))) as Record<string, string>
          pendingCursor = continuations[appId]
        }
        return { rows: [] }
      }
      throw new Error(`Unexpected SQL: ${statement.sql}`)
    })

    while (pendingCursor !== undefined && invocations < 10) {
      invocations++
      const opsBefore = totalProviderOps(storage)
      const drain = await runDrain(storage)
      claimsPerInvocation.push(drain.claims)
      expect(drain.failed).toBe(0)
      expect(totalProviderOps(storage) - opsBefore).toBeLessThanOrEqual(800)
    }

    expect(pendingCursor).toBeUndefined()
    // Each drain stops after 1 claim once leftover budget drops below CLEANUP_MIN_RESERVATION
    // instead of running 5-7 tiny claim/ack cycles on the remaining ~25 ops.
    expect(claimsPerInvocation).toEqual([1, 1, 1])
    expect(storage.pointers.put).toHaveBeenCalledTimes(2001)
    expect(storage.publishedValue(await pluginStateAppKey(appId))).toMatchObject({ exists: false })
  })

  it('skips tiny existing-app cleanup tail pages below CLEANUP_MIN_RESERVATION', async () => {
    const appId = 'com.example.existing-no-tail-pages'
    const storage = publicationProviders()
    for (let i = 0; i < 3000; i++)
      seedPointer(storage, await pluginStateVersionKey(appId, `v-${String(i).padStart(4, '0')}`))

    provider.owner.mockResolvedValue({ owner_org: fixtureOrg })
    let pendingCursor: string | undefined = JSON.stringify({ p: 'clean_versions', cursor: null })
    let generation = 1
    let invocations = 0
    let knownVersionQueries = 0

    provider.execute.mockImplementation(async (_client: Connection, statement: Statement) => {
      if (statement.sql.includes('claim_serving_policy_sync_source'))
        return { rows: [] }
      if (statement.sql.includes('plugin_state_sync_enabled'))
        return { rows: [{ enabled: true }] }
      if (statement.sql.includes('claim_plugin_state_sync(')) {
        if (pendingCursor === undefined)
          return { rows: [{ result: { status: 'empty' } }] }
        const ref = pendingCursor
        generation++
        return { rows: [{ result: {
          status: 'ok',
          lease_token: `existing-tail-lease-${generation}`,
          generation: String(generation),
          has_more: false,
          apps: [{ app_id: appId, jobs: [{ kind: 'full', ref }], attempts: 1, required_commit_at: barrier }],
        } }] }
      }
      if (statement.sql.includes('claim_plugin_state_gc'))
        return { rows: [{ result: null }] }
      if (statement.sql.includes('SELECT 1 AS found'))
        return { rows: [{ found: 1 }] }
      if (statement.sql.includes('av.name = ANY')) {
        knownVersionQueries++
        return { rows: [] }
      }
      if (statement.sql.includes('FROM public.orgs'))
        return { rows: [{ customer_id: null, has_credits: true }] }
      if (statement.sql.includes('FROM public.channel_devices'))
        return { rows: [] }
      if (statement.sql.includes('ack_plugin_state_sync_progress')) {
        const done = argument(statement, 'p_full_done') as string[]
        if (done.includes(appId)) {
          pendingCursor = undefined
        }
        else {
          const continuations = JSON.parse(String(argument(statement, 'p_continuations'))) as Record<string, string>
          pendingCursor = continuations[appId]
        }
        return { rows: [] }
      }
      throw new Error(`Unexpected SQL: ${statement.sql}`)
    })

    while (pendingCursor !== undefined && invocations < 10) {
      invocations++
      const opsBefore = totalProviderOps(storage)
      const drain = await runDrain(storage)
      expect(drain.failed).toBe(0)
      expect(totalProviderOps(storage) - opsBefore).toBeLessThanOrEqual(800)
    }

    expect(pendingCursor).toBeUndefined()
    expect(invocations).toBe(4)
    // One known-version query per invocation (4 total) instead of issuing a second
    // 1,000-key list + known-version query on the ~6 ops refunded after each subpage.
    expect(knownVersionQueries).toBe(4)
    expect(storage.publishedValue(await pluginStateAppKey(appId))).toMatchObject({ exists: true })
  })
})
