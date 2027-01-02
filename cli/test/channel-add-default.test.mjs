import assert from 'node:assert/strict'
import { addChannelInternal } from '../src/channel/add.ts'
import { CapgoSDK } from '../src/sdk.ts'
import { test } from 'bun:test'

test('channel add default', async () => {
  const apiHost = 'https://api.example.test'
  const appId = 'com.example.app'
  const options = { apikey: 'ck_write_key', apiHost }

  const originalFetch = globalThis.fetch
  const preflightPermissions = []
  const channelPosts = []
  const existingChannels = {}
  const hiddenExistingChannels = new Set()

  // A Write/Developer key: it holds app.create_channel but not app.update_settings.
  const deniedPermissions = new Set(['app.update_settings'])

  function json(status, body) {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  }

  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url.includes('/private/config'))
      return json(200, {})
    if (url === `${apiHost}/private/cli/preflight`) {
      const body = JSON.parse(String(init?.body ?? '{}'))
      preflightPermissions.push(body.permission)
      if (deniedPermissions.has(body.permission))
        return json(403, { error: 'permission_denied', message: `Missing permission ${body.permission}` })
      return json(200, { user_id: 'u1', org_id: 'org_123', app_id: appId, trial_days_left: null, warnings: [] })
    }
    if (url.startsWith(`${apiHost}/private/cli/channels`)) {
      const name = new URL(url).searchParams.get('name')
      const row = name ? existingChannels[name] : undefined
      return json(200, row ? [row] : [])
    }
    if (url === `${apiHost}/channel` && init?.method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}'))
      channelPosts.push(body)
      const existing = existingChannels[body.channel]
      if (body.create_only === true && (existing || hiddenExistingChannels.has(body.channel)))
        return json(409, { error: 'channel_exists', message: 'Channel already exists', moreInfo: { app_id: body.app_id, channel: body.channel, exists: true } })
      // Match POST /channel: already-public channels skip the app.update_settings guard.
      if (body.public === true && existing?.public !== true && deniedPermissions.has('app.update_settings'))
        return json(400, { error: 'cannot_access_app', message: 'Making a channel public (the default channel) requires the app.update_settings permission on this app' })
      return json(200, { status: 'ok' })
    }
    return json(200, {})
  }

  try {
    // Without --default the same key still creates the channel.
    const created = await addChannelInternal('uat', appId, { ...options, selfAssign: true }, true)
    assert.equal(created.name, 'uat')
    assert.deepEqual(preflightPermissions, ['app.create_channel'])
    assert.equal(channelPosts.length, 1)
    assert.equal(channelPosts[0].public, false)

    // With --default the CLI stops before the request and names the missing permission.
    preflightPermissions.length = 0
    channelPosts.length = 0
    await assert.rejects(
      () => addChannelInternal('prod', appId, { ...options, selfAssign: true, default: true }, true),
      /app\.update_settings/,
    )
    assert.deepEqual(preflightPermissions, ['app.create_channel', 'app.update_settings'])
    assert.equal(channelPosts.length, 0, 'no channel request is sent when the key cannot make it default')

    // Rerunning --default on an already-public channel does not need app.update_settings.
    existingChannels.prod = { name: 'prod', public: true }
    preflightPermissions.length = 0
    channelPosts.length = 0
    const existingPublic = await addChannelInternal('prod', appId, { ...options, selfAssign: true, default: true }, true)
    assert.equal(existingPublic.name, 'prod')
    assert.deepEqual(preflightPermissions, ['app.create_channel'])
    assert.equal(channelPosts.length, 1)
    assert.equal(channelPosts[0].public, true)
    assert.equal(channelPosts[0].allow_device_self_set, true)

    // A key with app.update_settings creates a new default channel.
    delete existingChannels.prod
    deniedPermissions.clear()
    preflightPermissions.length = 0
    channelPosts.length = 0
    const created2 = await addChannelInternal('prod', appId, { ...options, selfAssign: true, default: true }, true)
    assert.equal(created2.name, 'prod')
    assert.equal(created2.outcome, 'created')
    assert.deepEqual(preflightPermissions, ['app.create_channel', 'app.update_settings'])
    assert.equal(channelPosts.length, 1)
    assert.equal(channelPosts[0].public, true)
    assert.equal(channelPosts[0].allow_device_self_set, true)

    // createOnly sends create_only: true and returns outcome: 'created' for a new channel.
    preflightPermissions.length = 0
    channelPosts.length = 0
    const createOnlyNew = await addChannelInternal('beta', appId, { ...options, createOnly: true }, true)
    assert.equal(createOnlyNew.name, 'beta')
    assert.equal(createOnlyNew.outcome, 'created')
    assert.equal(channelPosts.length, 1)
    assert.equal(channelPosts[0].create_only, true)

    // createOnly maps a 409 channel_exists conflict on an existing readable channel to outcome: 'exists'.
    existingChannels.beta = { name: 'beta', public: false }
    channelPosts.length = 0
    const createOnlyExisting = await addChannelInternal('beta', appId, { ...options, createOnly: true }, true)
    assert.equal(createOnlyExisting.name, 'beta')
    assert.equal(createOnlyExisting.outcome, 'exists')
    assert.equal(channelPosts.length, 1)
    assert.equal(channelPosts[0].create_only, true)

    // --default --create-only on an existing private channel skips app.update_settings preflight and preserves it without mutation.
    deniedPermissions.add('app.update_settings')
    preflightPermissions.length = 0
    channelPosts.length = 0
    const createOnlyDefaultExisting = await addChannelInternal('beta', appId, { ...options, default: true, createOnly: true }, true)
    assert.equal(createOnlyDefaultExisting.name, 'beta')
    assert.equal(createOnlyDefaultExisting.outcome, 'exists')
    assert.deepEqual(preflightPermissions, ['app.create_channel'])
    assert.equal(channelPosts.length, 1)
    assert.equal(channelPosts[0].create_only, true)
    assert.equal(existingChannels.beta.public, false)
    deniedPermissions.clear()

    // createOnly maps an authorized 409 channel_exists response to outcome: 'exists' even if follow-up read returns no row.
    delete existingChannels.beta
    hiddenExistingChannels.add('gamma')
    channelPosts.length = 0
    const createOnlyStaleRead = await addChannelInternal('gamma', appId, { ...options, createOnly: true }, true)
    assert.equal(createOnlyStaleRead.name, 'gamma')
    assert.equal(createOnlyStaleRead.outcome, 'exists')
    assert.equal(channelPosts.length, 1)
    assert.equal(channelPosts[0].create_only, true)

    // --default --create-only skips client-side app.update_settings preflight even when findChannel cannot see an existing private channel.
    deniedPermissions.add('app.update_settings')
    preflightPermissions.length = 0
    channelPosts.length = 0
    const createOnlyHiddenDefault = await addChannelInternal('gamma', appId, { ...options, default: true, createOnly: true }, true)
    assert.equal(createOnlyHiddenDefault.name, 'gamma')
    assert.equal(createOnlyHiddenDefault.outcome, 'exists')
    assert.deepEqual(preflightPermissions, ['app.create_channel'])
    assert.equal(channelPosts.length, 1)
    assert.equal(channelPosts[0].create_only, true)

    // --default --create-only on a brand new channel still enforces app.update_settings server-side.
    preflightPermissions.length = 0
    channelPosts.length = 0
    await assert.rejects(
      () => addChannelInternal('brand-new-default', appId, { ...options, default: true, createOnly: true }, true),
      /app\.update_settings/,
    )
    assert.deepEqual(preflightPermissions, ['app.create_channel'])
    assert.equal(channelPosts.length, 1)
    assert.equal(channelPosts[0].create_only, true)
    deniedPermissions.clear()

    // SDK addChannel forwards createOnly and surfaces outcome.
    channelPosts.length = 0
    const sdk = new CapgoSDK({ apikey: options.apikey, apiHost })
    const sdkExisting = await sdk.addChannel({ channelId: 'gamma', appId, createOnly: true })
    assert.equal(sdkExisting.success, true)
    assert.equal(sdkExisting.data?.outcome, 'exists')
    assert.equal(channelPosts.length, 1)
    assert.equal(channelPosts[0].create_only, true)

    // SDK addChannel validates options with addChannelOptionsSchema before making network calls.
    preflightPermissions.length = 0
    channelPosts.length = 0
    const sdkInvalidCreateOnly = await sdk.addChannel({ channelId: 'gamma', appId, createOnly: 'false' })
    assert.equal(sdkInvalidCreateOnly.success, false)
    assert.match(sdkInvalidCreateOnly.error ?? '', /boolean/i)
    assert.equal(preflightPermissions.length, 0)
    assert.equal(channelPosts.length, 0)

  }
  finally {
    globalThis.fetch = originalFetch
  }
})
