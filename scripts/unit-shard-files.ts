// Usage: bun scripts/unit-shard-files.ts <index>/<total>
import { readdirSync } from 'node:fs'
import process from 'node:process'

// Rounded Vitest file times in ms (four-worker local run, cold migration cache).
// Leave a small cost for the long tail of short files and their worker setup.
export const defaultWeightMs = 100
const weights: Record<string, number> = {
  'terminal-git-sync': 15700,
  'deployment-state': 8500,
  'cicd-setup-guide': 3900,
  'app-onboarding-apikey-runtime': 3800,
  'cron_sync_sub': 2900,
  'build-table-next-steps': 2800,
  'private-table-rls-policies': 2400,
  'backend-alert-resilience': 2200,
  'background-service-readiness': 2000,
  'read-replica-release-workflow': 1900,
  'console-security-policy': 1800,
  'read-replica-manifest-exclusion': 1700,
  'app-onboarding-progress-integration': 1700,
  'product-rules-round7': 1600,
  'version-notification-query': 1400,
  'restore-pg-net-migration': 1300,
  'statistics-retries': 1300,
  'retry-transient-ci-run': 1200,
  'resend-email-page': 1200,
  'scan-scanner-lifecycle': 1100,
  'hosted-auth-signups': 1100,
  'plugin-worker-size': 1100,
  'ios-signing-setup': 1100,
  'read-replica-schema-new-table': 1100,
  'snippet-edge-answer': 1000,
  'build-table-onboarding-access': 1000,
  'console-client': 1000,
  'snippet-workerd-contract': 1000,
  'drop-pg-net-major-migration': 900,
  'evaluate-conversion-experiments': 800,
  'invoice-pdf': 700,
  'release-recommendation-flow': 700,
  'notification-claim-precision': 700,
  'release-usage-db': 700,
  'restore-edge-queue-wakeups-migration': 700,
  'delta-files-compact': 500,
  'read-replica-commit-marker-privileges': 300,
  'queue-do-targets': 300,
}

export function unitFileWeight(file: string) {
  const name = file.slice('tests/'.length, -'.unit.test.ts'.length)
  return Object.hasOwn(weights, name) ? weights[name] : defaultWeightMs
}

export function unitShards(total: number) {
  const files = readdirSync(new URL('../tests/', import.meta.url))
    .filter(name => name.endsWith('.unit.test.ts'))
    .map(name => `tests/${name}`)
    .sort()
    .sort((a, b) => unitFileWeight(b) - unitFileWeight(a))

  if (!Number.isInteger(total) || total < 1 || total > files.length)
    throw new Error(`Expected between 1 and ${files.length} unit shards`)

  const shards = Array.from({ length: total }, () => ({ ms: 0, files: [] as string[] }))
  for (const file of files) {
    const target = shards.reduce((best, shard) => shard.ms < best.ms ? shard : best)
    target.files.push(file)
    target.ms += unitFileWeight(file)
  }
  return shards.map(shard => shard.files.sort())
}

if (import.meta.main) {
  const match = process.argv[2]?.match(/^(\d+)\/(\d+)$/)
  const index = Number(match?.[1])
  const total = Number(match?.[2])
  if (!match || index < 1 || index > total) {
    console.error('Usage: bun scripts/unit-shard-files.ts <index>/<total>')
    process.exit(2)
  }
  console.log(unitShards(total)[index - 1].join(' '))
}
