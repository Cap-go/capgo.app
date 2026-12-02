// Renders the workerd config of the capgo-workers image at container start.
//
//   bun render-config.ts <plan.json> <config.capnp> <data dir>
//
// The plan (scripts/selfhost/workers-plan.ts, written at image build time) holds the three
// bundled Workers and their bindings. This file adds what only the running container knows:
// the secrets and URLs from the environment. A `fromEnvironment` binding whose variable is not
// set would reach the code as `null`, which `existInEnv` counts as set, so only variables that
// are set become bindings. No imports outside node:, so the image ships this file alone.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

export type WorkerName = 'api' | 'plugin' | 'files'

export interface PlanModule {
  name: string
  kind: 'esModule' | 'text' | 'data' | 'wasm'
  /** Relative to the plan file's directory. */
  path: string
}

export interface WorkerPlan {
  name: WorkerName
  port: number
  modules: PlanModule[]
  compatibilityDate: string
  compatibilityFlags: string[]
  vars: Record<string, string>
  durableObjects: { binding: string, className: string, sql: boolean }[]
  kv: { binding: string, namespace: string }[]
  r2: { binding: string, bucket: string }[]
  queueProducers: { binding: string, queue: string }[]
  services: { binding: string, target: WorkerName | 'gotrue' }[]
}

export interface QueueConsumerPlan {
  consumer: WorkerName
  maxBatchSize?: number
  maxBatchTimeout?: number
  maxRetries?: number
  maxConcurrency?: number
  deadLetterQueue?: string
}

export interface WorkersPlan {
  workers: WorkerPlan[]
  queueConsumers: Record<string, QueueConsumerPlan>
  crons: Partial<Record<WorkerName, string[]>>
  /** The R2 S3 shim (selfhost/r2-shim), relative to the plan file's directory. */
  shim: string
  /** Bucket of ATTACHMENT_BUCKET: also the S3 bucket utils/s3.ts uses (S3_BUCKET). */
  attachmentBucket: string
}

export type Env = Readonly<Record<string, string | undefined>>

/** Must be set: the Workers or the shim cannot serve without them. */
export const REQUIRED_ENV = [
  'DATABASE_URL',
  'API_SECRET',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ANON_KEY',
  'S3_ENDPOINT',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
] as const

/**
 * Binding name -> environment variable, for every Worker. A binding is added only when its
 * variable is set. Other Capgo settings (Cloud integrations such as Stripe, PostHog or Bento)
 * are not passed to self-hosted Workers.
 */
export const RUNTIME_ENV: Readonly<Record<string, string>> = {
  SUPABASE_DB_URL: 'DATABASE_URL',
  MAIN_SUPABASE_DB_URL: 'DATABASE_URL',
  ...Object.fromEntries([
    'API_SECRET',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_ANON_KEY',
    'JWT_SECRET',
    'S3_ENDPOINT',
    'S3_REGION',
    'S3_SSL',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
    'WEBAPP_URL',
    'FILES_PUBLIC_URL',
    'PLUGIN_FILE_DOWNLOAD_BASE_URL',
    'CLOUDFLARE_FUNCTION_URL',
    'HTTP_DISPATCH_ALLOWED_ORIGINS',
    'CORS_ALLOWED_ORIGINS',
    'PLUGIN_REGION_TARGETS',
    'BUILD_CREDENTIALS_ENCRYPTION_KEY',
    'BUNDLE_UPLOAD_SESSION_SECRET',
    'MANIFEST_SIZE_RECEIPT_SECRET',
    'MANIFEST_UPLOAD_CAPABILITY_SECRET',
    'MANIFEST_UPLOAD_CAPABILITY_KEY_ID',
    'WEBHOOK_SECRET',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_USER',
    'SMTP_PASS',
    'SMTP_TLS',
    'EMAIL_FROM',
    'CAPTCHA_SECRET_KEY',
    'CLOUDFLARE_TURNSTILE_SECRET_KEY',
  ].map(name => [name, name])),
}

