import { readFileSync } from 'node:fs'
import { vi } from 'vitest'
import * as email from './stubs/cloudflare-email.ts'
import * as workers from './stubs/cloudflare-workers.ts'

// Bun counterpart of the `cloudflare:*` aliases and template loader in vitest.config.unit.ts.
vi.mock('cloudflare:workers', () => workers)
vi.mock('cloudflare:email', () => email)

interface BunPluginBuild {
  onLoad: (options: { filter: RegExp }, load: (args: { path: string }) => { contents: string, loader: 'js' }) => void
}

// Reached through globalThis: importing `bun` types would change the backend typecheck.
const { Bun } = globalThis as unknown as { Bun: { plugin: (plugin: { name: string, setup: (build: BunPluginBuild) => void }) => void } }

// Bun turns .html imports into HTML bundles; the Workers import them as text.
Bun.plugin({
  name: 'auth-email-templates',
  setup(build) {
    build.onLoad({ filter: /\/cloudflare_workers\/api\/email_templates\/.*\.html$/ }, ({ path }) => ({
      contents: `export default ${JSON.stringify(readFileSync(path, 'utf8'))}`,
      loader: 'js',
    }))
  },
})
