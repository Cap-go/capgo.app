#!/usr/bin/env node
import assert from 'node:assert/strict'
import { stdin, stdout } from 'node:process'
import { applyCommandAnalyticsOptOut, applyRawCommandAnalyticsOptOut } from '../src/analytics/opt-out.ts'
import { buildInitReplayBody, createTerminalInteractionEvents, createTerminalSnapshot, createTerminalSnapshotNode, getReplayViewportSize, renderRedactedTerminalFrame, renderRedactedTerminalText, resolveCapgoReplayUrl, resolveReplayUrlForFlush, shouldStartInitReplay, startInitReplay } from '../src/init/replay.ts'

console.log('🧪 Testing init replay telemetry...\n')

const baseGate = {
  analyticsEnabled: true,
  apikey: 'capgo-key',
  isCi: false,
  stdinIsTTY: true,
  stdoutIsTTY: true,
  telemetryDisabled: false,
}

assert.equal(shouldStartInitReplay(baseGate), true, 'interactive init with keys starts replay')
assert.equal(shouldStartInitReplay({ ...baseGate, analyticsEnabled: false }), false, '--no-analytics disables replay')
assert.equal(shouldStartInitReplay({ ...baseGate, apikey: '' }), false, 'missing Capgo API key disables replay')
assert.equal(shouldStartInitReplay({ ...baseGate, isCi: true }), false, 'CI disables replay')
assert.equal(shouldStartInitReplay({ ...baseGate, stdinIsTTY: false }), false, 'non-interactive stdin disables replay')
assert.equal(shouldStartInitReplay({ ...baseGate, stdoutIsTTY: false }), false, 'non-interactive stdout disables replay')
assert.equal(shouldStartInitReplay({ ...baseGate, telemetryDisabled: true }), false, 'env opt-out disables replay')

assert.equal(resolveCapgoReplayUrl('https://api.capgo.app'), 'https://api.capgo.app/private/replay')
assert.equal(resolveCapgoReplayUrl('https://api.capgo.app/private/replay'), 'https://api.capgo.app/private/replay')
assert.equal(resolveCapgoReplayUrl('not a url'), undefined)
assert.equal(resolveCapgoReplayUrl('https://self.supabase.co/functions/v1'), 'https://self.supabase.co/functions/v1/private/replay')
assert.deepEqual(getReplayViewportSize(20, 5), { height: 480, width: 800 }, 'replay viewport has readable minimum dimensions')
const resolvedReplayUrl = 'https://api.capgo.app/private/replay'
let abortedReplayLookup = false
assert.equal(await resolveReplayUrlForFlush(Promise.resolve(resolvedReplayUrl), 20, () => { abortedReplayLookup = true }), resolvedReplayUrl, 'replay URL resolves before the flush deadline')
assert.equal(abortedReplayLookup, false, 'resolved replay URL lookup is not aborted')
const replayTimeoutStartedAt = Date.now()
assert.equal(await resolveReplayUrlForFlush(new Promise(() => {}), 20, () => { abortedReplayLookup = true }), undefined, 'stalled replay URL lookup times out')
assert.equal(abortedReplayLookup, true, 'stalled replay URL lookup is aborted on timeout')
assert.ok(Date.now() - replayTimeoutStartedAt < 1000, 'stalled replay URL lookup does not block final flush')
assert.deepEqual(getReplayViewportSize(20, 5, { height: 412, width: 640 }), { height: 412, width: 640 }, 'reported terminal pixels override computed fallback size')
const pixelSizedFrame = await renderRedactedTerminalFrame('small real terminal', 20, 5, { height: 412, width: 640 })
assert.equal(pixelSizedFrame.width, 640, 'terminal frame uses reported pixel width')
assert.equal(pixelSizedFrame.height, 412, 'terminal frame uses reported pixel height')

function replaceProcessProperty(target, key, value) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, {
    configurable: true,
    value,
    writable: true,
  })
  return () => {
    if (descriptor)
      Object.defineProperty(target, key, descriptor)
    else delete target[key]
  }
}

const redacted = await renderRedactedTerminalText([
  'capg_1234567890abcdef',
  'Authorization: Bearer abcdefghijklmno.1234567890',
  '-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----',
].join('\n'), 120, 10)
assert.match(redacted, /\[REDACTED\]/, 'redacted marker is present')
assert.doesNotMatch(redacted, /capg_1234567890abcdef/, 'Capgo API key is redacted')
assert.doesNotMatch(redacted, /abcdefghijklmno\.1234567890/, 'bearer token is redacted')
assert.doesNotMatch(redacted, /BEGIN PRIVATE KEY/, 'private key block is redacted')

