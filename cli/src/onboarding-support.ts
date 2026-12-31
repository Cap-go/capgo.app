import type { Buffer } from 'node:buffer'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { gzipSync } from 'node:zlib'
import pack from '../package.json' with { type: 'json' }
import type { RedactionEdit } from './support/redact.js'
import { redactSecretsWithEdits } from './support/redact.js'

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
  lines.push('', `${title}:`)
  for (let i = 0; i < items.length; i++)
    lines.push(`- ${items[i]}`)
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

interface RawSegmentSpan {
  lines: string[]
  rawStart: number
  rawEnd: number
}

interface AssembledRawBundle {
  raw: string
  buildSpan: RawSegmentSpan | null
  logsSpan: RawSegmentSpan | null
  internalSpan: RawSegmentSpan | null
}

function assembleRawBundle(headerLines: string[], input: OnboardingSupportBundleInput): AssembledRawBundle {
  const headerText = headerLines.join('\n')
  const parts: string[] = [headerText]
  let cursor = headerText.length

  let buildSpan: RawSegmentSpan | null = null
  let internalSpan: RawSegmentSpan | null = null
  let logsSpan: RawSegmentSpan | null = null

  for (const section of input.sections ?? []) {
    if (!section.lines.length)
      continue
    const prefix = `\n\n${section.title}:\n`
    const body = section.lines.join('\n')
    const rawStart = cursor + prefix.length
    const rawEnd = rawStart + body.length
    parts.push(prefix, body)
    cursor = rawEnd

    if (!buildSpan && section.title.startsWith('Build output'))
      buildSpan = { lines: section.lines, rawStart, rawEnd }
    else if (!internalSpan && section.title === 'Internal log')
      internalSpan = { lines: section.lines, rawStart, rawEnd }
  }

  if (input.logs?.length) {
    const prefix = '\n\nRecent logs:\n'
    const body = input.logs.join('\n')
    const rawStart = cursor + prefix.length
    const rawEnd = rawStart + body.length
    parts.push(prefix, body)
    cursor = rawEnd
    logsSpan = { lines: input.logs, rawStart, rawEnd }
  }

  parts.push('\n')
  return { raw: parts.join(''), buildSpan, logsSpan, internalSpan }
}

export function renderOnboardingSupportBundle(input: OnboardingSupportBundleInput): string {
  return assembleRawBundle(buildHeaderLines(input, new Date().toISOString()), input).raw
}

// Matches the worker/proxy hard limit (see the support-logs spec): the upload is
// rejected with 413 above this, so the bundle must come in under it.
export const SUPPORT_GZ_CAP_BYTES = 10 * 1024 * 1024

function omittedMarker(removed: number, capBytes: number): string {
  return `[... ${removed} earlier lines omitted to fit the ${Math.round(capBytes / (1024 * 1024))} MB support upload limit ...]`
}

// Stop search once we're within this many lines of the true minimum. Dropping
// up to ~RESOLUTION extra oldest lines avoids unnecessary probes on the tail.
const TRIM_RESOLUTION = 100
// Fast level-1 gzip keeps single-member RFC 1952 output (required by Cloudflare
// Workers' DecompressionStream('gzip') on the support-log upload endpoint) while
// running ~3× faster than default level 6 on multi-megabyte build logs.
const FAST_GZIP_OPTIONS = { level: 1 } as const
// Tiny tail sample used to estimate compressed bytes per char (< 1 ms) before
// deciding whether a huge redacted log is clearly over cap.
const TAIL_SAMPLE_TARGET_CHARS = 256 * 1024
// Only run the tail-over-cap fast skip on large redacted bundles where avoiding
// a full 80+ MB gzip pass pays off.
const TAIL_PROOF_MIN_CHARS = 512 * 1024
// Margin above `capBytes` required to prove an already-redacted suffix exceeds
// the cap even if earlier lines are prepended (covers DEFLATE's 32 KB sliding
// window and dynamic Huffman block-alignment variance at level 1).
const DEFLATE_WINDOW_SAFETY_BYTES = 64 * 1024
// Once a probe fits within capBytes and fills >= 95% of the available gzip
// budget, stop immediately rather than spending extra binary-search passes on
// the last few percent of oldest lines.
const TARGET_FILL_RATIO = 0.95
const MAX_INTERPOLATION_STEPS = 5

