import type { WorkerConfig } from 'cf/config'
import { bindings, exports, triggers } from 'cf/config'
import { API_DATASETS, COMPATIBILITY_DATE, datasets, defineModes, FILES_BANDWIDTH_NEVER_LOWER_THROUGH, FILES_BANDWIDTH_ZONE_TAGS, hyperdrive, pluginStores, route, storeAppsDatabase } from '../shared/cloudflare-config.ts'

const base = {
  compatibilityDate: COMPATIBILITY_DATE,
  compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env', 'enable_request_signal'],
  entrypoint: './index.ts',
  workersDev: false,
  logpush: true,
  placement: { region: 'aws:eu-west-2' },
  // Every class with a live namespace. Read docs/durable-objects.md before changing one.
  exports: {
    ConsoleEvents: exports.durableObject({ storage: 'sqlite' }),
    QueueDispatcher: exports.durableObject({ storage: 'sqlite' }),
    QueueConsumer: exports.durableObject({ storage: 'sqlite' }),
    QueueMessage: exports.durableObject({ storage: 'sqlite' }),
  },
} satisfies Partial<WorkerConfig>

const everyMinute = triggers.scheduled({ schedule: '* * * * *' })

function consoleEvents(worker: string) {
  return { CONSOLE_EVENTS: bindings.durableObject({ worker, exportName: 'ConsoleEvents' }) }
}

/**
 * Durable Objects of the worker itself, plus the QueueDispatcher and the binding it calls the
 * triggers through. Without the dispatcher nothing claims queue wakeups from the outbox.
 */
function selfBindings(worker: string) {
  return {
    ...consoleEvents(worker),
    QUEUE_DISPATCHER: bindings.durableObject({ worker, exportName: 'QueueDispatcher' }),
    API_SELF: bindings.worker({ worker }),
    QUEUE_CONSUMER: bindings.durableObject({ worker, exportName: 'QueueConsumer' }),
    QUEUE_MESSAGE: bindings.durableObject({ worker, exportName: 'QueueMessage' }),
  }
}

function consume(queue: string) {
  return triggers.queue({
    name: queue,
    maxBatchSize: 10,
    maxBatchTimeout: 5,
    maxConcurrency: 2,
    maxRetries: 5,
    deadLetterQueue: `${queue}-dlq`,
  })
}

function posthogQueue(environment: string) {
  return {
    POSTHOG_QUEUE: bindings.queue({ name: `capgo-posthog-events-${environment}` }),
    POSTHOG_DLQ: bindings.queue({ name: `capgo-posthog-events-${environment}-dlq` }),
  }
}

/** What every API Worker running on Cloudflare has, whatever its environment. */
function cloud(environment: 'prod' | 'preprod') {
  return {
    // Files of ./assets (wrangler.config.ts), served before the Worker runs. Every other path reaches the Worker.
    assets: { notFoundHandling: 'none' as const },
    triggers: [
      everyMinute,
      consume(`capgo-native-notifications-${environment}`),
      consume(`capgo-posthog-events-${environment}`),
    ],
    env: {
      ...selfBindings(`capgo_api-${environment}`),
      ...datasets(API_DATASETS, environment === 'prod' ? '' : `_${environment}`),
      ...pluginStores(environment),
      ...posthogQueue(environment),
      ...storeAppsDatabase,
      ENV_NAME: bindings.text(`capgo_api-${environment}`),
      ASSETS: bindings.assets(),
      AI: bindings.ai({}),
      AUTH_EMAIL: bindings.sendEmail({ allowedSenderAddresses: ['noreply@capgo.app'] }),
      NOTIFICATION_QUEUE: bindings.queue({ name: `capgo-native-notifications-${environment}` }),
      ATTACHMENT_BUCKET: bindings.r2({ name: environment === 'prod' ? 'capgo' : `capgo-${environment}` }),
    },
  }
}

const prod = cloud('prod')
const preprod = cloud('preprod')

