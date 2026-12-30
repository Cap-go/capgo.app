import { Buffer } from 'node:buffer'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { gzipSync } from 'node:zlib'
import pack from '../package.json'
import { redactSecrets } from './support/redact.js'

// Environment header so EVERY support bundle is self-contained — the "what
// version / which OS / which runtime" context support always needs but the flow
// itself never logs.
function diagnosticsLines(): string[] {
  const bun = (globalThis as { Bun?: { version: string } }).Bun
  return [
    `CLI version: ${pack.version}`,
    `OS: ${process.platform} ${process.arch}`,
    `Runtime: ${bun ? `bun ${bun.version}` : `node ${process.version}`}`,
    `cwd: ${process.cwd()}`,
  ]
}

const NON_SEGMENT_RE = /[^\w.-]+/g
const DASHES_RE = /-+/g
const EDGE_DASH_RE = /^-|-$/g
const TIMESTAMP_RE = /[:.]/g

export interface OnboardingSupportSection {
  title: string
  lines: string[]
}

export interface OnboardingSupportBundleInput {
  kind: 'init' | 'build-init' | 'build-request'
  error: string
  appId?: string
  currentStep?: string
  packageManager?: string
  cwd?: string
  commands?: string[]
  docs?: string[]
  logs?: string[]
  sections?: OnboardingSupportSection[]
}

function sanitizeSegment(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim()
  if (!trimmed)
    return fallback
  return trimmed.replaceAll(NON_SEGMENT_RE, '-').replaceAll(DASHES_RE, '-').replaceAll(EDGE_DASH_RE, '') || fallback
}

function nowStamp(): string {
  return new Date().toISOString().replaceAll(TIMESTAMP_RE, '-')
}

function appendMetadataLine(lines: string[], label: string, value: string | undefined): void {
  if (value)
    lines.push(`${label}: ${value}`)
}

function appendBulletedSection(lines: string[], title: string, items: string[] | undefined): void {
  if (!items?.length)
    return
  lines.push('', `${title}:`, ...items.map(item => `- ${item}`))
}

function appendPlainSection(lines: string[], title: string, items: string[] | undefined): void {
  if (!items?.length)
    return
  lines.push('', `${title}:`, ...items)
}

function buildHeaderLines(input: OnboardingSupportBundleInput, generatedAt: string): string[] {
  const lines: string[] = [
    `Capgo ${input.kind} support bundle`,
    `Generated: ${generatedAt}`,
    ...diagnosticsLines(),
    `Error: ${input.error}`,
  ]

  appendMetadataLine(lines, 'App ID', input.appId)
  appendMetadataLine(lines, 'Current step', input.currentStep)
  appendMetadataLine(lines, 'Package manager', input.packageManager)
  appendMetadataLine(lines, 'Working directory', input.cwd)
  appendBulletedSection(lines, 'Recommended commands', input.commands)
  appendBulletedSection(lines, 'Docs', input.docs)
  return lines
}

function renderBundleWithHeader(headerLines: string[], input: OnboardingSupportBundleInput): string {
  const lines = [...headerLines]

  for (const section of input.sections ?? []) {
    appendPlainSection(lines, section.title, section.lines)
  }

  appendPlainSection(lines, 'Recent logs', input.logs)

  return `${lines.join('\n')}\n`
}

export function renderOnboardingSupportBundle(input: OnboardingSupportBundleInput): string {
  return renderBundleWithHeader(buildHeaderLines(input, new Date().toISOString()), input)
}

// Matches the worker/proxy hard limit (see the support-logs spec): the upload is
// rejected with 413 above this, so the bundle must come in under it.
export const SUPPORT_GZ_CAP_BYTES = 10 * 1024 * 1024

function omittedMarker(removed: number, capBytes: number): string {
  return `[... ${removed} earlier lines omitted to fit the ${Math.round(capBytes / (1024 * 1024))} MB support upload limit ...]`
}

