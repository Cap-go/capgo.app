// Post-deploy check: /files requests on plugin hosts must reach the files Worker.
// - plugin.capgo.app has its own files Worker route, behind plugin_load_balancer.
// - updater.capgo.com.cn has none: the snippet must rewrite its /files requests.
//   Without that rewrite they reach a plugin Worker, which has no /files, and 404.
import process from 'node:process'

export const SMOKE_HOSTS = ['plugin.capgo.app', 'updater.capgo.com.cn']

// Nothing here depends on a stored bundle: retention deletes old ones, and asking
// /updates for the live one depends on channel settings and records a device.
export const SMOKE_PROBES = [
  // The files Worker's own health route.
  { path: '/files/ok', status: 200 },
  // The bundle read path, with a name that never exists. The 404 must come from
  // the files Worker: during an outage a plugin Worker sends it.
  { path: '/files/read/attachments/orgs/ab7eb787-1715-429f-9594-99c2660c2d40/apps/ee.forgr.capacitor_go/routing-smoke-check.zip', status: 404 },
]

const FILES_WORKER = 'capgo_files-prod'
const MAX_ATTEMPTS = 5
// One good answer can still come from the previous snippet while the new one propagates.
const REQUIRED_PASSES = 2
const RETRY_DELAY_MS = 5_000
const REQUEST_TIMEOUT_MS = 10_000

export interface SmokeDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  sleep: (ms: number) => Promise<void>
  log: (message: string) => void
  error: (message: string) => void
}

const defaultDeps: SmokeDeps = {
  fetch: (url, init) => fetch(url, init),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  log: message => console.log(message),
  error: message => console.error(message),
}

/** Null when the files Worker answered as expected, else what happened instead. */
async function probe(host: string, { path, status }: typeof SMOKE_PROBES[number], deps: SmokeDeps): Promise<string | null> {
  try {
    const response = await deps.fetch(`https://${host}${path}`, {
      // A redirect to the files host would hide broken routing.
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    await response.body?.cancel()
    // The Worker reports `<env name>-<Capgo version>`.
    const source = response.headers.get('x-worker-source') ?? ''
    if (response.status === status && (source === FILES_WORKER || source.startsWith(`${FILES_WORKER}-`)))
      return null
    const headers = [...response.headers].map(([name, value]) => `    ${name}: ${value}`).join('\n')
    return `  ${path}: status ${response.status}, expected ${status} from ${FILES_WORKER}, response headers:\n${headers}`
  }
  catch (error) {
    return `  ${path}: no response, ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`
  }
}

async function checkHost(host: string, deps: SmokeDeps): Promise<boolean> {
  let passes = 0
  let lastFailure = ''
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1)
      await deps.sleep(RETRY_DELAY_MS)
    const results = await Promise.all(SMOKE_PROBES.map(target => probe(host, target, deps)))
    const failures = results.filter(result => result !== null)
    if (failures.length) {
      passes = 0
      lastFailure = `attempt ${attempt}:\n${failures.join('\n')}`
    }
    else if (++passes === REQUIRED_PASSES) {
      deps.log(`OK ${host}: /files reaches ${FILES_WORKER} (${attempt} attempts)`)
      return true
    }
  }
  deps.error(`FAILED ${host}: no ${REQUIRED_PASSES} good attempts in a row out of ${MAX_ATTEMPTS}. Last failure, ${lastFailure}`)
  return false
}

/** Checks every host, so one failure never hides another. True when all pass. */
export async function smokeFilesRouting(deps: SmokeDeps = defaultDeps): Promise<boolean> {
  const results = await Promise.all(SMOKE_HOSTS.map(host => checkHost(host, deps)))
  return results.every(Boolean)
}

if (import.meta.main)
  process.exitCode = await smokeFilesRouting() ? 0 : 1
