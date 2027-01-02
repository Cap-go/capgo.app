// Usage: bun scripts/unit-shard-files.ts <index>/<total>
import { readdirSync } from 'node:fs'
import process from 'node:process'

// Rounded file times in ms. Leave a small cost for the long tail of short files.
const defaultWeightMs = 100
const weights: Record<string, number> = {
  'do-leak-workerd': 6000,
  'private-table-rls-policies': 5000,
  'doc-agent-feedback-quota': 500,
}

function unitFileWeight(file: string) {
  const name = file.slice('tests/'.length, -'.unit.test.ts'.length)
  return Object.hasOwn(weights, name) ? weights[name] : defaultWeightMs
}

function unitShards(total: number) {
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
