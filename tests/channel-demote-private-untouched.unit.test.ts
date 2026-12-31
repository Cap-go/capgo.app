import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMigratedPgliteDatabase } from './pglite-migrated-snapshot.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const API_SECRET = 'channel-demote-secret'
const APP_ID = 'com.channel.demote.test'
const USER_ID = '6aa76066-55ef-4238-ade6-0b32334a4097'
const OLD_DATE = '2026-01-01T00:00:00.000Z'

const mocks = vi.hoisted(() => ({
  getPgClient: vi.fn(),
  purgeUpdatesCache: vi.fn(async () => ({})),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: mocks.getPgClient,
  closeClient: vi.fn(),
  withPgTransaction: async (pg: unknown, run: (client: unknown) => unknown) => run(pg),
}))

vi.mock('../backend/functions/_backend/utils/purgeUpdatesCache.ts', () => ({
  purgeUpdatesCache: mocks.purgeUpdatesCache,
}))

const { app } = await import('../backend/functions/_backend/triggers/on_channel_update.ts')

type Database = Awaited<ReturnType<typeof createMigratedPgliteDatabase>>['database']
interface ChannelState { name: string, public: boolean, touched: boolean }

// Real handler on the real schema: the triggers queue the messages.
describe('on_channel_update demotion', () => {
  let database: Database
  let versionIds: number[]

  beforeAll(async () => {
    vi.stubEnv('API_SECRET', API_SECRET)
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    ;({ database } = await createMigratedPgliteDatabase())
    mocks.getPgClient.mockImplementation(async () => mockPgClient(async (sql, params) => {
      const { rows, affectedRows } = await database.query<Record<string, unknown>>(sql, params ? [...params] : [])
      return { rows, rowCount: affectedRows || rows.length }
    }))
    // Only the channel triggers matter here: skip unrelated parents and hooks.
    await database.exec(`SET session_replication_role = replica`)
    await database.query(`INSERT INTO public.users (id, email) VALUES ($1, 'demote@example.com')`, [USER_ID])
    const { rows: [org] } = await database.query<{ id: string }>(
      `INSERT INTO public.orgs (created_by, name, management_email) VALUES ($1, 'Demote test', 'demote@example.com') RETURNING id`,
      [USER_ID],
    )
    await database.query(`INSERT INTO public.apps (app_id, icon_url, owner_org, user_id) VALUES ($1, '', $2, $3)`, [APP_ID, org.id, USER_ID])
    const { rows: versions } = await database.query<{ id: number }>(
      `INSERT INTO public.app_versions (app_id, name, owner_org, storage_provider)
       SELECT $1, name, $2, 'r2' FROM unnest(ARRAY['1.0.0', '2.0.0']) AS name RETURNING id`,
      [APP_ID, org.id],
    )
    versionIds = versions.map(row => Number(row.id))
    await database.exec(`SET session_replication_role = origin; SET request.jwt.claims = '{"role":"service_role"}'; SELECT pgmq.create('on_channel_update');`)
  })

  afterAll(async () => {
    await database?.close()
    vi.unstubAllEnvs()
  })

  beforeEach(() => mocks.purgeUpdatesCache.mockClear())

  /** Rows are written with the triggers off, so a forced overlap is possible and every updated_at is old. */
  async function seedChannels(channels: { name: string, public: boolean, platforms?: string[] }[]) {
    await database.exec(`SET session_replication_role = replica; DELETE FROM public.channels; DELETE FROM pgmq.q_on_channel_update;`)
    for (const { name, public: isPublic, platforms = ['ios', 'android', 'electron'] } of channels) {
      await database.query(
        `INSERT INTO public.channels (name, app_id, version, created_by, owner_org, public, ios, android, electron, created_at, updated_at)
         SELECT $1, app_id, $2, user_id, owner_org, $3, $4, $5, $6, $7, $7 FROM public.apps WHERE app_id = $8`,
        [name, versionIds[0], isPublic, platforms.includes('ios'), platforms.includes('android'), platforms.includes('electron'), OLD_DATE, APP_ID],
      )
    }
    await database.exec(`SET session_replication_role = origin`)
  }

  /** Runs every queued message through the handler, as the queue consumer does. Returns the channel name of each. */
  async function drainQueue() {
    const handled: string[] = []
    while (handled.length < 100) {
      const { rows } = await database.query<{ message: { payload: { record: { name: string } } } }>(
        `DELETE FROM pgmq.q_on_channel_update WHERE msg_id = (SELECT min(msg_id) FROM pgmq.q_on_channel_update) RETURNING message`,
      )
      if (!rows.length)
        break
      const { payload } = rows[0].message
      const response = await app.request('http://local/', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'apisecret': API_SECRET },
        body: JSON.stringify(payload),
      }, { API_SECRET })
      expect(response.status).toBe(200)
      handled.push(payload.record.name)
    }
    return handled
  }

  async function channelStates() {
    const { rows } = await database.query<ChannelState>(
      `SELECT name, public, updated_at <> $1::timestamptz AS touched FROM public.channels ORDER BY name`,
      [OLD_DATE],
    )
    return rows
  }

  const deploy = (name: string) => database.query(`UPDATE public.channels SET version = $1 WHERE name = $2`, [versionIds[1], name])

  it('leaves private channels untouched and queues nothing for them', async () => {
    await seedChannels([
      { name: 'beta', public: false },
      { name: 'ios-only', public: false, platforms: ['ios'] },
      { name: 'production', public: true },
    ])

    await deploy('production')

    expect(await drainQueue()).toEqual(['production'])
    expect(await channelStates()).toEqual([
      { name: 'beta', public: false, touched: false },
      { name: 'ios-only', public: false, touched: false },
      { name: 'production', public: true, touched: true },
    ])
    // One purge covers the whole app: the cache tag is per app, not per channel.
    expect(mocks.purgeUpdatesCache.mock.calls).toEqual([[expect.anything(), APP_ID]])
  })

  it('demotes the previous public channel once when a private channel goes public', async () => {
    await seedChannels([
      { name: 'beta', public: false },
      { name: 'next', public: false },
      { name: 'production', public: true },
    ])

    await database.query(`UPDATE public.channels SET public = true WHERE name = 'next'`)

    expect((await drainQueue()).sort()).toEqual(['next', 'production'])
    expect(await channelStates()).toEqual([
      { name: 'beta', public: false, touched: false },
      { name: 'next', public: true, touched: true },
      { name: 'production', public: false, touched: true },
    ])
  })

  it('still demotes a second public channel when the unique indexes are missing', async () => {
    const { rows: indexes } = await database.query<{ indexname: string, indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'channels_one_public_%_per_app_key'`,
    )
    expect(indexes).toHaveLength(3)
    for (const { indexname } of indexes)
      await database.exec(`DROP INDEX public.${indexname}`)
    try {
      await seedChannels([
        { name: 'android-default', public: true, platforms: ['android'] },
        { name: 'beta', public: false },
        { name: 'duplicate', public: true, platforms: ['ios'] },
        { name: 'production', public: true, platforms: ['ios', 'electron'] },
      ])

      await deploy('production')

      // The demoted channel gets its own message, so its caches are purged too.
      expect(await drainQueue()).toEqual(['production', 'duplicate'])
      expect(await channelStates()).toEqual([
        { name: 'android-default', public: true, touched: false },
        { name: 'beta', public: false, touched: false },
        { name: 'duplicate', public: false, touched: true },
        { name: 'production', public: true, touched: true },
      ])
      expect(mocks.purgeUpdatesCache).toHaveBeenCalledTimes(2)
    }
    finally {
      await seedChannels([])
      for (const { indexdef } of indexes)
        await database.exec(indexdef)
    }
  })
})
