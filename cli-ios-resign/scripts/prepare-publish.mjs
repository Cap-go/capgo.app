// Stage per-platform npm packages for @capgo/cli-ios-resign-<platform>-<arch>.
// Usage: node cli-ios-resign/scripts/prepare-publish.mjs <semver> <target>
// Reads the compiled binary from cli-ios-resign/target/<rustTarget>/release/capgo-ios-resign[.exe]
// using a fixed allowlist of target descriptors (no untrusted path segments).
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const TARGETS = new Map([
  ['darwin-arm64', { id: 'darwin-arm64', os: ['darwin'], cpu: ['arm64'], rustTarget: 'aarch64-apple-darwin', ext: '' }],
  ['darwin-x64', { id: 'darwin-x64', os: ['darwin'], cpu: ['x64'], rustTarget: 'x86_64-apple-darwin', ext: '' }],
  ['linux-x64', { id: 'linux-x64', os: ['linux'], cpu: ['x64'], rustTarget: 'x86_64-unknown-linux-gnu', ext: '' }],
  ['linux-arm64', { id: 'linux-arm64', os: ['linux'], cpu: ['arm64'], rustTarget: 'aarch64-unknown-linux-gnu', ext: '' }],
  ['win32-x64', { id: 'win32-x64', os: ['win32'], cpu: ['x64'], rustTarget: 'x86_64-pc-windows-msvc', ext: '.exe' }],
])

const [, , version, rawTarget] = process.argv
if (!version || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
  console.error(`Invalid semver version: "${version ?? ''}"`)
  process.exit(1)
}
const spec = TARGETS.get(rawTarget ?? '')
if (!spec) {
  console.error(`Unsupported target "${rawTarget ?? ''}". Expected one of: ${[...TARGETS.keys()].join(', ')}`)
  process.exit(1)
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const binName = `capgo-ios-resign${spec.ext}`
const binaryPath = join(root, 'target', spec.rustTarget, 'release', binName)
if (!existsSync(binaryPath)) {
  console.error(`Missing built binary at "${binaryPath}"`)
  process.exit(1)
}

const pkgDir = join(root, 'npm', spec.id)
const binDir = join(pkgDir, 'bin')
rmSync(pkgDir, { recursive: true, force: true })
mkdirSync(binDir, { recursive: true })

const destBin = join(binDir, binName)
copyFileSync(binaryPath, destBin)
if (spec.ext === '')
  chmodSync(destBin, 0o755)

const licensePath = join(root, '..', 'LICENSE')
if (existsSync(licensePath))
  copyFileSync(licensePath, join(pkgDir, 'LICENSE'))

const manifest = {
  name: `@capgo/cli-ios-resign-${spec.id}`,
  version,
  description: `Local iOS IPA re-signing and USB/Wi-Fi installer helper binary for @capgo/cli (${spec.id})`,
  license: 'AGPL-3.0-only',
  os: spec.os,
  cpu: spec.cpu,
  bin: {
    'capgo-ios-resign': `bin/${binName}`,
  },
  files: ['bin', 'LICENSE'],
  repository: {
    type: 'git',
    url: 'git+https://github.com/Cap-go/capgo.app.git',
    directory: 'cli-ios-resign',
  },
  homepage: 'https://github.com/Cap-go/capgo.app/tree/main/cli-ios-resign#readme',
  publishConfig: {
    access: 'public',
  },
}

writeFileSync(join(pkgDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Prepared ${manifest.name}@${version} -> ${destBin}`)