const SHIM_ENV = ['S3_ENDPOINT', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const

/**
 * Plugin-state prewarm targets. With a name ending in -prod and no targets, the API Worker
 * would warm Capgo Cloud's plugin hosts with this install's API secret. The default is this
 * container's own plugin Worker.
 */
export function defaultPluginRegionTargets(plan: WorkersPlan): string {
  const plugin = plan.workers.find(worker => worker.name === 'plugin')
  if (!plugin)
    throw new Error('The plan has no plugin Worker')
  return JSON.stringify([{ name: 'selfhost', envName: plugin.vars.ENV_NAME ?? '', url: `http://127.0.0.1:${plugin.port}/ok` }])
}

export interface RenderPaths {
  /** Directory of plan.json: module paths are relative to it. */
  planDir: string
  /** Directory of the config file: embed paths are relative to it. */
  configDir: string
  /** Durable Object, KV, queue, cron and cache state. */
  dataDir: string
}

function q(value: string): string {
  // A capnp text literal. Control characters never belong in these values.
  if (/[\u0000-\u001F\u007F]/.test(value))
    throw new Error('Configuration values must not contain control characters')
  return JSON.stringify(value)
}

function present(env: Env, name: string): boolean {
  return (env[name] ?? '').trim() !== ''
}

function checkEnv(plan: WorkersPlan, env: Env): void {
  const missing = REQUIRED_ENV.filter(name => !present(env, name))
  if (missing.length > 0)
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`)
  for (const name of ['DATABASE_URL', 'DATABASE_READ_URL']) {
    if (!present(env, name))
      continue
    let url: URL
    try {
      url = new URL(env[name]!)
    }
    catch {
      // Never echo the value: it holds the password.
      throw new Error(`${name} is not a valid URL (postgresql://<user>:<password>@<host>:<port>/<database>)`)
    }
    if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:')
      throw new Error(`${name} must start with postgresql://`)
  }
  if (present(env, 'S3_BUCKET') && env.S3_BUCKET!.trim() !== plan.attachmentBucket)
    throw new Error(`S3_BUCKET must be ${plan.attachmentBucket}: the R2 bindings are built with that bucket`)
  if (present(env, 'GOTRUE_ADDRESS') && !/^[\w.-]+:\d{1,5}$/.test(env.GOTRUE_ADDRESS!.trim()))
    throw new Error('GOTRUE_ADDRESS must be <host>:<port>')
}

function workerBindings(plan: WorkersPlan, worker: WorkerPlan, env: Env): string[] {
  const bindings: string[] = []
  const bound = new Set<string>()
  const add = (name: string, value: string) => {
    bound.add(name)
    bindings.push(`(name = ${q(name)}, ${value})`)
  }
  for (const [name, value] of Object.entries(worker.vars))
    add(name, `text = ${q(value)}`)
  add('S3_BUCKET', `text = ${q(plan.attachmentBucket)}`)
  if (!present(env, 'PLUGIN_REGION_TARGETS'))
    add('PLUGIN_REGION_TARGETS', `text = ${q(defaultPluginRegionTargets(plan))}`)
  for (const [name, variable] of Object.entries(RUNTIME_ENV)) {
    if (!bound.has(name) && present(env, variable))
      add(name, `fromEnvironment = ${q(variable)}`)
  }
  // Plugin reads fail closed without a replica binding. A Hyperdrive binding is an object
  // with `connectionString`, so a JSON binding stands in for it.
  const replica = (present(env, 'DATABASE_READ_URL') ? env.DATABASE_READ_URL : env.DATABASE_URL)!.trim()
  add('HYPERDRIVE_CAPGO_READ_EU', `json = ${q(JSON.stringify({ connectionString: replica }))}`)
  for (const d of worker.durableObjects)
    add(d.binding, `durableObjectNamespace = ${q(d.className)}`)
  for (const k of worker.kv)
    add(k.binding, `kvNamespace = (name = "kv", props = (json = ${q(JSON.stringify({ namespace: k.namespace }))}))`)
  for (const r of worker.r2)
    add(r.binding, `r2Bucket = (name = "r2", props = (json = ${q(JSON.stringify({ bucket: r.bucket }))}))`)
  for (const p of worker.queueProducers)
    add(p.binding, `queue = (name = "queues", props = (json = ${q(JSON.stringify({ queue: p.queue }))}))`)
  for (const s of worker.services)
    add(s.binding, `service = ${q(s.target)}`)
  return bindings
}

