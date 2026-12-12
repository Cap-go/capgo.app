import type { WorkerConfig } from 'cf/config'
import { bindings } from 'cf/config'
import { COMPATIBILITY_DATE, defineModes, route } from '../shared/cloudflare-config.ts'

// The files come from dist (wrangler.config.ts): build the console before this Worker.
const base = {
  compatibilityDate: COMPATIBILITY_DATE,
  compatibilityFlags: ['nodejs_compat'],
  // Runs only for requests that match no file in dist: missing /assets/* get a
  // 404 that is never cached, everything else keeps the SPA fallback.
  entrypoint: './index.ts',
  assets: { notFoundHandling: 'single-page-application' },
  workersDev: false,
  env: { ASSETS: bindings.assets() },
} satisfies Partial<WorkerConfig>

export const modes = {
  dev: { ...base, name: 'capgo_webapp-dev', domains: ['console.dev.capgo.app'] },
  preprod: { ...base, name: 'capgo_webapp-preprod', domains: ['console.preprod.capgo.app'] },
  prod: {
    ...base,
    name: 'capgo_webapp-prod',
    domains: ['console.capgo.app'],
    triggers: route('capgo.app', 'console.capgo.com.cn/*'),
  },
} satisfies Record<string, WorkerConfig>

export default defineModes(modes)
