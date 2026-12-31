import type { WorkerConfig } from 'cf/config'
import { bindings, exports, triggers } from 'cf/config'
import { COMPATIBILITY_DATE, datasets, defineModes, FILES_BANDWIDTH_ZONE_TAGS, hyperdrive, PLUGIN_DATASETS, pluginStores, route, storeAppsDatabase } from '../shared/cloudflare-config.ts'

const base = {
  compatibilityDate: COMPATIBILITY_DATE,
  // Not enabled: enable_workers_observability_tracing
  compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env', 'enable_request_signal'],
  entrypoint: './index.ts',
  workersDev: false,
  logpush: true,
} satisfies Partial<WorkerConfig>

const EU_PLACEMENT = { region: 'gcp:europe-west8' }

const regionStateDoExports = {
  PluginStateRegion: exports.durableObject({ storage: 'sqlite' }),
}

function regionStateDoBinding(worker: string) {
  return {
    PLUGIN_STATE_REGION_DO: bindings.durableObject({ worker, exportName: 'PluginStateRegion' }),
  }
}

/** One production Worker per region, placed next to that region's users and database replica. */
function prodRegion(region: string, placement: string, options?: { withRegionStateDo?: boolean }) {
  const name = `capgo_plugin-${region}-prod`
  const withRegionStateDo = options?.withRegionStateDo ?? true
  return {
    ...base,
    name,
    observability: { enabled: true, headSamplingRate: 0.001, issues: { enabled: true } },
    placement: { region: placement },
    domains: [`plugin.${region}.capgo.app`],
    ...(withRegionStateDo ? { exports: regionStateDoExports } : {}),
    env: {
      ...datasets(PLUGIN_DATASETS),
      ...pluginStores('prod'),
      ...storeAppsDatabase,
      ...(withRegionStateDo ? regionStateDoBinding(name) : {}),
      ENV_NAME: bindings.text(name),
      FILES_BANDWIDTH_ZONE_TAGS: bindings.text(FILES_BANDWIDTH_ZONE_TAGS),
      PLUGIN_FILE_DOWNLOAD_BASE_URL: bindings.text('https://plugin.eu.capgo.app/files/read/attachments/'),
      HYPERDRIVE_CAPGO_READ_EU: hyperdrive('readEu'),
    },
  } satisfies WorkerConfig
}

// prod_eu deploys via Workers Versions (scripts/deploy-plugin-eu.ts, which does not support
// Durable Object class migrations) and already runs co-located in gcp:europe-west8 next to
// WEUR R2/KV, so PluginStateRegion is bound only on the 8 non-EU prod workers deployed via `cf deploy`.
const prodEu = prodRegion('eu', EU_PLACEMENT.region, { withRegionStateDo: false })

