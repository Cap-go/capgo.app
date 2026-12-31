#!/usr/bin/env bun
/**
 * Controls the optional near worker (cloudflare_workers/plugin/near.ts,
 * docs/plugin-near-worker.md).
 *
 *   bun scripts/plugin-near.ts answer <off|shadow|shadow:N%|N%|on> [--dry-run]
 *   bun scripts/plugin-near.ts probe [--dry-run]
 *   bun scripts/plugin-near.ts route <on|off> [--dry-run]
 *
 * `answer` sets its PLUGIN_NEAR_ANSWER secret (unset = off, a plain pass-through).
 * `probe` gives it plugin-near.capgo.app, which no device uses by default.
 * `route on` turns the answers off, checks the probe host, then puts the worker in
 * front of plugin.capgo.app/updates and nothing else. `route off` removes that
 * route: the EU worker keeps the domain all along, so it answers again.
 */
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { CAPGO_ZONE_ID, syncWorkerCustomDomains } from './deploy-plugin-eu.ts'

const SERVICE = 'capgo_plugin-near-prod'
const PROBE_HOST = 'plugin-near.capgo.app'
const LIVE_HOST = 'plugin.capgo.app'
/** Exact path, so it matches neither /updates/manifest_size nor a query string. */
const ROUTE = `${LIVE_HOST}/updates`
const USAGE = 'Usage: bun scripts/plugin-near.ts answer <off|shadow|shadow:N%|N%|on> | probe | route <on|off> [--dry-run]'

export type NearStep = { kind: 'answer', value: string } | { kind: 'probe' } | { kind: 'check' } | { kind: 'route', on: boolean }

function isShare(value: string) {
  const percent = /^(\d{1,3}(?:\.\d{1,2})?)%$/.exec(value)
  return percent !== null && Number(percent[1]) <= 100
}

/** The changes one command makes, in order. */
export function planNearCommand(args: string[]): NearStep[] {
  const [kind, ...values] = args.map(arg => arg.trim().toLowerCase())
  const value = values[0] ?? ''
  if (kind === 'probe' && values.length === 0)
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
    case 'route': return step.on ? `add route ${ROUTE} -> ${SERVICE}` : `delete route ${ROUTE} -> ${SERVICE}`
  }
}

/** Fails unless the near worker passes a request through to the EU worker right now. */
export async function checkPassThrough(fetcher: typeof fetch = fetch) {
  // An invalid body: the EU worker refuses it and records nothing.
  const [probe, live] = await Promise.all([PROBE_HOST, LIVE_HOST].map(async (host) => {
    const response = await fetcher(`https://${host}/updates`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15_000) })
    await response.body?.cancel()
    return { status: response.status, source: response.headers.get('X-Worker-Source') }
  }))
  if (!probe?.source?.startsWith('capgo_plugin-eu-prod') || probe.status !== live?.status)
    throw new Error(`${PROBE_HOST} does not pass requests through (HTTP ${probe?.status} from ${probe?.source}, ${LIVE_HOST}: HTTP ${live?.status}). No route was added.`)
}

interface WorkerRoute { id?: string, pattern?: string, script?: string }

/** Adds or removes the one route of the near worker. Touches no other route and no domain. */
export async function setNearRoute(on: boolean, options: { token?: string, fetcher?: typeof fetch } = {}): Promise<boolean> {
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

async function run(step: NearStep) {
  if (step.kind === 'probe') {
    await syncWorkerCustomDomains(SERVICE, [PROBE_HOST])
  }
  else if (step.kind === 'check') {
    await checkPassThrough()
  }
  else if (step.kind === 'route') {
    if (!await setNearRoute(step.on))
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