const styledFrame = await renderRedactedTerminalFrame('\u001B[32mhello replay\u001B[0m\nsecond line', 120, 10)
assert.match(styledFrame.html, /color:/, 'terminal HTML keeps xterm color styles')
assert.match(styledFrame.html, /hello replay/, 'terminal HTML includes visible text')
const node = await createTerminalSnapshotNode(styledFrame)
const serializedNode = JSON.stringify(node)
const fullTerminalFrame = await renderRedactedTerminalFrame(Array.from({ length: 30 }, (_, index) => index === 29 ? 'LAST ROW MUST BE FULLY VISIBLE' : `row ${index + 1}`).join('\n'), 100, 30)
assert.equal(fullTerminalFrame.height, 632, '30-row fixture keeps the expected SVG viewport height')
const fullTerminalSnapshot = JSON.stringify(await createTerminalSnapshotNode(fullTerminalFrame))
const terminalSvgBase64 = fullTerminalSnapshot.match(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/)?.[1]
assert.ok(terminalSvgBase64, '30-row terminal snapshot includes an SVG image')
const terminalSvg = Buffer.from(terminalSvgBase64, 'base64').toString('utf8')
assert.match(terminalSvg, /font:14px\/20px ui-monospace/, 'terminal SVG line height matches viewport row height')
assert.match(terminalSvg, /<style>pre\{margin:0;font:inherit\}<\/style>/, 'terminal SVG removes default pre margins')
const terminalLineHeight = Number(terminalSvg.match(/font:14px\/(\d+)px/)?.[1])
const terminalPadding = Number(terminalSvg.match(/padding:(\d+)px/)?.[1])
assert.ok(Number.isFinite(terminalLineHeight), 'terminal SVG exposes a numeric line height')
assert.ok(Number.isFinite(terminalPadding), 'terminal SVG exposes numeric padding')
assert.equal(30 * terminalLineHeight + 2 * terminalPadding, fullTerminalFrame.height, 'declared row and padding budget matches the SVG viewport height')
assert.match(terminalSvg, /LAST ROW MUST BE FULLY VISIBLE/, 'terminal SVG contains the final row')
const ansiSplitSecret = await renderRedactedTerminalText('capg_1234\u001B[31m567890abcdef\u001B[0m', 120, 10)
assert.match(ansiSplitSecret, /\[REDACTED\]/, 'ANSI-normalized secret is redacted')
assert.doesNotMatch(ansiSplitSecret, /capg_1234567890abcdef/, 'ANSI-split Capgo API key is redacted after terminal normalization')
const softWrappedSecret = await renderRedactedTerminalText(`edge ${'x'.repeat(8)} capg_1234567890abcdef`, 12, 10)
assert.match(softWrappedSecret, /\[REDACTED\]/, 'soft-wrapped Capgo API key is redacted')
assert.doesNotMatch(softWrappedSecret, /capg_1234567890abcdef/, 'soft-wrapped API key is not serialized')
assert.match(serializedNode, /data-capgo-terminal/, 'snapshot includes the terminal wrapper')
assert.match(serializedNode, /hello replay/, 'snapshot includes visible terminal text')
const terminalSnapshot = await createTerminalSnapshot('hello input replay')
assert.equal(terminalSnapshot.terminalNodeId, 5, 'snapshot uses deterministic terminal node id 5')
const terminalSnapshotSecond = await createTerminalSnapshot(styledFrame, {
  ariaLabel: 'Custom replay label',
  currentUrl: 'capgo-cli://build-onboarding',
})
assert.equal(terminalSnapshotSecond.terminalNodeId, 5, 'subsequent snapshots keep deterministic terminal node id 5')
assert.deepEqual(
  {
    id: terminalSnapshotSecond.node.id,
    type: terminalSnapshotSecond.node.type,
    html: {
      attributes: terminalSnapshotSecond.node.childNodes[0].attributes,
      id: terminalSnapshotSecond.node.childNodes[0].id,
      tagName: terminalSnapshotSecond.node.childNodes[0].tagName,
      type: terminalSnapshotSecond.node.childNodes[0].type,
    },
    head: terminalSnapshotSecond.node.childNodes[0].childNodes[0],
    body: {
      attributes: terminalSnapshotSecond.node.childNodes[0].childNodes[1].attributes,
      id: terminalSnapshotSecond.node.childNodes[0].childNodes[1].id,
      tagName: terminalSnapshotSecond.node.childNodes[0].childNodes[1].tagName,
      type: terminalSnapshotSecond.node.childNodes[0].childNodes[1].type,
    },
    terminal: {
      attributes: terminalSnapshotSecond.node.childNodes[0].childNodes[1].childNodes[0].attributes,
      id: terminalSnapshotSecond.node.childNodes[0].childNodes[1].childNodes[0].id,
      tagName: terminalSnapshotSecond.node.childNodes[0].childNodes[1].childNodes[0].tagName,
      type: terminalSnapshotSecond.node.childNodes[0].childNodes[1].childNodes[0].type,
    },
    img: {
      alt: terminalSnapshotSecond.node.childNodes[0].childNodes[1].childNodes[0].childNodes[0].attributes.alt,
      childNodes: terminalSnapshotSecond.node.childNodes[0].childNodes[1].childNodes[0].childNodes[0].childNodes,
      id: terminalSnapshotSecond.node.childNodes[0].childNodes[1].childNodes[0].childNodes[0].id,
      style: terminalSnapshotSecond.node.childNodes[0].childNodes[1].childNodes[0].childNodes[0].attributes.style,
      tagName: terminalSnapshotSecond.node.childNodes[0].childNodes[1].childNodes[0].childNodes[0].tagName,
      type: terminalSnapshotSecond.node.childNodes[0].childNodes[1].childNodes[0].childNodes[0].type,
    },
  },
  {
    id: 1,
    type: 0,
    html: {
      attributes: { style: 'margin:0;min-height:100%;background:#0d1117;color:#d6deeb;' },
      id: 2,
      tagName: 'html',
      type: 2,
    },
    head: {
      attributes: {},
      childNodes: [],
      id: 3,
      tagName: 'head',
      type: 2,
    },
    body: {
      attributes: { style: 'margin:0;min-height:100%;background:#0d1117;color:#d6deeb;' },
      id: 4,
      tagName: 'body',
      type: 2,
    },
    terminal: {
      attributes: {
        'aria-label': 'Custom replay label',
        'aria-multiline': 'true',
        'data-capgo-terminal': 'true',
        'role': 'textbox',
        'style': 'box-sizing:border-box;width:100vw;min-height:100vh;margin:0;padding:0;background:#0d1117;color:#d6deeb;overflow:hidden',
      },
      id: 5,
      tagName: 'div',
      type: 2,
    },
    img: {
      alt: styledFrame.text,
      childNodes: [],
      id: 6,
      style: 'display:block;width:100%;height:100vh;object-fit:contain;object-position:top left;background:#0d1117',
      tagName: 'img',
      type: 2,
    },
  },
  'snapshot emits exact 6-node rrweb serialized tree with stable IDs and attributes',
)

