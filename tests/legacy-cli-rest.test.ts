import { randomUUID } from 'node:crypto'
import { PostgrestClient } from '@supabase/postgrest-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { APIKEY_TEST_ALL, getEndpointUrl, ORG_ID, resetAndSeedAppData, resetAppData, USER_ID } from './test-utils'

// The supabase-js PostgREST client that CLIs older than 8.90.1 ship, pointed at
// the route the sb.capgo.app snippet now sends their upload calls to.
function legacyCli(capgkey: string) {
  return new PostgrestClient(getEndpointUrl('/private/legacy_cli/rest/v1'), { headers: { capgkey } })
}

describe('legacy CLI upload calls through /private/legacy_cli/rest', () => {
  const appId = `com.legacy.rest.${randomUUID().replaceAll('-', '')}`
  const bundle = `9.9.${Date.now() % 100000}`
  const cli = legacyCli(APIKEY_TEST_ALL)

  beforeAll(async () => {
    await resetAndSeedAppData(appId)
  })

  afterAll(async () => {
    await resetAppData(appId)
  })

  it('answers the identity, permission and plan RPCs', async () => {
    expect(await cli.rpc('request_actor_user_id')).toMatchObject({ error: null, data: USER_ID })
    expect(await cli.rpc('cli_check_permission', { apikey: APIKEY_TEST_ALL, permission_key: 'app.upload_bundle', org_id: null, app_id: appId, channel_id: null })).toMatchObject({ error: null, data: true })
    expect(await cli.rpc('reject_access_due_to_2fa_for_app', { app_id: appId })).toMatchObject({ error: null, data: false })
    expect(await cli.rpc('is_paying_org', { orgid: ORG_ID }).single()).toMatchObject({ error: null, data: expect.any(Boolean) })
    expect(await cli.rpc('is_allowed_action_org_action', { orgid: ORG_ID, actions: ['storage'], appid: appId })).toMatchObject({ error: null, data: expect.any(Boolean) })
    expect(await cli.rpc('get_organization_cli_warnings', { orgid: ORG_ID, cli_version: '8.80.0' })).toMatchObject({ error: null, data: expect.any(Array) })
  })

  it('reads the app and channel the upload needs', async () => {
    expect(await cli.from('apps').select('default_upload_channel').eq('app_id', appId).single()).toMatchObject({ error: null, data: { default_upload_channel: expect.any(String) } })
    const channel = await cli.from('channels').select('disable_auto_update, version ( id, name, min_update_version, native_packages )').eq('name', 'production').eq('app_id', appId).maybeSingle()
    expect(channel).toMatchObject({ error: null, data: { version: { name: expect.any(String) } } })
  })

  it('creates the version, stores its R2 path, and finds it again', async () => {
    expect(await cli.rpc('exist_app_versions', { appid: appId, name_version: bundle }).single()).toMatchObject({ error: null, data: false })

    const created = await cli.from('app_versions')
      .upsert({ name: bundle, app_id: appId, storage_provider: 'r2-direct', owner_org: ORG_ID, user_id: USER_ID, checksum: 'a'.repeat(64), link: null, comment: null, cli_version: '8.80.0' }, { onConflict: 'name,app_id' })
      .eq('app_id', appId)
      .eq('name', bundle)
    expect(created).toMatchObject({ error: null, status: 201, data: null })

    const stored = await cli.from('app_versions').update({ r2_path: `orgs/${ORG_ID}/apps/${appId}/${bundle}.zip` }).eq('name', bundle).eq('app_id', appId)
    expect(stored).toMatchObject({ error: null, status: 204 })

    expect(await cli.rpc('exist_app_versions', { appid: appId, name_version: bundle }).single()).toMatchObject({ error: null, data: true })
    expect(await cli.rpc('get_app_versions', { apikey: APIKEY_TEST_ALL, name_version: bundle, appid: appId }).single()).toMatchObject({ error: null, data: expect.any(Number) })
  })

  it('answers the account and organization calls of the other commands', async () => {
    expect(await cli.rpc('request_actor_email_adress')).toMatchObject({ error: null, data: expect.stringContaining('@') })
    const orgs = await cli.rpc('get_orgs_v7')
    expect(orgs.error).toBeNull()
    expect((orgs.data as Array<{ gid: string }>).map(org => org.gid)).toContain(ORG_ID)
    expect(await cli.from('orgs').select('id, name').eq('id', ORG_ID).single()).toMatchObject({ error: null, data: { id: ORG_ID } })
    expect(await cli.rpc('has_2fa_enabled')).toMatchObject({ error: null, data: expect.any(Boolean) })
  })

  it('keeps RLS for an unknown API key', async () => {
    const stranger = legacyCli(randomUUID())
    expect(await stranger.from('apps').select('app_id').eq('app_id', appId)).toMatchObject({ error: null, data: [] })
    const write = await stranger.from('app_versions').upsert({ name: `${bundle}-x`, app_id: appId, owner_org: ORG_ID }, { onConflict: 'name,app_id' })
    expect(write.error).not.toBeNull()
  })

  it('refuses PostgREST paths outside the old CLI allowlist', async () => {
    const { error, status } = await cli.from('devices').select('device_id').limit(1)
    expect(status).toBe(404)
    expect(error?.code).toBe('PGRST205')
  })
})
