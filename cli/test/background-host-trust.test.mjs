import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'bun:test'
import { isTrustedOnboardingApiHost } from '../src/onboarding/background-api.ts'

const workerUrl = new URL('../dist/onboarding-worker.js', import.meta.url).href

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
}

async function runWorker(workerData) {
  const child = spawn('node', ['--input-type=module', '-e', `
    import { Worker } from 'node:worker_threads'
    const worker = new Worker(new URL(${JSON.stringify(workerUrl)}), {
      workerData: ${JSON.stringify(workerData)}, stdout: true, stderr: true, execArgv: []
    })
    worker.on('error', () => { process.exitCode = 1 })
    worker.on('exit', code => { process.exitCode = code })
  `], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, CAPGO_DISABLE_TELEMETRY: '', CAPGO_DISABLE_POSTHOG: '', CAPGO_TRUSTED_API_ORIGINS: '' },
  })
  let errors = ''
  child.stderr.on('data', chunk => { errors += chunk })
  const timeout = setTimeout(() => child.kill(), 10_000)
  try {
    const [code, signal] = await once(child, 'close')
    assert.equal(signal, null, 'worker did not finish its bounded reporting')
    assert.equal(code, 0, errors)
  }
  finally {
    clearTimeout(timeout)
  }
}

test('background API requests require both explicit destination trust and safe transport', () => {
  assert.equal(isTrustedOnboardingApiHost('https://api.capgo.app', {}, []), true)
  assert.equal(isTrustedOnboardingApiHost('https://api.capgo.app.example.com', {}, []), false)
  assert.equal(isTrustedOnboardingApiHost('https://api.capgo.app:8443', {}, []), false)
  assert.equal(isTrustedOnboardingApiHost('https://self-host.example.com/api', {}, []), false)
  assert.equal(isTrustedOnboardingApiHost('https://self-host.example.com/api', {}, ['https://self-host.example.com']), true)
  assert.equal(isTrustedOnboardingApiHost('http://self-host.example.com', {}, ['http://self-host.example.com']), false)
  assert.equal(isTrustedOnboardingApiHost('http://self-host.example.com/functions/v1', { apiHost: 'http://self-host.example.com/functions/v1' }, []), false)
  assert.equal(isTrustedOnboardingApiHost('https://self-host.example.com/functions/v1', { apiHost: 'https://self-host.example.com/functions/v1' }, []), true)
  assert.equal(isTrustedOnboardingApiHost('https://other.example.com', { apiHost: 'https://self-host.example.com/functions/v1' }, []), false)
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const origin = `http://${host}:12345`
    assert.equal(isTrustedOnboardingApiHost(origin, {}, []), false)
    assert.equal(isTrustedOnboardingApiHost(origin, {}, [origin]), true)
    assert.equal(isTrustedOnboardingApiHost(origin, {}, [`${origin}/path`]), false)
  }
  for (const host of ['not-a-url', 'ftp://localhost', 'http://user:password@localhost', 'https://api.capgo.app?query=1', 'https://api.capgo.app#fragment'])
    assert.equal(isTrustedOnboardingApiHost(host, {}, [host]), false)
})

test('coordinator sends no credentials to untrusted hosts or across redirects', async () => {
  const requests = []
  const forwarded = []
  let redirect = false
  const destination = createServer((request, response) => {
    forwarded.push(request.method)
    response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}')
  })
  const server = createServer((request, response) => {
    requests.push(request.method)
    request.resume()
    request.on('end', () => {
      if (redirect)
        response.writeHead(307, { Location: `http://127.0.0.1:${destination.address().port}${request.url}` }).end()
      else
        response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}')
    })
  })
  for (const listener of [server, destination]) {
    listener.listen(0, '127.0.0.1')
    await once(listener, 'listening')
  }
  const api = `http://127.0.0.1:${server.address().port}`
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'capgo-ready-')))
  try {
    write(join(dir, 'package.json'), { name: 'example-mobile', dependencies: { '@capgo/capacitor-updater': 'catalog:' } })
    write(join(dir, 'node_modules/@capgo/capacitor-updater/package.json'), { name: '@capgo/capacitor-updater', version: '8.0.0' })
    write(join(dir, 'capacitor.config.json'), { appId: 'com.example.ready', appName: 'Example', webDir: 'output', plugins: { CapacitorUpdater: { localApi: api } } })
    write(join(dir, 'src/main.ts'), "import { CapacitorUpdater } from '@capgo/capacitor-updater'; CapacitorUpdater.notifyAppReady()")
    const workerData = { cwd: dir, command: 'app list', apikey: 'fake-api-key' }
    await runWorker(workerData)
    assert.deepEqual(requests, [], 'untrusted project config must not receive the API key')
    await runWorker({ ...workerData, apiHost: `${api}/functions/v1` })
    assert.equal(requests.filter(method => method === 'PUT').length, 2, 'explicit CLI self-host selection should still work')
    requests.length = 0
    redirect = true
    await runWorker({ ...workerData, apiHost: `${api}/functions/v1` })
    assert.ok(requests.length > 0)
    assert.deepEqual(forwarded, [], 'credentials must never follow a redirect')
  }
  finally {
    for (const listener of [server, destination]) {
      listener.closeAllConnections()
      listener.close()
    }
    rmSync(dir, { recursive: true, force: true })
  }
}, 20_000)