const escapedFrame = await renderRedactedTerminalFrame('<script>alert("x" & \'y\')</script>\nline 2', 60, 4)
assert.equal(escapedFrame.text, '<script>alert("x" & \'y\')</script>\nline 2', 'plain text keeps original characters')
assert.match(
  escapedFrame.html,
  /^<pre><div style='color: #d6deeb; background-color: #0d1117; font-family: ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size: 14px;'>/,
  'terminal HTML keeps exact xterm outer container styling',
)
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

const wrappedFrame = await renderRedactedTerminalFrame(`${'a'.repeat(25)}\n\nnext`, 10, 6)
const wrappedSpans = [...wrappedFrame.html.matchAll(/<div><span>([^<]*)<\/span><\/div>/g)].map(match => match[1])
assert.deepEqual(
  wrappedSpans,
  [
    'aaaaaaaaaa',
    'aaaaaaaaaa',
    'aaaaa     ',
    '          ',
    'next      ',
    '          ',
  ],
  'wrapped lines, blank rows, and column padding match xterm layout',
)

const scrollbackFrame = await renderRedactedTerminalFrame(
  Array.from({ length: 35 }, (_, index) => `row ${index + 1}`).join('\n'),
  40,
  5,
)
assert.match(scrollbackFrame.text, /^row 1\n/, 'renderRedactedTerminalFrame text keeps full normalized output')
assert.doesNotMatch(scrollbackFrame.html, /row 30/, 'terminal HTML slices to the last viewport rows')
assert.match(scrollbackFrame.html, /row 31/, 'terminal HTML starts at the first visible viewport row')
assert.match(scrollbackFrame.html, /row 35/, 'terminal HTML includes the final visible viewport row')

