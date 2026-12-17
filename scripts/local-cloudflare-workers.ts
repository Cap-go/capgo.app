#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import type { Worker, WranglerConfig } from './lib/cloudflare-config.ts'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parse } from 'dotenv'
import { z } from 'zod'
import { localCompatibilityDate, readRelocatableConfig, ROOT, writeWranglerConfig } from './lib/cloudflare-config.ts'
import { LOCAL_GOTRUE_WORKER } from './lib/local-gotrue.ts'
import { LOCAL_URL_HEADER, LOCAL_WORKER_HEADER } from './local-cloudflare-proxy-headers.ts'

// Bun-only APIs, typed here: the unit test compiles this file with the
// Workers types of the backend project, which have no Bun declarations.
interface LoopbackServer { stop: (closeActiveConnections?: boolean) => unknown }
interface BunServeApi {
  serve: (options: { hostname: string, port: number, idleTimeout: number, fetch: (request: Request) => Response | Promise<Response> }) => LoopbackServer
}
const portSchema = z.coerce.number().int().min(1).max(65535)
const optionsSchema = z.object({
  runtimeEnvFile: z.string(),
  persistDir: z.string(),
  apiPort: portSchema,
  pluginPort: portSchema,
  filesPort: portSchema,
  // S3-compatible front for the files worker's R2 bucket (scripts/local-s3-r2.ts).
  s3Port: portSchema,
  inspectorPort: portSchema,
})
export type LocalWorkerOptions = z.infer<typeof optionsSchema>

/** A Worker's `local` mode as a standalone Wrangler config: one `wrangler dev` runs several of them. */
export async function prepareLocalWorkerConfig(worker: Worker, compatibilityDate: string) {
  // Workers AI has no local simulator. A single `wrangler dev --local` leaves
  // it out ("not supported"); a multi-config runtime would instead open a
  // remote proxy session, which needs Cloudflare credentials CI does not have.
  const { ai: _ai, ...config } = await readRelocatableConfig(worker, 'local')
  return { ...config, compatibility_date: compatibilityDate }
}

const r2BucketsSchema = z.array(z.looseObject({ binding: z.string(), bucket_name: z.string().min(1) }))

/** bucket_name of the files worker's local ATTACHMENT_BUCKET binding. */
export function localAttachmentBucket(config: Pick<WranglerConfig, 'r2_buckets'>): string {
  const bucket = r2BucketsSchema.parse(config.r2_buckets ?? []).find(entry => entry.binding === 'ATTACHMENT_BUCKET')
  if (!bucket)
    throw new Error('The local mode of the files worker has no ATTACHMENT_BUCKET binding')
  return bucket.bucket_name
}

/**
 * .dev.vars of the local GoTrue Worker (scripts/local-gotrue-worker.ts): where GoTrue
 * listens (the local stack's gateway), the service key it swaps, and GoTrue's signing
 * key when known (`bun run db:env` prints it as GOTRUE_JWT_KEYS).
 */
export function localGoTrueVars(runtimeEnv: Record<string, string>, gotrueJwtKeys?: string): string {
  const supabaseUrl = runtimeEnv.SUPABASE_URL?.replace(/\/+$/, '')
  if (!supabaseUrl)
    throw new Error('The Cloudflare env file has no SUPABASE_URL: the local GoTrue Worker cannot reach GoTrue')
  const lines = [
    `GOTRUE_LOCAL_URL=${supabaseUrl}/auth/v1`,
    `SUPABASE_SERVICE_ROLE_KEY=${runtimeEnv.SUPABASE_SERVICE_ROLE_KEY ?? ''}`,
  ]
  // JSON: single quotes keep its double quotes intact for dotenv.
  if (gotrueJwtKeys)
    lines.push(`GOTRUE_JWT_KEYS='${gotrueJwtKeys}'`)
  return `${lines.join('\n')}\n`
}

export function forwardLocalWorkerRequest(request: Request, target: 'plugin' | 'files' | 's3', apiPort: number) {
  const original = new URL(request.url)
  const upstream = new URL(request.url)
  upstream.hostname = '127.0.0.1'
  upstream.port = String(apiPort)
  const forwarded = new Request(upstream, request)
  forwarded.headers.set(LOCAL_WORKER_HEADER, target)
  forwarded.headers.set(LOCAL_URL_HEADER, original.href)
  // Bun's fetch option: keep compressed bytes and their headers as sent.
  const init: RequestInit & { decompress: boolean } = { redirect: 'manual', decompress: false }
  return fetch(forwarded, init)
}