function renderWorker(plan: WorkersPlan, worker: WorkerPlan, env: Env, paths: RenderPaths): string {
  const embed = (path: string) => q(relative(paths.configDir, resolve(paths.planDir, path)))
  const modules = worker.modules.map(m => `(name = ${q(m.name)}, ${m.kind} = embed ${embed(m.path)})`)
  const classes = [...new Map(worker.durableObjects.map(d => [d.className, d.sql])).entries()]
  // The unique key names the objects' storage: changing it starts them empty.
  const namespaces = classes.map(([className, sql]) => `(className = ${q(className)}, uniqueKey = ${q(`capgo-${worker.name}-${className}`)}, enableSql = ${sql})`)
  return `const ${worker.name}Worker :Workerd.Worker = (
  modules = [
    ${modules.join(',\n    ')}
  ],
  compatibilityDate = ${q(worker.compatibilityDate)},
  compatibilityFlags = [${worker.compatibilityFlags.map(q).join(', ')}],
  bindings = [
    ${workerBindings(plan, worker, env).join(',\n    ')}
  ],${namespaces.length > 0
    ? `
  durableObjectNamespaces = [
    ${namespaces.join(',\n    ')}
  ],
  durableObjectStorage = (localDisk = "do-storage"),`
    : ''}
  globalOutbound = "net",
  cacheApiOutbound = "cache",
);`
}

/** A Worker of workerd's bundled modules, as workerd's own cli/wrangler.rs writes them. */
function bundledService(name: string, module: string, flags: string[], cls: [string, string] | null, bindings: string[]): string {
  const all = [...(cls ? [`(name = ${q(cls[0])}, durableObjectNamespace = ${q(cls[1])})`] : []), ...bindings]
  return `(name = ${q(name)}, worker = (
      modules = [(name = ${q(module)}, bundled = ${q(`/workerd/${module}`)})],
      compatibilityDate = "2026-01-01",
      compatibilityFlags = [${flags.map(q).join(', ')}],${cls
        ? `
      durableObjectNamespaces = [(className = ${q(cls[1])}, uniqueKey = ${q(cls[1])}, enableSql = true)],
      durableObjectStorage = (localDisk = ${q(`${name}-storage`)}),`
        : ''}
      bindings = [${all.join(', ')}],
    ))`
}

function disk(name: string, path: string): string {
  return `(name = ${q(name)}, disk = (path = ${q(path)}, writable = true))`
}

/** Directories under the data dir that the config's disk services use. */
export const DATA_DIRS = ['do', 'kv', 'kv/blobs', 'queues', 'cron', 'cache'] as const

