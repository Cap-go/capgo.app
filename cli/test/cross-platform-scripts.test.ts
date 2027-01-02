import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { test } from 'bun:test'

// Standalone scripts that the Windows CI job also runs on their own.
const scripts = ['init-command-execution', 'init-guardrails', 'progress-concurrent-writes', 'mcp-build-spawn', 'mcp-build-job', 'cli-runner-spawn']

test.concurrent.each(scripts)('%s', async (name) => {
  await promisify(execFile)(process.execPath, [`test/test-${name}.mjs`], { cwd: resolve(import.meta.dir, '..'), timeout: 25_000 })
}, 30_000)
