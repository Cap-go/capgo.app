import type { Buffer } from 'node:buffer'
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

// Stop search once we're within this many lines of the true minimum. Dropping
// up to ~RESOLUTION extra oldest lines avoids unnecessary probes on the tail.
const TRIM_RESOLUTION = 100
// Fast level-1 gzip keeps single-member RFC 1952 output (required by Cloudflare
// Workers' DecompressionStream('gzip') on the support-log upload endpoint) while
// running ~3× faster than default level 6 on multi-megabyte build logs.
const FAST_GZIP_OPTIONS = { level: 1 } as const
// Tiny tail sample used to estimate compressed bytes per line (< 1 ms) before
// deciding whether a huge log is clearly over cap.
const TAIL_SAMPLE_TARGET_CHARS = 256 * 1024
// Only run the tail-over-cap fast skip on large bundles where avoiding a full
// 80+ MB join/redact/gzip pass pays off.
const TAIL_PROOF_MIN_CHARS = 512 * 1024
// 2× DEFLATE's 32 KB sliding window: if an isolated safe tail suffix already
// compresses to > capBytes + 64 KB after redaction, prepending earlier lines
// cannot bring the full bundle under capBytes.
const DEFLATE_WINDOW_SAFETY_BYTES = 64 * 1024
// Once a probe fits within capBytes and fills >= 95% of the available gzip
// budget, stop immediately rather than spending extra binary-search passes on
// the last few percent of oldest lines.
const TARGET_FILL_RATIO = 0.95
const MAX_INTERPOLATION_STEPS = 5

interface TrimTarget {
  get: () => string[]
  set: (lines: string[]) => void
}

function estimateLinesChars(lines: string[] | undefined): number {
  if (!lines?.length)
    return 0
  let total = 0
  for (let i = 0; i < lines.length; i++)
    total += lines[i].length + 1
  return total
}

function tailStartIndexForChars(lines: string[], targetChars: number): number {
  let idx = lines.length
  let chars = 0
  while (idx > 0 && chars < targetChars) {
    idx -= 1
    chars += lines[idx].length + 1
  }
  return idx
}

interface BuildOutputOverCapProof {
  seededLo: number
  estimatedTailGz: number
}

// Prove that a huge `Build output` section already exceeds `capBytes` using
// only its tail, avoiding an 80+ MB full-bundle join, redaction, and gzip pass.
// Returns null whenever cross-boundary redaction (PEM or multi-line JSON quote)
// could shrink the tail when combined with earlier or later sections, falling
// back to the exact full-bundle pass.
function tryProveBuildOutputOverCap(
  sections: OnboardingSupportSection[],
  buildSectionIdx: number,
  logs: string[] | undefined,
  capBytes: number,
  onPass?: () => void,
): BuildOutputOverCapProof | null {
  const orig = sections[buildSectionIdx].lines
  const n = orig.length
  if (n <= 1)
    return null

  const sampleIdx = tailStartIndexForChars(orig, TAIL_SAMPLE_TARGET_CHARS)
  const sampleLines = n - sampleIdx
  const sampleGz = gzipSync(orig.slice(sampleIdx).join('\n'), FAST_GZIP_OPTIONS).length
  onPass?.()

  const bytesPerLine = sampleGz / Math.max(1, sampleLines)
  const estKeepForCap = Math.floor(capBytes / Math.max(0.01, bytesPerLine))
  if (estKeepForCap * 1.15 >= n)
    return null

  const probeKeep = Math.min(n - 1, Math.max(1, Math.ceil(estKeepForCap * 1.15)))
  const drop = n - probeKeep
  const tailText = orig.slice(drop).join('\n')

  let laterHasEnd = false
  let laterHasQuote = false
  for (let i = buildSectionIdx + 1; i < sections.length; i++) {
    for (const line of sections[i].lines) {
      if (!laterHasEnd && line.includes('-----END '))
        laterHasEnd = true
      if (!laterHasQuote && line.includes('"'))
        laterHasQuote = true
      if (laterHasEnd && laterHasQuote)
        break
    }
  }
  if (logs && (!laterHasEnd || !laterHasQuote)) {
    for (const line of logs) {
      if (!laterHasEnd && line.includes('-----END '))
        laterHasEnd = true
      if (!laterHasQuote && line.includes('"'))
        laterHasQuote = true
      if (laterHasEnd && laterHasQuote)
        break
    }
  }

  // If `-----END ` appears in the tail or any later section, an earlier
  // `-----BEGIN ` could collapse it during whole-bundle redaction.
  if (laterHasEnd || tailText.includes('-----END '))
    return null

  const firstNl = tailText.indexOf('\n')
  const afterFirstNl = firstNl >= 0 ? firstNl + 1 : 0
  const firstQuote = tailText.indexOf('"')
  let safeStart = -1
  let safeEnd = tailText.length

  if (firstQuote !== -1) {
    const lastQuote = tailText.lastIndexOf('"')
    // Start strictly after the first `"` (closing any open JSON secret from
    // earlier lines) and end at `lastQuote + 1` (preventing any open JSON
    // secret inside the slice from collapsing into a later section).
    if (firstQuote < tailText.length * 0.2 && lastQuote > tailText.length * 0.8 && lastQuote > firstQuote) {
      safeStart = Math.max(afterFirstNl, firstQuote + 1)
      safeEnd = lastQuote + 1
    }
  }
  else if (!laterHasQuote) {
    safeStart = afterFirstNl
  }

  if (safeStart < 0 || safeStart >= safeEnd)
    return null

  const safeSlice = tailText.slice(safeStart, safeEnd)
  const safeGz = gzipSync(redactSecrets(safeSlice), FAST_GZIP_OPTIONS).length
  onPass?.()

  if (safeGz <= capBytes + DEFLATE_WINDOW_SAFETY_BYTES)
    return null

  const estimatedTailGz = Math.ceil(safeGz * (tailText.length / Math.max(1, safeSlice.length)))
  return { seededLo: drop, estimatedTailGz }
}

