import type { WorkerConfig } from 'cf/config'
import { bindings, exports } from 'cf/config'
import { COMPATIBILITY_DATE, datasets, defineModes, FILES_BANDWIDTH_ZONE_TAGS, hyperdrive, pluginStatePointers, route } from '../shared/cloudflare-config.ts'

const base = {
  compatibilityDate: COMPATIBILITY_DATE,
  compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env', 'enable_request_signal'],
  entrypoint: './index.ts',
  workersDev: false,
  logpush: true,
  cache: { enabled: false },
  exports: {
    // Its live namespace uses the key-value backend and cannot move to SQLite.
    // Read docs/durable-objects.md before changing it.
    AttachmentUploadHandler: exports.durableObject({ storage: 'legacy-kv' }),
  },
} satisfies Partial<WorkerConfig>

function uploadHandler(worker: string) {
  return { ATTACHMENT_UPLOAD_HANDLER: bindings.durableObject({ worker, exportName: 'AttachmentUploadHandler' }) }
}

export const modes = {
  prod: {
    ...base,
    name: 'capgo_files-prod',
    cache: { enabled: true, crossVersionCache: true },
    exports: {
      ...base.exports,
      default: exports.worker({ cache: { enabled: false } }),
      CachedFiles: exports.worker({ cache: { enabled: true } }),
    },
    observability: { enabled: true, headSamplingRate: 0.001, issues: { enabled: true } },
    // TODO: remove after we switched cli to new domain
    domains: ['files.capgo.app'],
    triggers: [
      ...route(
        'capgo.app',
        // Wildcard subdomain for bundle preview - serves files from root so assets work
        // Format: {app_id}-{version_id}.preview.capgo.app
        '*.preview.capgo.app/*',
        // No special domain to ease clients who allow specific domains only
        'api.capgo.app/files*',
        'api.capgo.com.cn/files*',
        'plugin.capgo.app/files*',
        'plugin.eu.capgo.app/files*',
        'plugin.na.capgo.app/files*',
        'plugin.sa.capgo.app/files*',
        'plugin.af.capgo.app/files*',
        'plugin.as.capgo.app/files*',
        'plugin.oc.capgo.app/files*',
        'plugin.hk.capgo.app/files*',
        'plugin.jp.capgo.app/files*',
        'plugin.me.capgo.app/files*',
      ),
      ...route('usecapgo.com', 'api.usecapgo.com/files*'),
    ],
    env: {
      ...uploadHandler('capgo_files-prod'),
      ...datasets(['BANDWIDTH_USAGE']),
      ...pluginStatePointers('prod'),
      ENV_NAME: bindings.text('capgo_files-prod'),
      FILES_BANDWIDTH_ZONE_TAGS: bindings.text(FILES_BANDWIDTH_ZONE_TAGS),
      HYPERDRIVE_CAPGO_DIRECT_EU: hyperdrive('primary'),
      HYPERDRIVE_CAPGO_READ_EU: hyperdrive('readEu'),
      ATTACHMENT_BUCKET: bindings.r2({ name: 'capgo' }),
      // Verifies console JWTs against our GoTrue, never hosted Supabase Auth.
      GOTRUE: bindings.worker({ worker: 'capgo_gotrue-prod' }),
    },
  },
  preprod: {
    ...base,
    name: 'capgo_files-preprod',
    observability: { enabled: true, issues: { enabled: true } },
    // TODO: remove after we switched cli to new domain
    domains: ['files.preprod.capgo.app'],
    triggers: [
      ...route('capgo.app', '*.preview.preprod.capgo.app/*', 'api.preprod.capgo.app/files*', 'plugin.preprod.capgo.app/files*'),
      ...route('usecapgo.com', 'api.preprod.usecapgo.com/files*'),
    ],
    env: {
      ...uploadHandler('capgo_files-preprod'),
      ...datasets(['BANDWIDTH_USAGE'], '_preprod'),
      ...pluginStatePointers('preprod'),
      ENV_NAME: bindings.text('capgo_files-preprod'),
      HYPERDRIVE_CAPGO_DIRECT_EU: hyperdrive('preprod'),
      ATTACHMENT_BUCKET: bindings.r2({ name: 'capgo-preprod' }),
    },
  },
  alpha: {
    ...base,
    name: 'capgo_files-alpha',
    observability: { enabled: true, issues: { enabled: true } },
    triggers: [
      ...route('capgo.app', '*.preview.dev.capgo.app/*', 'api.dev.capgo.app/files*', 'plugin.dev.capgo.app/files*'),
      ...route('usecapgo.com', 'api.dev.usecapgo.com/files*'),
    ],
    env: {
      ...uploadHandler('capgo_files-alpha'),
      ...datasets(['BANDWIDTH_USAGE']),
      ...pluginStatePointers('alpha'),
      ENV_NAME: bindings.text('capgo_files-alpha'),
      // Same replicas as the alpha plugin worker: deletion lookups of apps
      // with region deselections read them, never the primary.
      HYPERDRIVE_CAPGO_READ_EU: hyperdrive('readEu'),
      ATTACHMENT_BUCKET: bindings.r2({ name: 'capgo-alpha' }),
    },
  },
  // Self-hosted workerd only (selfhost/capgo-workers), never deployed to Cloudflare.
  // ATTACHMENT_BUCKET's bucket is also the S3 bucket utils/s3.ts uses (S3_BUCKET): the
  // R2 S3 shim maps R2 keys to the same S3 keys.
  selfhost: {
    ...base,
    name: 'capgo_files-selfhost',
    env: {
      ...uploadHandler('capgo_files-selfhost'),
      ...pluginStatePointers('selfhost'),
      ENV_NAME: bindings.text('capgo_files-prod'),
      ATTACHMENT_BUCKET: bindings.r2({ name: 'capgo' }),
      // The GoTrue container, an external service in the generated config.
      GOTRUE: bindings.worker({ worker: 'gotrue' }),
    },
  },
  local: {
    ...base,
    name: 'capgo_files-local',
    env: {
      ...uploadHandler('capgo_files-local'),
      ...pluginStatePointers('local'),
      ENV_NAME: bindings.text('capgo_files-local'),
      ATTACHMENT_BUCKET: bindings.r2({ name: 'capgo-local' }),
      // The local GoTrue Worker (scripts/local-gotrue-worker.ts), started next to this one.
      GOTRUE: bindings.worker({ worker: 'capgo_gotrue-local' }),
    },
  },
} satisfies Record<string, WorkerConfig>

export default defineModes(modes)
