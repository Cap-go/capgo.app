#!/usr/bin/env bun
/**
 * Controls the optional near worker (cloudflare_workers/plugin/near.ts,
 * docs/plugin-near-worker.md).
 *
 *   bun scripts/plugin-near.ts answer <off|shadow|shadow:N%|N%|on> [--dry-run]
 *   bun scripts/plugin-near.ts probe [--dry-run]
 *   bun scripts/plugin-near.ts route <on|off> [--dry-run]
 *   bun scripts/plugin-near.ts guard [--dry-run]
 *
 * `answer` sets its PLUGIN_NEAR_ANSWER secret (unset = off, a plain pass-through).
 * `probe` gives it plugin-near.capgo.app, which no device uses by default.
 * `route on` turns the answers off, checks the probe host, then puts the worker in
 * front of plugin.capgo.app/updates and nothing else, and runs `guard`. `route off`
 * removes that route: the EU worker keeps the domain all along, so it answers again.
 * `guard` sends test requests to plugin.capgo.app/updates for a minute, and removes
 * the route by itself when they fail. Each release of the near worker runs it.
 */
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { CAPGO_ZONE_ID, syncWorkerCustomDomains } from './deploy-plugin-eu.ts'

const SERVICE = 'capgo_plugin-near-prod'
const PROBE_HOST = 'plugin-near.capgo.app'
const LIVE_HOST = 'plugin.capgo.app'
/** Exact path, so it matches neither /updates/manifest_size nor a query string. */
const ROUTE = `${LIVE_HOST}/updates`
const GUARD_PROBES = 60
/** Not in a row, so that a worker failing now and then is caught too. */
const GUARD_MAX_FAILURES = 3
/** What the EU worker answers to a test request: invalid body, or too many requests. */
const EU_REFUSALS = [400, 429]
const USAGE = 'Usage: bun scripts/plugin-near.ts answer <off|shadow|shadow:N%|N%|on> | probe | route <on|off> | guard [--dry-run]'

export type NearStep = { kind: 'answer', value: string } | { kind: 'probe' } | { kind: 'check' } | { kind: 'guard' } | { kind: 'route', on: boolean }

function isShare(value: string) {
  const percent = /^(\d{1,3}(?:\.\d{1,2})?)%$/.exec(value)
  return percent !== null && Number(percent[1]) <= 100
}

/** The changes one command makes, in order. */
export function planNearCommand(args: string[]): NearStep[] {
  const [kind, ...values] = args.map(arg => arg.trim().toLowerCase())
  const value = values[0] ?? ''
  if ((kind === 'probe' || kind === 'guard') && values.length === 0)
    return [{ kind }]
  if (kind === 'answer' && values.length === 1 && (['off', 'shadow', 'on'].includes(value) || isShare(value.replace(/^shadow:/, ''))))
    return [{ kind, value }]
  // Devices always start on a pass-through that was just seen working.
  if (kind === 'route' && values.length === 1 && value === 'on')
    return [{ kind: 'answer', value: 'off' }, { kind: 'check' }, { kind, on: true }]
  if (kind === 'route' && values.length === 1 && value === 'off')
    return [{ kind, on: false }]
  throw new Error(USAGE)
}

function describeStep(step: NearStep) {
  switch (step.kind) {
    case 'answer': return `${SERVICE}: PLUGIN_NEAR_ANSWER=${step.value}`
    case 'probe': return `domain ${PROBE_HOST} -> ${SERVICE}`
    case 'check': return `check that ${PROBE_HOST} answers like ${LIVE_HOST}`
    case 'guard': return `send ${GUARD_PROBES} test requests to ${ROUTE}, delete the route if ${GUARD_MAX_FAILURES} fail`
    case 'route': return step.on ? `add route ${ROUTE} -> ${SERVICE}, then guard it` : `delete route ${ROUTE} -> ${SERVICE}`
  }
}

/**
 * One /updates request with an invalid body: neither the snippet nor the near
 * worker answers it, and the EU worker refuses it (400) and records nothing.
 */
async function sendTestRequest(host: string, fetcher: typeof fetch) {
  const response = await fetcher(`https://${host}/updates`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000) })
  await response.body?.cancel()
  const source = response.headers.get('X-Worker-Source')
  return { status: response.status, source, fromEu: EU_REFUSALS.includes(response.status) && Boolean(source?.startsWith('capgo_plugin-eu-prod')) }
}

