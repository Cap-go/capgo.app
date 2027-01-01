import type { WorkerConfig } from 'cf/config'
import { bindings, exports } from 'cf/config'
import { COMPATIBILITY_DATE, defineModes, hyperdrive, route } from '../shared/cloudflare-config.ts'

const base = {
  compatibilityDate: COMPATIBILITY_DATE,
  compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env'],
  entrypoint: './index.ts',
  exports: {
    TerminalSession: exports.durableObject({ storage: 'sqlite' }),
  },
} satisfies Partial<WorkerConfig>

function terminalSession(worker: string) {
  return { TERMINAL_SESSION: bindings.durableObject({ worker, exportName: 'TerminalSession' }) }
}

export const modes = {
  prod: {
    ...base,
    name: 'capgo_terminal-prod',
    workersDev: false,
    logpush: true,
    observability: { enabled: true },
    triggers: route('capgo.app', 'api.capgo.app/terminal/*'),
    env: {
      ...terminalSession('capgo_terminal-prod'),
      ENV_NAME: bindings.text('capgo_terminal-prod'),
      // Sandboxes run on Boat (boat.dev) VMs; BOAT_API_KEY is a worker secret synced by CI.
      BOAT_TERMINAL_SANDBOX_TYPE: bindings.text('small'),
      HYPERDRIVE_CAPGO_DIRECT_EU: hyperdrive('primary'),
      // Labels each Boat VM with the version that created it (docs/terminal-git-sync-deploy-gates.md).
      CF_VERSION_METADATA: bindings.versionMetadata(),
    },
  },
  // Bundled by tests/terminal-mcp-streamable-do.unit.test.ts, never deployed.
  miniflare: {
    ...base,
    name: 'capgo_terminal_miniflare',
    logpush: false,
    env: {
      ...terminalSession('capgo_terminal_miniflare'),
      HYPERDRIVE_CAPGO_DIRECT_EU: bindings.hyperdrive({
        id: '00000000-0000-0000-0000-000000000001',
        dev: { connectionString: 'postgres://user:password@127.0.0.1:5432/postgres' },
      }),
    },
  },
} satisfies Record<string, WorkerConfig>

export default defineModes(modes)
