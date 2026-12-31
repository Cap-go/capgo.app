// Post-deploy check: plugin hosts must route /files/read/attachments/* to the
// files Worker. When the plugin_load_balancer snippet stops doing it, these
// requests reach a plugin Worker, which has no /files route and answers 404.
import process from 'node:process'

export const SMOKE_HOSTS = ['plugin.capgo.app', 'updater.capgo.com.cn']
// Public bundle of Capgo's own demo app.
export const SMOKE_PATH = '/files/read/attachments/orgs/ab7eb787-1715-429f-9594-99c2660c2d40/apps/ee.forgr.capacitor_go/32.8.3.zip'

const FILES_WORKER = 'capgo_files-prod'
const MAX_ATTEMPTS = 5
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

function isFilesWorkerResponse(response: Response): boolean {
  // The Worker reports `<env name>-<Capgo version>`.
  const source = response.headers.get('x-worker-source') ?? ''
  return (response.status === 200 || response.status === 206)
    && (source === FILES_WORKER || source.startsWith(`${FILES_WORKER}-`))
}

async function checkHost(host: string, deps: SmokeDeps): Promise<boolean> {
  let failure = ''
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1)
      await deps.sleep(RETRY_DELAY_MS)
    try {
      const response = await deps.fetch(`https://${host}${SMOKE_PATH}`, {
        headers: { Range: 'bytes=0-1023' },
        // A redirect to the files host would hide broken routing.
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      // Only the status and headers matter; never download a full 200 body.
      await response.body?.cancel()
      if (isFilesWorkerResponse(response)) {
        deps.log(`OK ${host}: ${response.status} from ${response.headers.get('x-worker-source')} (attempt ${attempt})`)
        return true
      }
      const headers = [...response.headers].map(([name, value]) => `  ${name}: ${value}`).join('\n')
      failure = `status ${response.status}, response headers:\n${headers}`
    }
    catch (error) {
      failure = `no response: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`
    }
  }
  deps.error(`FAILED ${host}${SMOKE_PATH} after ${MAX_ATTEMPTS} attempts, last ${failure}`)
  return false
}

/** Checks every host, so one failure never hides another. True when all pass. */
export async function smokeFilesRouting(deps: SmokeDeps = defaultDeps): Promise<boolean> {
  const results = await Promise.all(SMOKE_HOSTS.map(host => checkHost(host, deps)))
  return results.every(Boolean)
}

if (import.meta.main)
  process.exitCode = await smokeFilesRouting() ? 0 : 1