export const modes = {
  // UPDATES_EDGE_CACHE (edge cache of /updates, /stats and /channel_self:
  // off | on | share of devices like 1%) is a worker secret so it changes
  // without a deploy:
  //   bun run updates-edge-cache:set 1%
  prod_eu: {
    ...prodEu,
    domains: [
      'plugin.capgo.app',
      ...prodEu.domains,
      'plugin.me.capgo.app',
      'plugin.hk.capgo.app',
      'plugin.jp.capgo.app',
      'plugin.as.capgo.app',
      'plugin.na.capgo.app',
      'plugin.af.capgo.app',
      'plugin.oc.capgo.app',
      'plugin.sa.capgo.app',
    ],
    triggers: [
      ...route(
        'capgo.app',
        'updater.capgo.com.cn/*',
        // TODO: remove this it's deprecated
        'api.capgo.app/plugin/*',
        'api.capgo.app/updates*',
        'api.capgo.app/channel_self',
        'api.capgo.app/stats',
        'api.capgo.com.cn/plugin/*',
        'api.capgo.com.cn/updates*',
        'api.capgo.com.cn/channel_self',
        'api.capgo.com.cn/stats',
        // end of TODO
      ),
      // queue() relays every message through a service binding, and one
      // invocation may call at most 32 workers: keep batches small.
      triggers.queue({
        name: 'capgo-snippet-edge-stats-files',
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        deadLetterQueue: 'capgo-snippet-edge-stats-dlq',
      }),
      // One chunk per invocation: Analytics Engine takes 250 data points per invocation.
      triggers.queue({
        name: 'capgo-snippet-edge-stats-replay',
        maxBatchSize: 1,
        maxBatchTimeout: 1,
        maxRetries: 2,
        deadLetterQueue: 'capgo-snippet-edge-stats-dlq',
      }),
    ],
    env: {
      ...prodEu.env,
      // Queue handlers are not placed (they ran in US data centers). queue()
      // relays each message through this binding to the worker's own placed
      // fetch handler, so replays run next to the EU replica.
      PLACED_SELF: bindings.worker({ worker: 'capgo_plugin-eu-prod' }),
      // Stats of the requests the snippet answers itself (snippetEdgeReplay.ts):
      // Logpush -> R2 -> files queue -> replay queue, consumed by this worker only.
      // Create them first: bun run snippet-edge-stats:setup
      SNIPPET_EDGE_STATS_LOGS: bindings.r2({ name: 'capgo-snippet-edge-stats' }),
      SNIPPET_EDGE_STATS_REPLAY: bindings.queue({ name: 'capgo-snippet-edge-stats-replay' }),
    },
  },
  // Optional worker in front of prod_eu (near.ts, docs/plugin-near-worker.md).
  // No placement, so it runs where the device connects, and on purpose no
  // domain or route: deploying it moves no traffic. Its name does not start
  // with prod_, so the plugin-wide secret scripts never pick it up.
  near_prod: {
    ...base,
    name: 'capgo_plugin-near-prod',
    entrypoint: './near.ts',
    logpush: false,
    observability: { enabled: true, headSamplingRate: 0.001, issues: { enabled: true } },
    env: {
      PLUGIN_EU: bindings.worker({ worker: 'capgo_plugin-eu-prod' }),
      PLUGIN_STATE: prodEu.env.PLUGIN_STATE,
      PLUGIN_STATE_POINTERS: prodEu.env.PLUGIN_STATE_POINTERS,
      // Its own outcome counts, never device stats.
      PLUGIN_NEAR_RESULTS: bindings.analyticsEngineDataset({ name: 'plugin_near_results' }),
      ENV_NAME: bindings.text('capgo_plugin-near-prod'),
      FILES_BANDWIDTH_ZONE_TAGS: prodEu.env.FILES_BANDWIDTH_ZONE_TAGS,
      PLUGIN_FILE_DOWNLOAD_BASE_URL: prodEu.env.PLUGIN_FILE_DOWNLOAD_BASE_URL,
    },
  },
  preprod: {
    ...base,
    name: 'capgo_plugin-eu-preprod',
    observability: { enabled: true, headSamplingRate: 0.1, issues: { enabled: true } },
    placement: EU_PLACEMENT,
    domains: ['plugin.preprod.capgo.app'],
    exports: regionStateDoExports,
    env: {
      ...datasets(['DEVICE_USAGE', 'BANDWIDTH_USAGE', 'VERSION_USAGE', 'APP_LOG', 'APP_LOG_EXTERNAL'], '_preprod'),
      ...pluginStores('preprod'),
      ...storeAppsDatabase,
      ...regionStateDoBinding('capgo_plugin-eu-preprod'),
      ENV_NAME: bindings.text('capgo_plugin-eu-preprod'),
      PLUGIN_FILE_DOWNLOAD_BASE_URL: bindings.text('https://plugin.preprod.capgo.app/files/read/attachments/'),
      // Dev-only exception: read bindings use the separate capgo-dev primary via caching Hyperdrive.
      HYPERDRIVE_CAPGO_READ_EU: hyperdrive('preprod'),
    },
  },
  // Self-hosted workerd only (selfhost/capgo-workers), never deployed to Cloudflare.
  // ENV_NAME carries the EU region: plugin reads need a replica binding of that region,
  // which the generated config provides (HYPERDRIVE_CAPGO_READ_EU as {connectionString}).
  // The KV ids match the API worker's selfhost mode: both Workers share these namespaces.
  // selfhost.ts registers the Postgres stats writers (no Analytics Engine on self-host).
  selfhost: {
    ...base,
    name: 'capgo_plugin-selfhost',
    entrypoint: './selfhost.ts',
    env: {
      ...pluginStores('selfhost'),
      ENV_NAME: bindings.text('capgo_plugin-eu-prod'),
    },
  },
  local: {
    ...base,
    name: 'capgo_plugin-local',
    exports: regionStateDoExports,
    env: {
      ...pluginStores('local'),
      ...regionStateDoBinding('capgo_plugin-local'),
      ENV_NAME: bindings.text('capgo_plugin-local'),
      PLUGIN_FILE_DOWNLOAD_BASE_URL: bindings.text('http://localhost:8789/files/read/attachments/'),
      CAPGO_PREVENT_BACKGROUND_FUNCTIONS: bindings.text('true'),
    },
  },
} satisfies Record<string, WorkerConfig>

export default defineModes(modes)