const unicodeFrame = await renderRedactedTerminalFrame('123456789🚀abc\n│ 世界 ✅ │', 10, 5)
assert.equal(unicodeFrame.text, '123456789🚀abc\n│ 世界 ✅ │', 'non-ASCII and emoji text is preserved')
assert.match(unicodeFrame.html, /🚀/, 'emoji survives wrapping in HTML')
assert.match(unicodeFrame.html, /世界/, 'CJK characters survive wrapping in HTML')
assert.match(unicodeFrame.html, /✅/, 'wide symbol survives wrapping in HTML')
assert.equal(
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(unicodeFrame.html),
  false,
  'wrapping never splits UTF-16 surrogate pairs',
)
assert.deepEqual(
  [...unicodeFrame.html.matchAll(/<div><span>([^<]*)<\/span><\/div>/g)].map(match => match[1]),
  [
    '123456789🚀',
    'abc       ',
    '│ 世界 ✅ │',
    '          ',
    '          ',
  ],
  'unicode wrapping matches active xterm Unicode6 cell widths',
)

async function getDecodedSvgRows(frame) {
  const snapshot = await createTerminalSnapshot(frame)
  const svgBase64 = snapshot.node.childNodes[0].childNodes[1].childNodes[0].childNodes[0].attributes.src.replace('data:image/svg+xml;base64,', '')
  const svg = Buffer.from(svgBase64, 'base64').toString('utf8')
  return [...svg.matchAll(/<div><span>([^<]*)<\/span><\/div>/g)].map(match => match[1])
}

const emojiViewportFrame = await renderRedactedTerminalFrame('123456789🚀\nnext\nthird', 10, 3)
assert.deepEqual(
  await getDecodedSvgRows(emojiViewportFrame),
  [
    '123456789🚀',
    'next      ',
    'third     ',
  ],
  'decoded SVG keeps all nine digits and emoji on row 1 of a full 10x3 viewport',
)

const zwjViewportFrame = await renderRedactedTerminalFrame('111111111👩‍💻222222222\nline 0', 10, 3)
assert.deepEqual(
  await getDecodedSvgRows(zwjViewportFrame),
  [
    '111111111👩‍',
    '💻222222222',
    'line 0    ',
  ],
  'decoded SVG wraps ZWJ emoji per code point to match xterm Unicode6 rows at 10x3',
)

const flagViewportFrame = await renderRedactedTerminalFrame(`${'x'.repeat(79)}🇺🇸abc\nline2`, 80, 24)
assert.deepEqual(
  await getDecodedSvgRows(flagViewportFrame),
  [
    `${'x'.repeat(79)}🇺`,
    `🇸abc${' '.repeat(76)}`,
    `line2${' '.repeat(75)}`,
    ...Array.from({ length: 21 }, () => ' '.repeat(80)),
  ],
  'decoded SVG wraps flag emoji across column 80 to match xterm Unicode6 rows at 80x24',
)

const cjkMarginFrame = await renderRedactedTerminalFrame('123456789漢字abc\nline2', 10, 3)
assert.deepEqual(
  await getDecodedSvgRows(cjkMarginFrame),
  [
    '123456789 ',
    '漢字abc   ',
    'line2     ',
  ],
  'decoded SVG wraps double-width CJK characters crossing the right margin at 10x3',
)

const leadingZeroWidthFrame = await renderRedactedTerminalFrame('\u200B1234567890\nnext\nthird', 10, 3)
assert.deepEqual(
  await getDecodedSvgRows(leadingZeroWidthFrame),
  [
    '0         ',
    'next      ',
    'third     ',
  ],
  'decoded SVG advances a leading zero-width mark as a standalone cell matching xterm at 10x3',
)

const leadingZeroWidthFullFrame = await renderRedactedTerminalFrame('\u200B1234567890\nnext\nthird', 10, 4)
assert.deepEqual(
  await getDecodedSvgRows(leadingZeroWidthFullFrame),
  [
    '123456789',
    '0         ',
    'next      ',
    'third     ',
  ],
  'decoded SVG omits standalone leading width-0 cell output while consuming its column at 10x4',
)

const multipleLeadingZeroWidthFrame = await renderRedactedTerminalFrame('\u200B\u200B1234567890\nnext\nthird', 10, 3)
assert.deepEqual(
  await getDecodedSvgRows(multipleLeadingZeroWidthFrame),
  [
    '90        ',
    'next      ',
    'third     ',
  ],
  'decoded SVG advances consecutive leading zero-width marks until a base character appears',
)

const wrapBoundaryCombiningFrame = await renderRedactedTerminalFrame('1234567890\u0301x\nnext\nthird', 10, 4)
assert.deepEqual(
  await getDecodedSvgRows(wrapBoundaryCombiningFrame),
  [
    '1234567890\u0301',
    'x         ',
    'next      ',
    'third     ',
  ],
  'decoded SVG keeps a combining mark attached to the last cell before wrapping',
)

