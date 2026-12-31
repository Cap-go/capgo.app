#!/usr/bin/env bun
/**
 * Controls the optional near worker (cloudflare_workers/plugin/near.ts,
 * docs/plugin-near-worker.md).
 *
 *   bun scripts/plugin-near.ts answer <off|shadow|shadow:N%|N%|on> [--dry-run]
 *   bun scripts/plugin-near.ts domain <probe|near|eu> [--dry-run]
 *
 * `answer` sets its PLUGIN_NEAR_ANSWER secret (unset = off, a plain pass-through).
 * `domain probe` gives it plugin-near.capgo.app, which no device uses.
 * `domain near` turns the answers off, then moves plugin.capgo.app, and nothing
 * else, to it; `domain eu` moves it back. Other hosts always stay on the EU worker.
 */
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { PLUGIN_NEAR_SERVICE, syncWorkerCustomDomains } from './deploy-plugin-eu.ts'

const DOMAINS = {
  probe: { hostname: 'plugin-near.capgo.app', service: PLUGIN_NEAR_SERVICE },
  near: { hostname: 'plugin.capgo.app', service: PLUGIN_NEAR_SERVICE },
  eu: { hostname: 'plugin.capgo.app', service: 'capgo_plugin-eu-prod' },
} as const
const USAGE = 'Usage: bun scripts/plugin-near.ts answer <off|shadow|shadow:N%|N%|on> | domain <probe|near|eu> [--dry-run]'

export type NearStep = { kind: 'answer', value: string } | { kind: 'domain', hostname: string, service: string }

function isShare(value: string) {
  const percent = /^(\d{1,3}(?:\.\d{1,2})?)%$/.exec(value)
  return percent !== null && Number(percent[1]) <= 100
}

/** The changes one command makes, in order. */
export function planNearCommand(args: string[]): NearStep[] {
  const [kind, raw, ...rest] = args
  const value = raw?.trim().toLowerCase() ?? ''
  if (rest.length === 0 && kind === 'answer' && (['off', 'shadow', 'on'].includes(value) || isShare(value.replace(/^shadow:/, ''))))
    return [{ kind, value }]
  if (rest.length === 0 && kind === 'domain' && Object.hasOwn(DOMAINS, value)) {
    const move = { kind, ...DOMAINS[value as keyof typeof DOMAINS] } as const
    // Device traffic always starts on a pass-through, whatever was tried on the probe host.
    return value === 'near' ? [{ kind: 'answer', value: 'off' }, move] : [move]
  }
  throw new Error(USAGE)
}

async function run(step: NearStep) {
  if (step.kind === 'domain') {
    await syncWorkerCustomDomains(step.service, [step.hostname])
    return
  }
  const { status } = spawnSync('bunx', ['wrangler', 'secret', 'put', 'PLUGIN_NEAR_ANSWER', '--name', PLUGIN_NEAR_SERVICE], { input: step.value, stdio: ['pipe', 'inherit', 'inherit'] })
  if (status !== 0)
    throw new Error('wrangler secret put failed')
}

async function main() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  for (const step of planNearCommand(args.filter(arg => arg !== '--dry-run'))) {
    console.log(`${step.kind === 'domain' ? `${step.hostname} -> ${step.service}` : `${PLUGIN_NEAR_SERVICE}: PLUGIN_NEAR_ANSWER=${step.value}`}${dryRun ? ' (dry run)' : ''}`)
    if (!dryRun)
      await run(step)
  }
}

if (import.meta.main)
  await main()
