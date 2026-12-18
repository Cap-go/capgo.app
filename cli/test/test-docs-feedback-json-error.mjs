#!/usr/bin/env bun
/**
 * A thrown error in "docs feedback" (for example /private/config answering HTTP 503 to the strict
 * probe) must be reported as JSON on stdout when --json is set, keep Clack output in human mode,
 * and exit with status 1 in both modes.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const cliEntry = path.join(path.dirname(fileURLToPath(import.meta.url)), '../dist/index.js')

const requests = []
globalThis.fetch = async (input) => {
  requests.push(String(input))
  return new Response('unavailable', { status: 503 })
}

const { submitDocFeedbackCommand } = await import('../src/docs/feedback.ts')
const base = { page: '/docs/cli/reference/mcp/', message: 'json error test', apiHost: 'https://probe-down-json.example' }

let out = ''
let err = ''
const realOut = process.stdout.write
const realErr = process.stderr.write
process.stdout.write = (chunk) => { out += String(chunk); return true }
process.stderr.write = (chunk) => { err += String(chunk); return true }
const realLog = console.log
console.log = (...args) => { out += args.map(String).join(' ') + '\n' }

let failed = 0
async function check(name, run) {
  out = ''
  err = ''
  requests.length = 0
  try {
    await run()
    realOut.call(process.stdout, 'ok ' + name + '\n')
  }
  catch (error) {
    failed++
    realErr.call(process.stderr, 'FAIL ' + name + '\n   ' + error.message + '\n   stdout: ' + JSON.stringify(out) + '\n   stderr: ' + JSON.stringify(err) + '\n')
  }
}

await check('--json prints a JSON error when the config probe throws and exits 1', async () => {
  const code = await submitDocFeedbackCommand({ ...base, json: true })
  assert.equal(code, 1)
  assert.ok(requests.length > 0 && requests.every(url => url.endsWith('/private/config')), JSON.stringify(requests))
  const parsed = JSON.parse(out)
  assert.equal(parsed.error, 'doc_feedback_failed')
  assert.match(parsed.message, /Could not verify minimum Capgo CLI version/)
  assert.equal(err, '')
})

await check('human mode keeps the Clack error and prints no JSON, exit 1', async () => {
  const code = await submitDocFeedbackCommand({ ...base, json: false })
  assert.equal(code, 1)
  const all = out + err
  assert.match(all, /Could not verify minimum Capgo CLI version/)
  assert.throws(() => JSON.parse(all.trim()))
})

await check('--json prints a JSON error when --message is missing', async () => {
  const result = spawnSync(process.execPath, [
    cliEntry,
    'docs',
    'feedback',
    '--page',
    '/docs/cli/reference/mcp/',
    '--json',
  ], { encoding: 'utf8', cwd: path.dirname(cliEntry) })
  assert.equal(result.status, 1)
  const parsed = JSON.parse(result.stdout)
  assert.equal(parsed.error, 'doc_feedback_failed')
  assert.match(parsed.message, /message|required/i)
})

await check('--json stays parseable when --capacitor-config is missing', async () => {
  const result = spawnSync(process.execPath, [
    cliEntry,
    'docs',
    'feedback',
    '--page',
    '/docs/cli/reference/mcp/',
    '--message',
    'json config path test',
    '--capacitor-config',
    '/tmp/does-not-exist-capgo-doc-feedback.json',
    '--json',
  ], { encoding: 'utf8', cwd: path.dirname(cliEntry) })
  assert.equal(result.status, 1)
  const parsed = JSON.parse(result.stdout)
  assert.equal(parsed.error, 'doc_feedback_failed')
})

await check('--json prints a JSON error for invalid --api-host before the handler runs', async () => {
  const result = spawnSync(process.execPath, [
    cliEntry,
    'docs',
    'feedback',
    '--page',
    '/docs/cli/reference/mcp/',
    '--message',
    'json host error test',
    '--api-host',
    'bad-url',
    '--json',
  ], { encoding: 'utf8', cwd: path.dirname(cliEntry) })
  assert.equal(result.status, 1)
  assert.match(result.stdout, /"error": "doc_feedback_failed"/)
  const parsed = JSON.parse(result.stdout)
  assert.equal(parsed.error, 'doc_feedback_failed')
  assert.match(parsed.message, /URL|host|HTTPS|Invalid/i)
})

process.stdout.write = realOut
process.stderr.write = realErr
console.log = realLog
if (failed)
  process.exit(1)
