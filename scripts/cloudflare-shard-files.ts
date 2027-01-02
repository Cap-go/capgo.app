/**
 * Prints the Cloudflare API integration test files for one CI shard, balanced by
 * measured duration instead of Vitest's alphabetical file-count sharding.
 *
 * Usage: bun scripts/cloudflare-shard-files.ts <index>/<total>
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const testsDir = join(repoRoot, 'tests')

const EXCLUDED_FILES = new Set([
  'tests/published-cli-rpc-contract.test.ts',
  'tests/updates.test.ts',
  'tests/updates-manifest.test.ts',
  'tests/stats.test.ts',
  'tests/channel_self.test.ts',
  'tests/plugin-kv-state.test.ts',
])

// Heavy files measured from CI run logs (seconds); unlisted files default to 2s.
const WEIGHT_SECONDS: Record<string, number> = {
  'tests/sso.test.ts': 24,
  'tests/bundle-upload-session.test.ts': 14,
  'tests/apikeys.test.ts': 11,
  'tests/apikey-role-permission-escalation.test.ts': 9,
  'tests/organization-api.test.ts': 8,
  'tests/app-transfer-acl-writes.test.ts': 8,
  'tests/webhooks.test.ts': 6,
  'tests/agent-identity.test.ts': 6,
  'tests/mcp-remote.test.ts': 5,
  'tests/channel.test.ts': 5,
  'tests/tus-upload.test.ts': 4,
  'tests/set-manifest.test.ts': 4,
  'tests/private-error-cases.test.ts': 4,
  'tests/preview-version-ownership.test.ts': 4,
  'tests/build-credentials.test.ts': 4,
  'tests/apikeys-expiration.test.ts': 4,
}

export function assignFilesToShards(files: string[], total: number): string[][] {
  const shards = Array.from({ length: total }, () => ({ seconds: 0, files: [] as string[] }))
  // Shard 1 also runs the published CLI contract and the CLI integration tests.
  if (total > 1)
    shards[0].seconds = 40
  const ordered = [...files].sort((a, b) => {
    const delta = (WEIGHT_SECONDS[b] ?? 2) - (WEIGHT_SECONDS[a] ?? 2)
    return delta !== 0 ? delta : a.localeCompare(b)
  })
  for (const file of ordered) {
    const target = shards.reduce((best, shard) => (shard.seconds < best.seconds ? shard : best))
    target.files.push(file)
    target.seconds += WEIGHT_SECONDS[file] ?? 2
  }
  return shards.map(shard => shard.files.sort())
}

function listCloudflareApiTestFiles(): string[] {
  const localDbFiles = new Set(
    readFileSync(join(testsDir, 'local-db-sql-tests.txt'), 'utf8')
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean),
  )

  return readdirSync(testsDir)
    .filter(name => name.endsWith('.test.ts') && !name.endsWith('.unit.test.ts') && !name.startsWith('cli'))
    .map(name => `tests/${name}`)
    .filter(file => !EXCLUDED_FILES.has(file) && !localDbFiles.has(file))
    .sort()
}

function main() {
  const match = process.argv[2]?.match(/^(\d+)\/(\d+)$/)
  const index = Number(match?.[1])
  const total = Number(match?.[2])
  if (!match || index < 1 || index > total) {
    console.error('Usage: bun scripts/cloudflare-shard-files.ts <index>/<total>')
    process.exit(2)
  }

  const files = listCloudflareApiTestFiles()
  const shard = assignFilesToShards(files, total)[index - 1]
  if (!shard || shard.length === 0) {
    console.error(`Shard ${index}/${total} has no test files`)
    process.exit(1)
  }
  console.log(shard.join(' '))
}

if (import.meta.main)
  main()