type SinglePassStep
  = | { inside: false, pos: number }
    | { inside: true, editStartInPass: number, editEndInPass: number, outStart: number, outEnd: number }

function mapSinglePass(pos: number, edits: RedactionEdit[]): SinglePassStep {
  const len = edits.length
  if (len === 0)
    return { inside: false, pos }

  let lo = 0
  let hi = len
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (edits[mid].start < pos)
      lo = mid + 1
    else
      hi = mid
  }
  const idx = lo - 1
  if (idx < 0)
    return { inside: false, pos }

  const edit = edits[idx]
  if (pos < edit.end) {
    const prevDelta = idx > 0 ? edits[idx - 1].cumDelta : 0
    const outStart = edit.start + prevDelta
    return {
      inside: true,
      editStartInPass: edit.start,
      editEndInPass: edit.end,
      outStart,
      outEnd: outStart + edit.repLen,
    }
  }
  return { inside: false, pos: pos + edit.cumDelta }
}

type StrictMapResult
  = | { safe: true, redactedPos: number }
    | { safe: false, blockedPass: number, editStartInPass: number, editEndInPass: number }

function mapOffsetStrict(rawPos: number, editsPerPass: RedactionEdit[][]): StrictMapResult {
  let pos = rawPos
  for (let pass = 0; pass < editsPerPass.length; pass++) {
    const step = mapSinglePass(pos, editsPerPass[pass])
    if (step.inside) {
      return {
        safe: false,
        blockedPass: pass,
        editStartInPass: step.editStartInPass,
        editEndInPass: step.editEndInPass,
      }
    }
    pos = step.pos
  }
  return { safe: true, redactedPos: pos }
}

function mapOffsetMonotonic(
  rawPos: number,
  editsPerPass: RedactionEdit[][],
  passCount: number,
  bias: 'start' | 'end',
): number {
  let pos = rawPos
  for (let pass = 0; pass < passCount; pass++) {
    const step = mapSinglePass(pos, editsPerPass[pass])
    if (step.inside)
      pos = bias === 'end' ? step.outEnd : step.outStart
    else
      pos = step.pos
  }
  return pos
}

interface SafeCut {
  drop: number
  redactedPos: number
}

// Find the smallest original line index >= `drop` (strictly < n) whose start
// does not fall strictly inside any redaction match across all passes.
function snapSafeDropForward(
  drop: number,
  lineStarts: number[],
  editsPerPass: RedactionEdit[][],
): SafeCut | null {
  const n = lineStarts.length - 1
  let idx = drop
  while (idx < n) {
    const res = mapOffsetStrict(lineStarts[idx], editsPerPass)
    if (res.safe)
      return { drop: idx, redactedPos: res.redactedPos }
    let lo = idx + 1
    let hi = n
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const mapped = mapOffsetMonotonic(lineStarts[mid], editsPerPass, res.blockedPass, 'end')
      if (mapped < res.editEndInPass)
        lo = mid + 1
      else
        hi = mid
    }
    idx = lo
  }
  return null
}

// Find the largest original line index in [minDrop, drop] whose start does not
// fall strictly inside any redaction match across all passes.
function snapSafeDropBackward(
  drop: number,
  minDrop: number,
  lineStarts: number[],
  editsPerPass: RedactionEdit[][],
): SafeCut | null {
  let idx = drop
  while (idx >= minDrop) {
    const res = mapOffsetStrict(lineStarts[idx], editsPerPass)
    if (res.safe)
      return { drop: idx, redactedPos: res.redactedPos }
    let lo = minDrop - 1
    let hi = idx - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1
      const mapped = mapOffsetMonotonic(lineStarts[mid], editsPerPass, res.blockedPass, 'start')
      if (mapped <= res.editStartInPass)
        lo = mid
      else
        hi = mid - 1
    }
    idx = lo
  }
  return null
}

