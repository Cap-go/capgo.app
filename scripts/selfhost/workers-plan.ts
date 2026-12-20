// Builds the capgo-workers image's plan (selfhost/capgo-workers/Dockerfile):
//
//   bun scripts/selfhost/workers-plan.ts <out dir>
//
// For the api, plugin and files Workers it bundles the `selfhost` mode of each cloudflare.config.ts
// the way the deploy does (scripts/cloudflare.ts), builds the R2 S3 shim, and writes
// <out dir>/plan.json: every module and binding of the three Workers. At container start,
// selfhost/capgo-workers/render-config.ts turns the plan and the environment into workerd's
// config.

import type { WranglerConfig } from '../lib/cloudflare-config.ts'
import type { PlanModule, QueueConsumerPlan, WorkerName, WorkerPlan, WorkersPlan } from '../../selfhost/capgo-workers/render-config.ts'
import { spawnSync } from 'node:child_process'
import { cpSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { buildWorker } from '../cloudflare.ts'
import { readWorkerConfig, ROOT } from '../lib/cloudflare-config.ts'

export const SELFHOST_MODE = 'selfhost'

export const WORKERS: readonly { name: WorkerName, port: number }[] = [
  { name: 'api', port: 8787 },
  { name: 'plugin', port: 8788 },
  { name: 'files', port: 8789 },
]

// Settings of the `selfhost` mode the plan knows. Anything else (ai, analytics_engine_datasets,
// hyperdrive, d1_databases, send_email, routes, ...) is Cloud-only and refused, so it cannot
// silently go missing on self-host.
const PLAN_KEYS = new Set(['name', 'main', 'vars', 'durable_objects', 'exports', 'kv_namespaces', 'r2_buckets', 'queues', 'triggers', 'services', 'compatibility_date', 'compatibility_flags'])
// How Cloudflare runs, serves or logs the Worker: no meaning on self-hosted workerd.
const CLOUD_RUNTIME_KEYS = new Set(['workers_dev', 'logpush', 'placement', 'cache'])

const MODULE_KINDS: Record<string, PlanModule['kind']> = {
  js: 'esModule',
  mjs: 'esModule',
  txt: 'text',
  html: 'text',
  bin: 'data',
  wasm: 'wasm',
}

/** The bundled entry module the build writes for `main` (`./index.ts` -> `index.js`). */
export function entryModule(main: string): string {
  return basename(main).replace(/\.[cm]?[jt]sx?$/, '.js')
}

/** The bundle's modules, the entry first (workerd runs the first). Source maps are skipped. */
export function bundleModules(files: string[], dir: string, entry = 'index.js'): PlanModule[] {
  const modules = files
    .filter(file => !file.endsWith('.map'))
    .map((file) => {
      const kind = MODULE_KINDS[file.split('.').pop() ?? '']
      if (!kind)
        throw new Error(`${dir}/${file}: unknown module type`)
      return { name: file, kind, path: `${dir}/${file}` }
    })
  if (!modules.some(m => m.name === entry))
    throw new Error(`${dir}: the bundle has no ${entry}`)
  return modules.sort((a, b) => (a.name === entry ? -1 : b.name === entry ? 1 : a.name.localeCompare(b.name)))
}

function serviceTarget(worker: WorkerName, binding: string, service: string): WorkerPlan['services'][number]['target'] {
  if (binding === 'GOTRUE')
    return 'gotrue'
  const target = WORKERS.find(w => service === `capgo_${w.name}-${SELFHOST_MODE}`)
  if (!target)
    throw new Error(`${worker}: service binding ${binding} -> ${service} is neither one of the three Workers nor GOTRUE`)
  return target.name
}

export interface WorkerPart {
  worker: WorkerPlan
  consumers: Record<string, QueueConsumerPlan>
  crons: string[]
}

/** One Worker of the plan, from its `selfhost` configuration and its bundle's modules. */
export function workerPart(name: WorkerName, port: number, config: WranglerConfig, modules: PlanModule[]): WorkerPart {
  const unknown = Object.keys(config).filter(key => !PLAN_KEYS.has(key) && !CLOUD_RUNTIME_KEYS.has(key))
  if (unknown.length > 0)
    throw new Error(`${name}: mode ${SELFHOST_MODE} has settings self-host cannot serve: ${unknown.join(', ')}`)
  if (!config.compatibility_date)
    throw new Error(`${name}: mode ${SELFHOST_MODE} has no compatibility date`)
  const vars = Object.fromEntries(Object.entries(config.vars ?? {}).map(([key, value]) => {
    if (typeof value !== 'string')
      throw new Error(`${name}: var ${key} must be a string`)
    return [key, value]
  }))
  if (!vars.ENV_NAME)
    throw new Error(`${name}: mode ${SELFHOST_MODE} needs ENV_NAME`)
  const usesSqlite = (className: string) => {
    const declared = config.exports?.[className]
    if (declared?.type !== 'durable-object' || !('storage' in declared))
      throw new Error(`${name}: exports does not declare the Durable Object ${className}`)
    return declared.storage === 'sqlite'
  }
  const consumers: Record<string, QueueConsumerPlan> = {}
  for (const c of config.queues?.consumers ?? []) {
    consumers[c.queue] = {
      consumer: name,
      maxBatchSize: c.max_batch_size,
      maxBatchTimeout: c.max_batch_timeout,
      maxRetries: c.max_retries,
      maxConcurrency: c.max_concurrency ?? undefined,
      deadLetterQueue: c.dead_letter_queue,
    }
  }
  return {
    worker: {
      name,
      port,
      modules,
      compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags ?? [],
      vars,
      durableObjects: (config.durable_objects?.bindings ?? []).map(d => ({ binding: d.name, className: d.class_name, sql: usesSqlite(d.class_name) })),
      kv: (config.kv_namespaces ?? []).map(k => ({ binding: k.binding, namespace: k.id ?? k.binding })),
      r2: (config.r2_buckets ?? []).map(r => ({ binding: r.binding, bucket: r.bucket_name ?? r.binding })),
      queueProducers: (config.queues?.producers ?? []).map(p => ({ binding: p.binding, queue: p.queue ?? p.binding })),
      services: (config.services ?? []).map(s => ({ binding: s.binding, target: serviceTarget(name, s.binding, s.service) })),
    },
    consumers,
    crons: config.triggers?.crons ?? [],
  }
}

export function buildPlan(parts: WorkerPart[], shim: string): WorkersPlan {
  const queueConsumers: Record<string, QueueConsumerPlan> = {}
  const crons: WorkersPlan['crons'] = {}
  for (const part of parts) {
    for (const [queue, consumer] of Object.entries(part.consumers)) {
      if (queueConsumers[queue])
        throw new Error(`queue ${queue} has more than one consumer`)
      queueConsumers[queue] = consumer
    }
    if (part.crons.length > 0)
      crons[part.worker.name] = part.crons
  }
  const attachments = parts.flatMap(p => p.worker.r2).filter(r => r.binding === 'ATTACHMENT_BUCKET')
  if (attachments.length !== 1)
    throw new Error('Exactly one Worker must bind ATTACHMENT_BUCKET')
  return { workers: parts.map(p => p.worker), queueConsumers, crons, shim, attachmentBucket: attachments[0].bucket }
}

function run(command: string, args: string[]): void {
  const res = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } })
  if (res.status !== 0)
    throw new Error(`${command} ${args.join(' ')} exited with ${res.status ?? res.signal}`)
}

