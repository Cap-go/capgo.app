import type { eventWithTime, fullSnapshotEvent, incrementalSnapshotEvent, metaEvent, serializedNodeWithId } from '@rrweb/types'
import { randomUUID } from 'node:crypto'
import { env, stderr, stdin, stdout } from 'node:process'
import { EventType, IncrementalSource, MouseInteractions, NodeType, PointerTypes } from '@rrweb/types'
import { Terminal } from '@xterm/headless'
import { isCI } from 'ci-info'
import stringWidth from 'string-width'
import pack from '../../package.json'
import { buildCliRequestHeaders } from '../analytics/cli-headers'
import { isTruthyEnvValue } from '../posthog'
import { redactSecrets } from '../support/redact'
import { defaultApiHost, getRemoteConfig, trimTrailingSlashes } from '../utils'

const DEFAULT_REPLAY_API_HOST = defaultApiHost
const DEFAULT_COLS = 100
const DEFAULT_ROWS = 30
const REPLAY_CHAR_WIDTH_PX = 9
const REPLAY_LINE_HEIGHT_PX = 20
const REPLAY_PADDING_PX = 32
const REPLAY_FRAME_THROTTLE_MS = 1000
const REPLAY_FLUSH_TIMEOUT_MS = 1500
const DEFAULT_REPLAY_CURRENT_URL = 'capgo-cli://init'
const DEFAULT_REPLAY_SESSION_PREFIX = 'init'
const TERMINAL_BG_COLOR = '#0d1117'
const TERMINAL_FG_COLOR = '#d6deeb'
const TERMINAL_FONT_FAMILY = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace'
const TERMINAL_FONT_SIZE_PX = 14
const TERMINAL_HTML_PREFIX = `<pre><div style='color: ${TERMINAL_FG_COLOR}; background-color: ${TERMINAL_BG_COLOR}; font-family: ${TERMINAL_FONT_FAMILY}; font-size: ${TERMINAL_FONT_SIZE_PX}px;'>`
const TERMINAL_HTML_SUFFIX = '</div></pre>'
const TERMINAL_DOCUMENT_NODE_ID = 1
const TERMINAL_HTML_NODE_ID = 2
const TERMINAL_HEAD_NODE_ID = 3
const TERMINAL_BODY_NODE_ID = 4
const TERMINAL_CONTAINER_NODE_ID = 5
const TERMINAL_IMAGE_NODE_ID = 6
const TERMINAL_ROOT_STYLE = `margin:0;min-height:100%;background:${TERMINAL_BG_COLOR};color:${TERMINAL_FG_COLOR};`
const TERMINAL_CONTAINER_STYLE = [
  'box-sizing:border-box',
  'width:100vw',
  'min-height:100vh',
  'margin:0',
  'padding:0',
  `background:${TERMINAL_BG_COLOR}`,
  `color:${TERMINAL_FG_COLOR}`,
  'overflow:hidden',
].join(';')
const TERMINAL_IMAGE_STYLE = [
  'display:block',
  'width:100%',
  'height:100vh',
  'object-fit:contain',
  'object-position:top left',
  `background:${TERMINAL_BG_COLOR}`,
].join(';')
const ASCII_PRINTABLE_ONLY_RE = /^[\x20-\x7E]*$/
const HTML_ESCAPE_TEST_RE = /[&<>"']/
const HTML_ESCAPE_RE = /[&<>"']/g
const HTML_ESCAPE_MAP: Record<string, string> = {
  '"': '&quot;',
  '&': '&amp;',
  '\'': '&#39;',
  '<': '&lt;',
  '>': '&gt;',
}

let cachedGraphemeSegmenter: Intl.Segmenter | undefined

function getGraphemeSegmenter() {
  cachedGraphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  return cachedGraphemeSegmenter
}

type CliStream = typeof stdout | typeof stderr
type StreamWrite = CliStream['write']
interface TerminalSnapshot {
  node: serializedNodeWithId
  terminalNodeId: number
}

export interface TerminalReplayFrame {
  height: number
  html: string
  text: string
  width: number
}

export interface TerminalPixelSize {
  height: number
  width: number
}

interface InitReplayGateInput {
  analyticsEnabled?: boolean
  apikey?: string
  isCi?: boolean
  stdinIsTTY?: boolean
  stdoutIsTTY?: boolean
  telemetryDisabled?: boolean
}
interface InitReplaySnapshotBody {
  event: '$snapshot'
  properties: {
    $current_url: string
    $lib: string
    $lib_version: string
    $session_id: string
    $snapshot_bytes: number
    $snapshot_data: eventWithTime[]
    $snapshot_source: string
    $window_id: string
  }
  timestamp: string
}

type InitReplayTransport = (url: string, body: InitReplaySnapshotBody, apikey: string, signal?: AbortSignal) => Promise<boolean>

interface StartInitReplayOptions {
  analyticsEnabled?: boolean
  apikey?: string
  ariaLabel?: string
  cols?: number
  currentUrl?: string
  isCi?: boolean
  replayUrl?: string
  rows?: number
  sessionPrefix?: string
  /** Custom Capgo API (--api-host): replays go to its /private/replay. */
  apiHost?: string
  throttleMs?: number
  terminalPixelSize?: TerminalPixelSize
  transport?: InitReplayTransport
}

export interface InitReplayController {
  finish: () => Promise<void>
  sessionId: string
}

let activeReplayFinish: (() => Promise<void>) | undefined
let activeReplaySessionId: string | undefined

export function getActiveCliReplaySessionId() {
  return activeReplaySessionId
}

export async function finishActiveCliReplay() {
  await activeReplayFinish?.()
}

export function isCliTelemetryDisabled() {
  return isTruthyEnvValue(env.CAPGO_DISABLE_TELEMETRY) || isTruthyEnvValue(env.CAPGO_DISABLE_POSTHOG)
}

export function shouldStartInitReplay(input: InitReplayGateInput) {
  return Boolean(
    input.apikey?.trim()
    && input.analyticsEnabled !== false
    && input.stdinIsTTY
    && input.stdoutIsTTY
    && !input.isCi
    && !input.telemetryDisabled,
  )
}

export function resolveCapgoReplayUrl(host = env.CAPGO_CLI_REPLAY_API_HOST?.trim() || env.CAPGO_API_HOST?.trim() || DEFAULT_REPLAY_API_HOST) {
  const trimmedHost = host.trim()
  if (!trimmedHost)
    return undefined

  try {
    const withoutTrailingSlash = trimTrailingSlashes(trimmedHost)
    if (withoutTrailingSlash.endsWith('/private/replay'))
      return withoutTrailingSlash

    return new URL('private/replay', withoutTrailingSlash.endsWith('/') ? withoutTrailingSlash : `${withoutTrailingSlash}/`).toString()
  }
  catch {
    return undefined
  }
}

async function resolveConfiguredCapgoReplayUrl(signal?: AbortSignal) {
  const config = await getRemoteConfig(true, signal).catch(() => ({ hostApi: DEFAULT_REPLAY_API_HOST }))
  return resolveCapgoReplayUrl(config.hostApi)
}

export async function resolveReplayUrlForFlush(replayUrl: Promise<string | undefined>, timeoutMs = REPLAY_FLUSH_TIMEOUT_MS, onTimeout?: () => void) {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      replayUrl.catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timeout = setTimeout(() => {
          onTimeout?.()
          resolve(undefined)
        }, timeoutMs)
        timeout.unref?.()
      }),
    ])
  }
  finally {
    if (timeout)
      clearTimeout(timeout)
  }
}

