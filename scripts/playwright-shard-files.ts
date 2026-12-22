/**
 * Prints the Playwright spec files for one CI shard, balanced by measured duration.
 *
 * Supports separating zero-backend static/fixture specs (`--mode=static`) from
 * authenticated/backend E2E specs (`--mode=e2e`) so the static specs run in
 * parallel against `vite preview` alone (zero Docker/Supabase startup).
 *
 * Usage:
 *   bun scripts/playwright-shard-files.ts <index>/<total> [--mode=all|e2e|static]
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const DEFAULT_SPEC_SECONDS = 10
const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const specDir = join(repoRoot, 'playwright', 'e2e')

/**
 * Specs that render static playwright/fixtures/*.html harnesses or mock every
 * unauthenticated API call, requiring only `vite preview` (zero Supabase/DB).
 */
export const STATIC_PLAYWRIGHT_SPECS = new Set([
  'builder-introduction.spec.ts',
  'channel-introduction.spec.ts',
  'confirmation-redirect.spec.ts',
  'email-verification.spec.ts',
  'invitation.spec.ts',
  'onboarding-builder-setup.spec.ts',
  'onboarding-checklist-view.spec.ts',
  'onboarding-cicd-guide.spec.ts',
  'onboarding-dual-setup.spec.ts',
  'onboarding-setup.spec.ts',
  'sso-login.spec.ts',
  'startup-loader.spec.ts',
  'toast-layout.spec.ts',
])

export function assignSpecsToShards(specs: string[], durations: Record<string, number>, total: number): string[][] {
  const shards = Array.from({ length: total }, () => ({ seconds: 0, specs: [] as string[] }))
  const ordered = [...specs].sort((a, b) => {
    const delta = (durations[b] ?? DEFAULT_SPEC_SECONDS) - (durations[a] ?? DEFAULT_SPEC_SECONDS)
    return delta !== 0 ? delta : a.localeCompare(b)
  })
  for (const spec of ordered) {
    const target = shards.reduce((best, shard) => (shard.seconds < best.seconds ? shard : best))
    target.specs.push(spec)
    target.seconds += durations[spec] ?? DEFAULT_SPEC_SECONDS
  }
  return shards.map(shard => shard.specs.sort())
}

function main() {
  const shardArg = process.argv[2]
  const modeArg = process.argv.find(arg => arg.startsWith('--mode='))?.slice('--mode='.length) ?? 'all'
  const match = shardArg?.match(/^(\d+)\/(\d+)$/)
  const index = Number(match?.[1])
  const total = Number(match?.[2])
  if (!match || index < 1 || index > total || !['all', 'e2e', 'static'].includes(modeArg)) {
    console.error('Usage: bun scripts/playwright-shard-files.ts <index>/<total> [--mode=all|e2e|static]')
    process.exit(2)
  }

  const durations: Record<string, number> = JSON.parse(readFileSync(join(repoRoot, 'playwright', 'spec-durations.json'), 'utf8'))
  const allSpecs = readdirSync(specDir, { recursive: true, encoding: 'utf8' })
    .map(file => file.split(sep).join('/'))
    .filter(file => file.endsWith('.spec.ts'))
  const missing = allSpecs.filter(spec => durations[spec] === undefined)
  const stale = Object.keys(durations).filter(spec => !allSpecs.includes(spec))
  if (missing.length > 0)
    console.error(`::warning::playwright/spec-durations.json has no duration for ${missing.join(', ')}; using ${DEFAULT_SPEC_SECONDS}s. Add measured durations to keep shards balanced.`)
  if (stale.length > 0)
    console.error(`::warning::playwright/spec-durations.json lists missing specs: ${stale.join(', ')}`)

  const specs = allSpecs.filter((spec) => {
    if (modeArg === 'static')
      return STATIC_PLAYWRIGHT_SPECS.has(spec)
    if (modeArg === 'e2e')
      return !STATIC_PLAYWRIGHT_SPECS.has(spec)
    return true
  })

  const shard = assignSpecsToShards(specs, durations, total)[index - 1]
  if (!shard || shard.length === 0) {
    console.error(`Shard ${index}/${total} (${modeArg}) has no spec files`)
    process.exit(1)
  }
  console.log(shard.map(spec => `playwright/e2e/${spec}`).join(' '))
}

if (import.meta.main)
  main()
