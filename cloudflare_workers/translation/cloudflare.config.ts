import type { WorkerConfig } from 'cf/config'
import { bindings, triggers } from 'cf/config'
import { COMPATIBILITY_DATE, defineModes, route } from '../shared/cloudflare-config.ts'

function translation(environment: 'prod' | 'preprod' | 'alpha' | 'local') {
  const queue = `capgo-api-${environment}-translation-messages`
  return {
    name: `capgo_translation_console-${environment}`,
    compatibilityDate: COMPATIBILITY_DATE,
    compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env'],
    entrypoint: './index.ts',
    workersDev: false,
    logpush: true,
    placement: { mode: 'smart' },
    triggers: [
      triggers.queue({ name: queue, maxBatchSize: 1, maxBatchTimeout: 5, maxRetries: 5, retryDelay: 30 }),
    ],
    env: {
      ENV_NAME: bindings.text(`capgo_translation_console-${environment}`),
      AI: bindings.ai({}),
      DB_TRANSLATIONS: bindings.d1({ name: 'capgo_translation_console', id: 'af3c37eb-e571-43d6-acca-57c14ba0b9d5' }),
      TRANSLATION_MESSAGES_QUEUE: bindings.queue({ name: queue }),
    },
  } satisfies WorkerConfig
}

const prod = translation('prod')
const preprod = translation('preprod')
const alpha = translation('alpha')

export const modes = {
  prod: {
    ...prod,
    observability: { enabled: true, headSamplingRate: 1, issues: { enabled: true } },
    triggers: [
      ...route('capgo.app', 'api.capgo.app/translation*', 'api.capgo.com.cn/translation*'),
      ...route('usecapgo.com', 'api.usecapgo.com/translation*'),
      ...prod.triggers,
    ],
  },
  preprod: {
    ...preprod,
    observability: { enabled: true, issues: { enabled: true } },
    triggers: [
      ...route('capgo.app', 'api.preprod.capgo.app/translation*'),
      ...route('usecapgo.com', 'api.preprod.usecapgo.com/translation*'),
      ...preprod.triggers,
    ],
  },
  alpha: {
    ...alpha,
    observability: { enabled: true, issues: { enabled: true } },
    triggers: [
      ...route('capgo.app', 'api.dev.capgo.app/translation*'),
      ...route('usecapgo.com', 'api.dev.usecapgo.com/translation*'),
      ...alpha.triggers,
    ],
  },
  local: translation('local'),
} satisfies Record<string, WorkerConfig>

export default defineModes(modes)