interface RedactedTrimTarget {
  lines: string[]
  rawStart: number
  rawEnd: number
  redStart: number
  redEnd: number
  startInsideCrossEdit: boolean
  endInsideCrossEdit: boolean
  lineStarts: number[] | null
  replacement: string | null
}

function getTargetLineStarts(target: RedactedTrimTarget): number[] {
  if (target.lineStarts)
    return target.lineStarts
  const lines = target.lines
  const n = lines.length
  const starts = new Array<number>(n + 1)
  let off = target.rawStart
  for (let i = 0; i < n; i++) {
    starts[i] = off
    off += lines[i].length + 1
  }
  starts[n] = target.rawEnd
  target.lineStarts = starts
  return starts
}

interface OverCapProof {
  seededLo: number
  estimatedTailGz: number
}

// Prove that a huge already-redacted `Build output` span exceeds `capBytes`
// using only its tail, avoiding an 80+ MB full-bundle gzip pass. Because the
// entire bundle has already been redacted upfront, multi-line PEM blocks and
// multi-line quoted secrets have already collapsed before this runs.
function tryProveTargetOverCap(
  fullRedacted: string,
  target: RedactedTrimTarget,
  editsPerPass: RedactionEdit[][],
  capBytes: number,
  onPass?: () => void,
): OverCapProof | null {
  const redLen = target.redEnd - target.redStart
  if (redLen <= Math.max(capBytes * 2, TAIL_PROOF_MIN_CHARS))
    return null

  const sampleChars = Math.min(redLen, TAIL_SAMPLE_TARGET_CHARS)
  const sampleGz = gzipSync(fullRedacted.slice(target.redEnd - sampleChars, target.redEnd), FAST_GZIP_OPTIONS).length
  onPass?.()

  const bytesPerChar = sampleGz / Math.max(1, sampleChars)
  const estKeepChars = Math.floor(capBytes / Math.max(0.01, bytesPerChar))
  if (estKeepChars * 1.15 >= redLen)
    return null

  const probeChars = Math.min(redLen - 1, Math.max(1, Math.ceil(estKeepChars * 1.15)))
  const probeStart = target.redEnd - probeChars
  const tailGz = gzipSync(fullRedacted.slice(probeStart, target.redEnd), FAST_GZIP_OPTIONS).length
  onPass?.()

  const safetyMargin = Math.max(DEFLATE_WINDOW_SAFETY_BYTES, Math.ceil(capBytes * 0.05))
  if (tailGz <= capBytes + safetyMargin)
    return null

  const lineStarts = getTargetLineStarts(target)
  let lo = 0
  let hi = target.lines.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    const mapped = mapOffsetMonotonic(lineStarts[mid], editsPerPass, editsPerPass.length, 'start')
    if (mapped <= probeStart)
      lo = mid
    else
      hi = mid - 1
  }
  const safeLo = snapSafeDropBackward(lo, 0, lineStarts, editsPerPass)
  return { seededLo: safeLo ? safeLo.drop : 0, estimatedTailGz: tailGz }
}