async function main(argv: string[]): Promise<number> {
  const [outArg] = argv
  if (!outArg) {
    console.error('usage: bun scripts/selfhost/workers-plan.ts <out dir>')
    return 2
  }
  const out = resolve(outArg)
  try {
    const parts: WorkerPart[] = []
    for (const { name, port } of WORKERS) {
      const config = await readWorkerConfig(name, SELFHOST_MODE)
      if (!config.main)
        throw new Error(`${name}: mode ${SELFHOST_MODE} has no entrypoint`)
      const dir = join(out, name)
      cpSync(buildWorker(name, SELFHOST_MODE), dir, { recursive: true })
      parts.push(workerPart(name, port, config, bundleModules(readdirSync(dir), name, entryModule(config.main))))
    }
    const shim = join(out, 's3blobs.js')
    run('bun', ['build', 'selfhost/r2-shim/src/index.ts', '--target=browser', '--format=esm', '--outfile', shim])
    const plan = buildPlan(parts, relative(out, shim))
    writeFileSync(join(out, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`)
    console.log(`Wrote ${join(out, 'plan.json')}: ${plan.workers.map(w => `${w.name} (${w.modules.length} modules)`).join(', ')}`)
    return 0
  }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (import.meta.main)
  process.exit(await main(process.argv.slice(2)))
