// Which self-host images a change affects, for .github/workflows/selfhost_images.yml:
//
//   bun scripts/selfhost-images-scope.ts <base sha> <head sha>   the images a pull request's files affect
//
// Prints GitHub step outputs: `<key>=true|false` per image and `build_matrix`, the arm64 builds
// to run. Each image's test job builds amd64 itself; arm64 is built only when a Dockerfile changes.
// Application code is covered by tests.yml, so only packaging and self-host inputs count here.

import { execFileSync } from 'node:child_process'

export interface SelfhostImage {
  /** Step output name and workflow `if:` key. */
  key: 'setup' | 'workers' | 'proxy'
  /** Image name, built from selfhost/<name>/Dockerfile. */
  name: string
  matchers: RegExp[]
}

// Changes here can affect every image: the workflow itself and the scope rules.
const sharedMatchers = [
  /^\.github\/workflows\/selfhost_images\.yml$/,
  /^scripts\/selfhost-images-scope\.ts$/,
]

// What capgo-setup's image and test read: the migrations and the script that applies them.
const setupMatchers = [
  /^selfhost\/capgo-setup\//,
  /^scripts\/(selfhost-setup|local-db|supabase-worktree-config)\.ts$/,
  /^backend\/bootstrap\.sql$/,
  /^backend\/reference\//,
  /^backend\/migrations\//,
]

export const SELFHOST_IMAGES: readonly SelfhostImage[] = [
  {
    key: 'setup',
    name: 'capgo-setup',
    matchers: [
      ...setupMatchers,
      /^cloudflare_workers\/gotrue\/cloudflare\.config\.ts$/,
    ],
  },
  {
    key: 'workers',
    name: 'capgo-workers',
    matchers: [
      // Worker configs and bindings, and the self-host plugin entry.
      /^cloudflare_workers\/(api|files|plugin)\/(cloudflare\.config|wrangler\.config|selfhost[a-z_]*)\.ts$/,
      // The image build: lockfile, generator, shim.
      /^bun\.lock$/,
      /^patches\//,
      /^selfhost\/capgo-workers\//,
      /^selfhost\/r2-shim\/src\//,
      /^scripts\/selfhost\//,
      /^scripts\/(cloudflare|lib\/cloudflare-config)\.ts$/,
    ],
  },
  {
    key: 'proxy',
    name: 'capgo-proxy',
    matchers: [
      /^selfhost\/capgo-proxy\//,
      // The invoice font files the Dockerfile copies next to the console.
      /^cloudflare_workers\/api\/assets\/invoice\//,
      // The console build configuration.
      /^vite\.config\.mts$/,
      /^configs\.json$/,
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

export function scopeOutputs(keys: ReadonlySet<SelfhostImage['key']>, files: readonly string[]): string[] {
  const include = SELFHOST_IMAGES
    .filter(image => keys.has(image.key) && files.some(file => file.startsWith(`selfhost/${image.name}/Dockerfile`)))
    .map(image => ({ image: image.name, arch: 'arm64', runner: ARM64_RUNNER }))
  return [
    ...SELFHOST_IMAGES.map(image => `${image.key}=${keys.has(image.key)}`),
    `build_matrix=${JSON.stringify({ include })}`,
    `any=${keys.size > 0}`,
    `arm64=${include.length > 0}`,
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
    if (argv.length !== 2) {
      console.error('usage: bun scripts/selfhost-images-scope.ts <base sha> <head sha>')
      return 2
    }
    const files = changedFiles(argv[0], argv[1])
    console.log(scopeOutputs(imagesForFiles(files), files).join('\n'))
    return 0
  }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (import.meta.main)
  process.exit(main(process.argv.slice(2)))