// Stop boundary-chunk binary search once we're within this many lines of the true
// minimum. Dropping up to ~RESOLUTION extra oldest lines avoids unnecessary probes
// on the single boundary chunk.
const TRIM_RESOLUTION = 100
// Small slack above `emptyGz.length` when reserving space for the omission marker
// so minor digit-count differences in `omittedMarker(removed, capBytes)` cannot
// push the boundary chunk over budget.
const MARKER_SLACK_BYTES = 32
// Bundles under this raw character threshold always try a single fast gzipSync
// first so small/under-cap bundles stay a single gzip member.
const SMALL_BUNDLE_FAST_PATH_CHARS = 64 * 1024
// Tiny trimmable sections (e.g. a 1-line "Recent logs") are measured directly so
// their exact size can be compared against their omission marker size.
const SMALL_TARGET_CHARS = 512
const MIN_CHUNK_TARGET_CHARS = 8 * 1024
const INITIAL_MAX_CHUNK_TARGET_CHARS = 1024 * 1024
const ADAPTIVE_MAX_CHUNK_TARGET_CHARS = 2 * 1024 * 1024

const PEM_TOKEN_RE = /-----BEGIN [^-]+-----|-----END [^-]+-----/g

interface PemRangeInfo {
  hasUnmatchedEnd: boolean
  hasOpenBegin: boolean
  hasAnyEnd: boolean
}

function inspectPemRange(lines: string[], start: number, end: number): PemRangeInfo {
  let hasUnmatchedEnd = false
  let hasOpenBegin = false
  let hasAnyEnd = false
  for (let i = start; i < end; i++) {
    const line = lines[i]
    if (!line.includes('-----'))
      continue
    PEM_TOKEN_RE.lastIndex = 0
    let match = PEM_TOKEN_RE.exec(line)
    while (match !== null) {
      if (match[0].startsWith('-----BEGIN ')) {
        hasOpenBegin = true
      }
      else {
        hasAnyEnd = true
        if (hasOpenBegin)
          hasOpenBegin = false
        else
          hasUnmatchedEnd = true
      }
      match = PEM_TOKEN_RE.exec(line)
    }
  }
  return { hasUnmatchedEnd, hasOpenBegin, hasAnyEnd }
}

function findChunkStart(lines: string[], end: number, targetChars: number): { start: number, pem: PemRangeInfo } {
  let start = end
  let chars = 0
  while (start > 0 && (chars < targetChars || start === end)) {
    start -= 1
    chars += lines[start].length + 1
  }

  let pem = inspectPemRange(lines, start, end)
  // Extend chunk start backwards past any open multi-line PEM block so
  // `redactSecrets()` sees the full `-----BEGIN ... -----END ...` block and
  // produces redaction identical to whole-text redaction.
  while (pem.hasUnmatchedEnd && start > 0) {
    let extended = false
    for (let j = start - 1; j >= 0; j--) {
      if (!lines[j].includes('-----'))
        continue
      const linePem = inspectPemRange(lines, j, j + 1)
      if (linePem.hasOpenBegin) {
        start = j
        pem = inspectPemRange(lines, start, end)
        extended = true
        break
      }
      if (linePem.hasAnyEnd)
        break
    }
    if (!extended)
      break
  }

  return { start, pem }
}

interface RenderedChunk {
  start: number
  end: number
  prefix: string
  text: string
  gz: Buffer
  pem: PemRangeInfo
}

function mergeOpenBeginChunks(
  chunks: RenderedChunk[],
  lines: string[],
  onPass?: () => void,
): RenderedChunk[] {
  if (chunks.length <= 1)
    return chunks

  const merged: RenderedChunk[] = []
  let i = 0
  while (i < chunks.length) {
    const current = chunks[i]
    if (!current.pem.hasOpenBegin || i === chunks.length - 1) {
      merged.push(current)
      i += 1
      continue
    }

    let closeIdx = -1
    for (let j = i + 1; j < chunks.length; j++) {
      if (chunks[j].pem.hasAnyEnd) {
        closeIdx = j
        break
      }
    }

    if (closeIdx === -1) {
      merged.push(current)
      i += 1
      continue
    }

    const start = current.start
    const end = chunks[closeIdx].end
    const body = start < end ? `${lines.slice(start, end).join('\n')}\n` : ''
    const text = redactSecrets(`${current.prefix}${body}`)
    const gz = gzipSync(text)
    onPass?.()
    const combined: RenderedChunk = {
      start,
      end,
      prefix: current.prefix,
      text,
      gz,
      pem: inspectPemRange(lines, start, end),
    }

    // Re-check `combined` in case `chunks[closeIdx]` closed the first block and
    // opened a second unclosed `-----BEGIN` on the same or later line.
    if (combined.pem.hasOpenBegin && closeIdx < chunks.length - 1) {
      chunks[closeIdx] = combined
      i = closeIdx
    }
    else {
      merged.push(combined)
      i = closeIdx + 1
    }
  }
  return merged
}

