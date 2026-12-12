#!/usr/bin/env bun
/**
 * Fail when any Worker sets a compatibility date after today (UTC).
 * Cloudflare API error 10021 rejects future dates at deploy time.
 */
import type { WranglerConfig } from './lib/cloudflare-config.ts'
import { readWorkerConfigs, WORKERS } from './lib/cloudflare-config.ts'

export interface CompatViolation {
  worker: string
  mode: string
  date: string | undefined
}

export function todayUtcIsoDate(now = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/** Modes whose date is missing or after `maxInclusive`. */
export function compatibilityDateViolations(worker: string, modes: Record<string, Pick<WranglerConfig, 'compatibility_date'>>, maxInclusive: string): CompatViolation[] {
  return Object.entries(modes)
    .filter(([, config]) => !config.compatibility_date || config.compatibility_date > maxInclusive)
    .map(([mode, config]) => ({ worker, mode, date: config.compatibility_date }))
}

if (import.meta.main) {
  const max = process.env.WRANGLER_COMPAT_CHECK_MAX_DATE ?? todayUtcIsoDate()
  const violations = (await Promise.all(WORKERS.map(async worker => compatibilityDateViolations(worker, await readWorkerConfigs(worker), max)))).flat()
  for (const { worker, mode, date } of violations)
    console.error(`cloudflare_workers/${worker}/cloudflare.config.ts (${mode}): ${date ? `compatibility date ${date} is after ${max} (UTC)` : 'no compatibility date'}`)
  if (violations.length > 0)
    process.exit(1)
  console.log(`Worker compatibility dates OK (max ${max} UTC, ${WORKERS.length} Workers)`)
}