export async function runLocalCloudflareWorkers(options: LocalWorkerOptions) {
  const runtimeEnv = readFileSync(options.runtimeEnvFile, 'utf8')
  if ('UPDATES_CACHE_LOCAL_PURGE_URL' in parse(runtimeEnv))
    throw new Error('Keep the API-only purge URL out of the shared Cloudflare env file')
  if (new Set([options.apiPort, options.pluginPort, options.filesPort, options.s3Port]).size !== 4)
    throw new Error('Local Workers require four distinct public ports')

  const temporary = mkdtempSync(join(options.persistDir, 'launcher-'))
  const configPaths: string[] = []
  const names: string[] = []
  const compatibilityDate = localCompatibilityDate()
  const writePrivate = (path: string, content: string) => writeFileSync(path, content, { mode: 0o600 })
  let child: ReturnType<typeof spawn> | undefined
  const proxies: LoopbackServer[] = []
  const bun = (globalThis as unknown as { Bun: BunServeApi }).Bun
  let stopping = false
  const signalGroup = (signal: NodeJS.Signals) => {
    if (!child?.pid)
      return
    try {
      process.kill(-child.pid, signal)
    }
    catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH'))
        throw error
    }
  }
  const groupExists = () => {
    if (!child?.pid)
      return false
    try {
      process.kill(-child.pid, 0)
      return true
    }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH')
        return false
      throw error
    }
  }
  const stop = () => {
    if (!stopping) {
      stopping = true
      signalGroup('SIGTERM')
    }
  }
  const removeTemporary = () => {
    for (const proxy of proxies)
      proxy.stop(true)
    rmSync(temporary, { recursive: true, force: true })
  }
  const emergencyExit = () => {
    signalGroup('SIGTERM')
    removeTemporary()
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  process.once('exit', emergencyExit)
  try {
    let attachmentBucket: string | undefined
    for (const kind of ['api', 'plugin', 'files'] as const) {
      const config = await prepareLocalWorkerConfig(kind, compatibilityDate)
      const configPath = writeWranglerConfig(join(temporary, kind), config)
      const apiOnly = kind === 'api' ? `\nUPDATES_CACHE_LOCAL_PURGE_URL=http://127.0.0.1:${options.pluginPort}/cache_purge_local\n` : ''
      writePrivate(join(dirname(configPath), '.dev.vars'), runtimeEnv + apiOnly)
      configPaths.push(configPath)
      names.push(config.name)
      if (kind === 'files')
        attachmentBucket = localAttachmentBucket(config)
    }
    const goTrueConfig = writeWranglerConfig(join(temporary, 'gotrue'), {
      name: LOCAL_GOTRUE_WORKER,
      main: join(ROOT, 'scripts/local-gotrue-worker.ts'),
      compatibility_date: compatibilityDate,
    })
    writePrivate(join(dirname(goTrueConfig), '.dev.vars'), localGoTrueVars(parse(runtimeEnv), process.env.GOTRUE_JWT_KEYS))
    configPaths.push(goTrueConfig)
    // A signal received while the configs loaded found no child to stop.
    if (stopping)
      return
    const [api, plugin, files] = z.tuple([z.string(), z.string(), z.string()]).parse(names)
    const routerConfig = writeWranglerConfig(join(temporary, 'router'), {
      name: 'capgo-test-router',
      main: join(ROOT, 'scripts/local-cloudflare-router.ts'),
      compatibility_date: compatibilityDate,
      services: [{ binding: 'API', service: api }, { binding: 'PLUGIN', service: plugin }, { binding: 'FILES', service: files }],
      // Same bucket as the files worker's ATTACHMENT_BUCKET: the local S3 front serves it.
      r2_buckets: [{ binding: 'ATTACHMENTS', bucket_name: attachmentBucket }],
    })
    // No shell: wrangler gets an argument list. `cf dev` runs one Worker, not several.
    const command = ['wrangler', 'dev', '--compatibility-date', compatibilityDate, '--local',
      '--port', String(options.apiPort), '--inspector-port', String(options.inspectorPort),
      '--persist-to', options.persistDir, '-c', routerConfig,
      ...configPaths.flatMap(path => ['-c', path])]
    child = spawn('bunx', command, { cwd: ROOT, detached: true, stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } })
    proxies.push(bun.serve({ hostname: '127.0.0.1', port: options.pluginPort, idleTimeout: 0,
      fetch: request => forwardLocalWorkerRequest(request, 'plugin', options.apiPort) }))
    proxies.push(bun.serve({ hostname: '127.0.0.1', port: options.filesPort, idleTimeout: 0,
      fetch: request => forwardLocalWorkerRequest(request, 'files', options.apiPort) }))
    proxies.push(bun.serve({ hostname: '127.0.0.1', port: options.s3Port, idleTimeout: 0,
      fetch: request => forwardLocalWorkerRequest(request, 's3', options.apiPort) }))
    const code = await new Promise<number | null>((resolveExit, reject) => {
      child?.once('error', reject)
      child?.once('exit', resolveExit)
    })
    if (!stopping && code !== 0)
      throw new Error(`Local Workers runtime exited with code ${code}`)
  }
  finally {
    stop()
    // The wrapper may exit before its workerd descendant. Wait for the entire
    // owned process group before removing watched configs and private vars.
    const deadline = Date.now() + 3000
    while (groupExists() && Date.now() < deadline)
      await new Promise(resolveWait => setTimeout(resolveWait, 25))
    if (groupExists())
      signalGroup('SIGKILL')
    removeTemporary()
    process.removeListener('SIGTERM', stop)
    process.removeListener('SIGINT', stop)
    process.removeListener('exit', emergencyExit)
  }
}

if (import.meta.main) {
  const [runtimeEnvFile, persistDir, apiPort, pluginPort, filesPort, inspectorPort, s3Port] = process.argv.slice(2)
  await runLocalCloudflareWorkers(optionsSchema.parse({ runtimeEnvFile, persistDir, apiPort, pluginPort, filesPort, inspectorPort, s3Port }))
}
