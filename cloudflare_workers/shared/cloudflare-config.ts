import type { CloudflareConfig, WorkerConfig } from 'cf/config'
import { bindings, defineConfig, triggers } from 'cf/config'

// Building blocks shared by the cloudflare.config.ts of every Worker. The cf CLI
// loads these files with Node type stripping: keep to erasable TypeScript syntax
// and write the .ts extension in relative imports.

export const COMPATIBILITY_DATE = '2026-11-10'

// File download bandwidth comes from these zones' HTTP analytics (docs/files-bandwidth.md).
export const FILES_BANDWIDTH_ZONE_TAGS = '7fe39404d772c5a0b4444f5a0475a586'

// Inclusive UTC date through which cron_bandwidth_zone never lowers stored
// daily_bandwidth (protects deployment-day refreshes, yesterday's final pass,
// and 90-day historical backfills after retiring usecapgo.com). Bump before
// merging if deploying after 2027-01-05, and keep until at least 90 days after
// the actual deploy date (e.g. 2027-04-05) before removing.
export const FILES_BANDWIDTH_NEVER_LOWER_THROUGH = '2027-01-05'

type Modes = Record<string, WorkerConfig>

/**
 * One Worker per mode: `--mode prod` picks `modes.prod`. A missing or unknown
 * mode fails instead of building some default Worker.
 */
export function defineModes(modes: Modes) {
  return defineConfig((ctx): CloudflareConfig => {
    const worker = ctx.mode === undefined || !Object.hasOwn(modes, ctx.mode) ? undefined : modes[ctx.mode]
    if (!worker)
      throw new Error(`Unknown mode ${JSON.stringify(ctx.mode)}. Pass --mode with one of: ${Object.keys(modes).join(', ')}`)
    return { worker }
  })
}

/** Zone route (not a custom domain): requests matching `pattern` reach the Worker. */
export function route(zone: string, ...patterns: string[]) {
  return patterns.map(pattern => triggers.fetch({ pattern, zone }))
}

// Every event a Worker writes to Analytics Engine, as binding -> dataset.
const DATASETS = {
  DEVICE_USAGE: 'device_usage',
  BANDWIDTH_USAGE: 'bandwidth_usage',
  VERSION_USAGE: 'version_usage',
  APP_LOG: 'app_log',
  APP_LOG_EXTERNAL: 'app_log_external',
  DEVICE_INFO: 'device_info',
  NOTIFICATION_REGISTRY: 'notification_registry',
  NOTIFICATION_EVENTS: 'notification_events',
} as const
type Dataset = keyof typeof DATASETS

/** Analytics Engine bindings; `suffix` selects the datasets of a non-production environment. */
export function datasets<K extends Dataset>(names: readonly K[], suffix: '' | '_preprod' = '') {
  return Object.fromEntries(
    names.map(name => [name, bindings.analyticsEngineDataset({ name: `${DATASETS[name]}${suffix}` })]),
  ) as Record<K, ReturnType<typeof bindings.analyticsEngineDataset>>
}

export const PLUGIN_DATASETS = ['DEVICE_USAGE', 'BANDWIDTH_USAGE', 'VERSION_USAGE', 'APP_LOG', 'APP_LOG_EXTERNAL', 'DEVICE_INFO'] as const
export const API_DATASETS = [...PLUGIN_DATASETS, 'NOTIFICATION_REGISTRY', 'NOTIFICATION_EVENTS'] as const

/** Hyperdrive configurations, by what they connect to. */
export const HYPERDRIVE = {
  primary: 'ae1fe6178b564adc9fc9a71ccc769a35',
  readEu: 'd5aae8be75f446868352110502fa9a1e',
  // The separate capgo-dev database, through a caching Hyperdrive.
  preprod: '2fc2676ee13f42c388b250d01d416433',
} as const

export function hyperdrive(id: keyof typeof HYPERDRIVE) {
  return bindings.hyperdrive({ id: HYPERDRIVE[id] })
}

// Storage the API and plugin Workers of one environment share: both must bind the same namespaces.
const PLUGIN_STORES = {
  prod: {
    channelSelf: '2860ca0f6b1e416fb8651792895cbffa',
    notificationQueue: '655e307469ba496f9131556709b5a765',
    state: '302b855c0d474d2fb19878583f195e42',
    pointers: 'capgo-plugin-state-pointers-prod-20261114-recovery',
  },
  preprod: {
    channelSelf: '9c405a5248604951a2a12125799bc21b',
    notificationQueue: 'f14b6c6872c14415abee26a09112ab80',
    state: 'fc66f786a80e49b2a401527785e3b01b',
    pointers: 'capgo-plugin-state-pointers-preprod',
  },
  local: {
    channelSelf: 'local-channel-self-store',
    notificationQueue: 'local-plugin-notification-queue',
    state: 'local-plugin-state',
    pointers: 'local-plugin-state-pointers',
  },
  selfhost: {
    channelSelf: 'selfhost-channel-self-store',
    notificationQueue: 'selfhost-plugin-notification-queue',
    state: 'selfhost-plugin-state',
    pointers: 'capgo-plugin-state-pointers',
  },
} as const
type Store = keyof typeof PLUGIN_STORES

export function pluginStatePointers(environment: Store) {
  return { PLUGIN_STATE_POINTERS: bindings.r2({ name: PLUGIN_STORES[environment].pointers }) }
}

export function pluginStores(environment: Store) {
  const store = PLUGIN_STORES[environment]
  return {
    CHANNEL_SELF_STORE: bindings.kv({ id: store.channelSelf }),
    PLUGIN_NOTIFICATION_QUEUE: bindings.kv({ id: store.notificationQueue }),
    PLUGIN_STATE: bindings.kv({ id: store.state }),
    ...pluginStatePointers(environment),
  }
}

export const storeAppsDatabase = {
  DB_STOREAPPS: bindings.d1({ name: 'capgo_prod_storeapps', id: '81236a0c-db6e-454d-87da-944fa9bc100c' }),
}
