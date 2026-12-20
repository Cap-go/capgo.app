// The user journey of selfhost/test/e2e.sh, against a running stack: sign up, create an
// organization and an API key as the console does, upload a bundle with the CLI (from this
// checkout), then ask the plugin endpoint for it and download it.
//
//   E2E_PUBLIC_URL  the stack's public URL
//   E2E_CLI_URL     the same proxy on loopback, for the CLI
//   E2E_WORK        an empty scratch directory for the test app

import { spawnSync } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'

const APP_ID = 'com.selfhost.e2e'
const BUNDLE = '1.0.1'
const DEVICE_ID = '00000000-0000-4000-8000-0000000e2e01'
const PLUGIN_VERSION = '7.30.0'
const MARKER = `capgo-selfhost-e2e-${crypto.randomUUID()}`

const publicUrl = requireEnv('E2E_PUBLIC_URL').replace(/\/$/, '')
// The CLI accepts plain HTTP only on loopback (its API key would travel in clear text).
const cliUrl = requireEnv('E2E_CLI_URL').replace(/\/$/, '')
const work = requireEnv('E2E_WORK')
// The built CLI, as published (e2e.sh builds it).
const cli = resolve(import.meta.dir, '../../cli/dist/index.js')

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value)
    throw new Error(`${name} is not set`)
  return value
}

class StepError extends Error {}

