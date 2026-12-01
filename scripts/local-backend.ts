#!/usr/bin/env bun
// `bun run backend` after `supabase:start`: the Cloudflare Workers (API, plugin,
// files) under wrangler, with queue wakeups going through the local
// QueueDispatcher like prod. There is no Supabase Edge Functions runtime.
// Ctrl+C stops everything.
import { spawn } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Own process group: the script is a wrapper around wrangler/workerd, so
// signals go to the whole group instead of only the wrapper.
const child = spawn('./scripts/start-cloudflare-workers.sh', [], {
  cwd: ROOT,
  stdio: 'inherit',
  detached: true,
  env: { ...process.env, LOCAL_QUEUE_DISPATCHER: process.env.LOCAL_QUEUE_DISPATCHER ?? 'true' },
})

function stop(signal: NodeJS.Signals) {
  if (!child.pid)
    return
  try {
    process.kill(-child.pid, signal)
  }
  catch (error) {
    // ESRCH: group gone. EPERM: macOS, a group left with only its unreaped leader.
    if (!(error instanceof Error && 'code' in error && (error.code === 'ESRCH' || error.code === 'EPERM')))
      throw error
  }
}

let interrupted = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    interrupted = true
    stop(signal)
  })
}

const exitCode = await new Promise<number>((resolveExit) => {
  child.once('exit', code => resolveExit(interrupted ? 0 : code ?? 1))
  child.once('error', (error) => {
    console.error(error)
    resolveExit(1)
  })
})
stop('SIGTERM')
process.exit(exitCode)
