import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { imagesForFiles, scopeOutputs, SELFHOST_IMAGES } from '../scripts/selfhost-images-scope.ts'

const keys = (files: string[]) => [...imagesForFiles(files)].sort()

// One file per kind of path each image's rules match, used to check the workflow's rough filter.
const REPRESENTATIVE_FILES = [
  'backend/migrations/20261203000000_example.sql',
  'backend/bootstrap.sql',
  'backend/reference/rbac.sql',
  'backend/seed.sql',
  'scripts/selfhost-setup.ts',
  'selfhost/capgo-setup/Dockerfile',
  'cloudflare_workers/gotrue/cloudflare.config.ts',
  'selfhost/capgo-workers/render-config.ts',
  'selfhost/r2-shim/src/index.ts',
  'scripts/selfhost/workers-plan.ts',
  'scripts/cloudflare.ts',
  'scripts/lib/cloudflare-config.ts',
  'cloudflare_workers/api/index.ts',
  'cloudflare_workers/api/assets/invoice/NotoSansCJKsc-Regular-subset.otf',
  'cloudflare_workers/files/index.ts',
  'cloudflare_workers/plugin/selfhost.ts',
  'backend/functions/_backend/public/app/get.ts',
  'backend/functions/_backend/plugin_runtime/utils/update.ts',
  'backend/functions/shared/plugin_stats_fallbacks.ts',
  'cli/src/ai/sse.ts',
  'cli/src/mcp/skill-catalog.ts',
  'messages/en.json',
  'messages/en.context.json',
  'backend/functions/_backend/auth/register.ts',
  'package.json',
  'bun.lock',
  'patches/emulate@0.9.0.patch',
  '.github/workflows/selfhost_images.yml',
  'scripts/selfhost-images-scope.ts',
  'selfhost/capgo-proxy/Caddyfile',
  'src/pages/index.vue',
  'public/favicon.ico',
  'messages/fr.json',
  'index.html',
  'vite.config.mts',
  'configs.json',
  'scripts/console-security-policy.ts',
  'shared/preview-subdomain.ts',
  'packages/capacitor-notifications/src/index.ts',
  'cli/src/key/vault-envelope.ts',
  'tsconfig.frontend.json',
]

function globToRegExp(glob: string): RegExp {
  const pattern = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*?/g, stars => stars === '**' ? '.*' : '[^/]*')
  return new RegExp(`^${pattern}$`)
}

describe('self-host images scope', () => {
  it('picks only the images a pull request can affect', () => {
    expect(keys(['backend/functions/_backend/public/app/get.ts'])).toEqual(['workers'])
    expect(keys(['cli/src/ai/sse.ts'])).toEqual(['workers'])
    expect(keys(['cli/src/ai/analyze.ts'])).toEqual([])
    expect(keys(['cloudflare_workers/plugin/index.ts'])).toEqual(['workers'])
    expect(keys(['selfhost/capgo-setup/Dockerfile'])).toEqual(['setup'])
    expect(keys(['cloudflare_workers/gotrue/cloudflare.config.ts'])).toEqual(['setup'])
    // The smoke test applies the migrations too.
    expect(keys(['backend/migrations/20261203000000_example.sql'])).toEqual(['setup', 'workers'])
    expect(keys(['selfhost/capgo-proxy/Caddyfile'])).toEqual(['proxy'])
    // The proxy image builds the console (and owns messages/*; api worker no longer bundles them).
    expect(keys(['src/pages/index.vue'])).toEqual(['proxy'])
    expect(keys(['messages/en.json', 'messages/en.context.json'])).toEqual(['proxy'])
    expect(keys(['backend/functions/_backend/utils/appOnboarding.ts'])).toEqual(['proxy', 'workers'])
    // The proxy image serves the invoice font itself; the api Worker serves it on Cloud.
    expect(keys(['cloudflare_workers/api/assets/invoice/NotoSansCJKsc-Regular-subset.otf'])).toEqual(['proxy', 'workers'])
    expect(keys(['cloudflare_workers/api/index.ts'])).toEqual(['workers'])
    expect(keys(['README.md', 'docs/selfhost-workers.md'])).toEqual([])
    expect(keys([])).toEqual([])
  })

  it('takes every image when the workflow or the scope rules change', () => {
    expect(keys(['.github/workflows/selfhost_images.yml'])).toEqual(['proxy', 'setup', 'workers'])
    expect(keys(['scripts/deploy-scope.ts'])).toEqual(['proxy', 'setup', 'workers'])
  })

  it('builds arm64 only for the images in scope (amd64 comes from the test jobs)', () => {
    expect(scopeOutputs(new Set(['workers']))).toEqual([
      'setup=false',
      'workers=true',
      'proxy=false',
      `build_matrix=${JSON.stringify({ include: [{ image: 'capgo-workers', arch: 'arm64', runner: 'ubuntu-24.04-arm' }] })}`,
      'any=true',
    ])
    expect(scopeOutputs(new Set())).toContain('any=false')
    const all = scopeOutputs(new Set(SELFHOST_IMAGES.map(image => image.key)))
    expect(all.find(line => line.startsWith('build_matrix='))).toContain('capgo-setup')
    expect(all.find(line => line.startsWith('build_matrix='))).toContain('capgo-workers')
    expect(all.find(line => line.startsWith('build_matrix='))).toContain('capgo-proxy')
  })

  it('keeps every image in the workflow: a test job and a Dockerfile per image', () => {
    const workflow = readFileSync(new URL('../.github/workflows/selfhost_images.yml', import.meta.url), 'utf8')
    for (const image of SELFHOST_IMAGES) {
      expect(workflow).toContain(`needs.changes.outputs.${image.key} == 'true'`)
      expect(workflow).toContain(`file: selfhost/${image.name}/Dockerfile`)
    }
  })

  it('starts the workflow for every file the scope rules match', () => {
    const workflow = parse(readFileSync(new URL('../.github/workflows/selfhost_images.yml', import.meta.url), 'utf8')) as { on: { pull_request: { paths: string[] } } }
    const globs = workflow.on.pull_request.paths.map(globToRegExp)
    for (const file of REPRESENTATIVE_FILES) {
      expect(imagesForFiles([file]).size, file).toBeGreaterThan(0)
      expect(globs.some(glob => glob.test(file)), file).toBe(true)
    }
  })
})