function isUsableTerminalPixelSize(size?: TerminalPixelSize): size is TerminalPixelSize {
  return Boolean(
    size
    && Number.isFinite(size.height)
    && Number.isFinite(size.width)
    && size.height > 0
    && size.width > 0,
  )
}

export function getReplayViewportSize(cols = DEFAULT_COLS, rows = DEFAULT_ROWS, terminalPixelSize?: TerminalPixelSize) {
  if (isUsableTerminalPixelSize(terminalPixelSize))
    return { height: Math.round(terminalPixelSize.height), width: Math.round(terminalPixelSize.width) }

  return {
    height: Math.max(480, Math.round(rows * REPLAY_LINE_HEIGHT_PX + REPLAY_PADDING_PX)),
    width: Math.max(800, Math.round(cols * REPLAY_CHAR_WIDTH_PX + REPLAY_PADDING_PX)),
  }
}

function createTerminal(cols: number, rows: number) {
  return new Terminal({
    allowProposedApi: true,
    cols,
    convertEol: true,
    rows,
  })
}

function writeTerminal(term: Terminal, text: string) {
  return new Promise<void>((resolve) => {
    term.write(text, () => resolve())
  })
}

function chunkToString(chunk: unknown, encoding?: BufferEncoding) {
  if (typeof chunk === 'string')
    return chunk
  if (chunk instanceof Uint8Array)
    return Buffer.from(chunk).toString(encoding || 'utf8')
  return String(chunk ?? '')
}

