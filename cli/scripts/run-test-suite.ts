#!/usr/bin/env bun
/**
 * Runs every `bun run test:*` step listed in the `test:suite` package script.
 *
 * Setup steps run first and in order; the remaining steps run in a bounded
 * parallel pool (each step is its own process with its own temp dirs). Output is
 * buffered per step and printed when the step finishes so logs stay readable.
 *
 * Usage: bun scripts/run-test-suite.ts [--serial] [--concurrency=N]
 */
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

// Steps that prepare shared state for later steps. They must finish before the pool starts.
const SETUP_STEPS = new Set(['test:helper-dce', 'test:version-detection:setup'])

// Multi-command wrapper scripts whose `&&`-chained parts are independent test files.
// Expanding them lets the worker pool run them concurrently instead of serializing a
// 50-second chain on one core while the rest of the pool sits idle.
const EXPANDABLE_CHAIN_STEPS = new Set([
  'test:app-todo',
  'test:mcp-project-dir',
  'test:init-monorepo-targeting',
  'test:native-dependencies',
  'test:android-onboarding-progress',
  'test:mcp-analytics',
  'test:auth-session',
  'test:mcp',
  'test:payload-split',
  'test:onboarding-run-targets',
])

// Heavy subprocess-spawning tests. Spread them apart in the queue instead of running
// all of them at index 0..3 simultaneously (which starved 5s timeouts on 4-vCPU CI runners).
const HEAVY_STEPS = new Set([
  'test:credentials-export',
  'test:notify-app-ready-background',
  'test:mcp-migrate-appflow:run',
  'test:migrate-appflow:run',
  'test:builder-login-gate',
  'test:bundle-validation',
  'test:functional',
])

interface PoolTask {
  name: string
  command: string
  args: string[]
}

interface StepResult {
  name: string
  code: number
  durationMs: number
  output: string
}

