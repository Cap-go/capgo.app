/**
 * Runs the real near worker (ROLE=near) or the real EU plugin worker (ROLE=eu)
 * in workerd, with delays, hangs and failures put in front of its bindings.
 * GET/POST /__test controls it (tests/fixtures/plugin-near/harness.ts).
 */
import type { NearEnv } from '../../../cloudflare_workers/plugin/near.ts'
import near from '../../../cloudflare_workers/plugin/near.ts'
import { resetNearPauses } from '../../../cloudflare_workers/plugin/nearAnswer.ts'
import plugin from '../../../cloudflare_workers/plugin/index.ts'
import { resetPluginStateMemory } from '../../../backend/functions/_backend/plugin_runtime/utils/pluginState.ts'

export interface Faults {
  /** Milliseconds before each operation, or `hang` / `throw`. */
  kv?: number | 'hang' | 'throw'
  r2?: number | 'hang' | 'throw'
  cacheMatch?: number | 'hang' | 'throw'
  cachePut?: number | 'hang' | 'throw'
  /** Way to the EU worker and back. */
  euRequest?: number | 'hang' | 'throw'
  euResponse?: number
  /** Answer of the EU worker instead of its own. */
  euStatus?: number
  /** Headers set on the EU worker's answer; empty removes one. */
  euHeaders?: Record<string, string>
}

let faults: Faults = {}
let writes: { binding: string, value: unknown }[] = []
let calls: Record<string, number> = {}
const tagged = new Map<string, Set<string>>()
const cached = new Set<string>()

/** Milliseconds the clock runs ahead, to get past a pause. */
let skew = 0
const now = Date.now.bind(Date)
Date.now = () => now() + skew
/** Long deadlines pass twenty times faster. */
const startTimer = globalThis.setTimeout
globalThis.setTimeout = ((run: () => void, ms = 0) => startTimer(run, ms >= 10_000 ? ms / 20 : ms)) as typeof setTimeout

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function inject(name: string, fault: number | 'hang' | 'throw' | undefined) {
  calls[name] = (calls[name] ?? 0) + 1
  if (fault === 'throw')
    throw new Error(`injected ${name} failure`)
  if (fault === 'hang') {
    // workerd cancels a request it can prove will never finish, so this one polls.
    const run = runs
    while (run === runs)
      await sleep(25)
    throw new Error(`${name} hung until the next test`)
  }
  if (fault)
    await sleep(fault)
}

/** Background work of one test must not fill the caches of the next. */
let runs = 0
let pending = 0
function tracked(ctx: ExecutionContext) {
  return {
    waitUntil: (work: Promise<unknown>) => {
      pending++
      ctx.waitUntil(Promise.resolve(work).catch(() => undefined).finally(() => pending--))
    },
    passThroughOnException: () => undefined,
  }
}

const real = (caches as unknown as { default: Cache }).default
let role = ''
/** Both workers run in one runtime here; in production each data center has its own cache. */
const ownKey = (key: Request | string) => {
  const url = new URL(typeof key === 'string' ? key : key.url)
  url.searchParams.set('__role', role)
  return url.href
}
Object.defineProperty(globalThis, 'caches', {
  value: {
    default: {
      match: async (key: Request) => {
        await inject('cache.match', faults.cacheMatch)
        return real.match(ownKey(key))
      },
      put: async (key: Request, response: Response) => {
        await inject('cache.put', faults.cachePut)
        for (const tag of response.headers.get('Cache-Tag')?.split(',') ?? [])
          tagged.set(tag, (tagged.get(tag) ?? new Set()).add(ownKey(key)))
        cached.add(ownKey(key))
        return real.put(ownKey(key), response)
      },
      delete: (key: Request) => real.delete(ownKey(key)),
    },
  },
})

function delayedGet<T extends { get: (...args: never[]) => Promise<unknown> }>(name: 'kv' | 'r2', binding: T) {
  return {
    get: async (...args: never[]) => {
      peak = Math.max(peak, ++reading)
      try {
        await inject(name, faults[name])
        return await binding.get(...args)
      }
      finally {
        reading--
      }
    },
  }
}

function recorder(binding: string) {
  return { writeDataPoint: (value: unknown) => { writes.push({ binding, value }) } }
}

/** Most reads of one kind in flight at once. */
let peak = 0
let reading = 0

interface TestEnv extends NearEnv {
  ROLE: 'near' | 'eu'
  PLUGIN_STATE: KVNamespace
  PLUGIN_STATE_POINTERS: R2Bucket
}

async function control(request: Request) {
  const command = await request.json() as { faults?: Faults, reset?: boolean, purge?: string, skew?: number }
  if (command.reset) {
    runs++
    faults = {}
    for (let waited = 0; pending > 0 && waited < 3000; waited += 10)
      await sleep(10)
    writes = []
    calls = {}
    peak = 0
    skew = 0
    await Promise.all([...cached].map(url => real.delete(url)))
    cached.clear()
    tagged.clear()
    resetPluginStateMemory()
    resetNearPauses()
  }
  if (command.purge) {
    await Promise.all([...tagged.get(command.purge) ?? []].map(url => real.delete(url)))
    tagged.delete(command.purge)
  }
  skew = command.skew ?? skew
  if (command.faults)
    faults = command.faults
  return Response.json({ writes, calls, peak })
}

export default {
  async fetch(request: Request, env: TestEnv, ctx: ExecutionContext) {
    role = env.ROLE
    if (new URL(request.url).pathname === '/__test')
      return control(request)
    const bindings = { ...env, PLUGIN_STATE: delayedGet('kv', env.PLUGIN_STATE), PLUGIN_STATE_POINTERS: delayedGet('r2', env.PLUGIN_STATE_POINTERS) }
    if (env.ROLE === 'eu') {
      const queue = { get: async () => null, put: async (key: string) => { writes.push({ binding: 'PLUGIN_NOTIFICATION_QUEUE', value: key }) } }
      const datasets = Object.fromEntries(['DEVICE_USAGE', 'BANDWIDTH_USAGE', 'VERSION_USAGE', 'APP_LOG', 'APP_LOG_EXTERNAL', 'DEVICE_INFO'].map(name => [name, recorder(name)]))
      writes.push({ binding: 'request', value: { ip: request.headers.get('cf-connecting-ip'), colo: request.cf?.colo, asn: request.cf?.asn, url: request.url } })
      return plugin.fetch(request, { ...bindings, ...datasets, PLUGIN_NOTIFICATION_QUEUE: queue, CHANNEL_SELF_STORE: { get: async () => null } } as never, tracked(ctx) as never)
    }
    const eu = {
      fetch: async (forwarded: Request) => {
        await inject('eu', faults.euRequest)
        const response = await env.PLUGIN_EU.fetch(forwarded)
        await sleep(faults.euResponse ?? 0)
        if (!faults.euStatus && !faults.euHeaders)
          return response
        const headers = new Headers(response.headers)
        for (const [name, value] of Object.entries(faults.euHeaders ?? {}))
          value ? headers.set(name, value) : headers.delete(name)
        return new Response(faults.euStatus ? '{"error":"injected"}' : response.body, { status: faults.euStatus ?? response.status, headers })
      },
    }
    // The path of today: straight to the EU worker, without the near worker.
    if (request.headers.has('x-test-today'))
      return eu.fetch(request)
    return near.fetch(request as never, { ...bindings, PLUGIN_EU: eu, PLUGIN_NEAR_RESULTS: recorder('PLUGIN_NEAR_RESULTS') } as never, tracked(ctx) as never)
  },
}
