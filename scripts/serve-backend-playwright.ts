import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import process, { env } from 'node:process'
import { getLocalDbConfig, localDbUrl } from './local-db'
import { localStackEnv, runningGotrueJwtKeys } from './local-stack-env'
import { getPlaywrightStripeApiBaseUrl } from './playwright-stripe'

const repoRoot = process.cwd()
// Extra worker env for E2E (Stripe emulator, web app URL), appended last by
// scripts/start-cloudflare-workers.sh so it overrides cloudflare_workers/.env.local.
const generatedEnvPath = resolve(repoRoot, '.context/playwright/cloudflare-workers.playwright.env')
const workerPortOffset = Number(env.CLOUDFLARE_WORKER_PORT_OFFSET || '0')
const apiWorkerUrl = `http://127.0.0.1:${8787 + workerPortOffset}`

const stripeApiBaseUrl = getPlaywrightStripeApiBaseUrl(env)
const webAppUrl = env.WEBAPP_URL || 'http://localhost:5173'
const backendReadyTimeoutMs = Number(env.PLAYWRIGHT_BACKEND_TIMEOUT_MS || '360000')
// Postgres, GoTrue and its /auth/v1 gateway (scripts/local-db.ts); tests and Workers get the
// URLs and keys `supabase status` used to give.
const localDbConfig = getLocalDbConfig(repoRoot)

const overriddenEnv = [
  ['ENV', env.ENV || 'local'],
  ['STRIPE_SECRET_KEY', env.STRIPE_SECRET_KEY || 'sk_test_emulator'],
  ['STRIPE_SECRET_KEY_US', env.STRIPE_SECRET_KEY_US || env.STRIPE_SECRET_KEY || 'sk_test_emulator'],
  ['STRIPE_API_BASE_URL', stripeApiBaseUrl],
  ['STRIPE_WEBHOOK_SECRET', env.STRIPE_WEBHOOK_SECRET || 'testsecret'],
  ['STRIPE_WEBHOOK_SECRET_US', env.STRIPE_WEBHOOK_SECRET_US || env.STRIPE_WEBHOOK_SECRET || 'testsecret'],
  ['WEBAPP_URL', webAppUrl],
] as const

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function stopExistingPlaywrightBackend() {
  spawnSync('pkill', ['-f', 'cloudflare-workers.playwright.env'], {
    cwd: repoRoot,
    stdio: 'ignore',
    env: process.env,
  })
}

function runOrExit(args: string[], extraEnv: Record<string, string> = {}) {
  const result = spawnSync('bun', args, { cwd: repoRoot, stdio: 'inherit', env: { ...process.env, ...extraEnv } })
  if ((result.status ?? 1) !== 0)
    process.exit(result.status ?? 1)
}

// Playwright E2E expects the seeded schema helpers and deterministic fixture data, so by
// default the stack starts from a fresh database. `up` is a no-op on running containers and
// `provision` applies only what is missing, so SKIP_SUPABASE_DB_RESET reuses a running stack.
function ensureStack() {
  if (!env.SKIP_SUPABASE_DB_RESET)
    runOrExit(['scripts/local-db.ts', 'down'])
  runOrExit(['scripts/local-db.ts', 'up', '--auth'])
  runOrExit(['scripts/local-db.ts', 'provision'])
}

// The queue backlog seed.sql leaves would start running on the Queue DOs as soon as the
// workers boot, and on direct connections that burst can use up Postgres' connection slots
// while the tests start. CI empties it first (scripts/quiesce-test-scheduler.ts).
function quiesceTestScheduler(stackEnv: Record<string, string>) {
  runOrExit(['scripts/quiesce-test-scheduler.ts'], stackEnv)
}

async function waitForBackendReady(timeoutMs: number) {
  // The console's first paint goes through /private/config and the console
  // query routes, so warm them too instead of only the `ok` probe.
  const targetUrls = [
    `${apiWorkerUrl}/ok`,
    `${apiWorkerUrl}/private/config`,
  ]
  const startedAt = Date.now()

  for (const targetUrl of targetUrls) {
    let ready = false
    while (!ready && Date.now() - startedAt < timeoutMs) {
      try {
        const response = await fetch(targetUrl)
        ready = response.ok
      }
      catch {
        // Keep polling until wrangler serves requests.
      }
      if (!ready)
        await sleep(1000)
    }
    if (!ready)
      throw new Error(`Timed out waiting for the backend at ${targetUrl}`)
  }
}

async function stopChildProcess(child: ReturnType<typeof spawn>, signal: NodeJS.Signals = 'SIGTERM') {
  if (child.exitCode !== null)
    return

  const exitPromise = new Promise<void>((resolve) => {
    child.once('exit', () => resolve())
  })

  child.kill(signal)
  await Promise.race([
    exitPromise,
    sleep(5000).then(() => {
      if (child.exitCode === null)
        child.kill('SIGKILL')
      return exitPromise
    }),
  ])
}

const envFileContent = overriddenEnv.map(([key, value]) => `${key}=${value}\n`).join('')

mkdirSync(dirname(generatedEnvPath), { recursive: true })
writeFileSync(generatedEnvPath, envFileContent)

stopExistingPlaywrightBackend()
ensureStack()
// After ensureStack: `db:up -- --auth` gives GoTrue a new signing key, which the local
// GoTrue Worker needs to swap the service key.
const stackEnv = localStackEnv(localDbUrl(localDbConfig), localDbConfig.authPort, runningGotrueJwtKeys(localDbConfig))

if (env.PLAYWRIGHT_QUIESCE_SCHEDULER === 'true')
  quiesceTestScheduler(stackEnv)

const children = [
  spawn('./scripts/start-cloudflare-workers.sh', [], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: { ...process.env, ...stackEnv, CLOUDFLARE_WORKERS_EXTRA_ENV_FILE: generatedEnvPath },
  }),
]

let childrenStarted = false

try {
  await waitForBackendReady(backendReadyTimeoutMs)
  childrenStarted = true
}
finally {
  if (!childrenStarted)
    await Promise.all(children.map(child => stopChildProcess(child)))
}

if (env.PLAYWRIGHT_READY_FILE) {
  mkdirSync(dirname(env.PLAYWRIGHT_READY_FILE), { recursive: true })
  writeFileSync(env.PLAYWRIGHT_READY_FILE, 'ready\n')
}

const signalHandlers = new Map<NodeJS.Signals, () => void>()

function forwardSignal(signal: NodeJS.Signals) {
  const handler = () => {
    for (const child of children)
      child.kill(signal)
  }
  signalHandlers.set(signal, handler)
  process.on(signal, handler)
}

forwardSignal('SIGINT')
forwardSignal('SIGTERM')

// The Workers exiting ends the backend, the same way.
for (const child of children) {
  child.on('exit', async (code, signal) => {
    await Promise.all(children.filter(other => other !== child).map(other => stopChildProcess(other)))
    if (signal) {
      for (const [registeredSignal, handler] of signalHandlers)
        process.off(registeredSignal, handler)
      process.kill(process.pid, signal)
      return
    }
    process.exit(code ?? 0)
  })
}
