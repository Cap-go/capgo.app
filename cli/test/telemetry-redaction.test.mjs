import assert from 'node:assert/strict'
import { createTerminalSnapshot, renderRedactedTerminalFrame, renderRedactedTerminalText } from '../src/init/replay.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { capturePosthogException, getInstallId } from '../src/posthog.ts'
import { test } from 'bun:test'
import { isolateEnv } from './isolate-env.mjs'
import { deriveApiOperation, getApiCallSource, withApiCallSource } from '../src/analytics/api-perf.ts'

isolateEnv({
  CAPGO_CLI_POSTHOG_API_KEY: 'posthog-key',
  CAPGO_CLI_POSTHOG_API_HOST: 'https://eu.i.posthog.com/i/v0/e',
  CAPGO_DISABLE_POSTHOG: undefined,
  CAPGO_DISABLE_TELEMETRY: undefined,
})

test('telemetry redacts secrets and escapes markup', async () => {
  const redacted = await renderRedactedTerminalText([
    'capg_1234567890abcdef',
    'Authorization: Bearer abcdefghijklmno.1234567890',
    '-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----',
  ].join('\n'), 120, 10)
  assert.match(redacted, /\[REDACTED\]/, 'redacted marker is present')
  assert.doesNotMatch(redacted, /capg_1234567890abcdef/, 'Capgo API key is redacted')
  assert.doesNotMatch(redacted, /abcdefghijklmno\.1234567890/, 'bearer token is redacted')
  assert.doesNotMatch(redacted, /BEGIN PRIVATE KEY/, 'private key block is redacted')
  const ansiSplitSecret = await renderRedactedTerminalText('capg_1234\u001B[31m567890abcdef\u001B[0m', 120, 10)
  assert.match(ansiSplitSecret, /\[REDACTED\]/, 'ANSI-normalized secret is redacted')
  assert.doesNotMatch(ansiSplitSecret, /capg_1234567890abcdef/, 'ANSI-split Capgo API key is redacted after terminal normalization')
  const softWrappedSecret = await renderRedactedTerminalText(`edge ${'x'.repeat(8)} capg_1234567890abcdef`, 12, 10)
  assert.match(softWrappedSecret, /\[REDACTED\]/, 'soft-wrapped Capgo API key is redacted')
  assert.doesNotMatch(softWrappedSecret, /capg_1234567890abcdef/, 'soft-wrapped API key is not serialized')
  const escapedFrame = await renderRedactedTerminalFrame('<script>alert("x" & \'y\')</script>\nline 2', 60, 4)
  assert.equal(escapedFrame.text, '<script>alert("x" & \'y\')</script>\nline 2', 'plain text keeps original characters')
  assert.match(
    escapedFrame.html,
    /&lt;script&gt;alert\(&quot;x&quot; &amp; &#39;y&#39;\)&lt;\/script&gt;/,
    'terminal HTML escapes &, <, >, ", and single quotes',
  )
  assert.equal(escapedFrame.html.toLowerCase().includes('<script>'), false, 'terminal HTML does not contain unescaped script tags')
  const escapedSnapshot = await createTerminalSnapshot(escapedFrame)
  const escapedSvgBase64 = escapedSnapshot.node.childNodes[0].childNodes[1].childNodes[0].childNodes[0].attributes.src.replace('data:image/svg+xml;base64,', '')
  const escapedSvg = Buffer.from(escapedSvgBase64, 'base64').toString('utf8')
  assert.match(escapedSvg, /&lt;script&gt;alert\(&quot;x&quot; &amp; &#39;y&#39;\)&lt;\/script&gt;/, 'SVG embeds properly escaped HTML')
  assert.equal(escapedSvg.toLowerCase().includes('<script>'), false, 'SVG does not contain unescaped script tags')

  const installIdDir = mkdtempSync(join(tmpdir(), 'capgo-posthog-'))
  getInstallId(installIdDir)
  const bodies = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body))
    return new Response('', { status: 200 })
  }
  try {
    await capturePosthogException({
      error: new Error(`Cannot upload ${process.cwd()}/bundle.zip for test@example.com app com.example.secret --token abc123`),
      functionName: 'bundle upload',
      kind: 'unhandled_error',
      status: 1,
    })
    assert.equal(bodies[0].properties.$exception_list[0].value, 'Cannot upload <cwd>/<path> for <email> app <app_id> --token <redacted>')
  }
  finally {
    globalThis.fetch = originalFetch
    rmSync(installIdDir, { recursive: true, force: true })
  }
})

test('API timing telemetry drops query strings and keeps concurrent call labels apart', async () => {
  assert.equal(deriveApiOperation('private/cli/channels?app_id=com.x', 'GET'), 'GET private/cli/channels')
  const label = () => new Promise(resolve => setTimeout(() => resolve(getApiCallSource()), 1))
  assert.deepEqual(await Promise.all([withApiCallSource('a', label), withApiCallSource('b', label)]), ['a', 'b'])
  assert.equal(getApiCallSource(), undefined)
})
