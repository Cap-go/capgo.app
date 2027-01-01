#!/usr/bin/env bun
// Guards the FullscreenBuildOutput viewport against the "dead space that won't
// repaint" class of bugs. The streamed build env can contain multi-KB single
// lines (base64 provisioning/key blobs). If the viewer WRAPS them, one line
// balloons to dozens of rows: it dominates/overflows the viewport AND desyncs
// Ink's per-line row accounting from the terminal, leaving stale rows on
// stream/scroll/resize. The viewer must render exactly ONE row per line
// (truncate, no wrap) so the frame stays exactly dims.rows tall.
//
// Renders the REAL component at a fixed 80x20 through Ink debug mode + the VT
// grid and asserts: frame never exceeds the terminal height, a giant line
// occupies a single row (no wrapped continuation rows), and the lines after it
// remain visible (a wrapping giant line used to push them off-screen).
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import process from 'node:process'
import { render } from 'ink'
import React from 'react'
import { useBuildOutput } from '../src/build/onboarding/ui/build-output.ts'
import { FullscreenBuildOutput } from '../src/build/onboarding/ui/components.tsx'
import { renderFrameText } from './helpers/frame-fit.mjs'
import { frameToGrid } from './helpers/vt-grid.mjs'

const watchdog = setTimeout(() => {
  console.error('WATCHDOG: build-output-viewport test exceeded 30s')
  process.exit(2)
}, 30000)
watchdog.unref()

function makeStdout(cols, rows) {
  const s = new EventEmitter()
  s.columns = cols
  s.rows = rows
  s.isTTY = true
  s.lastFrame = ''
  s.write = (f) => {
    s.lastFrame = f
    return true
  }
  return s
}
function makeStdin() {
  const s = new EventEmitter()
  s.isTTY = true
  s.setEncoding = () => {}
  s.setRawMode = () => {}
  s.resume = () => {}
  s.pause = () => {}
  s.ref = () => {}
  s.unref = () => {}
  s.read = () => null
  return s
}

let passed = 0
let failed = 0
function check(name, cond) {
  if (cond) {
    passed++
    console.log(`✔ ${name}`)
  }
  else {
    failed++
    console.error(`✖ ${name}`)
  }
}

const COLS = 80
const ROWS = 20
const TAIL = '  adding: Cordova.framework.dSYM/Contents/Info.plist (deflated 52%)'
const lines = [
  'Requesting build for app (ios)...',
  '',
  '  adding: Capacitor.framework.dSYM/Contents/Resources/DWARF/Capacitor (stored 0%)',
  `"CAPGO_IOS_PROVISIONING_MAP": "${'A'.repeat(900)}"`, // would wrap to ~12 rows if not truncated
  'Cruising back to lane \'ios submit\'',
  TAIL,
]

const stdout = makeStdout(COLS, ROWS)
const inst = render(
  React.createElement(FullscreenBuildOutput, { title: 'Building...', lines, terminalRows: ROWS }),
  { stdout, stderr: makeStdout(COLS, ROWS), stdin: makeStdin(), debug: true, exitOnCtrlC: false, patchConsole: false },
)
await new Promise(r => setTimeout(r, 80))
const frame = (stdout.lastFrame ?? '').replace(/\n$/, '')
inst.unmount()

const frameRows = frame === '' ? 0 : frame.split('\n').length
check(`frame never exceeds the terminal height (${frameRows} <= ${ROWS})`, frameRows <= ROWS)

const grid = await frameToGrid(frame, { cols: COLS, rows: ROWS })
// A wrapped base64 line shows up as rows that are nothing but 'A's. With
// truncation there must be NONE (the blob lives on its single source row only).
const pureAContinuationRows = grid.filter(r => /^A{40,}$/.test(r)).length
check('giant line does NOT wrap into continuation rows', pureAContinuationRows === 0)
// The giant line still appears once, truncated (starts with its key).
check('giant line is shown once, truncated', grid.some(r => r.startsWith('"CAPGO_IOS_PROVISIONING_MAP"')))
// The lines AFTER the giant line are still visible (weren't pushed off-screen).
check('lines after the giant line remain visible', grid.some(r => r.includes(TAIL.trim())))

