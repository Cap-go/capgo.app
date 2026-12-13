#!/usr/bin/env node

import assert from 'node:assert/strict'
import { chdir, cwd } from 'node:process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { consoleHostWebForApiHost, createCapgoClient, defaultApiHost, defaultFileHost, defaultHostWeb, getLocalConfig, getRemoteConfig, getRemoteFileConfig, setCapgoHostOverride, withCapgoHosts } from '../src/utils.ts'
import { CapgoSDK } from '../src/sdk.ts'
import { CliUserError } from '../src/shared/cli-user-error.ts'

const originalFetch = globalThis.fetch
const originalCwd = cwd()
const savedEnv = {
  CAPGO_API_HOST: process.env.CAPGO_API_HOST,
  CAPGO_FILES_HOST: process.env.CAPGO_FILES_HOST,
  CAPGO_TOKEN: process.env.CAPGO_TOKEN,
}
delete process.env.CAPGO_API_HOST
delete process.env.CAPGO_FILES_HOST
delete process.env.CAPGO_TOKEN

const isolatedDir = mkdtempSync(join(tmpdir(), 'capgo-create-capgo-client-'))

try {
  chdir(isolatedDir)
  // The Capgo API is the only backend: an unreachable config endpoint must not block client creation.
  globalThis.fetch = async () => {
    throw new Error('network unavailable')
  }

  const cloud = await createCapgoClient('test-api-key', undefined, true)
  assert.deepEqual(cloud, { apikey: 'test-api-key', apiHost: defaultApiHost, filesHost: defaultFileHost })
  assert.equal('supaHost' in cloud || 'supaAnon' in cloud, false, 'no Supabase coordinates in the client')

  const selfHost = await createCapgoClient('test-api-key', 'https://self.example.com/functions/v1/', true)
  assert.deepEqual(selfHost, {
    apikey: 'test-api-key',
    apiHost: 'https://self.example.com/functions/v1',
    filesHost: 'https://self.example.com/functions/v1',
  }, 'Edge Functions self-host serves files from the same host')

  // Any Capgo backend works (workers, custom domain, local test server); it serves files too.
  const customApi = await createCapgoClient('test-api-key', 'http://127.0.0.1:8787', true)
  assert.deepEqual(customApi, { apikey: 'test-api-key', apiHost: 'http://127.0.0.1:8787', filesHost: 'http://127.0.0.1:8787' })
  // A client keeps its own hosts: nothing process-wide changes.
  assert.equal((await getLocalConfig(true)).hostApi, defaultApiHost)

  // The CLI pins the process (--api-host): files config and uploads hit that backend, never Capgo cloud.
  const requests = []
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), capgkey: init?.headers?.capgkey ?? new Headers(init?.headers).get('capgkey'), redirect: init?.redirect })
    throw new Error('network unavailable')
  }
  process.env.CAPGO_TOKEN = 'saved-cloud-key'
  setCapgoHostOverride({ apiHost: 'http://127.0.0.1:8787' })
  assert.equal((await getLocalConfig(true)).hostFilesApi, 'http://127.0.0.1:8787')
  await getRemoteFileConfig()
  assert.equal(requests[0].url, 'http://127.0.0.1:8787/files/config')
  assert.equal(requests[0].capgkey, null, 'saved key never reaches a custom backend')
  assert.equal(requests[0].redirect, 'manual', 'config probes never follow redirects')
  await getRemoteFileConfig('self-key')
  assert.equal(requests[1].capgkey, 'self-key', 'the caller key is sent instead')

  // CAPGO_FILES_HOST must not split files away from an explicit API host.
  process.env.CAPGO_FILES_HOST = 'https://files.capgo.app'
  assert.equal((await getLocalConfig(true)).hostFilesApi, 'http://127.0.0.1:8787')
  delete process.env.CAPGO_FILES_HOST

  // A scope never inherits the process pin.
  assert.equal(await withCapgoHosts({}, async () => (await getLocalConfig(true)).hostApi), defaultApiHost)
  setCapgoHostOverride({})

  // The China API host gets China console links: console.capgo.app cannot reach its API from China.
  assert.equal((await getLocalConfig(true)).hostWeb, defaultHostWeb)
  setCapgoHostOverride({ apiHost: 'https://api.capgo.com.cn' })
  assert.equal((await getLocalConfig(true)).hostWeb, 'https://console.capgo.com.cn')
  setCapgoHostOverride({ apiHost: 'https://api.example.com' })
  assert.equal((await getLocalConfig(true)).hostWeb, defaultHostWeb)
  setCapgoHostOverride({})
  process.env.CAPGO_API_HOST = 'https://api.capgo.com.cn'
  assert.equal((await getLocalConfig(true)).hostWeb, 'https://console.capgo.com.cn')
  delete process.env.CAPGO_API_HOST
  assert.equal(consoleHostWebForApiHost('https://api.capgo.com.cn', 'https://web.example.com'), 'https://web.example.com')

  // Concurrent clients on different backends keep their own host, key and remote config.
  requests.length = 0
  const [clientA, clientB] = await Promise.all([
    createCapgoClient('key-a', 'http://127.0.0.1:8001', true),
    createCapgoClient('key-b', 'http://127.0.0.1:8002', true),
  ])
  assert.equal(clientA.apiHost, 'http://127.0.0.1:8001')
  assert.equal(clientB.apiHost, 'http://127.0.0.1:8002')
  assert.deepEqual(
    requests.map(request => [request.url, request.capgkey]).sort(),
    [['http://127.0.0.1:8001/private/config', 'key-a'], ['http://127.0.0.1:8002/private/config', 'key-b']],
  )
  // Remote config is cached per host.
  requests.length = 0
  globalThis.fetch = async (url) => {
    requests.push({ url: String(url) })
    return new Response(JSON.stringify({ host: String(url) }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  await withCapgoHosts({ apiHost: 'http://127.0.0.1:8001' }, () => getRemoteConfig(true))
  await withCapgoHosts({ apiHost: 'http://127.0.0.1:8002' }, () => getRemoteConfig(true))
  await withCapgoHosts({ apiHost: 'http://127.0.0.1:8001' }, () => getRemoteConfig(true))
  assert.deepEqual(requests.map(request => request.url), ['http://127.0.0.1:8001/private/config', 'http://127.0.0.1:8002/private/config'])
  // Telemetry passes an abort signal: it still reuses the cached config instead of refetching.
  await withCapgoHosts({ apiHost: 'http://127.0.0.1:8001' }, () => getRemoteConfig(true, new AbortController().signal))
  assert.equal(requests.length, 2, 'a signaled read reuses the cached config')
  // A signaled fetch that succeeds fills the cache for later reads.
  await withCapgoHosts({ apiHost: 'http://127.0.0.1:8003' }, () => getRemoteConfig(true, new AbortController().signal))
  await withCapgoHosts({ apiHost: 'http://127.0.0.1:8003' }, () => getRemoteConfig(true))
  assert.deepEqual(requests.slice(2).map(request => request.url), ['http://127.0.0.1:8003/private/config'])

  // Cached remote config must never overwrite a later client's explicit filesHost.
  requests.length = 0
  const splitA = await createCapgoClient('key-split', 'http://127.0.0.1:8004', true, undefined, 'http://127.0.0.1:9001')
  const splitB = await createCapgoClient('key-split', 'http://127.0.0.1:8004', true, undefined, 'http://127.0.0.1:9002')
  const splitDefault = await createCapgoClient('key-split', 'http://127.0.0.1:8004', true)
  assert.equal(splitA.apiHost, 'http://127.0.0.1:8004')
  assert.equal(splitA.filesHost, 'http://127.0.0.1:9001')
  assert.equal(splitB.apiHost, 'http://127.0.0.1:8004')
  assert.equal(splitB.filesHost, 'http://127.0.0.1:9002')
  assert.equal(splitDefault.apiHost, 'http://127.0.0.1:8004')
  assert.equal(splitDefault.filesHost, 'http://127.0.0.1:8004')
  assert.deepEqual(requests.map(request => request.url), ['http://127.0.0.1:8004/private/config'], 'cache hit reuses remote metadata without leaking filesHost')

  delete process.env.CAPGO_TOKEN
  globalThis.fetch = async () => {
    throw new Error('network unavailable')
  }

  const splitHosts = await createCapgoClient('test-api-key', 'https://api.example.com', true, undefined, 'https://files.example.com')
  assert.equal(splitHosts.apiHost, 'https://api.example.com')
  assert.equal(splitHosts.filesHost, 'https://files.example.com')

  await assert.rejects(() => createCapgoClient('test-api-key', 'http://api.example.com', true), CliUserError)
  setCapgoHostOverride({})

  // Env vars select the backend for tests / CI without flags.
  process.env.CAPGO_API_HOST = 'http://localhost:8787'
  process.env.CAPGO_FILES_HOST = 'http://localhost:8789'
  assert.deepEqual(await createCapgoClient('test-api-key', undefined, true), { apikey: 'test-api-key', apiHost: 'http://localhost:8787', filesHost: 'http://localhost:8789' })
  delete process.env.CAPGO_API_HOST
  delete process.env.CAPGO_FILES_HOST

  setCapgoHostOverride({})
  // A legacy `localSupa` config fails loudly instead of sending the key to Capgo cloud.
  writeFileSync(join(isolatedDir, 'capacitor.config.json'), JSON.stringify({
    appId: 'com.example.legacy',
    appName: 'Legacy',
    webDir: 'dist',
    plugins: { CapacitorUpdater: { localSupa: 'https://legacy.example.com', localSupaAnon: 'anon' } },
  }))
  await assert.rejects(() => createCapgoClient('test-api-key', undefined, true), /`localSupa` in capacitor.config is no longer supported/)
  setCapgoHostOverride({ apiHost: 'https://api.example.com' })
  assert.equal((await createCapgoClient('test-api-key', undefined, true)).apiHost, 'https://api.example.com', 'an explicit --api-host still works')
  setCapgoHostOverride({})

  // `localApi` alone also serves files; it carries the key, so it must use HTTPS.
  const writeUpdaterConfig = updater => writeFileSync(join(isolatedDir, 'capacitor.config.json'), JSON.stringify({
    appId: 'com.example.self',
    appName: 'Self',
    webDir: 'dist',
    plugins: { CapacitorUpdater: updater },
  }))
  writeUpdaterConfig({ localApi: 'https://self.example.com' })
  assert.deepEqual(await createCapgoClient('test-api-key', undefined, true), { apikey: 'test-api-key', apiHost: 'https://self.example.com', filesHost: 'https://self.example.com' })
  writeUpdaterConfig({ localApi: 'https://self.example.com', localApiFiles: 'https://files.self.example.com' })
  assert.equal((await getLocalConfig(true)).hostFilesApi, 'https://files.self.example.com')
  writeUpdaterConfig({ localApi: 'http://api.example.com' })
  await assert.rejects(() => getLocalConfig(true), CliUserError)

  // Concurrent SDK instances on different backends never share hosts or keys.
  writeUpdaterConfig({})
  const sdkRequests = []
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    if (target.startsWith('http://127.0.0.1'))
      sdkRequests.push(`${new URL(target).host} ${new Headers(init?.headers).get('capgkey')}`)
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
  }
  await Promise.all([
    new CapgoSDK({ apikey: 'key-a', apiHost: 'http://127.0.0.1:8001' }).listOrganizations(),
    new CapgoSDK({ apikey: 'key-b', apiHost: 'http://127.0.0.1:8002' }).listOrganizations(),
    new CapgoSDK({ apikey: 'key-c' }).listOrganizations({ apiHost: 'http://127.0.0.1:8003' }),
  ])
  for (const request of sdkRequests) {
    const [host, key] = request.split(' ')
    assert.equal(key, { '127.0.0.1:8001': 'key-a', '127.0.0.1:8002': 'key-b', '127.0.0.1:8003': 'key-c' }[host], request)
  }
  assert.equal(new Set(sdkRequests.map(request => request.split(' ')[0])).size, 3)

  console.log('createCapgoClient host resolution tests passed')
}
finally {
  chdir(originalCwd)
  globalThis.fetch = originalFetch
  setCapgoHostOverride({})
  if (savedEnv.CAPGO_API_HOST === undefined)
    delete process.env.CAPGO_API_HOST
  else
    process.env.CAPGO_API_HOST = savedEnv.CAPGO_API_HOST
  if (savedEnv.CAPGO_FILES_HOST === undefined)
    delete process.env.CAPGO_FILES_HOST
  else
    process.env.CAPGO_FILES_HOST = savedEnv.CAPGO_FILES_HOST
  if (savedEnv.CAPGO_TOKEN === undefined)
    delete process.env.CAPGO_TOKEN
  else
    process.env.CAPGO_TOKEN = savedEnv.CAPGO_TOKEN
  rmSync(isolatedDir, { recursive: true, force: true })
}
