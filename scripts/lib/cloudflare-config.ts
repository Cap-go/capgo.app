import type { WorkerConfig } from 'cf/config'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { convertToWranglerConfig, resolveAndParseConfig } from '@cloudflare/config'

export const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))

/** Workers configured by cloudflare_workers/<name>/cloudflare.config.ts. */
export const WORKERS = ['api', 'console', 'files', 'gotrue', 'mcp', 'plugin', 'terminal', 'translation'] as const
export type Worker = typeof WORKERS[number]

export type WranglerConfig = ReturnType<typeof convertToWranglerConfig>

export function workerFolder(worker: Worker) {
  return join(ROOT, 'cloudflare_workers', worker)
}

async function loadConfig(worker: Worker): Promise<{ default: unknown, modes: Record<string, WorkerConfig> }> {
  return await import(`../../cloudflare_workers/${worker}/cloudflare.config.ts`)
}

/** Modes a Worker can be built in, in file order. */
export async function workerModes(worker: Worker) {
  return Object.keys((await loadConfig(worker)).modes)
}

/**
 * The cloudflare.config.ts of a Worker in one mode, in Wrangler's configuration
 * shape (kv_namespaces, r2_buckets, ...): what Wrangler runs and cf uploads.
 */
export async function readWorkerConfig(worker: Worker, mode: string): Promise<WranglerConfig> {
  const parsed = await resolveAndParseConfig((await loadConfig(worker)).default, { mode, isPreview: false })
  if (!parsed.success)
    throw new Error(`Invalid cloudflare_workers/${worker}/cloudflare.config.ts (mode ${mode}): ${parsed.error.message}`)
  return convertToWranglerConfig(parsed.data)
}

/** Every mode of a Worker, in Wrangler's configuration shape. */
export async function readWorkerConfigs(worker: Worker): Promise<Record<string, WranglerConfig>> {
  const entries = (await workerModes(worker)).map(async mode => [mode, await readWorkerConfig(worker, mode)] as const)
  return Object.fromEntries(await Promise.all(entries))
}

/**
 * Writes a Wrangler configuration file, for what only Wrangler does: several
 * Workers in one local runtime, bundle metafiles, promoting a Worker version.
 */
export function writeWranglerConfig(folder: string, config: WranglerConfig) {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const path = join(folder, 'wrangler.json')
  writeFileSync(path, JSON.stringify(config), { mode: 0o600 })
  return path
}

/** A Worker's Wrangler configuration with an absolute entrypoint, so the file can live anywhere. */
export async function readRelocatableConfig(worker: Worker, mode: string) {
  const config = await readWorkerConfig(worker, mode)
  if (!config.main || !config.name)
    throw new Error(`${worker} (mode ${mode}) needs a name and an entrypoint`)
  return { ...config, name: config.name, main: resolve(workerFolder(worker), config.main) }
}

/**
 * Compatibility date for local runs: never after today (UTC) nor after what the
 * installed workerd supports. Deploys use the date of the config.
 */
export function localCompatibilityDate(env: Partial<Record<string, string>> = process.env) {
  const today = new Date().toISOString().slice(0, 10)
  const maximum = env.WRANGLER_DEV_MAX_COMPATIBILITY_DATE || '2026-11-11'
  return env.WRANGLER_DEV_COMPATIBILITY_DATE || [today, maximum].sort()[0]
}
