// Post-deploy check: /files requests on plugin hosts must reach the files Worker.
// - plugin.capgo.app has its own files Worker route, behind plugin_load_balancer.
// - updater.capgo.com.cn has none: the snippet must rewrite its /files requests.
//   Without that rewrite they reach a plugin Worker, which has no /files, and 404.
import process from 'node:process'

export const SMOKE_HOSTS = ['plugin.capgo.app', 'updater.capgo.com.cn']

// A real bundle of Capgo's own demo app. It has outlived the app's retention, most
// likely because a channel points at it. If it is ever deleted, this check fails
// with a 404 from capgo_files-prod: point it at another long-lived bundle.
export const SMOKE_PATH = '/files/read/attachments/orgs/ab7eb787-1715-429f-9594-99c2660c2d40/apps/ee.forgr.capacitor_go/12.103.0.zip'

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

/** Null when the files Worker served the bundle, else what happened instead. */
async function probe(host: string, deps: SmokeDeps): Promise<string | null> {
  try {
    const response = await deps.fetch(`https://${host}${SMOKE_PATH}`, {
      headers: { Range: 'bytes=0-1023' },
      // A redirect to the files host would hide broken routing.
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    // Only the status and headers matter; never download a full 200 body.
    await response.body?.cancel()
    // The Worker reports `<env name>-<Capgo version>`.
    const source = response.headers.get('x-worker-source') ?? ''
    if ((response.status === 200 || response.status === 206) && (source === FILES_WORKER || source.startsWith(`${FILES_WORKER}-`)))
      return null
    const headers = [...response.headers].map(([name, value]) => `  ${name}: ${value}`).join('\n')
    return `status ${response.status}, response headers:\n${headers}`
  }
  catch (error) {
    return `no response, ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`
  }
}

async function checkHost(host: string, deps: SmokeDeps): Promise<boolean> {
  let passes = 0
  let lastFailure = ''
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1)
      await deps.sleep(RETRY_DELAY_MS)
    const failure = await probe(host, deps)
    if (failure !== null) {
      passes = 0
      lastFailure = `attempt ${attempt}: ${failure}`
    }
    else if (++passes === REQUIRED_PASSES) {
      deps.log(`OK ${host}: bundle served by ${FILES_WORKER} (${attempt} attempts)`)
      return true
    }
  }
  deps.error(`FAILED ${host}${SMOKE_PATH}: no ${REQUIRED_PASSES} good attempts in a row out of ${MAX_ATTEMPTS}. Last failure, ${lastFailure}`)
  return false
}

/** Checks every host, so one failure never hides another. True when all pass. */
export async function smokeFilesRouting(deps: SmokeDeps = defaultDeps): Promise<boolean> {
  const results = await Promise.all(SMOKE_HOSTS.map(host => checkHost(host, deps)))
  return results.every(Boolean)
}

if (import.meta.main)
  process.exitCode = await smokeFilesRouting() ? 0 : 1