export function renderConfig(plan: WorkersPlan, env: Env, paths: RenderPaths): string {
  checkEnv(plan, env)
  const data = (dir: string) => join(paths.dataDir, dir)
  const buckets = [...new Set(plan.workers.flatMap(worker => worker.r2.map(r => r.bucket)))]
  const shimBindings = [
    ...SHIM_ENV.filter(name => present(env, name)).map(name => `(name = ${q(name)}, fromEnvironment = ${q(name)})`),
    `(name = "S3_BUCKETS", text = ${q(buckets.join(','))})`,
  ]
  const consumerTargets = [...new Set(Object.values(plan.queueConsumers).map(c => c.consumer))]
  const cronTargets = Object.keys(plan.crons) as WorkerName[]
  const services = [
    ...plan.workers.map(worker => `(name = ${q(worker.name)}, worker = .${worker.name}Worker)`),
    bundledService('kv', 'kv.js', [], ['SHARD', 'KVNamespace'], ['(name = "BLOBS", service = "kv-blobs")']),
    disk('kv-storage', data('kv')),
    disk('kv-blobs', data('kv/blobs')),
    // R2: workerd's r2.js keeps the R2 semantics and stores through the S3 shim, so an R2
    // key is the same S3 key in the same bucket (selfhost/r2-shim/README.md).
    bundledService('r2', 'r2.js', [], null, ['(name = "BLOBS", service = "s3blobs")']),
    `(name = "s3blobs", worker = (
      modules = [(name = "s3blobs.js", esModule = embed ${q(relative(paths.configDir, resolve(paths.planDir, plan.shim)))})],
      compatibilityDate = "2026-11-01",
      bindings = [${shimBindings.join(', ')}],
      globalOutbound = "net",
    ))`,
    bundledService('queues', 'queues.js', ['service_binding_extra_handlers'], ['SHARD', 'QueueShard'], [
      `(name = "CONSUMERS", json = ${q(JSON.stringify(plan.queueConsumers))})`,
      ...consumerTargets.map(target => `(name = ${q(target)}, service = ${q(target)})`),
    ]),
    disk('queues-storage', data('queues')),
    bundledService('cron', 'cron.js', ['service_binding_extra_handlers'], ['SCHEDULE', 'Schedule'], [
      `(name = "CRONS", json = ${q(JSON.stringify(plan.crons))})`,
      ...cronTargets.map(target => `(name = ${q(target)}, service = ${q(target)})`),
    ]),
    disk('cron-storage', data('cron')),
    disk('do-storage', data('do')),
    `(name = "cache", cache = (path = ${q(data('cache'))}))`,
    `(name = "gotrue", external = (address = ${q(env.GOTRUE_ADDRESS?.trim() || 'gotrue:9999')}, http = ()))`,
    // Postgres, GoTrue and the S3 server are on the stack's private network; loopback reaches
    // this container's own Workers (plugin-state prewarm). Without tlsOptions a custom network
    // service cannot make HTTPS requests at all.
    `(name = "net", network = (allow = ["public", "private", "local"], tlsOptions = (trustBrowserCas = true)))`,
  ]
  // The proxy terminates TLS: X-Forwarded-Proto keeps request URLs (and the download URLs built
  // from them) on https.
  const sockets = plan.workers.map(worker => `(name = ${q(worker.name)}, address = ${q(`*:${worker.port}`)}, http = (forwardedProtoHeader = "X-Forwarded-Proto"), service = ${q(worker.name)})`)
  return `# Generated by selfhost/capgo-workers/render-config.ts at container start. Do not edit.
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    ${services.join(',\n    ')}
  ],
  sockets = [
    ${sockets.join(',\n    ')}
  ],
);

${plan.workers.map(worker => renderWorker(plan, worker, env, paths)).join('\n\n')}
`
}

function main(argv: string[]): number {
  const [planPath, configPath, dataDir] = argv
  if (!planPath || !configPath || !dataDir) {
    console.error('usage: bun render-config.ts <plan.json> <config.capnp> <data dir>')
    return 2
  }
  try {
    const plan = JSON.parse(readFileSync(planPath, 'utf8')) as WorkersPlan
    const paths = { planDir: dirname(resolve(planPath)), configDir: dirname(resolve(configPath)), dataDir: resolve(dataDir) }
    const config = renderConfig(plan, process.env, paths)
    for (const dir of DATA_DIRS)
      mkdirSync(join(paths.dataDir, dir), { recursive: true })
    mkdirSync(paths.configDir, { recursive: true, mode: 0o700 })
    // The replica binding holds the database URL: keep the file private.
    writeFileSync(configPath, config, { mode: 0o600 })
    chmodSync(configPath, 0o600)
    return 0
  }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (import.meta.main)
  process.exit(main(process.argv.slice(2)))