const fractionalColsFrame = await renderRedactedTerminalFrame('abcdef', 0.5, 3)
assert.equal(fractionalColsFrame.text, 'abcdef', 'fractional cols terminates cleanly and preserves text')
assert.deepEqual(
  [...fractionalColsFrame.html.matchAll(/<div><span>([^<]*)<\/span><\/div>/g)].map(match => match[1]),
  ['ab', 'cd', 'ef'],
  'fractional cols=0.5 clamps to xterm minimum width 2 without looping',
)

const fractionalBothFrame = await renderRedactedTerminalFrame('hello', 0.5, 0.5)
assert.equal(fractionalBothFrame.text, 'hello', 'fractional cols and rows terminate cleanly')
assert.deepEqual(
  [...fractionalBothFrame.html.matchAll(/<div><span>([^<]*)<\/span><\/div>/g)].map(match => match[1]),
  ['o '],
  'fractional cols=0.5 and rows=0.5 clamp to xterm minimum 2x1 viewport',
)

const fractionalAboveMinFrame = await renderRedactedTerminalFrame('hello', 2.9, 1.9)
assert.deepEqual(
  [...fractionalAboveMinFrame.html.matchAll(/<div><span>([^<]*)<\/span><\/div>/g)].map(match => match[1]),
  ['o '],
  'fractional dimensions above minimum floor cleanly to integers for xterm and HTML',
)

const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  enumerable: true,
  get: () => ({ userAgent: 'readonly-navigator-test' }),
})
try {
  const readonlyNavigatorSnapshot = await createTerminalSnapshot(styledFrame)
  assert.equal(readonlyNavigatorSnapshot.terminalNodeId, 5, 'snapshot works when global navigator is getter-only')
  assert.equal(globalThis.navigator.userAgent, 'readonly-navigator-test', 'snapshot does not overwrite getter-only navigator')
  assert.equal('document' in globalThis, false, 'snapshot does not leak global document')
}
finally {
  if (originalNavigatorDescriptor)
    Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor)
  else delete globalThis.navigator
}

const interactionEvents = createTerminalInteractionEvents({ terminalNodeId: terminalSnapshot.terminalNodeId, text: 'hello input replay', timestamp: 456 })
assert.equal(interactionEvents.length, 2, 'terminal frame creates click and input events')
assert.equal(interactionEvents[0].type, 3, 'first interaction event is incremental')
assert.equal(interactionEvents[0].data.source, 2, 'first interaction event is mouse interaction')
assert.equal(interactionEvents[1].data.source, 5, 'second interaction event is input')
assert.equal(interactionEvents[1].data.text, 'hello input replay', 'input event carries the redacted terminal text')
const event = {
  data: {
    height: 24,
    href: 'capgo-cli://init',
    width: 80,
  },
  timestamp: 123,
  type: 4,
}
const body = buildInitReplayBody({
  events: [event],
  sessionId: 'init-session-123',
  timestamp: '2026-06-16T00:00:00.000Z',
  windowId: 'window-123',
})
assert.equal(body.event, '$snapshot')
assert.equal(body.properties.$session_id, 'init-session-123')
assert.equal(body.properties.$window_id, 'window-123')
assert.equal(body.properties.$current_url, 'capgo-cli://init')
assert.deepEqual(body.properties.$snapshot_data, [event])
assert.equal(typeof body.properties.$snapshot_bytes, 'number')
assert.ok(body.properties.$snapshot_bytes > 0, 'snapshot byte size is included')
assert.doesNotMatch(JSON.stringify(body), /capgo-key/, 'Capgo API keys are not replay properties')
assert.doesNotMatch(JSON.stringify(body), /phc-token/, 'PostHog project tokens are not sent by the CLI')
assert.equal('api_key' in body, false, 'backend owns the PostHog API key')
assert.equal('distinct_id' in body, false, 'backend owns replay identity')
assert.equal('token' in body.properties, false, 'backend owns PostHog token properties')
assert.equal('$set' in body.properties, false, 'backend owns PostHog person properties')

const buildOnboardingBody = buildInitReplayBody({
  currentUrl: 'capgo-cli://build-onboarding',
  events: [event],
  sessionId: 'build-onboarding-session-123',
  timestamp: '2026-06-16T00:00:00.000Z',
  windowId: 'window-123',
})
assert.equal(buildOnboardingBody.properties.$session_id, 'build-onboarding-session-123')
assert.equal(buildOnboardingBody.properties.$current_url, 'capgo-cli://build-onboarding')

