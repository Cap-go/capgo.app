// Usage: bun run test:unit [tests/<name>.unit.test.ts | <name filter> ...] [-t <pattern>]
// Runs tests/*.unit.test.ts with `bun test`, each file isolated. The same files
// still run on Node with Vitest:
// `bunx vitest run --config vitest.config.unit.ts`.
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { argv, execPath, exit } from 'node:process'

const VALUE_FLAGS = new Set(['-t', '--test-name-pattern', '--timeout', '--preload', '--reporter', '--reporter-outfile'])
const all = readdirSync('tests').filter(name => name.endsWith('.unit.test.ts')).sort().map(name => `tests/${name}`)
const flags: string[] = []
const filters: string[] = []

const args = argv.slice(2)
for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  if (!arg.startsWith('-')) {
    filters.push(arg.replace(/^\.\//, ''))
    continue
  }
  flags.push(arg)
  if (VALUE_FLAGS.has(arg) && i + 1 < args.length)
    flags.push(args[++i])
}

// Only ever hand Bun exact unit test paths, so no argument can widen the run.
const files = filters.length === 0
  ? all
  : all.filter(file => filters.some(filter => filter.endsWith('.test.ts') ? file === filter : file.includes(filter)))
if (files.length === 0) {
  console.error(`No unit test file matches: ${filters.join(' ')}`)
  exit(1)
}

const { status } = spawnSync(execPath, [
  'test',
  '--parallel',
  '--timeout=30000',
  '--only-failures',
  '--preload=./tests/bun-unit.setup.ts',
  ...flags,
  ...files.map(file => `./${file}`),
], { stdio: 'inherit' })

exit(status ?? 1)