function visibleTerminalText(term: Terminal, onlyViewport = false) {
  const lines: string[] = []
  const buffer = term.buffer.active
  const startRow = onlyViewport ? Math.max(0, buffer.length - term.rows) : 0
  for (let i = startRow; i < buffer.length; i++) {
    const line = buffer.getLine(i)
    const text = line?.translateToString(true) ?? ''
    if (line?.isWrapped && lines.length > 0) {
      lines[lines.length - 1] += text
      continue
    }
    lines.push(text)
  }

  while (lines.length > 0 && lines[lines.length - 1] === '')
    lines.pop()

  return lines.join('\n')
}

function escapeHtml(text: string) {
  if (!HTML_ESCAPE_TEST_RE.test(text))
    return text
  return text.replace(HTML_ESCAPE_RE, ch => HTML_ESCAPE_MAP[ch]!)
}

interface VisualRow {
  text: string
  width: number
}

function pushWrappedLine(target: VisualRow[], line: string, cols: number) {
  if (line.length === 0) {
    target.push({ text: '', width: 0 })
    return
  }

  if (ASCII_PRINTABLE_ONLY_RE.test(line)) {
    if (line.length <= cols) {
      target.push({ text: line, width: line.length })
      return
    }
    for (let offset = 0; offset < line.length; offset += cols) {
      const slice = line.slice(offset, offset + cols)
      target.push({ text: slice, width: slice.length })
    }
    return
  }

  let currentText = ''
  let currentWidth = 0
  for (const { segment } of getGraphemeSegmenter().segment(line)) {
    const chunk = segment === '\t' ? ' ' : segment
    const code = chunk.charCodeAt(0)
    const segmentWidth = chunk.length === 1 && code >= 0x20 && code <= 0x7E
      ? 1
      : stringWidth(chunk)
    if (currentWidth > 0 && currentWidth + segmentWidth > cols) {
      target.push({ text: currentText, width: currentWidth })
      currentText = chunk
      currentWidth = segmentWidth
      continue
    }
    currentText += chunk
    currentWidth += segmentWidth
  }

  target.push({ text: currentText, width: currentWidth })
}

function formatTerminalHtml(text: string, cols: number, rows: number) {
  const safeCols = Number.isFinite(cols) && cols > 0 ? Math.floor(cols) : DEFAULT_COLS
  const safeRows = Number.isFinite(rows) && rows > 0 ? Math.floor(rows) : DEFAULT_ROWS
  const logicalLines = text.split('\n')
  const visualRows: VisualRow[] = []

  for (const line of logicalLines)
    pushWrappedLine(visualRows, line, safeCols)

  const visibleRows = visualRows.length > safeRows
    ? visualRows.slice(visualRows.length - safeRows)
    : visualRows

  const fullSpaces = ' '.repeat(safeCols)
  const blankRowHtml = `<div><span>${fullSpaces}</span></div>`
  const parts: string[] = [TERMINAL_HTML_PREFIX]

  for (const row of visibleRows) {
    if (row.text.length === 0) {
      parts.push(blankRowHtml)
      continue
    }
    const padLength = safeCols - row.width
    const escaped = escapeHtml(row.text)
    parts.push(
      padLength > 0
        ? `<div><span>${escaped}${fullSpaces.slice(0, padLength)}</span></div>`
        : `<div><span>${escaped}</span></div>`,
    )
  }

  for (let i = visibleRows.length; i < safeRows; i++)
    parts.push(blankRowHtml)

  parts.push(TERMINAL_HTML_SUFFIX)
  return parts.join('')
}

function buildTerminalReplayFrame(text: string, cols = DEFAULT_COLS, rows = DEFAULT_ROWS, terminalPixelSize?: TerminalPixelSize): TerminalReplayFrame {
  const viewport = getReplayViewportSize(cols, rows, terminalPixelSize)
  return {
    height: viewport.height,
    html: formatTerminalHtml(text, cols, rows),
    text,
    width: viewport.width,
  }
}