const envTarget = {}
assert.equal(applyCommandAnalyticsOptOut('init', { analytics: false }, envTarget), true)
assert.equal(envTarget.CAPGO_DISABLE_TELEMETRY, 'true')
const buildEnvTarget = {}
assert.equal(applyCommandAnalyticsOptOut('build init', { analytics: false }, buildEnvTarget), true)
assert.equal(buildEnvTarget.CAPGO_DISABLE_TELEMETRY, 'true')
assert.equal(applyCommandAnalyticsOptOut('build onboarding', { analytics: false }, {}), true)
assert.equal(applyCommandAnalyticsOptOut('bundle upload', { analytics: false }, {}), false)
assert.equal(applyCommandAnalyticsOptOut('init', { analytics: true }, {}), false)
const rawInitEnvTarget = {}
assert.equal(applyRawCommandAnalyticsOptOut(['node', 'capgo', 'init', '--no-analytics', '--bad-option'], rawInitEnvTarget), true)
assert.equal(rawInitEnvTarget.CAPGO_DISABLE_TELEMETRY, 'true')
const rawBuildEnvTarget = {}
assert.equal(applyRawCommandAnalyticsOptOut(['node', 'capgo', 'build', 'onboarding', '--no-analytics', '--bad-option'], rawBuildEnvTarget), true)
assert.equal(rawBuildEnvTarget.CAPGO_DISABLE_TELEMETRY, 'true')
assert.equal(applyRawCommandAnalyticsOptOut(['node', 'capgo', 'bundle', 'upload', '--no-analytics'], {}), false)


{
  const captured = []
  const restoreFns = []
  let cols = 80
  let rows = 24
  const columnsDescriptor = Object.getOwnPropertyDescriptor(stdout, 'columns')
  const rowsDescriptor = Object.getOwnPropertyDescriptor(stdout, 'rows')

  try {
    restoreFns.push(replaceProcessProperty(stdout, 'isTTY', true))
    restoreFns.push(replaceProcessProperty(stdin, 'isTTY', true))
    Object.defineProperty(stdout, 'columns', { configurable: true, enumerable: true, get: () => cols })
    Object.defineProperty(stdout, 'rows', { configurable: true, enumerable: true, get: () => rows })

    const rawModeCalls = []
    const terminalWrites = []
    restoreFns.push(replaceProcessProperty(stdin, 'setRawMode', (value) => {
      rawModeCalls.push(value)
      return stdin
    }))
    restoreFns.push(replaceProcessProperty(stdout, 'write', (chunk) => {
      terminalWrites.push(String(chunk))
      return true
    }))

    const replay = startInitReplay({
      apikey: 'capgo-key',
      isCi: false,
      replayUrl: 'https://api.capgo.app/private/replay',
      cols: 80,
      rows: 24,
      throttleMs: 20,
      transport: async (_url, body) => {
        captured.push(body)
        return true
      },
    })
    assert.ok(replay, 'replay starts with mocked terminal dimensions')
    assert.equal(rawModeCalls.length, 0, 'replay startup does not change stdin raw mode')
    assert.equal(terminalWrites.some(write => write.includes('\u001B[14t')), false, 'replay startup does not query terminal pixel size')

    stdout.write('before resize line\r\n')
    await new Promise(resolve => setTimeout(resolve, 80))

    cols = 100
    rows = 30
    stdout.emit('resize')
    stdout.write('after resize line\r\n')
    await new Promise(resolve => setTimeout(resolve, 80))

    await replay.finish()

    assert.ok(captured.length >= 2, 'terminal resize produces another replay snapshot')
    const metaEvents = captured.flatMap(body => body.properties.$snapshot_data.filter(event => event.type === 4))
    const resizedMeta = metaEvents.at(-1)
    assert.ok(resizedMeta, 'resize sends a fresh viewport meta event')
    assert.deepEqual(
      { height: resizedMeta.data.height, width: resizedMeta.data.width },
      getReplayViewportSize(100, 30),
      'post-resize meta uses the new terminal dimensions',
    )

    const lastInput = captured.at(-1)?.properties.$snapshot_data.find(event => event.type === 3 && event.data.source === 5)
    assert.ok(lastInput, 'post-resize snapshot includes terminal input')
    assert.match(lastInput.data.text, /after resize line/, 'post-resize snapshot reflects the redrawn frame')
    assert.doesNotMatch(lastInput.data.text, /before resize line/, 'pre-resize rows are cleared from replay after resize')
    assert.equal(rawModeCalls.length, 0, 'resize does not query stdin for pixel size while prompts may be active')
  }
  finally {
    if (columnsDescriptor)
      Object.defineProperty(stdout, 'columns', columnsDescriptor)
    else delete stdout.columns
    if (rowsDescriptor)
      Object.defineProperty(stdout, 'rows', rowsDescriptor)
    else delete stdout.rows
    while (restoreFns.length > 0)
      restoreFns.pop()()
  }
}

