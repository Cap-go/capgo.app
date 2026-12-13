import { bindings, defineConfig } from 'cf/config'
import { COMPATIBILITY_DATE } from '../../cloudflare_workers/shared/cloudflare-config.ts'

// Test origin of the snippet edge answer probe (scripts/snippet-edge-probe/run.ts).
// Not part of any deploy pipeline: created and deleted by run.ts.
export default defineConfig({
  worker: {
    name: 'capgo-snippet-edge-probe',
    entrypoint: './origin-worker.ts',
    compatibilityDate: COMPATIBILITY_DATE,
    workersDev: false,
    domains: ['snippet-edge-probe-origin.capgo.app'],
    env: { PROBE_LOGS: bindings.r2({ name: 'capgo-snippet-edge-probe' }) },
  },
})