// Regression: tab-indented fastlane lines must render intact. The viewer
// truncates by char count; a literal tab (1 char, up to 8 cols) used to overflow
// the width so the terminal clipped the last char ("* App" → "* Ap"). sanitize
// now expands tabs, so the full text survives. Pipe a tabbed chunk through the
// sanitizer (the real path) into the viewer and assert the tails are intact.
{
  const { sanitizeBuildLogLines } = await import('../src/build/onboarding/build-log.ts')
  const tabbed = sanitizeBuildLogLines('Modified Targets:\n\t* App\n\t* Release\nStep: update_project_team')
  const so = makeStdout(COLS, ROWS)
  const inst2 = render(
    React.createElement(FullscreenBuildOutput, { title: 'Building...', lines: tabbed, terminalRows: ROWS }),
    { stdout: so, stderr: makeStdout(COLS, ROWS), stdin: makeStdin(), debug: true, exitOnCtrlC: false, patchConsole: false },
  )
  await new Promise(r => setTimeout(r, 80))
  const f2 = (so.lastFrame ?? '').replace(/\n$/, '')
  inst2.unmount()
  const g2 = await frameToGrid(f2, { cols: COLS, rows: ROWS })
  check('tab-indented line keeps its full text ("* App")', g2.some(r => r.includes('* App')))
  check('tab-indented line keeps its full text ("* Release")', g2.some(r => r.includes('* Release')))
  check('no literal tab reaches the rendered grid', !g2.join('').includes('\t'))
}

// Exercise the shared iOS/Android logger through React's actual update queue.
{
  let output
  const viewer = lines => React.createElement(FullscreenBuildOutput, {
    title: 'Build failed', lines, terminalRows: ROWS, onExit: () => {},
  })
  function Stream() {
    output = useBuildOutput()
    return viewer(output.buildOutput)
  }

  const so = makeStdout(COLS, ROWS)
  const stdin = makeStdin()
  const stream = render(React.createElement(Stream), {
    stdout: so, stderr: makeStdout(COLS, ROWS), stdin, debug: true, exitOnCtrlC: false, patchConsole: false,
  })
  try {
    let cancelled = false
    const logger = output.createBuildLogger(() => cancelled)
    const prefix = Array.from({ length: 127 }, (_, i) => `Task ${i}`)
    for (const line of prefix)
      logger.buildLog(line)
    logger.uploadProgress(12.4)
    await stream.waitUntilRenderFlush()
    const first = output.buildOutput

    const chunk = Array.from({ length: 300 }, (_, i) => `Compile ${i}`)
    logger.info('starting')
    logger.buildLog(chunk.join('\r\n'))
    logger.buildLog('\x1B[32mready\x1B[0m\r\n\n\tstep\rnext\n')
    logger.info('Uploading: secondary')
    logger.uploadProgress(99.9)
    logger.success('compiled')
    logger.warn('retrying')
    await logger.customMsg('qr_download_link', {})
    logger.error('failed')
    await stream.waitUntilRenderFlush()

    const expected = [
      ...prefix, 'Uploading: 100%', 'starting', ...chunk, 'ready', '', '        step', 'next',
      'Uploading: secondary', '✔ compiled', '⚠ retrying', 'qr_download_link message missing url field', '✖ failed',
    ]
    assert.deepEqual(first, [...prefix, 'Uploading: 12%'])
    assert.deepEqual(output.buildOutput, expected)
    assert.equal(so.lastFrame.replace(/\n$/, ''), renderFrameText(viewer(expected), COLS, ROWS))

    const press = async (key) => {
      stdin.read = () => {
        stdin.read = () => null
        return key
      }
      stdin.emit('readable')
      await stream.waitUntilRenderFlush()
    }
    await press('g')
    logger.info('late line')
    await stream.waitUntilRenderFlush()
    assert.match(so.lastFrame, /Task 0/)
    assert.doesNotMatch(so.lastFrame, /late line/)
    await press('G')
    assert.match(so.lastFrame, /late line/)

    logger.info('queued before reset')
    cancelled = true
    output.resetBuildOutput()
    const retry = output.createBuildLogger(() => false)
    retry.info('new attempt')
    logger.buildLog('stale')
    logger.uploadProgress(0)
    await logger.customMsg('qr_download_link', {})
    retry.buildLog('one\ntwo')
    await stream.waitUntilRenderFlush()
    assert.deepEqual(output.buildOutput, ['new attempt', 'one', 'two'])
    check('retry isolates the new attempt from the previous stream', !so.lastFrame.includes('late line'))
  }
  finally {
    stream.unmount()
  }
}

console.log(`\n${passed} passed, ${failed} failed`)
clearTimeout(watchdog)
process.exit(failed > 0 ? 1 : 0)