export async function renderRedactedTerminalFrame(rawAnsi: string, cols = DEFAULT_COLS, rows = DEFAULT_ROWS, terminalPixelSize?: TerminalPixelSize): Promise<TerminalReplayFrame> {
  const normalizedTerminal = createTerminal(cols, rows)
  await writeTerminal(normalizedTerminal, rawAnsi)
  const text = redactSecrets(visibleTerminalText(normalizedTerminal))
  normalizedTerminal.dispose()
  return buildTerminalReplayFrame(text, cols, rows, terminalPixelSize)
}

export async function renderRedactedTerminalText(rawAnsi: string, cols = DEFAULT_COLS, rows = DEFAULT_ROWS) {
  const normalizedTerminal = createTerminal(cols, rows)
  await writeTerminal(normalizedTerminal, rawAnsi)
  const text = redactSecrets(visibleTerminalText(normalizedTerminal))
  normalizedTerminal.dispose()
  return text
}

function normalizeTerminalFrame(frame: TerminalReplayFrame | string): TerminalReplayFrame {
  if (typeof frame === 'string') {
    const viewport = getReplayViewportSize()
    return {
      height: viewport.height,
      html: `<pre>${escapeHtml(frame)}</pre>`,
      text: frame,
      width: viewport.width,
    }
  }
  return frame
}

function buildTerminalImageDataUrl(frame: TerminalReplayFrame) {
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.width}" height="${frame.height}" viewBox="0 0 ${frame.width} ${frame.height}">`,
    `<rect width="${frame.width}" height="${frame.height}" fill="${TERMINAL_BG_COLOR}"/>`,
    `<foreignObject width="${frame.width}" height="${frame.height}">`,
    `<div xmlns="http://www.w3.org/1999/xhtml" style="box-sizing:border-box;width:100%;height:100%;padding:16px;background:${TERMINAL_BG_COLOR};color:${TERMINAL_FG_COLOR};overflow:hidden;font:${TERMINAL_FONT_SIZE_PX}px/${REPLAY_LINE_HEIGHT_PX}px ${TERMINAL_FONT_FAMILY};"><style>pre{margin:0;font:inherit}</style>`,
    frame.html,
    '</div></foreignObject></svg>',
  ].join('')

  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
}

function buildTerminalSnapshot(frameInput: TerminalReplayFrame | string, options: { ariaLabel?: string, currentUrl?: string } = {}): TerminalSnapshot {
  const frame = normalizeTerminalFrame(frameInput)
  const imgNode: serializedNodeWithId = {
    attributes: {
      alt: frame.text,
      src: buildTerminalImageDataUrl(frame),
      style: TERMINAL_IMAGE_STYLE,
    },
    childNodes: [],
    id: TERMINAL_IMAGE_NODE_ID,
    tagName: 'img',
    type: NodeType.Element,
  }
  const terminalNode: serializedNodeWithId = {
    attributes: {
      'aria-label': options.ariaLabel || 'Capgo terminal replay',
      'aria-multiline': 'true',
      'data-capgo-terminal': 'true',
      role: 'textbox',
      style: TERMINAL_CONTAINER_STYLE,
    },
    childNodes: [imgNode],
    id: TERMINAL_CONTAINER_NODE_ID,
    tagName: 'div',
    type: NodeType.Element,
  }
  const bodyNode: serializedNodeWithId = {
    attributes: {
      style: TERMINAL_ROOT_STYLE,
    },
    childNodes: [terminalNode],
    id: TERMINAL_BODY_NODE_ID,
    tagName: 'body',
    type: NodeType.Element,
  }
  const headNode: serializedNodeWithId = {
    attributes: {},
    childNodes: [],
    id: TERMINAL_HEAD_NODE_ID,
    tagName: 'head',
    type: NodeType.Element,
  }
  const htmlNode: serializedNodeWithId = {
    attributes: {
      style: TERMINAL_ROOT_STYLE,
    },
    childNodes: [headNode, bodyNode],
    id: TERMINAL_HTML_NODE_ID,
    tagName: 'html',
    type: NodeType.Element,
  }
  const documentNode: serializedNodeWithId = {
    childNodes: [htmlNode],
    id: TERMINAL_DOCUMENT_NODE_ID,
    type: NodeType.Document,
  }

  return {
    node: documentNode,
    terminalNodeId: TERMINAL_CONTAINER_NODE_ID,
  }
}