{
  const captured = []
  const restoreFns = []
  let cols = 80
  let rows = 24
  const columnsDescriptor = Object.getOwnPropertyDescriptor(stdout, 'columns')
  const rowsDescriptor = Object.getOwnPropertyDescriptor(stdout, 'rows')

  try {
    restoreFns.push(replaceProcessProperty(stdout, 'isTTY', true))
    restoreFns.push(replaceProcessProperty(stdin, 'isTTY', true))
    Object.defineProperty(stdout, 'columns', { configurable: true, enumerable: true, get: () => cols })
    Object.defineProperty(stdout, 'rows', { configurable: true, enumerable: true, get: () => rows })

    const replay = startInitReplay({
      apikey: 'capgo-key',
      isCi: false,
      replayUrl: 'https://api.capgo.app/private/replay',
      cols: 80,
      rows: 24,
      throttleMs: 20,
      terminalPixelSize: { height: 480, width: 800 },
      transport: async (_url, body) => {
        captured.push(body)
        return true
      },
    })
    assert.ok(replay, 'replay starts for finish/resize race test')

    stdout.write('before finish resize\r\n')
    await new Promise(resolve => setTimeout(resolve, 40))
    cols = 100
    rows = 30
    stdout.emit('resize')
    stdout.write('after finish resize\r\n')
    const finishing = replay.finish()
    // Written after the stop was requested (e.g. the next account's screen):
    // must never reach the final frame.
    stdout.write('after stop requested\r\n')
    await finishing

    const lastInput = captured.at(-1)?.properties.$snapshot_data.find(event => event.type === 3 && event.data.source === 5)
    assert.ok(lastInput, 'finish after resize produces a terminal input snapshot')
    assert.doesNotMatch(JSON.stringify(captured), /after stop requested/, 'output written after finish() starts is not recorded')
    assert.match(lastInput.data.text, /after finish resize/, 'finish applies queued resize before the forced snapshot')
    assert.doesNotMatch(lastInput.data.text, /before finish resize/, 'forced snapshot does not keep pre-resize rows')
  }
  finally {
    if (columnsDescriptor)
      Object.defineProperty(stdout, 'columns', columnsDescriptor)
    else delete stdout.columns
    if (rowsDescriptor)
      Object.defineProperty(stdout, 'rows', rowsDescriptor)
    else delete stdout.rows
    while (restoreFns.length > 0)
      restoreFns.pop()()
  }
}

{
  const captured = []
  const restoreFns = []
  let cols = 80
  let rows = 24
  let releaseStaleSend
  let staleSendStarted = false
  const staleSendGate = new Promise((resolve) => {
    releaseStaleSend = resolve
  })
  const columnsDescriptor = Object.getOwnPropertyDescriptor(stdout, 'columns')
  const rowsDescriptor = Object.getOwnPropertyDescriptor(stdout, 'rows')

  try {
    restoreFns.push(replaceProcessProperty(stdout, 'isTTY', true))
    restoreFns.push(replaceProcessProperty(stdin, 'isTTY', true))
    Object.defineProperty(stdout, 'columns', { configurable: true, enumerable: true, get: () => cols })
    Object.defineProperty(stdout, 'rows', { configurable: true, enumerable: true, get: () => rows })

    const replay = startInitReplay({
      apikey: 'capgo-key',
      isCi: false,
      replayUrl: 'https://api.capgo.app/private/replay',
      cols: 80,
      rows: 24,
      throttleMs: 10,
      terminalPixelSize: { height: 480, width: 800 },
      transport: async (_url, body) => {
        if (!staleSendStarted) {
          staleSendStarted = true
          await staleSendGate
        }
        captured.push(body)
        return true
      },
    })
    assert.ok(replay, 'replay starts for stale meta send test')

    stdout.write('before stale send\r\n')
    for (let attempt = 0; attempt < 20 && !staleSendStarted; attempt++)
      await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(staleSendStarted, true, 'first snapshot send starts before resize')

    cols = 100
    rows = 30
    stdout.emit('resize')
    stdout.write('after stale send\r\n')
    releaseStaleSend()
    await new Promise(resolve => setTimeout(resolve, 80))
    await replay.finish()

    const resizedMeta = captured.flatMap(body => body.properties.$snapshot_data.filter(event => event.type === 4))
      .find(event => event.data.width === getReplayViewportSize(100, 30).width
        && event.data.height === getReplayViewportSize(100, 30).height)
    assert.ok(resizedMeta, 'post-resize snapshot still includes fresh viewport meta after a stale send completes')
  }
  finally {
    if (columnsDescriptor)
      Object.defineProperty(stdout, 'columns', columnsDescriptor)
    else delete stdout.columns
    if (rowsDescriptor)
      Object.defineProperty(stdout, 'rows', rowsDescriptor)
    else delete stdout.rows
    while (restoreFns.length > 0)
      restoreFns.pop()()
  }
}


