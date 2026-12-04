// Which self-host images a change affects, for .github/workflows/selfhost_images.yml:
//
//   bun scripts/selfhost-images-scope.ts <base sha> <head sha>   pull request: the images its files affect
//   bun scripts/selfhost-images-scope.ts --all                   capgo-* tag: every image
//
// Prints GitHub step outputs: `<key>=true|false` per image and `build_matrix`, the arm64 builds
// to run. Each image's test job builds (and on a tag pushes) amd64 itself, so the matrix only
// adds arm64. A tag always takes every image: compose pins all of them to the same version.

import { execFileSync } from 'node:child_process'
import { deployMatchers } from './deploy-scope.ts'

export interface SelfhostImage {
  /** Step output name and workflow `if:` key. */
  key: 'setup' | 'workers' | 'proxy'
  /** ghcr.io/cap-go/<name>, built from selfhost/<name>/Dockerfile. */
  name: string
  matchers: RegExp[]
}

// Changes here can affect every image: the workflow itself and the scope rules.
const sharedMatchers = [
  /^\.github\/workflows\/selfhost_images\.yml$/,
  /^scripts\/selfhost-images-scope\.ts$/,
  /^scripts\/deploy-scope\.ts$/,
]

// What capgo-setup's image and test read: the migrations and the script that applies them.
const setupMatchers = [
  /^selfhost\/capgo-setup\//,
  /^scripts\/(selfhost-setup|local-db|supabase-worktree-config)\.ts$/,
  /^supabase\/bootstrap\.sql$/,
  /^supabase\/reference\//,
  /^supabase\/migrations\//,
]

export const SELFHOST_IMAGES: readonly SelfhostImage[] = [
  { key: 'setup', name: 'capgo-setup', matchers: setupMatchers },
  {
    key: 'workers',
    name: 'capgo-workers',
    matchers: [
      // The api, files and plugin Workers: the same files that trigger their Cloud deploys.
      ...deployMatchers.api,
      ...deployMatchers.files,
      ...deployMatchers.plugins,
      // Runtime inputs the deploy matchers do not list: the API's auth routes and the
      // translation endpoint's source context.
      /^supabase\/functions\/_backend\/auth\//,
      /^messages\/en\.context\.json$/,
      // The image build: lockfile, plugin self-host entry's shared bridge, generator, shim.
      /^bun\.lock$/,
      /^patches\//,
      /^supabase\/functions\/shared\//,
      /^selfhost\/capgo-workers\//,
      /^selfhost\/r2-shim\/src\//,
      /^scripts\/selfhost\//,
      /^scripts\/generate-plugin-route-hosts\.ts$/,
      // The smoke test prepares its database like capgo-setup, then loads the seed.
      ...setupMatchers.slice(1),
      /^supabase\/seed\.sql$/,
    ],
  },
  {
    key: 'proxy',
    name: 'capgo-proxy',
    matchers: [
      /^selfhost\/capgo-proxy\//,
      // The console build: what capgo_pr_preview.yml rebuilds the console for, the files
      // vite.config.mts imports, and what src/ imports from outside src/.
      /^src\//,
      /^public\//,
      /^messages\//,
      /^index\.html$/,
      /^vite\.config\.mts$/,
      /^configs\.json$/,
      /^scripts\/(utils\.mjs|serving-policy-status-url\.ts|console-security-policy\.ts|console-route-patterns\.ts)$/,
      /^shared\//,
      /^packages\//,
      /^cli\/src\/key\//,
      /^supabase\/functions\/shared\//,
      /^supabase\/functions\/_backend\/utils\//,
      /^supabase\/functions\/_backend\/plugin_runtime\/utils\//,
      /^(package\.json|bun\.lock|bunfig\.toml|\.npmrc)$/,
      /^tsconfig(\.[a-z]+)?\.json$/,
      /^patches\//,
    ],
  },
]

const ARM64_RUNNER = 'ubuntu-24.04-arm'

export function imagesForFiles(files: readonly string[]): Set<SelfhostImage['key']> {
  const all = files.some(file => sharedMatchers.some(pattern => pattern.test(file)))
  return new Set(SELFHOST_IMAGES
    .filter(image => all || files.some(file => image.matchers.some(pattern => pattern.test(file))))
    .map(image => image.key))
}

export function scopeOutputs(keys: ReadonlySet<SelfhostImage['key']>): string[] {
  const include = SELFHOST_IMAGES
    .filter(image => keys.has(image.key))
    .map(image => ({ image: image.name, arch: 'arm64', runner: ARM64_RUNNER }))
  return [
    ...SELFHOST_IMAGES.map(image => `${image.key}=${keys.has(image.key)}`),
    `build_matrix=${JSON.stringify({ include })}`,
    `any=${include.length > 0}`,
  ]
}

function changedFiles(base: string, head: string): string[] {
  for (const sha of [base, head]) {
    if (!/^[a-f0-9]{40}$/.test(sha))
      throw new Error(`Not a commit SHA: ${sha}`)
  }
  // Three dots: what the pull request changed since it left the base branch.
  return execFileSync('git', ['diff', '--name-only', `${base}...${head}`], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
}

function main(argv: string[]): number {
  try {
    const keys = argv[0] === '--all'
      ? new Set(SELFHOST_IMAGES.map(image => image.key))
      : argv.length === 2
        ? imagesForFiles(changedFiles(argv[0], argv[1]))
        : null
    if (!keys) {
      console.error('usage: bun scripts/selfhost-images-scope.ts <base sha> <head sha> | --all')
      return 2
    }
    console.log(scopeOutputs(keys).join('\n'))
    return 0
  }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (import.meta.main)
  process.exit(main(process.argv.slice(2)))