interface TargetRenderResult {
  textParts: string[]
  gzParts: Buffer[]
  totalGzBytes: number
  removed: number
}

interface PreparedTarget {
  slotIndex: number
  title: string
  lines: string[]
  rawChars: number
  emptyText: string
  emptyGz: Buffer
  smallFull?: { text: string, gz: Buffer }
  floorGzBytes: number
}

function estimateLinesChars(lines: string[] | undefined): number {
  if (!lines?.length)
    return 0
  let total = 0
  for (let i = 0; i < lines.length; i++)
    total += lines[i].length + 1
  return total
}

function fitTargetChunked(
  target: PreparedTarget,
  fullBudget: number,
  trimBudget: number,
  capBytes: number,
  onPass?: () => void,
): TargetRenderResult {
  const { title, lines, emptyText, emptyGz, smallFull } = target
  const n = lines.length

  if (smallFull) {
    if (smallFull.gz.length <= fullBudget) {
      return {
        textParts: [smallFull.text],
        gzParts: [smallFull.gz],
        totalGzBytes: smallFull.gz.length,
        removed: 0,
      }
    }
    if (trimBudget < emptyGz.length) {
      return {
        textParts: [emptyText],
        gzParts: [emptyGz],
        totalGzBytes: emptyGz.length,
        removed: n,
      }
    }
  }

  if (fullBudget <= 0) {
    return {
      textParts: [emptyText],
      gzParts: [emptyGz],
      totalGzBytes: emptyGz.length,
      removed: n,
    }
  }

  const headerNoMarker = redactSecrets(`\n${title}:\n`)
  const headerNoMarkerGz = gzipSync(headerNoMarker)
  const markerReserve = emptyGz.length + MARKER_SLACK_BYTES
  let chunkTargetChars = Math.min(
    INITIAL_MAX_CHUNK_TARGET_CHARS,
    Math.max(MIN_CHUNK_TARGET_CHARS, Math.floor(capBytes * 2)),
  )

  const tailChunksRev: RenderedChunk[] = []
  let keptGzBytes = 0
  let cursor = n
  let overflowStart = -1
  let overflowEnd = -1
  let overflowGzBytes = 0

  while (cursor > 0) {
    const { start, pem } = findChunkStart(lines, cursor, chunkTargetChars)
    const raw = `${lines.slice(start, cursor).join('\n')}\n`
    const text = redactSecrets(raw)
    const gz = gzipSync(text)
    onPass?.()

    if (start === 0) {
      if (headerNoMarkerGz.length + keptGzBytes + gz.length <= fullBudget) {
        tailChunksRev.push({ start, end: cursor, prefix: '', text, gz, pem })
        keptGzBytes += gz.length
        cursor = 0
        break
      }
      overflowStart = 0
      overflowEnd = cursor
      overflowGzBytes = gz.length
      break
    }

    if (markerReserve + keptGzBytes + gz.length <= trimBudget) {
      tailChunksRev.push({ start, end: cursor, prefix: '', text, gz, pem })
      keptGzBytes += gz.length
      cursor = start
      const remaining = trimBudget - markerReserve - keptGzBytes
      if (gz.length < remaining / 8 && chunkTargetChars < ADAPTIVE_MAX_CHUNK_TARGET_CHARS)
        chunkTargetChars = Math.min(ADAPTIVE_MAX_CHUNK_TARGET_CHARS, chunkTargetChars * 2)
    }
    else {
      overflowStart = start
      overflowEnd = cursor
      overflowGzBytes = gz.length
      break
    }
  }

  if (cursor === 0) {
    const chunks = mergeOpenBeginChunks(tailChunksRev.reverse(), lines, onPass)
    const mergedGzBytes = headerNoMarkerGz.length + chunks.reduce((sum, c) => sum + c.gz.length, 0)
    if (mergedGzBytes <= fullBudget) {
      return {
        textParts: [headerNoMarker, ...chunks.map(c => c.text)],
        gzParts: [headerNoMarkerGz, ...chunks.map(c => c.gz)],
        totalGzBytes: mergedGzBytes,
        removed: 0,
      }
    }
    // Extremely rare case where merging cross-chunk PEM blocks slightly grew gz.
    const first = chunks.shift()!
    tailChunksRev.length = 0
    for (let k = chunks.length - 1; k >= 0; k--)
      tailChunksRev.push(chunks[k])
    keptGzBytes = chunks.reduce((sum, c) => sum + c.gz.length, 0)
    overflowStart = first.start
    overflowEnd = first.end
    overflowGzBytes = first.gz.length
  }

  if (trimBudget < emptyGz.length) {
    return {
      textParts: [emptyText],
      gzParts: [emptyGz],
      totalGzBytes: emptyGz.length,
      removed: n,
    }
  }

  const renderBoundary = (dropInChunk: number): { text: string, gz: Buffer, removed: number } => {
    const removed = overflowStart + dropInChunk
    if (removed === n)
      return { text: emptyText, gz: emptyGz, removed: n }
    const tail = removed < overflowEnd ? `${lines.slice(removed, overflowEnd).join('\n')}\n` : ''
    const text = redactSecrets(`\n${title}:\n${omittedMarker(removed, capBytes)}\n${tail}`)
    const gz = gzipSync(text)
    onPass?.()
    return { text, gz, removed }
  }

  let hi = overflowEnd - overflowStart
  let best = renderBoundary(hi)
  while (best.gz.length > trimBudget - keptGzBytes && tailChunksRev.length > 0) {
    const popped = tailChunksRev.pop()!
    keptGzBytes -= popped.gz.length
    overflowEnd = popped.end
    overflowGzBytes += popped.gz.length
    hi = overflowEnd - overflowStart
    best = renderBoundary(hi)
  }

  const boundaryBudget = trimBudget - keptGzBytes
  const chunkLen = overflowEnd - overflowStart
  const resolution = Math.min(TRIM_RESOLUTION, Math.max(1, Math.floor(chunkLen / 16)))
  let lo = 0
  // Seed the boundary binary search with a linear size-ratio estimate so we
  // jump close to the exact cut line on the first probe.
  if (hi - lo > resolution && overflowGzBytes > 0) {
    const usableBudget = Math.max(0, boundaryBudget - best.gz.length)
    const estimate = Math.min(hi - 1, Math.max(1, Math.ceil(chunkLen * (1 - usableBudget / overflowGzBytes))))
    const candidate = renderBoundary(estimate)
    if (candidate.gz.length <= boundaryBudget) {
      hi = estimate
      best = candidate
    }
    else {
      lo = estimate
    }
  }
  while (hi - lo > resolution) {
    const mid = lo + Math.floor((hi - lo) / 2)
    const candidate = renderBoundary(mid)
    if (candidate.gz.length <= boundaryBudget) {
      hi = mid
      best = candidate
    }
    else {
      lo = mid
    }
  }

  const boundaryChunk: RenderedChunk = {
    start: best.removed,
    end: overflowEnd,
    prefix: `\n${title}:\n${omittedMarker(best.removed, capBytes)}\n`,
    text: best.text,
    gz: best.gz,
    pem: inspectPemRange(lines, best.removed, overflowEnd),
  }
  const chunks = mergeOpenBeginChunks([boundaryChunk, ...tailChunksRev.reverse()], lines, onPass)
  const totalGzBytes = chunks.reduce((sum, c) => sum + c.gz.length, 0)
  if (totalGzBytes <= trimBudget) {
    return {
      textParts: chunks.map(c => c.text),
      gzParts: chunks.map(c => c.gz),
      totalGzBytes,
      removed: best.removed,
    }
  }

  return {
    textParts: [emptyText],
    gzParts: [emptyGz],
    totalGzBytes: emptyGz.length,
    removed: n,
  }
}

