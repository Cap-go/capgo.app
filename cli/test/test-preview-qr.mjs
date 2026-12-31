#!/usr/bin/env node

import assert from 'node:assert/strict'
import {
  assertAppAllowsPreview,
  buildPreviewQrUrl,
  renderTerminalQrCode,
  resolvePreviewQrTarget,
  resolvePreviewQrOutputValue,
} from '../src/preview/qr.ts'
import { buildPreviewWebUrl } from '../src/preview/web-url.ts'
import { buildBundleUploadPreviewQrOptions } from '../src/bundle/upload-preview-qr.ts'

let failures = 0

async function test(name, fn) {
  try {
    await fn()
    console.log(`✓ ${name}`)
  }
  catch (error) {
    failures += 1
    console.error(`❌ ${name}`)
    console.error(error)
  }
}

function createHttpStub({ apps = [], bundles = [], channels = [], failedPage }) {
  const requests = []
  return {
    apikey: 'test-key',
    requests,
    async invoke(path) {
      requests.push(path)
      const url = new URL(path, 'https://example.test/')
      const pathname = url.pathname.replace(/^\//, '')

      if (pathname.startsWith('app/')) {
        const appId = decodeURIComponent(pathname.slice('app/'.length))
        const app = apps.find(row => row.app_id === appId)
        if (!app)
          return { data: null, error: Object.assign(new Error('not found'), { context: { status: 404 } }) }
        return { data: app, error: null }
      }

      if (pathname === 'bundle') {
        const appId = url.searchParams.get('app_id')
        const id = url.searchParams.get('id')
        const version = url.searchParams.get('version')
        // Preview lookups must filter server-side, never page through every bundle.
        if (!id && !version)
          return { data: null, error: new Error(`unfiltered bundle list ${path}`) }
        const rows = bundles.filter(row => row.app_id === appId && row.deleted === false
          && (id ? row.id === Number(id) : row.name === version))
        return { data: rows.slice(0, 1), error: null }
      }

      if (pathname === 'channel') {
        const appId = url.searchParams.get('app_id')
        const channelName = url.searchParams.get('channel')
        const page = Number(url.searchParams.get('page') || '0')
        const rows = channels.filter(row => row.app_id === appId)
        if (channelName) {
          const channel = rows.find(row => row.name === channelName)
          if (!channel)
            return { data: null, error: Object.assign(new Error('missing'), { context: { status: 400 } }) }
          return { data: channel, error: null }
        }
        if (page === failedPage)
          return { data: null, error: new Error('dropped') }
        return { data: rows.slice(page * 50, page * 50 + 50), error: null }
      }

      return { data: null, error: new Error(`unexpected path ${path}`) }
    },
  }
}

await test('builds compact bundle preview deep link', () => {
  assert.equal(
    buildPreviewQrUrl({ appId: 'com.example.app', bundleName: '1.2.3', kind: 'bundle', versionId: 42 }),
    'capgo://preview/bundle?appId=com.example.app&versionId=42',
  )
})

await test('builds compact channel preview deep link', () => {
  assert.equal(
    buildPreviewQrUrl({ appId: 'com.example.app', channelId: 7, channelName: 'production', kind: 'channel' }),
    'capgo://preview/channel?appId=com.example.app&channel=production&channelId=7',
  )
})

await test('resolves bundle refs by id or name', async () => {
  const http = createHttpStub({
    bundles: [
      { app_id: 'com.example.app', deleted: false, id: 42, name: '1.2.3' },
      { app_id: 'com.example.app', deleted: false, id: 99, name: 'numeric-name' },
    ],
  })

  assert.deepEqual(
    await resolvePreviewQrTarget(http, 'com.example.app', { bundle: '42' }),
    { appId: 'com.example.app', bundleName: '1.2.3', kind: 'bundle', versionId: 42 },
  )
  assert.deepEqual(
    await resolvePreviewQrTarget(http, 'com.example.app', { bundle: 'numeric-name' }),
    { appId: 'com.example.app', bundleName: 'numeric-name', kind: 'bundle', versionId: 99 },
  )
})

await test('resolves channel refs by id or name', async () => {
  const http = createHttpStub({
    channels: [
      { app_id: 'com.example.app', id: 7, name: 'production' },
      { app_id: 'com.example.app', id: 8, name: 'beta' },
    ],
  })

  assert.deepEqual(
    await resolvePreviewQrTarget(http, 'com.example.app', { channel: '7' }),
    { appId: 'com.example.app', channelId: 7, channelName: 'production', kind: 'channel' },
  )
  assert.deepEqual(
    await resolvePreviewQrTarget(http, 'com.example.app', { channel: 'beta' }),
    { appId: 'com.example.app', channelId: 8, channelName: 'beta', kind: 'channel' },
  )
})

function makeChannels(length) {
  return Array.from({ length }, (_, index) => ({
    app_id: 'com.example.app', id: index + 1, name: `channel-${index + 1}`,
  }))
}

await test('stops at the first page containing the channel id, including full pages', async () => {
  const appId = 'com.example.app'
  const channels = makeChannels(151)
  for (const [id, pages] of [[7, 1], [50, 1], [51, 2], [150, 3], [151, 4]]) {
    const http = createHttpStub({ channels })
    assert.deepEqual(
      await resolvePreviewQrTarget(http, appId, { channel: String(id) }),
      { appId, channelId: id, channelName: `channel-${id}`, kind: 'channel' },
    )
    assert.deepEqual(http.requests, Array.from({ length: pages }, (_, page) => `channel?app_id=${appId}&page=${page}`))
  }
})

await test('checks every id before falling back to the original numeric name', async () => {
  const appId = 'com.example.app'
  const channels = makeChannels(50)
  channels[0].name = '0051'
  const http = createHttpStub({ channels })
  assert.deepEqual(
    await resolvePreviewQrTarget(http, appId, { channel: '0051' }),
    { appId, channelId: 1, channelName: '0051', kind: 'channel' },
  )
  assert.deepEqual(http.requests, [
    `channel?app_id=${appId}&page=0`,
    `channel?app_id=${appId}&page=1`,
    `channel?app_id=${appId}&channel=0051`,
  ])
  channels.push({ app_id: appId, id: 51, name: 'beta' })
  const target = await resolvePreviewQrTarget(createHttpStub({ channels }), appId, { target: '0051', type: 'channel' })
  assert.equal(target.channelId, 51)
})

await test('propagates a failed page before the match without trying a name lookup', async () => {
  const http = createHttpStub({ channels: makeChannels(51), failedPage: 1 })
  await assert.rejects(
    () => resolvePreviewQrTarget(http, 'com.example.app', { channel: '51' }),
    /Cannot load channels for com\.example\.app: dropped/,
  )
  assert.deepEqual(http.requests, ['channel?app_id=com.example.app&page=0', 'channel?app_id=com.example.app&page=1'])
})

await test('reports missing ids and sends non-id refs directly to name lookup', async () => {
  for (const ref of ['42', '0', '7x', '9007199254740992']) {
    const http = createHttpStub({ channels: makeChannels(3) })
    await assert.rejects(() => resolvePreviewQrTarget(http, 'com.example.app', { channel: ref }), /not found/)
    const expected = [`channel?app_id=com.example.app&channel=${ref}`]
    if (ref === '42')
      expected.unshift('channel?app_id=com.example.app&page=0')
    assert.deepEqual(http.requests, expected)
  }
})

await test('requires type when positional target is ambiguous', async () => {
  const http = createHttpStub({
    bundles: [{ app_id: 'com.example.app', deleted: false, id: 7, name: 'production' }],
    channels: [{ app_id: 'com.example.app', id: 7, name: 'production' }],
  })

  await assert.rejects(
    () => resolvePreviewQrTarget(http, 'com.example.app', { target: 'production' }),
    /matches both a bundle and a channel/,
  )
  await assert.rejects(
    () => resolvePreviewQrTarget(http, 'com.example.app', { target: '7' }),
    /matches both a bundle and a channel/,
  )
})

await test('rejects QR when app preview is disabled', async () => {
  const http = createHttpStub({
    apps: [{ app_id: 'com.example.app', allow_preview: false }],
  })

  await assert.rejects(
    () => assertAppAllowsPreview(http, 'com.example.app'),
    /Preview is disabled/,
  )
})


await test('builds web preview URLs for bundle and channel targets', () => {
  assert.equal(
    buildPreviewWebUrl({ appId: 'com.example.app', bundleName: '1.2.3', kind: 'bundle', versionId: 42 }),
    'https://42-com-0example-0app.preview.capgo.app/',
  )
  assert.equal(
    buildPreviewWebUrl({ appId: 'com.example.app', channelId: 7, channelName: 'production', kind: 'channel' }, 'dev'),
    'https://c7-com-0example-0app.preview.dev.capgo.app/',
  )
})

await test('can target web preview URLs for QR output', () => {
  const target = { appId: 'com.example.app', bundleName: '1.2.3', kind: 'bundle', versionId: 42 }
  assert.equal(
    resolvePreviewQrOutputValue(target, { webUrl: true }),
    'https://42-com-0example-0app.preview.capgo.app/',
  )
})

await test('renders terminal QR text', async () => {
  const qr = await renderTerminalQrCode('capgo://preview/bundle?appId=com.example.app&versionId=42')
  assert.match(qr, /\n/)
  assert.ok(qr.length > 100)
})

await test('post-upload QR options do not forward the upload channel target', () => {
  assert.deepEqual(
    buildBundleUploadPreviewQrOptions({
      apikey: 'test-key',
      bundle: 'original-bundle-option',
      channel: 'production',
      qrPreview: true,
      apiHost: 'https://example.test/functions/v1',
    }, 'uploaded-bundle'),
    {
      apikey: 'test-key',
      bundle: 'uploaded-bundle',
      apiHost: 'https://example.test/functions/v1',
    },
  )
})

if (failures > 0) {
  console.error(`\n❌ ${failures} preview QR test(s) failed`)
  process.exit(1)
}

console.log('\n✅ Preview QR checks work')
