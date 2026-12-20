// Renders the capgo-workers image's workerd config template at image build time:
//
//   bun selfhost/capgo-workers/render-config.ts <plan.json> <config.template.capnp>
//
// The plan (scripts/selfhost/workers-plan.ts) holds the three bundled Workers and their bindings.
// The template is the whole workerd config except what only the running container knows: which
// optional settings are set. Those bindings are written as marker lines that entrypoint.sh keeps
// or drops at start (it never writes a value into the file, so nothing needs escaping):
//
//   #@REQUIRED NAME ...               variables that must be set (entrypoint.sh checks them)
//   #@S3_BUCKET <bucket>              the only S3_BUCKET the R2 bindings work with
//   #@IFSET NAME <capnp line>         kept when NAME is set, else dropped
//   #@IFUNSET NAME <capnp line>       kept when NAME is unset
//
// A `fromEnvironment` binding whose variable is unset would reach the code as `null`, which
// Capgo's `existInEnv` counts as set, so optional settings are bound only when they are set.

import { readFileSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'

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

/** Binding name -> environment variable for the required settings, in every Worker. */
const REQUIRED_BINDINGS: Readonly<Record<string, string>> = {
  SUPABASE_DB_URL: 'DATABASE_URL',
  MAIN_SUPABASE_DB_URL: 'DATABASE_URL',
  ...Object.fromEntries(REQUIRED_ENV.filter(name => name !== 'DATABASE_URL').map(name => [name, name])),
}

/**
 * Optional settings, bound in every Worker only when set. Other Capgo settings (Cloud
 * integrations such as Stripe, PostHog or Bento) are not passed to self-hosted Workers.
 * DATABASE_READ_URL is read by the plugin's self-host entry (cloudflare_workers/plugin/selfhost.ts).
 */
export const OPTIONAL_ENV = [
  'DATABASE_READ_URL',
  'JWT_SECRET',
  'S3_REGION',
  'S3_SSL',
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
  'NEW_ORG_TRIAL_DAYS',
] as const

/** Where the final image keeps things. The template's embed and disk paths point there. */
export const IMAGE_PATHS = {
  /** plan.json and the bundles: module paths are relative to it. */
  planDir: '/app/workers',
  /** Where entrypoint.sh writes the config, owned by the image's user: embed paths are relative to it. */
  configDir: '/app/run',
  /** Durable Object, KV, queue, cron and cache state (a volume). */
  dataDir: '/data',
} as const

export type ImagePaths = { readonly [K in keyof typeof IMAGE_PATHS]: string }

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

function q(value: string): string {
  // A capnp text literal. Control characters never belong in these values.
  if (/[\u0000-\u001F\u007F]/.test(value))
    throw new Error('Configuration values must not contain control characters')
  return JSON.stringify(value)
}

function workerBindings(plan: WorkersPlan, worker: WorkerPlan): string[] {
  const bindings: string[] = []
  const add = (name: string, value: string) => bindings.push(`(name = ${q(name)}, ${value}),`)
  for (const [name, value] of Object.entries(worker.vars))
    add(name, `text = ${q(value)}`)
  add('S3_BUCKET', `text = ${q(plan.attachmentBucket)}`)
  for (const [name, variable] of Object.entries(REQUIRED_BINDINGS))
    add(name, `fromEnvironment = ${q(variable)}`)
  for (const variable of OPTIONAL_ENV)
    bindings.push(`#@IFSET ${variable} (name = ${q(variable)}, fromEnvironment = ${q(variable)}),`)
  bindings.push(`#@IFUNSET PLUGIN_REGION_TARGETS (name = "PLUGIN_REGION_TARGETS", text = ${q(defaultPluginRegionTargets(plan))}),`)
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

function renderWorker(plan: WorkersPlan, worker: WorkerPlan, paths: ImagePaths): string {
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
    ${workerBindings(plan, worker).join('\n    ')}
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

export function renderConfigTemplate(plan: WorkersPlan, paths: ImagePaths = IMAGE_PATHS): string {
  const data = (dir: string) => `${paths.dataDir}/${dir}`
  const buckets = [...new Set(plan.workers.flatMap(worker => worker.r2.map(r => r.bucket)))]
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
      bindings = [
        (name = "S3_ENDPOINT", fromEnvironment = "S3_ENDPOINT"),
        (name = "S3_ACCESS_KEY_ID", fromEnvironment = "S3_ACCESS_KEY_ID"),
        (name = "S3_SECRET_ACCESS_KEY", fromEnvironment = "S3_SECRET_ACCESS_KEY"),
        #@IFSET S3_REGION (name = "S3_REGION", fromEnvironment = "S3_REGION"),
        (name = "S3_BUCKETS", text = ${q(buckets.join(','))}),
      ],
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
    // The address is set at start: workerd serve --external-addr gotrue=<GOTRUE_ADDRESS>.
    `(name = "gotrue", external = (address = "gotrue:9999", http = ()))`,
    // Postgres, GoTrue and the S3 server are on the stack's private network; loopback reaches
    // this container's own Workers (plugin-state prewarm). Without tlsOptions a custom network
    // service cannot make HTTPS requests at all.
    `(name = "net", network = (allow = ["public", "private", "local"], tlsOptions = (trustBrowserCas = true)))`,
  ]
  // The proxy terminates TLS: X-Forwarded-Proto keeps request URLs (and the download URLs built
  // from them) on https.
  const sockets = plan.workers.map(worker => `(name = ${q(worker.name)}, address = ${q(`*:${worker.port}`)}, http = (forwardedProtoHeader = "X-Forwarded-Proto"), service = ${q(worker.name)})`)
  return `# Template written by selfhost/capgo-workers/render-config.ts at image build time.
# selfhost/capgo-workers/entrypoint.sh resolves the #@ lines at start. Do not edit.
#@REQUIRED ${REQUIRED_ENV.join(' ')}
#@S3_BUCKET ${plan.attachmentBucket}
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    ${services.join(',\n    ')}
  ],
  sockets = [
    ${sockets.join(',\n    ')}
  ],
);

${plan.workers.map(worker => renderWorker(plan, worker, paths)).join('\n\n')}
`
}

function main(argv: string[]): number {
  const [planPath, templatePath] = argv
  if (!planPath || !templatePath) {
    console.error('usage: bun render-config.ts <plan.json> <config.template.capnp>')
    return 2
  }
  try {
    const plan = JSON.parse(readFileSync(planPath, 'utf8')) as WorkersPlan
    writeFileSync(templatePath, renderConfigTemplate(plan))
    return 0
  }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (import.meta.main)
  process.exit(main(process.argv.slice(2)))