// Render + gzip the (secret-redacted) bundle, trimming the OLDEST lines if the gz
// would exceed the support upload cap. The failure and its context live at the
// TAIL of each log, so we walk chunks tail-first and compress each chunk once as
// standard RFC 1952 concatenated gzip members (avoiding O(log N) full-bundle
// joins/redactions/gzips); small/under-cap bundles still use a single gzipSync.
// The error line, AI analysis, and other small sections are never touched.
// Trim priority: build output → recent logs → internal log. `onPass` fires once
// per gzip probe so callers can show progress. Returns the final rendered text
// and its gz (kept in sync).
export function renderBundleWithinGzCap(
  input: OnboardingSupportBundleInput,
  capBytes = SUPPORT_GZ_CAP_BYTES,
  onPass?: () => void,
): { rendered: string, gz: Buffer } {
  const headerLines = buildHeaderLines(input, new Date().toISOString())

  let totalRawChars = estimateLinesChars(headerLines)
  const sections = input.sections ?? []
  for (const section of sections) {
    if (section.lines.length > 0)
      totalRawChars += section.title.length + 3 + estimateLinesChars(section.lines)
  }
  if (input.logs?.length)
    totalRawChars += 'Recent logs'.length + 3 + estimateLinesChars(input.logs)

  // Fast path: small bundles compress in a single gzipSync call (identical
  // single-member output when already under cap).
  if (totalRawChars <= Math.max(capBytes, SMALL_BUNDLE_FAST_PATH_CHARS)) {
    const rendered = redactSecrets(renderBundleWithHeader(headerLines, input))
    const gz = gzipSync(rendered)
    onPass?.()
    if (gz.length <= capBytes)
      return { rendered, gz }
  }

  // Build ordered slots matching `renderOnboardingSupportBundle`:
  // header, each non-empty section in order, then non-empty Recent logs.
  interface BundleSlot {
    textParts: string[]
    gzParts: Buffer[]
  }

  const headerText = redactSecrets(`${headerLines.join('\n')}\n`)
  const headerGz = gzipSync(headerText)
  onPass?.()

  const slots: BundleSlot[] = [{ textParts: [headerText], gzParts: [headerGz] }]
  let nonTrimmableGzBytes = headerGz.length

  const buildSectionIdx = sections.findIndex(section => section.title.startsWith('Build output'))
  const internalSectionIdx = sections.findIndex(section => section.title === 'Internal log')

  let buildTargetSlot: { slotIndex: number, title: string, lines: string[] } | undefined
  let internalTargetSlot: { slotIndex: number, title: string, lines: string[] } | undefined
  let logsTargetSlot: { slotIndex: number, title: string, lines: string[] } | undefined

  for (let i = 0; i < sections.length; i++) {
    const section = sections[i]
    if (!section.lines.length)
      continue
    if (i === buildSectionIdx) {
      const slotIndex = slots.length
      slots.push({ textParts: [], gzParts: [] })
      buildTargetSlot = { slotIndex, title: section.title, lines: section.lines }
    }
    else if (i === internalSectionIdx) {
      const slotIndex = slots.length
      slots.push({ textParts: [], gzParts: [] })
      internalTargetSlot = { slotIndex, title: section.title, lines: section.lines }
    }
    else {
      const text = redactSecrets(`\n${section.title}:\n${section.lines.join('\n')}\n`)
      const gz = gzipSync(text)
      onPass?.()
      nonTrimmableGzBytes += gz.length
      slots.push({ textParts: [text], gzParts: [gz] })
    }
  }

  if (input.logs?.length) {
    const slotIndex = slots.length
    slots.push({ textParts: [], gzParts: [] })
    logsTargetSlot = { slotIndex, title: 'Recent logs', lines: input.logs }
  }

  // Trim priority order: Build output (trimmed first) → Recent logs → Internal log.
  const orderedSpecs = [buildTargetSlot, logsTargetSlot, internalTargetSlot].filter(
    (item): item is { slotIndex: number, title: string, lines: string[] } => item !== undefined,
  )

  if (orderedSpecs.length === 0) {
    const rendered = slots.flatMap(slot => slot.textParts).join('')
    const gz = Buffer.concat(slots.flatMap(slot => slot.gzParts))
    return { rendered, gz }
  }

  const targets: PreparedTarget[] = orderedSpecs.map((spec) => {
    const rawChars = estimateLinesChars(spec.lines)
    const emptyText = redactSecrets(`\n${spec.title}:\n${omittedMarker(spec.lines.length, capBytes)}\n`)
    const emptyGz = gzipSync(emptyText)
    let smallFull: { text: string, gz: Buffer } | undefined
    if (rawChars <= SMALL_TARGET_CHARS) {
      const text = redactSecrets(`\n${spec.title}:\n${spec.lines.join('\n')}\n`)
      const gz = gzipSync(text)
      smallFull = { text, gz }
    }
    const floorGzBytes = smallFull ? Math.min(emptyGz.length, smallFull.gz.length) : emptyGz.length
    return {
      slotIndex: spec.slotIndex,
      title: spec.title,
      lines: spec.lines,
      rawChars,
      emptyText,
      emptyGz,
      smallFull,
      floorGzBytes,
    }
  })

  // Evaluate from lowest trim priority to highest so that if a lower-priority
  // target already exhausts the cap, higher-priority targets are immediately
  // replaced with their omission marker without joining, redacting, or gzipping them.
  let remainingBudget = capBytes - nonTrimmableGzBytes
  for (let i = targets.length - 1; i >= 0; i--) {
    const target = targets[i]
    let minEarlierFloor = 0
    let earlierEmptySum = 0
    for (let j = 0; j < i; j++) {
      minEarlierFloor += targets[j].floorGzBytes
      earlierEmptySum += targets[j].emptyGz.length
    }

    const fullBudget = remainingBudget - minEarlierFloor
    const trimBudget = remainingBudget - earlierEmptySum
    const result = fitTargetChunked(target, fullBudget, trimBudget, capBytes, onPass)
    slots[target.slotIndex] = { textParts: result.textParts, gzParts: result.gzParts }
    remainingBudget -= result.totalGzBytes

    if (result.removed > 0) {
      // Every higher-priority target must be fully omitted when a lower-priority
      // target had to be trimmed.
      for (let j = 0; j < i; j++) {
        slots[targets[j].slotIndex] = {
          textParts: [targets[j].emptyText],
          gzParts: [targets[j].emptyGz],
        }
      }
      break
    }
  }

  const allTextParts: string[] = []
  const allGzParts: Buffer[] = []
  for (const slot of slots) {
    for (const part of slot.textParts)
      allTextParts.push(part)
    for (const part of slot.gzParts)
      allGzParts.push(part)
  }

  return {
    rendered: allTextParts.join(''),
    gz: Buffer.concat(allGzParts),
  }
}