/** Fails unless the near worker passes a request through to the EU worker right now. */
export async function checkPassThrough(fetcher: typeof fetch = fetch) {
  const [probe, live] = await Promise.all([PROBE_HOST, LIVE_HOST].map(host => sendTestRequest(host, fetcher)))
  if (!probe?.fromEu || probe.status !== live?.status)
    throw new Error(`${PROBE_HOST} does not pass requests through (HTTP ${probe?.status} from ${probe?.source}, ${LIVE_HOST}: HTTP ${live?.status}). No route was added.`)
}

interface RouteOptions { token?: string, fetcher?: typeof fetch }
interface WorkerRoute { id?: string, pattern?: string, script?: string }

/** Adds or removes the one route of the near worker. Touches no other route and no domain. */
export async function setNearRoute(on: boolean, options: RouteOptions = {}): Promise<boolean> {
  const token = options.token ?? process.env.CLOUDFLARE_API_TOKEN
  if (!token)
    throw new Error('Set CLOUDFLARE_API_TOKEN')
  const call = async (method: string, path = '', body?: WorkerRoute) => {
    const response = await (options.fetcher ?? fetch)(`https://api.cloudflare.com/client/v4/zones/${CAPGO_ZONE_ID}/workers/routes${path}`, {
      method,
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    const data = await response.json().catch(() => ({})) as { success?: boolean, result?: unknown, errors?: unknown }
    if (!response.ok || data.success !== true)
      throw new Error(`Cloudflare refused ${method} on the Worker routes (HTTP ${response.status}): ${JSON.stringify(data.errors ?? [])}`)
    return data.result
  }
  const routes = await call('GET')
  if (!Array.isArray(routes))
    throw new Error('Cloudflare returned no list of Worker routes')
  const existing = (routes as WorkerRoute[]).find(route => route.pattern === ROUTE)
  if (existing && existing.script !== SERVICE)
    throw new Error(`${ROUTE} already belongs to ${existing.script ?? 'no Worker'}; left unchanged`)
  if (on === Boolean(existing))
    return false
  if (on)
    await call('POST', '', { pattern: ROUTE, script: SERVICE })
  else
    await call('DELETE', `/${existing!.id}`)
  return true
}

/** Sends test requests along the path of the devices; throws once too many failed. */
async function watchLivePath(fetcher: typeof fetch, pauseMs: number) {
  let failures = 0
  for (let probe = 0; probe < GUARD_PROBES; probe++) {
    const result = await sendTestRequest(LIVE_HOST, fetcher).catch((error: unknown) => ({ fromEu: false, status: String(error), source: null }))
    if (!result.fromEu) {
      console.error(`${ROUTE} failed: ${result.status} from ${result.source}`)
      if (++failures === GUARD_MAX_FAILURES)
        throw new Error(`${failures} of ${probe + 1} test requests to ${ROUTE} failed`)
    }
    await sleep(pauseMs)
  }
}

/**
 * Watches the live path, after adding the route if asked, and removes the route on
 * any failure. When the cause was elsewhere, that only puts back the path of today.
 */
export async function guardNearRoute(add: boolean, options: RouteOptions & { pauseMs?: number } = {}) {
  try {
    // A request to Cloudflare that times out may still have added the route.
    if (add && !await setNearRoute(true, options))
      console.log('The route was already there')
    await watchLivePath(options.fetcher ?? fetch, options.pauseMs ?? 1000)
  }
  catch (error) {
    const removed = await setNearRoute(false, options)
    throw new Error(`${error instanceof Error ? error.message : error}. ${removed ? 'The route was deleted: the EU worker answers directly again.' : 'There is no near route.'}`, { cause: error })
  }
}

async function run(step: NearStep) {
  if (step.kind === 'probe') {
    await syncWorkerCustomDomains(SERVICE, [PROBE_HOST])
  }
  else if (step.kind === 'check') {
    await checkPassThrough()
  }
  else if (step.kind === 'guard' || (step.kind === 'route' && step.on)) {
    await guardNearRoute(step.kind === 'route')
  }
  else if (step.kind === 'route') {
    if (!await setNearRoute(false))
      console.log('Already so, nothing changed')
  }
  else {
    const { status } = spawnSync('bunx', ['wrangler', 'secret', 'put', 'PLUGIN_NEAR_ANSWER', '--name', SERVICE], { input: step.value, stdio: ['pipe', 'inherit', 'inherit'] })
    if (status !== 0)
      throw new Error('wrangler secret put failed')
  }
}

async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  for (const step of planNearCommand(args.filter(arg => arg !== '--dry-run'))) {
    console.log(`${describeStep(step)}${dryRun ? ' (dry run)' : ''}`)
    if (!dryRun)
      await run(step)
  }
}

if (import.meta.main)
  await main()