export async function createTerminalSnapshot(frameInput: TerminalReplayFrame | string, options: { ariaLabel?: string, currentUrl?: string } = {}): Promise<TerminalSnapshot> {
  return buildTerminalSnapshot(frameInput, options)
}

export async function createTerminalSnapshotNode(frame: TerminalReplayFrame | string): Promise<serializedNodeWithId> {
  return buildTerminalSnapshot(frame).node
}
export function createTerminalInteractionEvents(input: {
  terminalNodeId: number
  text: string
  timestamp: number
}): eventWithTime[] {
  const clickEventWithTime = {
    data: {
      id: input.terminalNodeId,
      pointerType: PointerTypes.Mouse,
      source: IncrementalSource.MouseInteraction,
      type: MouseInteractions.Click,
      x: 24,
      y: 24,
    },
    timestamp: input.timestamp,
    type: EventType.IncrementalSnapshot,
  } satisfies incrementalSnapshotEvent & { timestamp: number }

  const inputEventWithTime = {
    data: {
      id: input.terminalNodeId,
      isChecked: false,
      source: IncrementalSource.Input,
      text: input.text,
      userTriggered: true,
    },
    timestamp: input.timestamp + 1,
    type: EventType.IncrementalSnapshot,
  } satisfies incrementalSnapshotEvent & { timestamp: number }

  return [clickEventWithTime, inputEventWithTime]
}

export function buildInitReplayBody(input: {
  currentUrl?: string
  events: eventWithTime[]
  sessionId: string
  timestamp: string
  windowId: string
}): InitReplaySnapshotBody {
  return {
    event: '$snapshot',
    properties: {
      $current_url: input.currentUrl || DEFAULT_REPLAY_CURRENT_URL,
      $lib: '@capgo/cli',
      $lib_version: pack.version,
      $session_id: input.sessionId,
      $snapshot_bytes: new TextEncoder().encode(JSON.stringify(input.events)).length,
      $snapshot_data: input.events,
      $snapshot_source: 'web',
      $window_id: input.windowId,
    },
    timestamp: input.timestamp,
  }
}

const defaultReplayTransport: InitReplayTransport = async (url, body, apikey, signal) => {
  try {
    const response = await fetch(url, {
      body: JSON.stringify(body),
headers: buildCliRequestHeaders({ 'Content-Type': 'application/json', capgkey: apikey }),
      method: 'POST',
      // The request carries the API key: never follow a redirect to another origin.
      // 'manual' like the API client; workerd rejects 'error'.
      redirect: 'manual',
      signal,
    })
    return response.ok
  }
  catch {
    return false
  }
}

class InitReplayRecorder implements InitReplayController {
  readonly sessionId: string
  private readonly pendingSends = new Set<Promise<boolean>>()
  private readonly restoreWrites: Array<() => void> = []
  private readonly term: Terminal
  private captureTimer: NodeJS.Timeout | undefined
  private disposed = false
  private hasSentMeta = false
  private metaGeneration = 0
  private lastSnapshotText = ''
  private pendingTerminalWrite = Promise.resolve()
  private resolvedTerminalPixelSize: TerminalPixelSize | undefined
  private terminalPixelSizeSource: Promise<TerminalPixelSize | undefined>
  private readonly windowId = `cli-${randomUUID()}`

  constructor(
    private readonly apikey: string,
    private readonly replayUrl: Promise<string | undefined>,
    private readonly abortReplayUrlLookup: (() => void) | undefined,
    private readonly transport: InitReplayTransport,
    private readonly currentUrl: string,
    private readonly ariaLabel: string | undefined,
    private readonly cols: number,
    private readonly rows: number,
    private readonly throttleMs: number,
    terminalPixelSize: Promise<TerminalPixelSize | undefined>,
    sessionPrefix: string,
  ) {
    this.terminalPixelSizeSource = terminalPixelSize
    this.sessionId = `${sessionPrefix}-${randomUUID()}`
    this.term = createTerminal(cols, rows)
    this.patchStream(stdout)
    this.patchStream(stderr)
    stdout.on('resize', this.resize)
    activeReplayFinish = () => this.finish()
    activeReplaySessionId = this.sessionId
  }
  private finishing: Promise<void> | undefined
  // Memoized: a second caller (e.g. the CLI error handler) must wait for the
  // flush the first one started, not return before it completes.
  finish(): Promise<void> {
    this.finishing ??= this.runFinish()
    return this.finishing
  }

