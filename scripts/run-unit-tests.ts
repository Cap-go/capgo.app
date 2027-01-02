// Usage: bun run test:unit [tests/<name>.unit.test.ts ...]
// Runs tests/*.unit.test.ts with `bun test`, each file isolated. The same files
// still run on Node with Vitest:
// `bunx vitest run --config vitest.config.unit.ts`.
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { argv, execPath, exit } from 'node:process'

const args = argv.slice(2)
const flags = args.filter(arg => arg.startsWith('-'))
const requested = args.filter(arg => !arg.startsWith('-'))
const files = requested.length > 0
  ? requested
  : readdirSync('tests').filter(name => name.endsWith('.unit.test.ts')).sort().map(name => `tests/${name}`)

const { status } = spawnSync(execPath, [
  'test',
  '--parallel',
  '--timeout=30000',
  '--only-failures',
  '--preload=./tests/bun-unit.setup.ts',
  ...flags,
  // A leading ./ makes Bun match the exact path instead of a substring.
  ...files.map(file => file.endsWith('.test.ts') && !/^[./]/.test(file) ? `./${file}` : file),
], { stdio: 'inherit' })

exit(status ?? 1)
