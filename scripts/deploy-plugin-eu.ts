import type { WranglerConfig } from './lib/cloudflare-config.ts'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { buildWorker, runInWorker } from './cloudflare.ts'
import { readWorkerConfig, writeWranglerConfig } from './lib/cloudflare-config.ts'

const MODE = 'prod_eu'
/** Optional worker in front of this one (docs/plugin-near-worker.md); only scripts/plugin-near.ts gives it a domain. */
export const PLUGIN_NEAR_SERVICE = 'capgo_plugin-near-prod'
const CAPGO_ZONE_ID = '7fe39404d772c5a0b4444f5a0475a586'
const CAPGO_ZONE_NAME = 'capgo.app'

interface CloudflareDomainRecord {
  hostname?: string
  service?: string
  environment?: string | null
  enabled?: boolean
}

interface CloudflareApiEnvelope<T> {
  success?: boolean
  result?: T
  errors?: Array<{ code?: number, message?: string }>
}

export function extractCustomDomains(routes: WranglerConfig['routes']): string[] {
  if (!Array.isArray(routes))
    return []
  return routes.flatMap(route =>
    typeof route === 'object' && route !== null && 'custom_domain' in route && route.custom_domain === true
      ? [route.pattern]
      : [],
  )
}

function formatErrors(errors?: CloudflareApiEnvelope<unknown>['errors']) {
  if (!Array.isArray(errors) || errors.length === 0)
    return ''
  return `: ${errors.map(error => `${error.code ?? 'error'} ${error.message ?? ''}`.trim()).join('; ')}`
}

export async function syncWorkerCustomDomains(
  service: string,
  hostnames: readonly string[],
  options: { token?: string, accountId?: string, fetcher?: typeof fetch, keepOn?: string } = {},
): Promise<string[]> {
  if (hostnames.length === 0)
    return []
  for (const hostname of hostnames) {
    if (hostname !== CAPGO_ZONE_NAME && !hostname.endsWith(`.${CAPGO_ZONE_NAME}`))
      throw new Error(`Refusing to attach custom domain outside ${CAPGO_ZONE_NAME}: ${hostname}`)
  }
  const token = options.token ?? process.env.CLOUDFLARE_API_TOKEN
  const account = options.accountId ?? process.env.CLOUDFLARE_ACCOUNT_ID
  if (!token || !account || !/^[\da-f]{32}$/i.test(account))
    throw new Error('Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID')
  const fetcher = options.fetcher ?? fetch
  const baseUrl = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/domains`
  const headers = { Authorization: `Bearer ${token}` }

  const listResponse = await fetcher(`${baseUrl}?zone_id=${CAPGO_ZONE_ID}`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(15_000),
  })
  const listData = await listResponse.json().catch(() => ({})) as CloudflareApiEnvelope<CloudflareDomainRecord[]>
  if (!listResponse.ok || listData.success !== true || !Array.isArray(listData.result))
    throw new Error(`Cloudflare failed listing Worker domains (HTTP ${listResponse.status})${formatErrors(listData.errors)}`)

  const existingByHost = new Map<string, CloudflareDomainRecord>()
  for (const record of listData.result) {
    if (typeof record.hostname === 'string')
      existingByHost.set(record.hostname, record)
  }

  const updated: string[] = []
  for (const hostname of hostnames) {
    const existing = existingByHost.get(hostname)
    if (existing && existing.service === service && (existing.environment == null || existing.environment === 'production') && existing.enabled !== false)
      continue
    if (options.keepOn && existing?.service === options.keepOn) {
      console.log(`Left custom domain ${hostname} on ${options.keepOn}`)
      continue
    }
    const putResponse = await fetcher(baseUrl, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        environment: 'production',
        hostname,
        override_existing_origin: true,
        previews_enabled: false,
        service,
        zone_id: CAPGO_ZONE_ID,
        zone_name: CAPGO_ZONE_NAME,
      }),
      signal: AbortSignal.timeout(15_000),
    })
    const putData = await putResponse.json().catch(() => ({})) as CloudflareApiEnvelope<CloudflareDomainRecord>
    if (!putResponse.ok || putData.success !== true)
      throw new Error(`Cloudflare failed attaching custom domain ${hostname} to ${service} (HTTP ${putResponse.status})${formatErrors(putData.errors)}`)
    console.log(`Attached custom domain ${hostname} -> ${service}`)
    updated.push(hostname)
  }
  return updated
}

const commands = {
  build: () => {
    buildWorker('plugin', MODE)
  },
  /** Uploads a Worker version; cf writes its ID to `output`. */
  upload: (output: string) => runInWorker('cf', 'plugin', ['workers', 'versions', 'create', '--prebuilt', '--mode', MODE], { env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: output } }),
  // `cf workers deployments create` only moves traffic. Wrangler also applies the
  // settings a version does not carry (logpush, observability).
  promote: (version: string, config: string) => {
    execFileSync('bunx', ['wrangler', 'versions', 'deploy', `${version}@100`, '--config', config, '--yes'], { stdio: 'inherit' })
  },
  syncCustomDomains: (service: string, hostnames: readonly string[]) => syncWorkerCustomDomains(service, hostnames, { keepOn: PLUGIN_NEAR_SERVICE }),
}

export async function deployPluginEu(run: typeof commands = commands) {
  const directory = mkdtempSync(join(tmpdir(), 'capgo-plugin-deploy-'))
  const output = join(directory, 'upload.jsonl')
  try {
    const { name, compatibility_date, logpush, observability, routes } = await readWorkerConfig('plugin', MODE)
    if (!name)
      throw new Error(`Worker config for plugin (${MODE}) is missing a name.`)
    run.build()
    run.upload(output)
    const records = readFileSync(output, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    const uploaded = records.find(record => record.type === 'version-upload' && record.worker_name === name)
    if (typeof uploaded?.version_id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(uploaded.version_id))
      throw new Error('Worker upload did not return a valid Version ID; refusing to deploy another version.')
    // Version deployment preserves zone routes managed by the custom-domain API.
    run.promote(uploaded.version_id, writeWranglerConfig(directory, { name, compatibility_date, logpush, observability }))
    await run.syncCustomDomains(name, extractCustomDomains(routes))
  }
  finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (import.meta.main)
  await deployPluginEu()
