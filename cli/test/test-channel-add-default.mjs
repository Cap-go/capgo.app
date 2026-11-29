#!/usr/bin/env node
import assert from 'node:assert/strict'
import { addChannelInternal } from '../src/channel/add.ts'

console.log('🧪 Testing channel add --default permission handling...\n')

const apiHost = 'https://api.example.test'
const appId = 'com.example.app'
const options = { apikey: 'ck_write_key', apiHost }

const originalFetch = globalThis.fetch
const preflightPermissions = []
const channelPosts = []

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
  if (url === `${apiHost}/channel` && init?.method === 'POST') {
    const body = JSON.parse(String(init?.body ?? '{}'))
    channelPosts.push(body)
    if (body.public === true && deniedPermissions.has('app.update_settings'))
      return json(400, { error: 'cannot_access_app', message: 'You can\'t access this app' })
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

  // A key with app.update_settings creates the default channel.
  deniedPermissions.clear()
  preflightPermissions.length = 0
  const created2 = await addChannelInternal('prod', appId, { ...options, selfAssign: true, default: true }, true)
  assert.equal(created2.name, 'prod')
  assert.deepEqual(preflightPermissions, ['app.create_channel', 'app.update_settings'])
  assert.equal(channelPosts.length, 1)
  assert.equal(channelPosts[0].public, true)
  assert.equal(channelPosts[0].allow_device_self_set, true)

  console.log('✅ channel add --default permission tests passed')
}
finally {
  globalThis.fetch = originalFetch
}
