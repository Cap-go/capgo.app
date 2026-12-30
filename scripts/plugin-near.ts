#!/usr/bin/env bun
/**
 * Controls the optional near worker (cloudflare_workers/plugin/near.ts,
 * docs/plugin-near-worker.md).
 *
 *   bun scripts/plugin-near.ts answer <off|shadow|N%|on> [--dry-run]
 *   bun scripts/plugin-near.ts domain <near|eu> [--dry-run]
 *
 * `answer` sets its PLUGIN_NEAR_ANSWER secret (unset = off, a plain pass-through).
 * `domain` moves plugin.capgo.app, and nothing else, to the near worker or back
 * to the EU worker. Regional and customer hosts always stay on the EU worker.
 */
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { PLUGIN_NEAR_SERVICE, syncWorkerCustomDomains } from './deploy-plugin-eu.ts'

const HOSTNAME = 'plugin.capgo.app'
const SERVICES = { near: PLUGIN_NEAR_SERVICE, eu: 'capgo_plugin-eu-prod' } as const
const USAGE = 'Usage: bun scripts/plugin-near.ts answer <off|shadow|N%|on> | domain <near|eu> [--dry-run]'

export type NearCommand = { kind: 'answer', value: string } | { kind: 'domain', service: string }

export function parseNearCommand(args: string[]): NearCommand {
  const [kind, raw, ...rest] = args
  const value = raw?.trim().toLowerCase() ?? ''
  if (rest.length === 0 && kind === 'answer') {
    const percent = /^(\d{1,3}(?:\.\d{1,2})?)%$/.exec(value)
    if (value === 'off' || value === 'shadow' || value === 'on' || (percent && Number(percent[1]) <= 100))
      return { kind, value }
  }
  if (rest.length === 0 && kind === 'domain' && (value === 'near' || value === 'eu'))
    return { kind, service: SERVICES[value] }
  throw new Error(USAGE)
}

async function main() {
  const args = process.argv.slice(2)
  const command = parseNearCommand(args.filter(arg => arg !== '--dry-run'))
  const dryRun = args.includes('--dry-run')
  if (command.kind === 'domain') {
    console.log(`${HOSTNAME} -> ${command.service}${dryRun ? ' (dry run)' : ''}`)
    if (!dryRun)
      await syncWorkerCustomDomains(command.service, [HOSTNAME])
    return
  }
  console.log(`${PLUGIN_NEAR_SERVICE}: PLUGIN_NEAR_ANSWER=${command.value}${dryRun ? ' (dry run)' : ''}`)
  if (dryRun)
    return
  const { status } = spawnSync('bunx', ['wrangler', 'secret', 'put', 'PLUGIN_NEAR_ANSWER', '--name', PLUGIN_NEAR_SERVICE], { input: command.value, stdio: ['pipe', 'inherit', 'inherit'] })
  if (status !== 0)
    throw new Error('wrangler secret put failed')
}

if (import.meta.main)
  await main()