  private async runFinish() {
    if (this.disposed)
      return

    if (this.captureTimer) {
      clearTimeout(this.captureTimer)
      this.captureTimer = undefined
    }

    // Apply any queued resize/clear before marking disposed so the forced final
    // snapshot is not captured at stale terminal dimensions.
    await this.pendingTerminalWrite

    this.disposed = true

    await this.captureFrame(true).catch(() => {})
    this.restore()

    const inFlight = [...this.pendingSends]
    if (inFlight.length > 0) {
      await Promise.race([
        Promise.allSettled(inFlight),
        new Promise(resolve => setTimeout(resolve, REPLAY_FLUSH_TIMEOUT_MS)),
      ])
    }
    this.term.dispose()
    if (activeReplaySessionId === this.sessionId) {
      activeReplayFinish = undefined
      activeReplaySessionId = undefined
    }
  }

  private patchStream(stream: CliStream) {
    const originalWrite = stream.write
    ;(stream as unknown as { write: (...args: unknown[]) => boolean }).write = (...args: unknown[]) => {
      this.recordOutput(args[0], typeof args[1] === 'string' ? args[1] as BufferEncoding : undefined)
      return (originalWrite as (...writeArgs: unknown[]) => boolean).apply(stream, args)
    }
    this.restoreWrites.push(() => {
      stream.write = originalWrite as StreamWrite
    })
  }

  private readonly resize = () => {
    if (this.disposed)
      return

    const cols = stdout.columns || this.cols
    const rows = stdout.rows || this.rows
    this.lastSnapshotText = ''
    this.hasSentMeta = false
    this.metaGeneration += 1
    this.resolvedTerminalPixelSize = undefined
    // Explicit pixel dimensions are stale after a resize; use the updated
    // columns/rows for viewport sizing instead.
    this.terminalPixelSizeSource = Promise.resolve(undefined)

    // Drain in-flight stdout writes before clearing — otherwise a stale chunk
    // from the old dimensions can land after clear and corrupt the next frame.
    this.pendingTerminalWrite = this.pendingTerminalWrite.then(async () => {
      if (this.disposed)
        return
      this.term.resize(cols, rows)
      this.term.clear()
    }).catch(() => {})

    this.scheduleCapture()
  }

  private recordOutput(chunk: unknown, encoding?: BufferEncoding) {
    // `finishing` is set synchronously by finish(): nothing written after the
    // stop was requested may reach the final frame.
    if (this.disposed || this.finishing)
      return

    const text = chunkToString(chunk, encoding)
    if (!text)
      return

    this.pendingTerminalWrite = this.pendingTerminalWrite.then(() => writeTerminal(this.term, text)).catch(() => {})
    this.scheduleCapture()
  }

  private scheduleCapture() {
    if (this.captureTimer || this.disposed)
      return

    this.captureTimer = setTimeout(() => {
      this.captureTimer = undefined
      void this.captureFrame(false).catch(() => {})
    }, this.throttleMs)
    this.captureTimer.unref?.()
  }

