import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import process, { env } from 'node:process'
import { getPlaywrightStripeApiBaseUrl } from './playwright-stripe'
import { getSupabaseStatus, type SupabaseStatus } from './supabase-worktree-status'

const repoRoot = process.cwd()
// Extra worker env for E2E (Stripe emulator, web app URL), appended last by
// scripts/start-cloudflare-workers.sh so it overrides cloudflare_workers/.env.local.
const generatedEnvPath = resolve(repoRoot, '.context/playwright/cloudflare-workers.playwright.env')
// Env of the one Supabase Edge Function left (`triggers`), which serves the non-queue
// wakeups the API worker does not take itself: supabase/functions/.env plus the same overrides.
const sourceTriggersEnvPath = resolve(repoRoot, 'supabase/functions/.env')
const generatedTriggersEnvPath = resolve(repoRoot, '.context/playwright/supabase-triggers.playwright.env')
const workerPortOffset = Number(env.CLOUDFLARE_WORKER_PORT_OFFSET || '0')
const apiWorkerUrl = `http://127.0.0.1:${8787 + workerPortOffset}`

const stripeApiBaseUrl = getPlaywrightStripeApiBaseUrl(env)
const webAppUrl = env.WEBAPP_URL || 'http://localhost:5173'
const backendReadyTimeoutMs = Number(env.PLAYWRIGHT_BACKEND_TIMEOUT_MS || '360000')
// Comma-separated Supabase services to skip (`supabase start -x`). CI skips the ones E2E
// never touches so a cold runner pulls fewer images before the stack is healthy.
const supabaseStartExclude = env.PLAYWRIGHT_SUPABASE_EXCLUDE?.trim()

const overriddenEnv = [
  ['ENV', env.ENV || 'local'],
  ['STRIPE_SECRET_KEY', env.STRIPE_SECRET_KEY || 'sk_test_emulator'],
  ['STRIPE_SECRET_KEY_US', env.STRIPE_SECRET_KEY_US || env.STRIPE_SECRET_KEY || 'sk_test_emulator'],
  ['STRIPE_API_BASE_URL', stripeApiBaseUrl],
  ['STRIPE_WEBHOOK_SECRET', env.STRIPE_WEBHOOK_SECRET || 'testsecret'],
  ['STRIPE_WEBHOOK_SECRET_US', env.STRIPE_WEBHOOK_SECRET_US || env.STRIPE_WEBHOOK_SECRET || 'testsecret'],
  ['WEBAPP_URL', webAppUrl],
] as const

function upsertEnvValue(content: string, key: string, value: string): string {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matcher = new RegExp(`^${escapedKey}=.*$`, 'm')
  const line = `${key}=${value}`

  if (matcher.test(content))
    return content.replace(matcher, line)

  return content.endsWith('\n') || content.length === 0
    ? `${content}${line}\n`
    : `${content}\n${line}\n`
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function hasHealthySupabaseApi(status: SupabaseStatus | null) {
  return Boolean(
    status?.API_URL
    && (status?.ANON_KEY || status?.PUBLISHABLE_KEY)
    && (status?.SERVICE_ROLE_KEY || status?.SECRET_KEY),
  )
}

function stopSupabase() {
  spawnSync('bun', ['run', 'supabase:stop'], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
  })
}

function stopExistingPlaywrightBackend() {
  for (const marker of ['cloudflare-workers.playwright.env', 'supabase-triggers.playwright.env']) {
    spawnSync('pkill', ['-f', marker], {
      cwd: repoRoot,
      stdio: 'ignore',
      env: process.env,
    })
  }
}

async function resetSupabaseDb() {
  const maxAttempts = 3

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const resetResult = spawnSync('bun', ['run', 'supabase:db:reset'], {
      cwd: repoRoot,
      stdio: 'inherit',
      env: process.env,
    })

    if ((resetResult.status ?? 1) === 0)
      return

    stopSupabase()

    if (attempt === maxAttempts)
      process.exit(resetResult.status ?? 1)

    await sleep(attempt * 2000)
    await ensureSupabaseStarted()
  }
}