// Render + gzip the (secret-redacted) bundle, trimming the OLDEST lines if the gz
// would exceed the support upload cap. Always runs `redactSecrets()` on the full
// assembled bundle (so cross-line secrets and cross-section PEM blocks match
// whole-text redaction byte-for-byte) and always emits a single standard RFC 1952
// gzip member via `gzipSync(..., { level: 1 })` (required by the support-log
// upload endpoint's `DecompressionStream('gzip')`). Uses ratio-guided
// interpolation with binary-search fallback so huge logs converge in ~2–4 probes
// of only the tail. Trim priority: build output → recent logs → internal log.
// `onPass` fires once per gzip probe so callers can show progress. Returns the
// final rendered text and its gz (kept in sync).
export function renderBundleWithinGzCap(
  input: OnboardingSupportBundleInput,
  capBytes = SUPPORT_GZ_CAP_BYTES,
  onPass?: () => void,
): { rendered: string, gz: Buffer } {
  const headerLines = buildHeaderLines(input, new Date().toISOString())
  const sections = (input.sections ?? []).map(section => ({ title: section.title, lines: section.lines }))
  const work: OnboardingSupportBundleInput = { ...input, sections, logs: input.logs }

  const buildSectionIdx = sections.findIndex(section => section.title.startsWith('Build output'))
  const internalSectionIdx = sections.findIndex(section => section.title === 'Internal log')

  const targets: TrimTarget[] = []
  if (buildSectionIdx >= 0) {
    targets.push({
      get: () => sections[buildSectionIdx].lines,
      set: (lines) => { sections[buildSectionIdx].lines = lines },
    })
  }
  if (work.logs) {
    targets.push({
      get: () => work.logs ?? [],
      set: (lines) => { work.logs = lines },
    })
  }
  if (internalSectionIdx >= 0) {
    targets.push({
      get: () => sections[internalSectionIdx].lines,
      set: (lines) => { sections[internalSectionIdx].lines = lines },
    })
  }

  const renderCurrent = (): { rendered: string, gz: Buffer } => {
    const rendered = redactSecrets(renderBundleWithHeader(headerLines, work))
    const gz = gzipSync(rendered, FAST_GZIP_OPTIONS)
    onPass?.()
    return { rendered, gz }
  }

  let totalRawChars = estimateLinesChars(headerLines)
  for (const section of sections) {
    if (section.lines.length > 0)
      totalRawChars += section.title.length + 3 + estimateLinesChars(section.lines)
  }
  if (work.logs?.length)
    totalRawChars += 'Recent logs'.length + 3 + estimateLinesChars(work.logs)

  const proof = buildSectionIdx >= 0 && totalRawChars > Math.max(capBytes * 2, TAIL_PROOF_MIN_CHARS)
    ? tryProveBuildOutputOverCap(sections, buildSectionIdx, work.logs, capBytes, onPass)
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
    const original = target.get()
    const n = original.length
    if (n === 0)
      continue

    const probe = (drop: number): { rendered: string, gz: Buffer } => {
      const clamped = Math.min(n, Math.max(0, drop))
      if (clamped === 0)
        target.set(original)
      else
        target.set([omittedMarker(clamped, capBytes), ...original.slice(clamped)])
      return renderCurrent()
    }

    // Check completely omitting this target (with its omission marker).
    const emptyOut = probe(n)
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
      const clampedDrop = Math.min(hi - 1, Math.max(lo + 1, probeDrop))
      const candidate = probe(clampedDrop)
      const targetGz = Math.max(1, candidate.gz.length - baseGz)
      const kept = n - clampedDrop

      if (candidate.gz.length <= capBytes) {
        hi = clampedDrop
        best = candidate
        if (targetGz >= availGz * TARGET_FILL_RATIO) {
          converged = true
          break
        }
        const nextKeep = Math.floor(kept * (availGz / targetGz) * 0.98)
        probeDrop = n - nextKeep
      }
      else {
        lo = clampedDrop
        const nextKeep = Math.max(1, Math.floor(kept * (availGz / targetGz) * 0.97))
        probeDrop = n - nextKeep
      }

      if (probeDrop <= lo || probeDrop >= hi)
        probeDrop = lo + Math.floor((hi - lo) / 2)
    }

    if (!converged) {
      while (hi - lo > resolution) {
        const mid = lo + Math.floor((hi - lo) / 2)
        const candidate = probe(mid)
        if (candidate.gz.length <= capBytes) {
          hi = mid
          best = candidate
          if (candidate.gz.length - baseGz >= availGz * TARGET_FILL_RATIO)
            break
        }
        else {
          lo = mid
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
