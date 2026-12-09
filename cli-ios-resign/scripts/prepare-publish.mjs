// Stage per-platform npm packages for @capgo/cli-ios-resign-<platform>-<arch>.
// Usage: node cli-ios-resign/scripts/prepare-publish.mjs <semver> <target> <binary-path>
// Example: node cli-ios-resign/scripts/prepare-publish.mjs 0.1.0 darwin-arm64 dist/darwin-arm64/capgo-ios-resign
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const TARGETS = {
  'darwin-arm64': { os: ['darwin'], cpu: ['arm64'], ext: '' },
  'darwin-x64': { os: ['darwin'], cpu: ['x64'], ext: '' },
  'linux-x64': { os: ['linux'], cpu: ['x64'], ext: '' },
  'linux-arm64': { os: ['linux'], cpu: ['arm64'], ext: '' },
  'win32-x64': { os: ['win32'], cpu: ['x64'], ext: '.exe' },
}

const [, , version, target, binaryPath] = process.argv
if (!version || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
  console.error(`Invalid semver version: "${version ?? ''}"`)
  process.exit(1)
}
const spec = TARGETS[target]
if (!spec) {
  console.error(`Unsupported target "${target ?? ''}". Expected one of: ${Object.keys(TARGETS).join(', ')}`)
  process.exit(1)
}
if (!binaryPath || !existsSync(binaryPath)) {
  console.error(`Missing built binary at "${binaryPath ?? ''}"`)
  process.exit(1)
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkgDir = join(root, 'npm', target)
const binDir = join(pkgDir, 'bin')
rmSync(pkgDir, { recursive: true, force: true })
mkdirSync(binDir, { recursive: true })

const binName = `capgo-ios-resign${spec.ext}`
const destBin = join(binDir, binName)
copyFileSync(binaryPath, destBin)
if (spec.ext === '')
  chmodSync(destBin, 0o755)

const licensePath = join(root, '..', 'LICENSE')
if (existsSync(licensePath))
  copyFileSync(licensePath, join(pkgDir, 'LICENSE'))

const manifest = {
  name: `@capgo/cli-ios-resign-${target}`,
  version,
  description: `Local iOS IPA re-signing and USB/Wi-Fi installer helper binary for @capgo/cli (${target})`,
  license: 'AGPL-3.0-only',
  os: spec.os,
  cpu: spec.cpu,
  files: ['bin', 'LICENSE'],
  repository: {
    type: 'git',
    url: 'https://github.com/Cap-go/capgo.app',
    directory: 'cli-ios-resign',
  },
  homepage: 'https://github.com/Cap-go/capgo.app/tree/main/cli-ios-resign#readme',
  publishConfig: {
    access: 'public',
  },
}

writeFileSync(join(pkgDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Prepared ${manifest.name}@${version} -> ${destBin}`)