async function ensureSupabaseStarted() {
  const maxAttempts = 4

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (hasHealthySupabaseApi(getSupabaseStatus()))
      return

    const startResult = spawnSync('bun', ['run', 'supabase:start', ...(supabaseStartExclude ? ['-x', supabaseStartExclude] : [])], {
      cwd: repoRoot,
      stdio: 'inherit',
      env: process.env,
    })

    if ((startResult.status ?? 1) === 0 && hasHealthySupabaseApi(getSupabaseStatus()))
      return

    stopSupabase()

    if (attempt === maxAttempts)
      process.exit(startResult.status ?? 1)

    await sleep(attempt * 2000)
  }
}

// The queue backlog seed.sql leaves would start running on the Queue DOs as soon as the
// workers boot, and on direct connections that burst can use up Postgres' connection slots
// while the tests start. CI empties it first (scripts/quiesce-test-scheduler.ts).
function quiesceTestScheduler() {
  const result = spawnSync('bun', ['scripts/supabase-worktree.ts', 'with-env', 'bun', 'scripts/quiesce-test-scheduler.ts'], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
  })
  if ((result.status ?? 1) !== 0)
    process.exit(result.status ?? 1)
}

async function waitForBackendReady(timeoutMs: number) {
  // The console's first paint goes through /private/config and the console
  // query routes, so warm them too instead of only the `ok` probe.
  const supabaseApiUrl = getSupabaseStatus()?.API_URL
  if (!supabaseApiUrl)
    throw new Error('Supabase API URL is unknown: cannot wait for the triggers function')
  const targetUrls = [
    `${apiWorkerUrl}/ok`,
    `${apiWorkerUrl}/private/config`,
    `${supabaseApiUrl.replace(/\/$/, '')}/functions/v1/triggers/health`,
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
        // Keep polling until wrangler and the edge runtime serve requests.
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

let triggersEnvContent = existsSync(sourceTriggersEnvPath) ? readFileSync(sourceTriggersEnvPath, 'utf8') : ''
for (const [key, value] of overriddenEnv) {
  // The edge runtime runs in Docker, where the host's loopback Stripe emulator is host.docker.internal.
  const triggersValue = key === 'STRIPE_API_BASE_URL'
    ? value.replace(/^http:\/\/(?:127\.0\.0\.1|localhost)(?=[:/]|$)/, 'http://host.docker.internal')
    : value
  triggersEnvContent = upsertEnvValue(triggersEnvContent, key, triggersValue)
}
// Passing --env-file skips supabase-worktree's buildFunctionsEnvFile, which sets this for
// every other local `functions serve`. Without it, GoTrue calls refuse the local stack.
triggersEnvContent = upsertEnvValue(triggersEnvContent, 'ENV_NAME', 'capgo_api-local')

mkdirSync(dirname(generatedEnvPath), { recursive: true })
writeFileSync(generatedEnvPath, envFileContent)
writeFileSync(generatedTriggersEnvPath, triggersEnvContent)

stopExistingPlaywrightBackend()
await ensureSupabaseStarted()

// Playwright E2E expects the seeded schema helpers and deterministic fixture data.
if (!env.SKIP_SUPABASE_DB_RESET) {
  await resetSupabaseDb()
  await ensureSupabaseStarted()
}

if (env.PLAYWRIGHT_QUIESCE_SCHEDULER === 'true')
  quiesceTestScheduler()

const children = [
  spawn('./scripts/start-cloudflare-workers.sh', [], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: { ...process.env, CLOUDFLARE_WORKERS_EXTRA_ENV_FILE: generatedEnvPath },
  }),
  spawn('bun', ['scripts/supabase-worktree.ts', 'functions', 'serve', '--env-file', generatedTriggersEnvPath], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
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

// Either process exiting ends the backend: stop the other one and exit the same way.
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