export const modes = {
  prod: {
    ...base,
    name: 'capgo_api-prod',
    observability: { enabled: true, headSamplingRate: 1, issues: { enabled: true } },
    domains: ['api.capgo.app'],
    assets: prod.assets,
    triggers: [...route('capgo.app', 'api.capgo.com.cn/*'), ...prod.triggers],
    env: {
      ...prod.env,
      // Sends the updates_cache_purge and plugin_state_sync wakeups to this worker (API_SELF) instead of Supabase Edge.
      QUEUE_DO_ROUTING: bindings.text('on'),
      FILES_BANDWIDTH_ZONE_TAGS: bindings.text(FILES_BANDWIDTH_ZONE_TAGS),
      FILES_BANDWIDTH_NEVER_LOWER_THROUGH: bindings.text(FILES_BANDWIDTH_NEVER_LOWER_THROUGH),
      MCP_OAUTH_ISSUER: bindings.text('https://capgo.app'),
      MCP_OAUTH_API_ORIGIN: bindings.text('https://api.capgo.app'),
      HYPERDRIVE_CAPGO_DIRECT_EU: hyperdrive('primary'),
      HYPERDRIVE_CAPGO_READ_PLUGIN_STATE_EU: hyperdrive('readEu'),
      ADMIN_CLI_USAGE: bindings.worker({ worker: 'capgo-admin-dashboard-api', exportName: 'CliUsageIngest' }),
      GOTRUE: bindings.worker({ worker: 'capgo_gotrue-prod' }),
      TERMINAL: bindings.worker({ worker: 'capgo_terminal-prod', exportName: 'TerminalInternal' }),
    },
  },
  preprod: {
    ...base,
    name: 'capgo_api-preprod',
    observability: { enabled: true, headSamplingRate: 0.1, issues: { enabled: true } },
    domains: ['api.preprod.capgo.app'],
    assets: preprod.assets,
    triggers: preprod.triggers,
    env: {
      ...preprod.env,
      QUEUE_DO_ROUTING: bindings.text('on'),
      HYPERDRIVE_CAPGO_DIRECT_EU: hyperdrive('preprod'),
    },
  },
  local: {
    ...base,
    name: 'capgo_api-local',
    triggers: [everyMinute, consume('capgo-posthog-events-local')],
    env: {
      ...selfBindings('capgo_api-local'),
      ...pluginStores('local'),
      ...posthogQueue('local'),
      ENV_NAME: bindings.text('capgo_api-local'),
      // Same routing as prod, see there.
      QUEUE_DO_ROUTING: bindings.text('on'),
      AI: bindings.ai({}),
      // The local GoTrue Worker (scripts/local-gotrue-worker.ts), started next to this one.
      GOTRUE: bindings.worker({ worker: 'capgo_gotrue-local' }),
    },
  },
  // Self-hosted workerd only (selfhost/capgo-workers), never deployed to Cloudflare.
  // scripts/selfhost/workers-plan.ts reads this mode and refuses any other binding
  // type: AI, Analytics Engine, Hyperdrive, D1 and send_email are Cloud-only. ENV_NAME
  // ends in -prod so the queue handler accepts the capgo-*-prod queues below.
  selfhost: {
    ...base,
    name: 'capgo_api-selfhost',
    triggers: [everyMinute, consume('capgo-posthog-events-prod')],
    env: {
      ...selfBindings('capgo_api-selfhost'),
      ...pluginStores('selfhost'),
      ...posthogQueue('prod'),
      ENV_NAME: bindings.text('capgo_api-prod'),
      // The GoTrue container, an external service in the generated config.
      GOTRUE: bindings.worker({ worker: 'gotrue' }),
    },
  },
  // Local API against the deployed GoTrue worker.
  local_gotrue: {
    ...base,
    name: 'capgo_api-local',
    env: {
      ...consoleEvents('capgo_api-local'),
      ...pluginStores('local'),
      ENV_NAME: bindings.text('capgo_api-local'),
      AI: bindings.ai({}),
      GOTRUE: bindings.worker({ worker: 'capgo_gotrue-prod', dev: { remote: true } }),
    },
  },
} satisfies Record<string, WorkerConfig>

export default defineModes(modes)