{
  const captured = []
  const restoreFns = []
  const columnsDescriptor = Object.getOwnPropertyDescriptor(stdout, 'columns')
  const rowsDescriptor = Object.getOwnPropertyDescriptor(stdout, 'rows')

  try {
    restoreFns.push(replaceProcessProperty(stdout, 'isTTY', true))
    restoreFns.push(replaceProcessProperty(stdin, 'isTTY', true))
    Object.defineProperty(stdout, 'columns', { configurable: true, enumerable: true, get: () => 24 })
    Object.defineProperty(stdout, 'rows', { configurable: true, enumerable: true, get: () => 6 })

    const replay = startInitReplay({
      apikey: 'capgo-key',
      isCi: false,
      replayUrl: 'https://api.capgo.app/private/replay',
      cols: 24,
      rows: 6,
      throttleMs: 20,
      transport: async (_url, body) => {
        captured.push(body)
        return true
      },
    })
    assert.ok(replay, 'replay starts for direct terminal capture redaction & viewport test')

    stdout.write('scrolled-off-line-1\r\n')
    stdout.write('scrolled-off-line-2\r\n')
    stdout.write('scrolled-off-line-3\r\n')
    stdout.write('capg_1234\u001B[31m567890abcdef\u001B[0m\r\n')
    stdout.write(`wrap ${'x'.repeat(16)} capg_abcdef1234567890\r\n`)
    stdout.write('<b>safe & "q"</b> 🚀\r\n')
    await replay.finish()

    const lastPayload = captured.at(-1)
    assert.ok(lastPayload, 'direct capture emits final snapshot payload')
    const fullSnapshot = lastPayload.properties.$snapshot_data.find(event => event.type === 2)
    const inputEvent = lastPayload.properties.$snapshot_data.find(event => event.type === 3 && event.data.source === 5)
    assert.ok(fullSnapshot, 'direct capture includes FullSnapshot event')
    assert.ok(inputEvent, 'direct capture includes terminal Input event')
    assert.equal(inputEvent.data.id, 5, 'direct capture targets terminal node id 5')
    assert.doesNotMatch(inputEvent.data.text, /scrolled-off-line-1/, 'direct capture slices to active viewport rows')
    assert.match(inputEvent.data.text, /\[REDACTED\]/, 'direct capture redacts secrets from live terminal buffer')
    assert.doesNotMatch(inputEvent.data.text, /capg_1234567890abcdef/, 'direct capture redacts ANSI-split secret')
    assert.doesNotMatch(inputEvent.data.text, /capg_abcdef1234567890/, 'direct capture redacts soft-wrapped secret')

    const imgSrc = fullSnapshot.data.node.childNodes[0].childNodes[1].childNodes[0].childNodes[0].attributes.src
    const decodedSvg = Buffer.from(imgSrc.replace('data:image/svg+xml;base64,', ''), 'base64').toString('utf8')
    assert.doesNotMatch(decodedSvg, /capg_1234567890abcdef/, 'decoded SVG never leaks ANSI-split secret')
    assert.doesNotMatch(decodedSvg, /capg_abcdef1234567890/, 'decoded SVG never leaks soft-wrapped secret')
    assert.match(decodedSvg, /&lt;b&gt;safe &amp; &quot;q&quot;&lt;\/b&gt; 🚀/, 'decoded SVG escapes HTML and preserves emoji')
  }
  finally {
    if (columnsDescriptor)
      Object.defineProperty(stdout, 'columns', columnsDescriptor)
    else delete stdout.columns
    if (rowsDescriptor)
      Object.defineProperty(stdout, 'rows', rowsDescriptor)
    else delete stdout.rows
    while (restoreFns.length > 0)
      restoreFns.pop()()
  }
}

console.log('✅ init replay telemetry tests passed')
