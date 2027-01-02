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
  'scripts/selfhost-setup.ts',
  'scripts/local-db.ts',
  'scripts/supabase-worktree-config.ts',
  'selfhost/capgo-setup/Dockerfile',
  'cloudflare_workers/gotrue/cloudflare.config.ts',
  'selfhost/capgo-workers/render-config.ts',
  'selfhost/r2-shim/src/index.ts',
  'scripts/selfhost/workers-plan.ts',
  'scripts/cloudflare.ts',
  'scripts/lib/cloudflare-config.ts',
  'cloudflare_workers/api/cloudflare.config.ts',
  'cloudflare_workers/files/wrangler.config.ts',
  'cloudflare_workers/api/assets/invoice/NotoSansCJKsc-Regular-subset.otf',
  'cloudflare_workers/plugin/selfhost.ts',
  'bun.lock',
  'patches/emulate@0.9.0.patch',
  '.github/workflows/selfhost_images.yml',
  'scripts/selfhost-images-scope.ts',
  'selfhost/capgo-proxy/Caddyfile',
  'vite.config.mts',
  'configs.json',
]

function globToRegExp(glob: string): RegExp {
  const pattern = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*?/g, stars => stars === '**' ? '.*' : '[^/]*')
  return new RegExp(`^${pattern}$`)
}

describe('self-host images scope', () => {
  it('picks only the images a pull request can affect', () => {
    expect(keys(['cloudflare_workers/plugin/selfhost.ts'])).toEqual(['workers'])
    expect(keys(['selfhost/capgo-setup/Dockerfile'])).toEqual(['setup'])
    expect(keys(['cloudflare_workers/gotrue/cloudflare.config.ts'])).toEqual(['setup'])
    expect(keys(['backend/migrations/20261203000000_example.sql'])).toEqual(['setup'])
    expect(keys(['selfhost/capgo-proxy/Caddyfile'])).toEqual(['proxy'])
    expect(keys(['backend/functions/_backend/public/app/get.ts', 'src/pages/index.vue', 'README.md'])).toEqual([])
  })

  it('takes every image when the workflow or the scope rules change', () => {
    expect(keys(['.github/workflows/selfhost_images.yml'])).toEqual(['proxy', 'setup', 'workers'])
  })

  it('builds arm64 only when a Dockerfile changes (amd64 comes from the test jobs)', () => {
    expect(scopeOutputs(new Set(['workers']), ['selfhost/capgo-workers/Dockerfile'])).toEqual([
      'setup=false',
      'workers=true',
      'proxy=false',
      `build_matrix=${JSON.stringify({ include: [{ image: 'capgo-workers', arch: 'arm64', runner: 'ubuntu-24.04-arm' }] })}`,
      'any=true',
      'arm64=true',
    ])
    expect(scopeOutputs(new Set(['workers']), ['bun.lock'])).toContain('arm64=false')
    expect(scopeOutputs(new Set(), [])).toContain('any=false')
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
