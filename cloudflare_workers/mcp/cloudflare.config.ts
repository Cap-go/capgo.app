import type { WorkerConfig } from 'cf/config'
import { bindings } from 'cf/config'
import { COMPATIBILITY_DATE, defineModes, hyperdrive } from '../shared/cloudflare-config.ts'

// Dedicated hosted MCP worker: serves supabase/functions/_backend/mcp on mcp.capgo.app.
// Secrets are the capgo_api ones, pushed by hand with deploy:cloudflare_env:mcp:prod (same .env.prod file).
// Tools replay public API calls on capgo_api through the API service binding.

const base = {
  compatibilityDate: COMPATIBILITY_DATE,
  compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env', 'enable_request_signal'],
  entrypoint: './index.ts',
  workersDev: false,
  logpush: true,
  placement: { region: 'aws:eu-west-2' },
} satisfies Partial<WorkerConfig>

export const modes = {
  prod: {
    ...base,
    name: 'capgo_mcp-prod',
    // `domains` makes wrangler deploy create the DNS record and certificate.
    domains: ['mcp.capgo.app'],
    observability: { enabled: true, headSamplingRate: 1, issues: { enabled: true } },
    env: {
      ENV_NAME: bindings.text('capgo_mcp-prod'),
      // Canonical MCP resource and OAuth issuer. Authorization server metadata is served by this
      // worker at https://mcp.capgo.app/.well-known/oauth-authorization-server (RFC 8414).
      MCP_OAUTH_ISSUER: bindings.text('https://mcp.capgo.app'),
      MCP_OAUTH_API_ORIGIN: bindings.text('https://mcp.capgo.app'),
      // Origin given to tool requests replayed on capgo_api through the API binding.
      MCP_API_DISPATCH_ORIGIN: bindings.text('https://api.capgo.app'),
      API: bindings.worker({ worker: 'capgo_api-prod' }),
      // Verifies JWTs against our GoTrue, never hosted Supabase Auth.
      GOTRUE: bindings.worker({ worker: 'capgo_gotrue-prod' }),
      POSTHOG_QUEUE: bindings.queue({ name: 'capgo-posthog-events-prod' }),
      POSTHOG_DLQ: bindings.queue({ name: 'capgo-posthog-events-prod-dlq' }),
      HYPERDRIVE_CAPGO_DIRECT_EU: hyperdrive('primary'),
      HYPERDRIVE_CAPGO_READ_PLUGIN_STATE_EU: hyperdrive('readEu'),
    },
  },
} satisfies Record<string, WorkerConfig>

export default defineModes(modes)
