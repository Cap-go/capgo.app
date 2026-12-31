import type { Faults } from './worker.ts'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { pluginStateAppKey, pluginStateImmutableKey, pluginStateManifestKey } from '../../../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { pluginStateAppCacheTag } from '../../../backend/functions/_backend/plugin_runtime/utils/updatesCacheTag.ts'
import { COMPATIBILITY_DATE } from '../../../cloudflare_workers/shared/cloudflare-config.ts'

export const APP_ID = 'com.example.near'
export const DEVICE_ID = '11111111-1111-4111-8111-111111111111'
const ORG_ID = '00000000-0000-4000-8000-000000000001'

type Role = 'near' | 'eu'
export interface TestReport {
  writes: { binding: string, value: unknown }[]
  calls: Record<string, number>
  peak: number
}

export function channelRow(channel: Record<string, unknown> = {}, version: Record<string, unknown> = {}) {
  return {
    channels: {
      id: 1, name: 'production', app_id: APP_ID, public: true, ios: true, android: true, electron: true,
      allow_device_self_set: true, allow_emulator: true, allow_device: true, allow_dev: true, allow_prod: true,
      disable_auto_update: 'none', disable_auto_update_under_native: false, update_package: 'all', paused_at: null,
      rollout_version: null, rollout_percentage_bps: 0, rollout_enabled: false, rollout_id: ORG_ID, rollout_paused_at: null,
      ...channel,
    },
    version: {
      id: '11', name: '1.1.0', checksum: 'abc', session_key: null, key_id: null, storage_provider: 'r2', external_url: null,
      min_update_version: null, manifest_count: 0, r2_path: `orgs/${ORG_ID}/apps/${APP_ID}/1.1.0.zip`, deleted: false, deleted_at: null,
      link: null, comment: null, ...version,
    },
    rolloutVersion: { id: null, name: null },
    version_ref: 11,
    owner_org: ORG_ID,
  }
}

export function appDoc(options: { channels?: unknown[], owner?: Record<string, unknown>, overrides?: Record<string, number>, app?: Record<string, unknown> } = {}) {
  return {
    f: 1, app_id: APP_ID, built_at: 1, exists: true,
    owner: {
      owner_org: ORG_ID, channel_device_count: 0, manifest_bundle_count: 0, rollout_channel_count: 0, rollout_paused_version_names: [],
      expose_metadata: false, allow_device_custom_id: true, block_provider_infra_requests: false, device_data_collection: null,
      orgs: { created_by: ORG_ID, id: ORG_ID, management_email: 'owner@example.com' },
      serving_regions: ['EU', 'NA', 'SA', 'OC', 'AS_INDIA', 'AS_JAPAN', 'HK', 'AF', 'ME'], serving_region_mode: 'route',
      ...options.owner,
    },
    plan: { has_credits: true, customer_id: null, stripe: null },
    channels: options.channels ?? [channelRow()],
    overrides: options.overrides ?? {},
    ...options.app,
  }
}

export function manifestDoc(files: number, versionId = 11) {
  return {
    f: 1, built_at: 1, version_id: versionId, app_id: APP_ID, deleted: false, sizes: [],
    entries: Array.from({ length: files }, (_, index) => ({
      file_name: `assets/chunk-${index}.js`,
      file_hash: index.toString(16).padStart(64, '0'),
      s3_path: `orgs/${ORG_ID}/apps/${APP_ID}/delta/${index.toString(16).padStart(64, '0')}_chunk-${index}.js`,
    })),
  }
}

export function updateBody(overrides: Record<string, unknown> = {}) {
  return {
    app_id: APP_ID, device_id: DEVICE_ID, version_name: '1.0.0', version_build: '1.0.0', version_os: '18', platform: 'ios',
    plugin_version: '8.40.0', is_emulator: false, is_prod: true, ...overrides,
  }
}

export interface PostOptions { today?: boolean, signal?: AbortSignal, colo?: string, ip?: string, path?: string, headers?: Record<string, string>, asn?: number, host?: string }

interface Answer { status: number, headers: Record<string, string>, text: string }
/** Everything a device can see, minus the clock and the name of the worker. */
export function comparable({ status, headers, text }: Answer) {
  return { status, text, headers: Object.fromEntries(Object.entries(headers).filter(([name]) => name !== 'date' && name !== 'x-worker-source')) }
}