  private async captureFrame(force: boolean) {
    if (this.pendingSends.size > 5 && !force)
      return
    await this.pendingTerminalWrite

    const text = redactSecrets(visibleTerminalText(this.term, true))
    if (!text || (!force && text === this.lastSnapshotText))
      return

    const terminalPixelSize = await this.resolveTerminalPixelSize()
    if (!force && text === this.lastSnapshotText)
      return

    const cols = stdout.columns || this.cols
    const rows = stdout.rows || this.rows
    const frame = buildTerminalReplayFrame(text, cols, rows, terminalPixelSize)

    this.lastSnapshotText = frame.text
    const timestamp = Date.now()
    const events: eventWithTime[] = []

    const metaGenerationAtCapture = this.metaGeneration
    const frameIncludesMeta = !this.hasSentMeta
    if (frameIncludesMeta) {
      const metaEventWithTime = {
        data: {
          height: frame.height,
          href: this.currentUrl,
          width: frame.width,
        },
        timestamp,
        type: EventType.Meta,
      } satisfies metaEvent & { timestamp: number }
      events.push(metaEventWithTime)
    }

    const terminalSnapshot = buildTerminalSnapshot(frame, { ariaLabel: this.ariaLabel, currentUrl: this.currentUrl })
    const snapshotEventWithTime = {
      data: {
        initialOffset: { left: 0, top: 0 },
        node: terminalSnapshot.node,
      },
      timestamp,
      type: EventType.FullSnapshot,
    } satisfies fullSnapshotEvent & { timestamp: number }
    events.push(snapshotEventWithTime)

    events.push(...createTerminalInteractionEvents({
      terminalNodeId: terminalSnapshot.terminalNodeId,
      text: frame.text,
      timestamp: timestamp + 1,
    }))

    const flushStartedAt = Date.now()
    const replayUrl = await resolveReplayUrlForFlush(this.replayUrl, REPLAY_FLUSH_TIMEOUT_MS, this.abortReplayUrlLookup)
    if (!replayUrl)
      return

    const remainingFlushMs = Math.max(1, REPLAY_FLUSH_TIMEOUT_MS - (Date.now() - flushStartedAt))
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), remainingFlushMs)
    timeout.unref?.()
    const body = buildInitReplayBody({
      currentUrl: this.currentUrl,
      events,
      sessionId: this.sessionId,
      timestamp: new Date(timestamp).toISOString(),
      windowId: this.windowId,
    })
    const pending = this.transport(replayUrl, body, this.apikey, controller.signal)
      .then((sent) => {
        if (sent && frameIncludesMeta && metaGenerationAtCapture === this.metaGeneration)
          this.hasSentMeta = true
        return sent
      })
      .catch(() => false)
      .finally(() => {
        clearTimeout(timeout)
        this.pendingSends.delete(pending)
      })
    this.pendingSends.add(pending)
  }

  private async resolveTerminalPixelSize() {
    if (this.resolvedTerminalPixelSize)
      return this.resolvedTerminalPixelSize

    this.resolvedTerminalPixelSize = await this.terminalPixelSizeSource.catch(() => undefined)
    return this.resolvedTerminalPixelSize
  }

  private restore() {
    stdout.off('resize', this.resize)
    while (this.restoreWrites.length > 0)
      this.restoreWrites.pop()?.()
  }
}

export function startInitReplay(options: StartInitReplayOptions = {}): InitReplayController | undefined {
  const apikey = options.apikey?.trim() || ''
  const customApiReplayRequested = Boolean(options.apiHost?.trim())
  const customApiReplayUrl = customApiReplayRequested ? resolveCapgoReplayUrl(options.apiHost) : undefined
  const replayAnalyticsEnabled = options.analyticsEnabled !== false
    && (!customApiReplayRequested || Boolean(options.replayUrl || customApiReplayUrl))
  const shouldStart = shouldStartInitReplay({
    analyticsEnabled: replayAnalyticsEnabled,
    apikey,
    isCi: options.isCi ?? isCI,
    stdinIsTTY: Boolean(stdin.isTTY),
    stdoutIsTTY: Boolean(stdout.isTTY),
    telemetryDisabled: isCliTelemetryDisabled(),
  })

  if (!shouldStart)
    return undefined

  try {
    let abortReplayUrlLookup: (() => void) | undefined
    const replayUrl = options.replayUrl
      ? Promise.resolve(resolveCapgoReplayUrl(options.replayUrl))
      : customApiReplayUrl
        ? Promise.resolve(customApiReplayUrl)
        : (() => {
            const controller = new AbortController()
            abortReplayUrlLookup = () => controller.abort()
            return resolveConfiguredCapgoReplayUrl(controller.signal)
          })()
    const currentUrl = options.currentUrl?.trim() || DEFAULT_REPLAY_CURRENT_URL
    const sessionPrefix = options.sessionPrefix?.trim() || DEFAULT_REPLAY_SESSION_PREFIX
    const terminalPixelSize = Promise.resolve(options.terminalPixelSize)

    return new InitReplayRecorder(
      apikey,
      replayUrl,
      abortReplayUrlLookup,
      options.transport || defaultReplayTransport,
      currentUrl,
      options.ariaLabel,
      options.cols || stdout.columns || DEFAULT_COLS,
      options.rows || stdout.rows || DEFAULT_ROWS,
      options.throttleMs || REPLAY_FRAME_THROTTLE_MS,
      terminalPixelSize,
      sessionPrefix,
    )
  }
  catch {
    return undefined
  }
}