// Render + gzip the (secret-redacted) bundle, trimming the OLDEST lines if the gz
// would exceed the support upload cap. Runs `redactSecretsWithEdits()` ONCE on
// the full assembled bundle BEFORE any trimming, so:
//   - multi-line secrets (PEM blocks, cross-line key/value pairs, multi-line
//     JSON secrets, cross-section PEMs) can never be bisected by a trim cut and
//     leaked,
//   - giant redacted secrets collapse before any size proof runs (never falsely
//     trimming a bundle whose redacted output fits),
//   - probe iterations slice the already-redacted text in O(1) without re-joining
//     or re-redacting.
// Always emits a single standard RFC 1952 gzip member via `gzipSync(..., { level: 1 })`
// (required by the support-log upload endpoint's `DecompressionStream('gzip')`).
// Trim priority: build output → recent logs → internal log.
// `onPass` fires once per gzip probe so callers can show progress. Returns the
// final rendered text and its gz (kept in sync).
export function renderBundleWithinGzCap(
  input: OnboardingSupportBundleInput,
  capBytes = SUPPORT_GZ_CAP_BYTES,
  onPass?: () => void,
): { rendered: string, gz: Buffer } {
  const headerLines = buildHeaderLines(input, new Date().toISOString())
  const assembled = assembleRawBundle(headerLines, input)
  const { text: fullRedacted, editsPerPass } = redactSecretsWithEdits(assembled.raw)

  const targets: RedactedTrimTarget[] = []
  const pushTarget = (span: RawSegmentSpan | null): void => {
    if (!span || span.lines.length === 0)
      return
    const startStrict = mapOffsetStrict(span.rawStart, editsPerPass)
    const endStrict = mapOffsetStrict(span.rawEnd, editsPerPass)
    const redStart = startStrict.safe
      ? startStrict.redactedPos
      : mapOffsetMonotonic(span.rawStart, editsPerPass, editsPerPass.length, 'end')
    const redEnd = endStrict.safe
      ? endStrict.redactedPos
      : mapOffsetMonotonic(span.rawEnd, editsPerPass, editsPerPass.length, 'start')
    if (redStart >= redEnd)
      return
    targets.push({
      lines: span.lines,
      rawStart: span.rawStart,
      rawEnd: span.rawEnd,
      redStart,
      redEnd,
      startInsideCrossEdit: !startStrict.safe,
      endInsideCrossEdit: !endStrict.safe,
      lineStarts: null,
      replacement: null,
    })
  }

  pushTarget(assembled.buildSpan)
  pushTarget(assembled.logsSpan)
  pushTarget(assembled.internalSpan)

  const targetsByPos = [...targets].sort((a, b) => a.redStart - b.redStart)

  const renderCurrent = (): { rendered: string, gz: Buffer } => {
    let hasReplacement = false
    for (let i = 0; i < targetsByPos.length; i++) {
      if (targetsByPos[i].replacement !== null) {
        hasReplacement = true
        break
      }
    }
    let rendered: string
    if (!hasReplacement) {
      rendered = fullRedacted
    }
    else {
      const outParts: string[] = []
      let pos = 0
      for (let i = 0; i < targetsByPos.length; i++) {
        const t = targetsByPos[i]
        if (t.replacement === null)
          continue
        outParts.push(fullRedacted.slice(pos, t.redStart), t.replacement)
        pos = t.redEnd
      }
      outParts.push(fullRedacted.slice(pos))
      rendered = outParts.join('')
    }
    const gz = gzipSync(rendered, FAST_GZIP_OPTIONS)
    onPass?.()
    return { rendered, gz }
  }

  const hasBuildTarget = assembled.buildSpan !== null && targets.length > 0 && targets[0].rawStart === assembled.buildSpan.rawStart
  const proof = hasBuildTarget
    ? tryProveTargetOverCap(fullRedacted, targets[0], editsPerPass, capBytes, onPass)
    : null

  let currentOut: { rendered: string, gz: Buffer } | undefined
  if (!proof) {
    const initial = renderCurrent()
    if (initial.gz.length <= capBytes || targets.length === 0)
      return initial
    currentOut = initial
  }

  for (let tIdx = 0; tIdx < targets.length; tIdx++) {
    const target = targets[tIdx]
    const n = target.lines.length
    const lineStarts = getTargetLineStarts(target)
    const leadingNl = target.startInsideCrossEdit ? '\n' : ''
    const trailingNlWhenEmpty = target.endInsideCrossEdit ? '\n' : ''

    const probeCut = (drop: number, redactedPos: number | null): { rendered: string, gz: Buffer } => {
      if (drop <= 0) {
        target.replacement = null
      }
      else {
        const marker = omittedMarker(drop, capBytes)
        if (drop >= n || redactedPos === null)
          target.replacement = `${leadingNl}${marker}${trailingNlWhenEmpty}`
        else
          target.replacement = `${leadingNl}${marker}\n${fullRedacted.slice(redactedPos, target.redEnd)}`
      }
      return renderCurrent()
    }

    const pickSafeCut = (desiredDrop: number, lo: number, hi: number): { cut: SafeCut, backward: boolean } | null => {
      const clamped = Math.min(hi - 1, Math.max(lo + 1, desiredDrop))
      const fwd = snapSafeDropForward(clamped, lineStarts, editsPerPass)
      if (fwd && fwd.drop < hi)
        return { cut: fwd, backward: false }
      const bwd = snapSafeDropBackward(clamped - 1, lo + 1, lineStarts, editsPerPass)
      if (bwd && bwd.drop > lo)
        return { cut: bwd, backward: true }
      return null
    }

    // Check completely omitting this target (with its omission marker).
    const emptyOut = probeCut(n, null)
    if (emptyOut.gz.length > capBytes) {
      currentOut = emptyOut
      continue
    }

    const baseGz = emptyOut.gz.length
    const availGz = Math.max(0, capBytes - baseGz)
    let lo = 0
    let hi = n
    let best = emptyOut

    if (availGz === 0 || n <= 1)
      return best

    let probeDrop: number
    if (tIdx === 0 && proof) {
      lo = proof.seededLo
      const kept = n - lo
      const nextKeep = Math.max(1, Math.floor(kept * (availGz / Math.max(1, proof.estimatedTailGz)) * 0.98))
      probeDrop = n - nextKeep
    }
    else if (currentOut && currentOut.gz.length > baseGz) {
      const targetFullGz = currentOut.gz.length - baseGz
      const nextKeep = Math.max(1, Math.floor(n * (availGz / Math.max(1, targetFullGz)) * 0.97))
      probeDrop = n - nextKeep
    }
    else {
      probeDrop = Math.floor(n / 2)
    }

    const resolution = Math.min(TRIM_RESOLUTION, Math.max(1, Math.floor(n / 16)))
    let converged = false

    for (let iter = 0; iter < MAX_INTERPOLATION_STEPS && hi - lo > resolution; iter++) {
      const picked = pickSafeCut(probeDrop, lo, hi)
      if (!picked) {
        converged = true
        break
      }
      const { cut, backward } = picked
      const candidate = probeCut(cut.drop, cut.redactedPos)
      const targetGz = Math.max(1, candidate.gz.length - baseGz)
      const kept = n - cut.drop

      if (candidate.gz.length <= capBytes) {
        hi = cut.drop
        best = candidate
        if (targetGz >= availGz * TARGET_FILL_RATIO) {
          converged = true
          break
        }
        const nextKeep = Math.floor(kept * (availGz / targetGz) * 0.98)
        probeDrop = n - nextKeep
      }
      else {
        lo = cut.drop
        if (backward) {
          // No safe cuts exist in (cut.drop, hi); `best` at `hi` is already optimal.
          converged = true
          break
        }
        const nextKeep = Math.max(1, Math.floor(kept * (availGz / targetGz) * 0.97))
        probeDrop = n - nextKeep
      }

      if (probeDrop <= lo || probeDrop >= hi)
        probeDrop = lo + Math.floor((hi - lo) / 2)
    }

    if (!converged) {
      while (hi - lo > resolution) {
        const mid = lo + Math.floor((hi - lo) / 2)
        const picked = pickSafeCut(mid, lo, hi)
        if (!picked)
          break
        const { cut, backward } = picked
        const candidate = probeCut(cut.drop, cut.redactedPos)
        if (candidate.gz.length <= capBytes) {
          hi = cut.drop
          best = candidate
          if (candidate.gz.length - baseGz >= availGz * TARGET_FILL_RATIO)
            break
        }
        else {
          lo = cut.drop
          if (backward)
            break
        }
      }
    }

    return best
  }

  return currentOut ?? renderCurrent()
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