function readSuiteTasks(): { setup: PoolTask[], pool: PoolTask[] } {
  const pkg = JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
  const suite: string | undefined = pkg.scripts?.['test:suite']
  if (!suite)
    throw new Error('Missing `test:suite` script in cli/package.json')

  const setup: PoolTask[] = []
  const rawPool: PoolTask[] = []

  const parseDirectCommand = (scriptBody: string): { command: string, args: string[] } | null => {
    // Skip shell syntax (env vars, redirects, quotes, subshells, pipes, chains) and delegate to `bun run`.
    if (/[|&;<>()$`"'\\=]/.test(scriptBody))
      return null
    const tokens = scriptBody.trim().split(/\s+/).filter(Boolean)
    if (tokens.length < 2)
      return null
    const [cmd, ...args] = tokens
    if (cmd !== 'bun' && cmd !== 'node' && cmd !== 'bash')
      return null
    return { command: cmd, args }
  }

  const pushTask = (name: string) => {
    if (SETUP_STEPS.has(name)) {
      setup.push({ name, command: 'bun', args: ['run', name] })
      return
    }
    const scriptBody = pkg.scripts?.[name] ?? ''
    if (EXPANDABLE_CHAIN_STEPS.has(name) && scriptBody.includes('&&')) {
      const parts = scriptBody.split('&&').map(part => part.trim()).filter(Boolean)
      const parsedParts = parts.map(part => parseDirectCommand(part))
      if (parsedParts.every((part): part is { command: string, args: string[] } => part !== null)) {
        for (let i = 0; i < parsedParts.length; i++) {
          const direct = parsedParts[i]
          const label = direct.args[direct.args.length - 1]?.split('/').pop()?.replace(/\.(?:m?js|ts)$/, '') || `${i + 1}`
          rawPool.push({ name: `${name}[${label}]`, command: direct.command, args: direct.args })
        }
        return
      }
    }
    const direct = parseDirectCommand(scriptBody)
    if (direct)
      rawPool.push({ name, command: direct.command, args: direct.args })
    else
      rawPool.push({ name, command: 'bun', args: ['run', name] })
  }

  for (const part of suite.split('&&')) {
    const match = part.trim().match(/^bun run (\S+)$/)
    if (!match)
      throw new Error(`Unsupported step in test:suite: "${part.trim()}" (expected "bun run <script>")`)
    if (!pkg.scripts?.[match[1]])
      throw new Error(`test:suite references missing script "${match[1]}"`)
    pushTask(match[1])
  }

  // Interleave heavy tests with fast tests so at most one heavy subprocess test starts
  // early while fast tasks keep the other cores busy without saturating CPU.
  const heavy = rawPool.filter(task => HEAVY_STEPS.has(task.name))
  const light = rawPool.filter(task => !HEAVY_STEPS.has(task.name))
  const pool: PoolTask[] = []
  const stride = Math.max(4, Math.floor(light.length / Math.max(1, heavy.length + 1)))
  let lightIdx = 0
  for (const heavyTask of heavy) {
    pool.push(heavyTask)
    for (let i = 0; i < stride && lightIdx < light.length; i++)
      pool.push(light[lightIdx++])
  }
  while (lightIdx < light.length)
    pool.push(light[lightIdx++])

  return { setup, pool }
}

function runTask(task: PoolTask): Promise<StepResult> {
  const startedAt = Date.now()
  return new Promise((resolve) => {
    const child = spawn(task.command, task.args, {
      cwd: join(import.meta.dir, '..'),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const chunks: Buffer[] = []
    child.stdout.on('data', chunk => chunks.push(chunk))
    child.stderr.on('data', chunk => chunks.push(chunk))
    let settled = false
    const finish = (code: number) => {
      if (settled)
        return
      settled = true
      resolve({ name: task.name, code, durationMs: Date.now() - startedAt, output: Buffer.concat(chunks).toString('utf8') })
    }
    // A spawn failure (e.g. bun missing from PATH) must fail this step, not crash the suite.
    child.on('error', (error) => {
      chunks.push(Buffer.from(`Failed to start "${task.command} ${task.args.join(' ')}": ${error.message}\n`))
      finish(1)
    })
    child.on('close', (code, signal) => finish(code ?? (signal ? 1 : 0)))
  })
}

function report(result: StepResult) {
  const seconds = (result.durationMs / 1000).toFixed(1)
  const status = result.code === 0 ? 'PASS' : 'FAIL'
  const inCi = Boolean(process.env.GITHUB_ACTIONS)
  if (inCi)
    console.log(`::group::${status} ${result.name} (${seconds}s)`)
  else
    console.log(`\n── ${status} ${result.name} (${seconds}s)`)
  if (result.code !== 0 || inCi || process.env.CLI_TEST_VERBOSE)
    process.stdout.write(result.output)
  if (inCi)
    console.log('::endgroup::')
}

async function main() {
  const args = process.argv.slice(2)
  const serial = args.includes('--serial')
  const concurrencyArg = args.find(arg => arg.startsWith('--concurrency='))
  const requested = concurrencyArg?.split('=')[1] ?? process.env.CLI_TEST_CONCURRENCY
  const parsed = Number(requested)
  if (requested !== undefined && requested !== '' && (!Number.isInteger(parsed) || parsed < 1)) {
    console.error(`Invalid test concurrency "${requested}"; expected a positive integer.`)
    process.exit(2)
  }
  const concurrency = serial ? 1 : (requested ? parsed : availableParallelism())

  const { setup, pool } = readSuiteTasks()
  const startedAt = Date.now()
  const results: StepResult[] = []

  for (const step of setup) {
    const result = await runTask(step)
    report(result)
    results.push(result)
    if (result.code !== 0) {
      console.error(`Setup step ${step.name} failed; aborting.`)
      process.exit(1)
    }
  }

  console.log(`Running ${pool.length} test steps with concurrency ${concurrency}`)
  let next = 0
  async function worker() {
    while (next < pool.length) {
      const task = pool[next++]
      const result = await runTask(task)
      report(result)
      results.push(result)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, pool.length) }, worker))

  const failed = results.filter(result => result.code !== 0)
  const slowest = [...results].sort((a, b) => b.durationMs - a.durationMs).slice(0, 10)
  console.log(`\nSlowest steps:\n${slowest.map(r => `  ${(r.durationMs / 1000).toFixed(1).padStart(6)}s  ${r.name}`).join('\n')}`)
  console.log(`\n${results.length - failed.length}/${results.length} steps passed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)
  if (failed.length > 0) {
    console.error(`Failed steps:\n${failed.map(r => `  ${r.name}`).join('\n')}`)
    process.exit(1)
  }
}

await main()