/** POSTs JSON and returns the parsed body; a non-2xx answer fails the step with the body. */
async function post<T>(step: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(`${publicUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok)
    throw new StepError(`${step}: POST ${path} answered ${res.status}: ${text.slice(0, 500)}`)
  try {
    return JSON.parse(text) as T
  }
  catch {
    throw new StepError(`${step}: POST ${path} did not answer JSON: ${text.slice(0, 200)}`)
  }
}

function ok(message: string): void {
  writeSync(1, `ok: ${message}\n`)
}

function runCli(step: string, cwd: string, args: readonly string[]): void {
  // Run by this same bun binary (no PATH lookup). Output goes to a file, then to the log: the
  // CLI exits as soon as it fails, which can drop what it wrote to a pipe.
  const logPath = join(work, 'cli.log')
  const logFile = openSync(logPath, 'w')
  const res = spawnSync(process.execPath, [cli, ...args, '--api-host', `${cliUrl}/api`, '--files-host', cliUrl], {
    cwd,
    stdio: ['ignore', logFile, logFile],
    env: { ...process.env, CI: 'true', CAPGO_DISABLE_TELEMETRY: 'true' },
  })
  closeSync(logFile)
  // Synchronous: a failure right after this must not lose the CLI's explanation.
  writeSync(1, readFileSync(logPath))
  if (res.error)
    throw new StepError(`${step}: could not run the CLI: ${res.error.message}`)
  if (res.status !== 0)
    throw new StepError(`${step}: capgo ${args.slice(0, 2).join(' ')} exited ${res.status ?? res.signal}`)
}

function writeApp(dir: string): void {
  const updater = join(dir, 'node_modules/@capgo/capacitor-updater')
  mkdirSync(join(dir, 'dist'), { recursive: true })
  mkdirSync(updater, { recursive: true })
  writeFileSync(join(dir, 'capacitor.config.json'), JSON.stringify({
    appId: APP_ID,
    appName: 'Self-host e2e',
    webDir: 'dist',
    plugins: { CapacitorUpdater: { localApi: `${cliUrl}/api`, localApiFiles: cliUrl } },
  }))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'selfhost-e2e', version: BUNDLE }))
  writeFileSync(join(updater, 'package.json'), JSON.stringify({ name: '@capgo/capacitor-updater', version: PLUGIN_VERSION }))
  writeFileSync(join(dir, 'dist/index.html'), `<!doctype html><title>${MARKER}</title><script src="index.js"></script>`)
  writeFileSync(join(dir, 'dist/index.js'), `CapacitorUpdater.notifyAppReady(); // ${MARKER}\n`)
}

async function main(): Promise<void> {
  const email = `e2e+${Date.now()}@example.com`
  const password = `Aa1!${crypto.randomUUID()}`

  const config = await fetch(`${publicUrl}/config.js`)
  if (!config.ok || !(await config.text()).includes(`${publicUrl}/api`))
    throw new StepError(`console: GET /config.js answered ${config.status} or does not point at ${publicUrl}/api`)
  ok('the proxy serves the console config')

  const signUp = await post<{ session?: { access_token?: string } }>('sign up', '/api/auth/register', {
    email,
    password,
    first_name: 'E2E',
    last_name: 'Selfhost',
    opt_for_newsletters: false,
  })
  if (!signUp.session?.access_token)
    throw new StepError('sign up: no session in the answer')
  ok('sign up returns a session')

  // The same sign-in the console does later, through the proxy's /auth/v1 route.
  const signIn = await post<{ access_token?: string }>('sign in', '/auth/v1/token?grant_type=password', { email, password })
  if (!signIn.access_token)
    throw new StepError('sign in: no access_token in the answer')
  const auth = { Authorization: `Bearer ${signIn.access_token}` }
  ok('sign in through /auth/v1 returns a session')
  // e2e.sh signs in with this again after it changed the database password of GoTrue.
  writeFileSync(join(work, 'sign-in.json'), JSON.stringify({ email, password }))

  const org = await post<{ id?: string }>('create organization', '/api/organization', {
    name: 'Self-host e2e',
    email,
    estimatedMau: 0,
    intent: 'ota',
    developmentEnvironment: 'skipped',
  }, auth)
  if (!org.id)
    throw new StepError('create organization: no id in the answer')
  ok('the organization is created')

  const apikey = await post<{ key?: string }>('create API key', '/api/apikey', {
    name: 'e2e',
    bindings: [{ role_name: 'org_admin', scope_type: 'org', org_id: org.id }],
  }, auth)
  if (!apikey.key)
    throw new StepError('create API key: no key in the answer')
  ok('the API key is created')

  const app = join(work, 'app')
  writeApp(app)
  runCli('add app', app, ['app', 'add', APP_ID, '--name', 'Self-host e2e', '-a', apikey.key])
  ok('the CLI adds the app')
  // --tus: the S3 server is internal, so only uploads through the files Worker can work.
  runCli('upload bundle', app, ['bundle', 'upload', APP_ID, '-a', apikey.key, '-b', BUNDLE, '--channel', 'production', '--tus', '--no-key', '--no-delta', '--ignore-metadata-check'])
  ok('the CLI uploads the bundle (TUS)')
  runCli('make channel default', app, ['channel', 'set', 'production', APP_ID, '--state', 'default', '-a', apikey.key])
  ok('the channel is public')

  const updates = await post<{ version?: string, url?: string, error?: string }>('plugin update', '/api/updates', {
    app_id: APP_ID,
    device_id: DEVICE_ID,
    version_name: '1.0.0',
    version_build: '1.0.0',
    is_emulator: false,
    is_prod: true,
    platform: 'android',
    plugin_version: PLUGIN_VERSION,
    custom_id: '',
    defaultChannel: '',
    version_os: '14',
  })
  if (updates.version !== BUNDLE || !updates.url)
    throw new StepError(`plugin update: expected bundle ${BUNDLE}, got ${JSON.stringify(updates).slice(0, 500)}`)
  if (!updates.url.startsWith(`${publicUrl}/`))
    throw new StepError(`plugin update: the download URL is not on ${publicUrl}: ${updates.url}`)
  ok(`/updates serves bundle ${BUNDLE}`)

  const download = await fetch(updates.url)
  const zip = new Uint8Array(await download.arrayBuffer())
  // A zip starts with "PK"; the bundle is a few hundred bytes of the two files above.
  if (!download.ok || zip[0] !== 0x50 || zip[1] !== 0x4B)
    throw new StepError(`download: GET ${updates.url} answered ${download.status}, ${zip.length} bytes, not a zip`)
  ok(`the bundle downloads through the proxy (${zip.length} bytes)`)
}

try {
  await main()
}
catch (error) {
  writeSync(2, `::error::${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
