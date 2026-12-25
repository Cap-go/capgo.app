import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BASE_URL, createDirectApiKeyWithBindings, createIsolatedSeedAppOptions, executeSQL, resetAndSeedAppData, resetAppData } from './test-utils.ts'

const id = randomUUID()
const APPNAME = `com.app.rollout.perm.${id}`
const CHANNEL = 'production'
const seed = createIsolatedSeedAppOptions()
const PERMISSION_KEYS = ['channel.update_settings', 'channel.promote_bundle']

interface ChannelRow {
  id: string
  allow_emulator: boolean
  rollout_enabled: boolean
  rollout_percentage_bps: number
  rollout_cache_ttl_seconds: number
}

const INITIAL = {
  allow_emulator: false,
  rollout_enabled: false,
  rollout_percentage_bps: 1000,
  rollout_cache_ttl_seconds: 3600,
}

const apiKeyIds: number[] = []
let channelId: string
let settingsKey: { key: string, rbacId: string }
let promoteKey: { key: string, rbacId: string }

async function readChannel(name = CHANNEL): Promise<ChannelRow | undefined> {
  const [row] = await executeSQL<ChannelRow>(
    `SELECT id, allow_emulator, rollout_enabled, rollout_percentage_bps, rollout_cache_ttl_seconds
     FROM public.channels WHERE app_id = $1 AND name = $2`,
    [APPNAME, name],
  )
  return row
}

async function createKey(name: string) {
  const apiKey = await createDirectApiKeyWithBindings({
    key: randomUUID(),
    name: `${name}-${id}`,
    orgId: seed.orgId,
    roleName: 'org_member',
    appId: APPNAME,
    appRoleName: 'app_admin',
  })
  if (!apiKey.key)
    throw new Error(`Failed to create ${name} API key`)
  apiKeyIds.push(apiKey.id)
  return { key: apiKey.key, rbacId: apiKey.rbac_id }
}

function postChannel(key: string, body: Record<string, unknown>, channel = CHANNEL) {
  return fetch(`${BASE_URL}/channel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'capgkey': key },
    body: JSON.stringify({ app_id: APPNAME, channel, ...body }),
  })
}

beforeAll(async () => {
  await resetAndSeedAppData(APPNAME, seed)
  const channel = await readChannel()
  if (!channel)
    throw new Error('Seeded channel is missing')
  channelId = channel.id

  settingsKey = await createKey('rollout-settings-only')
  promoteKey = await createKey('rollout-promote')
  await executeSQL(
    `INSERT INTO public.channel_permission_overrides (principal_type, principal_id, channel_id, permission_key, is_allowed)
     VALUES (public.rbac_principal_apikey(), $1::uuid, $2::bigint, public.rbac_perm_channel_promote_bundle(), false)`,
    [settingsKey.rbacId, channelId],
  )
})

beforeEach(async () => {
  await executeSQL(
    `UPDATE public.channels
     SET allow_emulator = $2, rollout_enabled = $3, rollout_percentage_bps = $4, rollout_cache_ttl_seconds = $5
     WHERE id = $1::bigint`,
    [channelId, INITIAL.allow_emulator, INITIAL.rollout_enabled, INITIAL.rollout_percentage_bps, INITIAL.rollout_cache_ttl_seconds],
  )
})

afterAll(async () => {
  if (channelId)
    await executeSQL('DELETE FROM public.channel_permission_overrides WHERE channel_id = $1::bigint', [channelId])
  if (apiKeyIds.length)
    await executeSQL('DELETE FROM public.apikeys WHERE id = ANY($1::bigint[])', [apiKeyIds])
  await resetAppData(APPNAME)
})

const changes: { body: Record<string, unknown>, initial?: Partial<ChannelRow>, expected: Partial<ChannelRow> }[] = [
  { body: { rolloutPercentage: 50 }, expected: { rollout_percentage_bps: 5000 } },
  { body: { rollout_percentage: 50 }, expected: { rollout_percentage_bps: 5000 } },
  { body: { rolloutPercentageBps: 5000 }, expected: { rollout_percentage_bps: 5000 } },
  { body: { rollout_percentage_bps: 5000 }, expected: { rollout_percentage_bps: 5000 } },
  { body: { rolloutEnabled: true }, expected: { rollout_enabled: true } },
  { body: { rollout_enabled: true }, expected: { rollout_enabled: true } },
  { body: { rolloutEnabled: false }, initial: { rollout_enabled: true }, expected: { rollout_enabled: false } },
  { body: { rollout_enabled: false }, initial: { rollout_enabled: true }, expected: { rollout_enabled: false } },
]

describe('[POST] /channel rollout share and switch permissions', () => {
  it('uses keys that differ only by channel.promote_bundle', async () => {
    for (const [apiKey, expected] of [[settingsKey, [true, false]], [promoteKey, [true, true]]] as const) {
      const rows = await executeSQL<{ allowed: boolean }>(
        `SELECT public.rbac_check_permission_direct(permission, apikeys.user_id, $1::uuid, $2, $3::bigint, $4) AS allowed
         FROM unnest($5::text[]) WITH ORDINALITY AS keys(permission, position), public.apikeys
         WHERE apikeys.rbac_id = $6::uuid
         ORDER BY position`,
        [seed.orgId, APPNAME, channelId, apiKey.key, PERMISSION_KEYS, apiKey.rbacId],
      )
      expect(rows.map(row => row.allowed)).toEqual(expected)
    }
  })

  describe.each(changes)('$body', ({ body, initial, expected }) => {
    beforeEach(async () => {
      if (initial?.rollout_enabled !== undefined)
        await executeSQL('UPDATE public.channels SET rollout_enabled = $2 WHERE id = $1::bigint', [channelId, initial.rollout_enabled])
    })

    it('is rejected without channel.promote_bundle', async () => {
      const response = await postChannel(settingsKey.key, body)

      expect(await response.json()).toMatchObject({ error: 'cannot_promote_bundle' })
      expect(response.status).toBe(400)
      expect(await readChannel()).toMatchObject({ ...INITIAL, ...initial })
    })

    it('succeeds with channel.promote_bundle', async () => {
      const response = await postChannel(promoteKey.key, body)

      expect(await response.json()).toMatchObject({ status: 'ok' })
      expect(response.status).toBe(200)
      expect(await readChannel()).toMatchObject({ ...INITIAL, ...initial, ...expected })
    })
  })

  it('rejects the whole update when a rollout change comes with allowed settings', async () => {
    const response = await postChannel(settingsKey.key, { allow_emulator: true, rolloutPercentage: 50 })

    expect(await response.json()).toMatchObject({ error: 'cannot_promote_bundle' })
    expect(await readChannel()).toMatchObject(INITIAL)
  })

  it('still updates other settings without channel.promote_bundle', async () => {
    const response = await postChannel(settingsKey.key, { allow_emulator: true, rolloutCacheTtlSeconds: 7200 })

    expect(await response.json()).toMatchObject({ status: 'ok' })
    expect(response.status).toBe(200)
    expect(await readChannel()).toMatchObject({ ...INITIAL, allow_emulator: true, rollout_cache_ttl_seconds: 7200 })
  })

  it('still creates a channel with rollout fields', async () => {
    const name = `rollout-create-${id}`
    const response = await postChannel(settingsKey.key, { rolloutEnabled: true, rolloutPercentage: 25 }, name)

    expect(await response.json()).toMatchObject({ status: 'ok' })
    expect(response.status).toBe(200)
    expect(await readChannel(name)).toMatchObject({ rollout_enabled: true, rollout_percentage_bps: 2500 })
  })
})