export function writeOnboardingSupportBundle(input: OnboardingSupportBundleInput, supportDir = join(homedir(), '.capgo-credentials', 'support')): string | null {
  try {
    mkdirSync(supportDir, { recursive: true })

    const kind = sanitizeSegment(input.kind, 'onboarding')
    const app = sanitizeSegment(input.appId, 'unknown-app')
    const filename = `${kind}-${app}-${nowStamp()}.log`
    const filePath = join(supportDir, filename)

    writeFileSync(filePath, renderOnboardingSupportBundle(input), 'utf8')
    return filePath
  }
  catch {
    return null
  }
}

export interface SupportBundleFiles {
  logPath: string
  gzPath: string
}

// Writes the combined bundle as BOTH a plain .log and a .log.gz (same content).
export function writeSupportBundleFiles(
  input: OnboardingSupportBundleInput,
  supportDir = join(homedir(), '.capgo-credentials', 'support'),
): SupportBundleFiles | null {
  try {
    mkdirSync(supportDir, { recursive: true })
    const kind = sanitizeSegment(input.kind, 'onboarding')
    const app = sanitizeSegment(input.appId, 'unknown-app')
    const base = `builder-support-${kind}-${app}-${nowStamp()}`
    const logPath = join(supportDir, `${base}.log`)
    const gzPath = join(supportDir, `${base}.log.gz`)
    // Redact the WHOLE rendered bundle (logs + sections + error), not just the
    // internal-log lines — so the email's "secrets removed" promise holds for the
    // build-output section too. renderBundleWithinGzCap also trims the oldest
    // build-output lines if the gz would otherwise exceed the 10 MB upload cap.
    const { rendered, gz } = renderBundleWithinGzCap(input)
    writeFileSync(logPath, rendered, 'utf8')
    writeFileSync(gzPath, gz)
    return { logPath, gzPath }
  }
  catch {
    return null
  }
}