/** The near worker and the EU worker, joined by a real service binding. */
export async function startNearHarness() {
  const bundle = await build({
    entryPoints: [resolve(import.meta.dirname, 'worker.ts')],
    bundle: true, write: false, format: 'esm', platform: 'neutral', target: 'es2024', logLevel: 'silent',
    conditions: ['workerd', 'worker', 'import', 'default'], mainFields: ['module', 'main'],
    external: ['node:*', 'cloudflare:*'], loader: { '.html': 'text', '.txt': 'text' },
  })
  const manifest = { mainModule: 'worker.mjs', modules: { 'worker.mjs': { type: 'esm' as const, contents: bundle.outputFiles[0]!.text } } }
  const text = (value: string) => ({ type: 'text' as const, value })
  const start = (nearMode: string, extra: Record<string, string>) => {
    const worker = (name: Role, env: Record<string, unknown>) => ({
      config: {
        name,
        compatibilityDate: COMPATIBILITY_DATE,
        compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env', 'enable_request_signal'],
        manifest,
        exports: { PluginStateRegion: { type: 'durable-object' as const, storage: 'sqlite' as const } },
        env: {
          ROLE: text(name),
          PLUGIN_STATE: { type: 'kv' as const, id: 'state' },
          PLUGIN_STATE_POINTERS: { type: 'r2' as const, name: 'pointers' },
          FILES_BANDWIDTH_ZONE_TAGS: text('00000000000000000000000000000000'),
          PLUGIN_FILE_DOWNLOAD_BASE_URL: text('https://plugin.eu.capgo.app/files/read/attachments/'),
          ...env,
        },
      },
      // Keep the test's cf-connecting-ip: production always has the device's.
      dev: { stripCfConnectingIp: false },
    })
    return {
      handleStructuredLogs: () => undefined,
      workers: [
        worker('near', {
          ENV_NAME: text('capgo_plugin-near-prod'),
          PLUGIN_NEAR_ANSWER: text(nearMode),
          PLUGIN_EU: { type: 'worker', worker: 'eu' },
          ...Object.fromEntries(Object.entries(extra).map(([key, value]) => [key, text(value)])),
        }),
        worker('eu', {
          ENV_NAME: text('capgo_plugin-eu-prod'),
          PLUGIN_STATE_KV: text('on'),
          SNIPPET_EDGE_ANSWER: text('on'),
          CF_CACHE_PURGE_TOKEN: text('test'),
          API_SECRET: text('test-secret'),
        }),
      ],
    }
  }
  const mf = new Miniflare(start('on', {}) as never)
  await mf.ready
  let generation = 0

  async function control(role: Role, command: Record<string, unknown> = {}): Promise<TestReport> {
    const worker = await mf.getWorker(role)
    const response = await worker.fetch('http://test/__test', { method: 'POST', body: JSON.stringify(command) })
    return await response.json() as TestReport
  }

  return {
    mf,
    /** Restarts both workers with another switch value, as a secret change does. */
    configure: (nearMode: string, extra: Record<string, string> = {}) => mf.setOptions(start(nearMode, extra) as never),
    async reset(roles: Role[] = ['near', 'eu']) {
      for (const role of roles)
        await control(role, { reset: true })
    },
    faults: (faults: Faults, role: Role = 'near') => control(role, { faults }),
    report: (role: Role) => control(role),
    /** Moves the near worker's clock ahead. */
    later: (ms: number) => control('near', { skew: ms }),
    /** Writes one document the way the sync does: immutable value, then pointer. */
    async publish(logicalKey: string, value: unknown) {
      generation++
      const kvKey = await pluginStateImmutableKey(logicalKey, String(generation))
      await (await mf.getKVNamespace('PLUGIN_STATE', 'near')).put(kvKey, JSON.stringify(value))
      await (await mf.getR2Bucket('PLUGIN_STATE_POINTERS', 'near')).put(logicalKey, JSON.stringify({ f: 1, generation: String(generation), kvKey }))
    },
    async publishApp(doc: { app_id: string } = appDoc(), files?: number) {
      if (files !== undefined)
        await this.publish(pluginStateManifestKey(11), manifestDoc(files))
      await this.publish(await pluginStateAppKey(doc.app_id), doc)
    },
    /** Purge by tag, which Cloudflare applies in every data center. */
    async purge(roles: Role[] = ['near', 'eu']) {
      for (const role of roles)
        await control(role, { purge: pluginStateAppCacheTag(APP_ID) })
    },
    async post(body: unknown, options: PostOptions = {}) {
      const startedAt = performance.now()
      const response = await mf.dispatchFetch(`https://${options.host ?? 'plugin.capgo.app'}${options.path ?? '/updates'}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': options.ip ?? '203.0.113.7',
          'cf-ray': 'a000000000000000',
          ...(options.today ? { 'x-test-today': '1' } : {}),
          ...options.headers,
        },
        signal: options.signal as never,
        body: typeof body === 'string' ? body : JSON.stringify(body),
        cf: { colo: options.colo ?? 'SYD', asn: options.asn ?? 64512, country: 'AU' } as never,
      })
      const ttfbMs = performance.now() - startedAt
      const text = await response.text()
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers as unknown as Iterable<[string, string]>) as Record<string, string>,
        text,
        ttfbMs,
        source: response.headers.get('x-worker-source')?.includes('-near-') ? 'near' as const : 'eu' as const,
      }
    },
    /** Posts until this data center holds what the request needs. */
    async warm(body: unknown = updateBody(), options: PostOptions = {}) {
      for (let attempt = 0; attempt < 20; attempt++) {
        if ((await this.post(body, options)).source === 'near')
          return
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      throw new Error('never answered near')
    },
    dispose: () => mf.dispose(),
  }
}

export type NearHarness = Awaited<ReturnType<typeof startNearHarness>>
