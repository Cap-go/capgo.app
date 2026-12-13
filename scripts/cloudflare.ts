#!/usr/bin/env bun
/**
 * Builds, deploys or runs one Worker from its cloudflare.config.ts:
 *
 *   bun scripts/cloudflare.ts build  <worker> <mode>
 *   bun scripts/cloudflare.ts deploy <worker> <mode> [cf deploy options, e.g. --dry-run --secrets-file=<file>]
 *   bun scripts/cloudflare.ts dev    <worker> <mode> [wrangler dev options, e.g. --port=8787 --env-file=<file>]
 *
 * <worker> is a folder of cloudflare_workers/ and <mode> one of the modes its
 * cloudflare.config.ts lists.
 *
 * `cf build` and `cf dev` only work when the Worker folder has its own
 * package.json and node_modules; ours share the root ones. So this runs the
 * bundler they would start (`cf-wrangler`) in the Worker folder, then
 * `cf deploy --prebuilt` uploads the result.
 */
import type { SpawnSyncOptions } from 'node:child_process'
import type { Worker } from './lib/cloudflare-config.ts'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { localCompatibilityDate, ROOT, workerFolder, workerModes, WORKERS } from './lib/cloudflare-config.ts'

// The folder of the Worker becomes the working directory: make file options absolute first.
const FILE_OPTIONS = ['--secrets-file', '--env-file']

export function absoluteFileOptions(args: string[], cwd = process.cwd()) {
  return args.map((arg, index) => {
    if (FILE_OPTIONS.includes(args[index - 1]))
      return resolve(cwd, arg)
    const option = FILE_OPTIONS.find(name => arg.startsWith(`${name}=`))
    return option ? `${option}=${resolve(cwd, arg.slice(option.length + 1))}` : arg
  })
}

/** Runs cf or cf-wrangler in the Worker folder; throws when it fails. */
export function runInWorker(tool: 'cf' | 'cf-wrangler', worker: Worker, args: string[], options: SpawnSyncOptions = {}) {
  const result = spawnSync(join(ROOT, 'node_modules/.bin', tool), args, {
    cwd: workerFolder(worker),
    stdio: 'inherit',
    ...options,
    env: { WRANGLER_SEND_METRICS: 'false', ...process.env, ...options.env },
  })
  if (result.error)
    throw result.error
  if (result.status !== 0)
    throw new Error(`${tool} ${args[0]} failed for ${worker} (${result.signal ?? `exit code ${result.status}`})${result.stderr ? `:\n${result.stdout}\n${result.stderr}` : ''}`)
}

/** Bundles a Worker into its .cloudflare/output folder and returns the bundle folder. */
export function buildWorker(worker: Worker, mode: string, options: SpawnSyncOptions = {}) {
  runInWorker('cf-wrangler', worker, ['build', '--mode', mode], options)
  return join(workerFolder(worker), '.cloudflare/output/v1/workers/default/bundle')
}

export function deployWorker(worker: Worker, mode: string, args: string[] = []) {
  buildWorker(worker, mode)
  // --force: like `wrangler deploy`, replace what the dashboard or API changed.
  // Without it `cf deploy` stops in CI when it finds such a change.
  runInWorker('cf', worker, ['deploy', '--prebuilt', '--mode', mode, '--force', ...args])
}

export function devWorker(worker: Worker, mode: string, args: string[] = []) {
  const pinned = args.some(arg => arg === '--compatibility-date' || arg.startsWith('--compatibility-date='))
  runInWorker('cf-wrangler', worker, ['dev', '--mode', mode, ...(pinned ? [] : ['--compatibility-date', localCompatibilityDate()]), ...args])
}

const COMMANDS = {
  build: (worker: Worker, mode: string) => buildWorker(worker, mode),
  deploy: deployWorker,
  dev: devWorker,
}

export async function main(argv: string[]) {
  const [command, worker, mode, ...args] = argv
  if (!Object.hasOwn(COMMANDS, command ?? '') || !WORKERS.includes(worker as Worker))
    throw new Error(`Usage: bun scripts/cloudflare.ts <${Object.keys(COMMANDS).join('|')}> <${WORKERS.join('|')}> <mode> [options]`)
  const modes = await workerModes(worker as Worker)
  if (!modes.includes(mode))
    throw new Error(`Unknown ${worker} mode ${mode ?? '(none)'}. Available: ${modes.join(', ')}`)
  COMMANDS[command as keyof typeof COMMANDS](worker as Worker, mode, absoluteFileOptions(args))
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
