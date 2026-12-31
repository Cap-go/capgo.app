import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface PbxTarget {
  name: string
  bundleId: string
  productType: string
}

export interface PbxObjectBlock {
  id: string
  body: string
}

export interface ParsedPbxConfig {
  id: string
  name: string
  body: string
  buildSettingsText: string
  bundleId: string
}

export interface ParsedPbxTargetEntry {
  target: PbxTarget
  configListId: string
}

export interface ParsedPbxproj {
  signableTargets: ParsedPbxTargetEntry[]
  configLists: Map<string, string[]>
  buildConfigs: ParsedPbxConfig[]
  buildConfigById: Map<string, ParsedPbxConfig>
  projectConfigListId: string | null
}

const SIGNABLE_PRODUCT_TYPES = new Set([
  'com.apple.product-type.application',
  'com.apple.product-type.app-extension',
  'com.apple.product-type.app-extension.messages',
  'com.apple.product-type.app-extension.messages-sticker-pack',
  'com.apple.product-type.application.watchapp2',
  'com.apple.product-type.watchkit2-extension',
  'com.apple.product-type.extensionkit-extension',
  'com.apple.product-type.application.on-demand-install-capable',
])

const MAX_PARSED_PBXPROJ_CACHE_ENTRIES = 4
// Small fixed-size LRU array instead of Map<string, ...>: avoids hashing
// multi-MB strings in V8 on cold lookups while pointer equality (`===`) hits
// in ~1ns for repeated calls on the same string reference.
const parsedPbxprojCache: { content: string, parsed: ParsedPbxproj }[] = []

function isWordChar(code: number): boolean {
  return (code >= 48 && code <= 57) // 0-9
    || (code >= 65 && code <= 90) // A-Z
    || (code >= 97 && code <= 122) // a-z
    || code === 95 // _
}

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12
}

function hasIsaStatementInRange(text: string, isa: string, start: number, end: number): boolean {
  let pos = start
  while (pos < end) {
    const idx = text.indexOf(isa, pos)
    if (idx === -1 || idx + isa.length > end)
      return false
    let after = idx + isa.length
    while (after < end && isSpace(text.charCodeAt(after)))
      after++
    if (after < end && text.charCodeAt(after) === 59 /* ';' */) {
      let before = idx - 1
      while (before >= start && isSpace(text.charCodeAt(before)))
        before--
      if (before >= start && text.charCodeAt(before) === 61 /* '=' */) {
        before--
        while (before >= start && isSpace(text.charCodeAt(before)))
          before--
        const isaStart = before - 2
        if (
          isaStart >= start
          && text.charCodeAt(isaStart) === 105 /* 'i' */
          && text.charCodeAt(isaStart + 1) === 115 /* 's' */
          && text.charCodeAt(isaStart + 2) === 97 /* 'a' */
        ) {
          return true
        }
      }
    }
    pos = idx + isa.length
  }
  return false
}

/**
 * Collect every `/* Begin <sectionName> section *\/ ... /* End <sectionName> section *\/`
 * block and concatenate them. Falls back to the full text when markers are
 * absent or when an `isa = <sectionName>;` statement appears outside the marked
 * section(s) (e.g. duplicated sections or objects misplaced after a bad merge).
 */
function extractPbxSection(content: string, sectionName: string): string {
  const beginMarker = `/* Begin ${sectionName} section */`
  const endMarker = `/* End ${sectionName} section */`
  const spans: { outerStart: number, bodyStart: number, bodyEnd: number, outerEnd: number }[] = []

  let pos = 0
  while (pos < content.length) {
    const beginIdx = content.indexOf(beginMarker, pos)
    if (beginIdx === -1)
      break
    const bodyStart = beginIdx + beginMarker.length
    const endIdx = content.indexOf(endMarker, bodyStart)
    if (endIdx === -1) {
      spans.push({ outerStart: beginIdx, bodyStart, bodyEnd: content.length, outerEnd: content.length })
      break
    }
    const outerEnd = endIdx + endMarker.length
    spans.push({ outerStart: beginIdx, bodyStart, bodyEnd: endIdx, outerEnd })
    pos = outerEnd
  }

  if (spans.length === 0)
    return content

  let gapStart = 0
  for (const span of spans) {
    if (gapStart < span.outerStart && hasIsaStatementInRange(content, sectionName, gapStart, span.outerStart))
      return content
    gapStart = span.outerEnd
  }
  if (gapStart < content.length && hasIsaStatementInRange(content, sectionName, gapStart, content.length))
    return content

  if (spans.length === 1)
    return content.slice(spans[0].bodyStart, spans[0].bodyEnd)
  return spans.map(s => content.slice(s.bodyStart, s.bodyEnd)).join('\n')
}

/**
 * Find the matching closing delimiter (`}` or `)`) for an opening delimiter at
 * `openIndex`, respecting double-quoted strings (including `\"` / `\\` escapes)
 * and `/* ... *\/` or `// ...` comments. Returns -1 when unbalanced/truncated.
 */
function findMatchingDelimiter(text: string, openIndex: number, openCode: number, closeCode: number): number {
  if (text.charCodeAt(openIndex) !== openCode)
    return -1
  let depth = 0
  let inDoubleQuote = false
  let escaped = false
  const len = text.length

  for (let i = openIndex; i < len; i++) {
    const ch = text.charCodeAt(i)
    if (inDoubleQuote) {
      if (escaped) {
        escaped = false
      }
      else if (ch === 92 /* '\\' */) {
        escaped = true
      }
      else if (ch === 34 /* '"' */) {
        inDoubleQuote = false
      }
      continue
    }

    if (ch === 47 /* '/' */ && i + 1 < len) {
      const next = text.charCodeAt(i + 1)
      if (next === 42 /* '*' */) {
        const closeComment = text.indexOf('*/', i + 2)
        if (closeComment === -1)
          return -1
        i = closeComment + 1
        continue
      }
      if (next === 47 /* '/' */) {
        const eol = text.indexOf('\n', i + 2)
        if (eol === -1)
          return -1
        i = eol
        continue
      }
    }

    if (ch === 34 /* '"' */) {
      inDoubleQuote = true
    }
    else if (ch === openCode) {
      depth++
    }
    else if (ch === closeCode) {
      depth--
      if (depth === 0)
        return i
    }
  }
  return -1
}

/** Find the matching closing `}` for `{` at `openBraceIndex` (quote/comment-aware). */
export function findMatchingBrace(text: string, openBraceIndex: number): number {
  return findMatchingDelimiter(text, openBraceIndex, 123 /* '{' */, 125 /* '}' */)
}

function findMatchingParen(text: string, openParenIndex: number): number {
  return findMatchingDelimiter(text, openParenIndex, 40 /* '(' */, 41 /* ')' */)
}

function isEscapedAt(text: string, index: number, minPos: number): boolean {
  let slashes = 0
  let p = index - 1
  while (p >= minPos && text.charCodeAt(p) === 92 /* '\\' */) {
    slashes++
    p--
  }
  return (slashes & 1) === 1
}

/**
 * Single-pass O(N) brace matcher from `start` to `text.length`, respecting
 * single-line double-quoted strings and `/* ... *\/` / `// ...` comments.
 * Invoked lazily only when an unclosed `{` is encountered, keeping malformed
 * inputs with repeated unclosed objects linear while preventing an unterminated
 * quote on one line from swallowing subsequent valid objects.
 */
function buildBraceMatchMap(text: string, start: number): Map<number, number> {
  const matches = new Map<number, number>()
  const stack: number[] = []
  const len = text.length
  let noQuoteLineEnd = -1

  for (let i = start; i < len; i++) {
    const ch = text.charCodeAt(i)
    if (ch === 47 /* '/' */ && i + 1 < len) {
      const next = text.charCodeAt(i + 1)
      if (next === 42 /* '*' */) {
        const closeComment = text.indexOf('*/', i + 2)
        if (closeComment === -1)
          break
        i = closeComment + 1
        continue
      }
      if (next === 47 /* '/' */) {
        const eol = text.indexOf('\n', i + 2)
        if (eol === -1)
          break
        i = eol
        continue
      }
    }

    if (ch === 34 /* '"' */) {
      if (i >= noQuoteLineEnd) {
        // Only consume a quoted string when it closes before EOL so an
        // unterminated quote cannot hide every later object in the file.
        let j = i + 1
        let escaped = false
        let closed = -1
        while (j < len) {
          const c = text.charCodeAt(j)
          if (c === 10 /* '\n' */)
            break
          if (escaped) {
            escaped = false
          }
          else if (c === 92 /* '\\' */) {
            escaped = true
          }
          else if (c === 34 /* '"' */) {
            closed = j
            break
          }
          j++
        }
        if (closed !== -1)
          i = closed
        else
          noQuoteLineEnd = j
      }
    }
    else if (ch === 123 /* '{' */) {
      stack.push(i)
    }
    else if (ch === 125 /* '}' */) {
      const open = stack.pop()
      if (open !== undefined)
        matches.set(open, i)
    }
  }

  return matches
}

/**
 * Find the index of the first `//` line comment in `text[lineStart..lineEnd]`
 * (inclusive) that is outside double-quoted strings and inline `/* ... *\/`
 * comments. Returns -1 when no line comment begins in that range.
 */
function findLineCommentStart(text: string, lineStart: number, lineEnd: number): number {
  let inQuote = false
  let escaped = false
  let inBlockComment = false

  for (let k = lineStart; k <= lineEnd; k++) {
    const ch = text.charCodeAt(k)
    if (inBlockComment) {
      if (ch === 42 /* '*' */ && k + 1 <= lineEnd && text.charCodeAt(k + 1) === 47 /* '/' */) {
        inBlockComment = false
        k++
      }
      continue
    }
    if (inQuote) {
      if (escaped) {
        escaped = false
      }
      else if (ch === 92 /* '\\' */) {
        escaped = true
      }
      else if (ch === 34 /* '"' */) {
        inQuote = false
      }
      continue
    }
    if (ch === 34 /* '"' */) {
      inQuote = true
    }
    else if (ch === 47 /* '/' */ && k + 1 <= lineEnd) {
      const next = text.charCodeAt(k + 1)
      if (next === 47 /* '/' */)
        return k
      if (next === 42 /* '*' */) {
        inBlockComment = true
        k++
      }
    }
  }
  return -1
}

/** Walk backwards from `from` (bounded by `minPos`) to find the enclosing `{`.
 * Ignores `/* ... *\/` comments, `// ...` line comments, and `"..."` strings.
 * Returns `-2` on a clean miss (no unclosed `{` exists in `[minPos, from]`),
 * `-3` when `from` itself is inside a `//` line comment, or `-1` when aborted
 * by an unmatched quote or block-comment boundary. */
function findEnclosingOpenBrace(
  text: string,
  from: number,
  minPos: number,
  cachedPos = -1,
  cachedResult = -2,
): number {
  let depth = 0
  let i = from

  while (i >= minPos) {
    if (i === cachedPos && depth === 0)
      return cachedResult
    if (text.charCodeAt(i) === 10 /* '\n' */) {
      i--
      continue
    }

    const prevNl = text.lastIndexOf('\n', i)
    const lineStart = prevNl < minPos ? minPos : prevNl + 1
    const lineComment = findLineCommentStart(text, lineStart, i)
    if (lineComment !== -1) {
      if (i === from)
        return -3
      i = lineComment - 1
    }

    while (i >= lineStart) {
      if (i === cachedPos && depth === 0)
        return cachedResult
      const ch = text.charCodeAt(i)
      // Skip /* ... */ comments backwards
      if (ch === 47 /* '/' */ && i - 1 >= minPos && text.charCodeAt(i - 1) === 42 /* '*' */) {
        const openComment = text.lastIndexOf('/*', i - 2)
        if (openComment < minPos)
          return -1
        i = openComment - 1
        if (i < lineStart)
          break
        continue
      }
      // Skip "..." quoted strings backwards
      if (ch === 34 /* '"' */ && !isEscapedAt(text, i, minPos)) {
        let j = i - 1
        while (j >= minPos) {
          if (text.charCodeAt(j) === 34 /* '"' */ && !isEscapedAt(text, j, minPos))
            break
          j--
        }
        if (j < minPos)
          return -1
        i = j - 1
        if (i < lineStart)
          break
        continue
      }
      if (ch === 125 /* '}' */) {
        depth++
      }
      else if (ch === 123 /* '{' */) {
        if (depth === 0)
          return i
        depth--
      }
      i--
    }
  }
  return -2
}

/** Read the object identifier immediately preceding `=` (and optional `/* ... *\/`) before `openBrace`. */
function parseObjectIdBeforeBrace(text: string, openBrace: number, minPos: number): string | null {
  let p = openBrace - 1
  while (p >= minPos && isSpace(text.charCodeAt(p)))
    p--
  if (p < minPos || text.charCodeAt(p) !== 61 /* '=' */)
    return null
  p--
  while (p >= minPos && isSpace(text.charCodeAt(p)))
    p--
  // Optional inline /* ... */ comment after the object ID
  if (p >= minPos + 1 && text.charCodeAt(p) === 47 /* '/' */ && text.charCodeAt(p - 1) === 42 /* '*' */) {
    const commentStart = text.lastIndexOf('/*', p - 2)
    if (commentStart < minPos)
      return null
    p = commentStart - 1
    while (p >= minPos && isSpace(text.charCodeAt(p)))
      p--
  }
  const idEnd = p + 1
  while (p >= minPos && isWordChar(text.charCodeAt(p)))
    p--
  const idStart = p + 1
  if (idStart === idEnd)
    return null
  return text.slice(idStart, idEnd)
}

/**
 * Scan `text` for every object block whose `isa` equals `isa` in linear time
 * without catastrophic regex backtracking (anchored on `indexOf(isa)`).
 */
export function findPbxObjectsByIsa(text: string, isa: string): PbxObjectBlock[] {
  if (!text || !isa)
    return []
  const out: PbxObjectBlock[] = []
  const len = text.length
  let searchFrom = 0
  let lastEnd = 0
  let failedScanPos = -1
  let failedScanResult = -2
  let braceMatches: Map<number, number> | null = null
  let braceMatchesStart = 0

  while (searchFrom < len) {
    const idx = text.indexOf(isa, searchFrom)
    if (idx === -1)
      break

    // Right boundary: optional whitespace followed by `;`
    let after = idx + isa.length
    while (after < len && isSpace(text.charCodeAt(after)))
      after++
    if (after >= len || text.charCodeAt(after) !== 59 /* ';' */) {
      searchFrom = idx + isa.length
      continue
    }

    // Left boundary: `\bisa\s*=\s*`
    let before = idx - 1
    while (before >= lastEnd && isSpace(text.charCodeAt(before)))
      before--
    if (before < lastEnd || text.charCodeAt(before) !== 61 /* '=' */) {
      searchFrom = idx + isa.length
      continue
    }
    before--
    while (before >= lastEnd && isSpace(text.charCodeAt(before)))
      before--
    const isaStart = before - 2
    if (
      isaStart < lastEnd
      || text.charCodeAt(isaStart) !== 105 /* 'i' */
      || text.charCodeAt(isaStart + 1) !== 115 /* 's' */
      || text.charCodeAt(isaStart + 2) !== 97 /* 'a' */
    ) {
      searchFrom = idx + isa.length
      continue
    }
    if (isaStart > 0) {
      const prev = text.charCodeAt(isaStart - 1)
      // Must be preceded by whitespace, `{`, `;`, or end of comment `/` (rejects quoted `"isa = ..."`)
      if (!isSpace(prev) && prev !== 123 /* '{' */ && prev !== 59 /* ';' */ && prev !== 47 /* '/' */) {
        searchFrom = idx + isa.length
        continue
      }
    }

    const openBrace = findEnclosingOpenBrace(text, isaStart - 1, lastEnd, failedScanPos, failedScanResult)
    if (openBrace < 0) {
      if (openBrace === -2) {
        lastEnd = isaStart
        failedScanPos = -1
      }
      else if (openBrace === -1) {
        failedScanPos = isaStart - 1
        failedScanResult = -1
      }
      searchFrom = idx + isa.length
      continue
    }

    const id = parseObjectIdBeforeBrace(text, openBrace, lastEnd)
    if (!id) {
      failedScanPos = isaStart - 1
      failedScanResult = openBrace
      searchFrom = idx + isa.length
      continue
    }

    let closeBrace: number
    if (braceMatches !== null && openBrace >= braceMatchesStart) {
      closeBrace = braceMatches.get(openBrace) ?? -1
    }
    else {
      closeBrace = findMatchingBrace(text, openBrace)
      if (closeBrace === -1) {
        braceMatchesStart = openBrace
        braceMatches = buildBraceMatchMap(text, openBrace)
      }
    }
    if (closeBrace === -1) {
      failedScanPos = isaStart - 1
      failedScanResult = openBrace
      searchFrom = idx + isa.length
      continue
    }

    out.push({ id, body: text.slice(openBrace + 1, closeBrace) })
    lastEnd = closeBrace + 1
    failedScanPos = -1
    searchFrom = closeBrace + 1
  }

  return out
}

function extractBuildSettingsSpan(body: string): { start: number, openBrace: number, closeBrace: number } | null {
  const m = /\bbuildSettings\s*=\s*\{/.exec(body)
  if (!m)
    return null
  const openBrace = m.index + m[0].length - 1
  const closeBrace = findMatchingBrace(body, openBrace)
  if (closeBrace === -1)
    return null
  return { start: m.index, openBrace, closeBrace }
}

function parseConfigListBody(body: string): string[] {
  const m = /\bbuildConfigurations\s*=\s*\(/.exec(body)
  if (!m)
    return []
  const openParen = m.index + m[0].length - 1
  const closeParen = findMatchingParen(body, openParen)
  if (closeParen === -1)
    return []
  // Strip inline /* ... */ comments so comment labels (e.g. "Debug", "Release") are not treated as config IDs.
  const inner = body.slice(openParen + 1, closeParen).replace(/\/\*[\s\S]*?\*\//g, ' ')
  const ids: string[] = []
  for (const idMatch of inner.matchAll(/(\w+)/g))
    ids.push(idMatch[1])
  return ids
}

function parseProjectConfigListId(section: string): string | null {
  const projects = findPbxObjectsByIsa(section, 'PBXProject')
  if (projects.length > 0) {
    const match = projects[0].body.match(/\bbuildConfigurationList\s*=\s*(\w+)/)
    if (match)
      return match[1]
  }
  // Fallback for truncated/minimal fixtures lacking a closing brace on PBXProject
  const isaIdx = section.indexOf('PBXProject')
  if (isaIdx === -1)
    return null
  const tail = section.slice(Math.max(0, isaIdx - 16))
  return tail.match(/\bisa\s*=\s*PBXProject\s*;[\s\S]*?\bbuildConfigurationList\s*=\s*(\w+)/)?.[1] ?? null
}

function parsePbxproj(content: string): ParsedPbxproj {
  const targetSec = extractPbxSection(content, 'PBXNativeTarget')
  const projectSec = extractPbxSection(content, 'PBXProject')
  const buildConfigSec = extractPbxSection(content, 'XCBuildConfiguration')
  const configListSec = extractPbxSection(content, 'XCConfigurationList')

  const configLists = new Map<string, string[]>()
  for (const obj of findPbxObjectsByIsa(configListSec, 'XCConfigurationList')) {
    if (!configLists.has(obj.id))
      configLists.set(obj.id, parseConfigListBody(obj.body))
  }

  const buildConfigs: ParsedPbxConfig[] = []
  const buildConfigById = new Map<string, ParsedPbxConfig>()
  for (const obj of findPbxObjectsByIsa(buildConfigSec, 'XCBuildConfiguration')) {
    const span = extractBuildSettingsSpan(obj.body)
    const buildSettingsText = span ? obj.body.slice(span.openBrace + 1, span.closeBrace) : ''
    const outerBody = span
      ? `${obj.body.slice(0, span.start)}\n${obj.body.slice(span.closeBrace + 1)}`
      : obj.body
    const nameMatch = outerBody.match(/\bname\s*=\s*("[^"]*"|[^;\s]+)\s*;/)
    const name = nameMatch ? nameMatch[1].replace(/^"|"$/g, '') : ''
    const bundleSource = buildSettingsText || obj.body
    const bundleIdMatch = bundleSource.match(/\bPRODUCT_BUNDLE_IDENTIFIER\s*=\s*"?([^";\s]+)"?\s*;/)
    const bundleId = bundleIdMatch ? bundleIdMatch[1] : ''
    const parsed: ParsedPbxConfig = { id: obj.id, name, body: obj.body, buildSettingsText, bundleId }
    buildConfigs.push(parsed)
    if (!buildConfigById.has(obj.id))
      buildConfigById.set(obj.id, parsed)
  }

  const signableTargets: ParsedPbxTargetEntry[] = []
  for (const obj of findPbxObjectsByIsa(targetSec, 'PBXNativeTarget')) {
    const nameMatch = obj.body.match(/\bname\s*=\s*("[^"]*"|[^;\s]+)\s*;/)
    const productTypeMatch = obj.body.match(/\bproductType\s*=\s*"([^"]+)"/)
    const configListMatch = obj.body.match(/\bbuildConfigurationList\s*=\s*(\w+)/)

    if (!nameMatch || !productTypeMatch || !configListMatch)
      continue

    const name = nameMatch[1].replace(/^"|"$/g, '')
    const productType = productTypeMatch[1]
    const configListId = configListMatch[1]

    if (!SIGNABLE_PRODUCT_TYPES.has(productType))
      continue

    const configIds = configLists.get(configListId) ?? []
    let bundleId = ''
    let fallbackBundleId = ''
    for (const configId of configIds) {
      const cfg = buildConfigById.get(configId)
      if (!cfg || !cfg.bundleId)
        continue
      if (cfg.name === 'Release') {
        bundleId = cfg.bundleId
        break
      }
      if (!fallbackBundleId)
        fallbackBundleId = cfg.bundleId
    }
    if (!bundleId)
      bundleId = fallbackBundleId

    signableTargets.push({ target: { name, bundleId, productType }, configListId })
  }

  const projectConfigListId = parseProjectConfigListId(projectSec)

  return {
    signableTargets,
    configLists,
    buildConfigs,
    buildConfigById,
    projectConfigListId,
  }
}

/**
 * Parse and memoize the key sections of a pbxproj string. Bounded LRU keyed by
 * the exact content string — zero hash collisions and automatic invalidation
 * whenever the content changes by even a single byte.
 */
export function getParsedPbxproj(pbxprojContent: string): ParsedPbxproj {
  for (let i = parsedPbxprojCache.length - 1; i >= 0; i--) {
    const entry = parsedPbxprojCache[i]
    if (entry.content.length === pbxprojContent.length && entry.content === pbxprojContent) {
      if (i !== parsedPbxprojCache.length - 1) {
        parsedPbxprojCache.splice(i, 1)
        parsedPbxprojCache.push(entry)
      }
      return entry.parsed
    }
  }
  const parsed = parsePbxproj(pbxprojContent)
  if (parsedPbxprojCache.length >= MAX_PARSED_PBXPROJ_CACHE_ENTRIES)
    parsedPbxprojCache.shift()
  parsedPbxprojCache.push({ content: pbxprojContent, parsed })
  return parsed
}

/**
 * Parse a pbxproj file's content and return all signable native targets
 * with their resolved bundle identifiers.
 */
export function findSignableTargets(pbxprojContent: string): PbxTarget[] {
  if (!pbxprojContent)
    return []
  return getParsedPbxproj(pbxprojContent).signableTargets.map(({ target }) => ({ ...target }))
}

/**
 * Search for an Xcode project.pbxproj file in standard locations:
 *   <searchDir>/ios/*.xcodeproj/project.pbxproj
 *   <searchDir>/*.xcodeproj/project.pbxproj
 * Returns the first found path, or null.
 */
export function findXcodeProject(searchDir: string): string | null {
  // Search ios/ subdirectory first (most common for Capacitor/RN projects)
  const iosDir = join(searchDir, 'ios')
  const found = findPbxprojInDir(iosDir)
  if (found)
    return found

  // Fall back to searching the root directory
  return findPbxprojInDir(searchDir)
}

function findPbxprojInDir(dir: string): string | null {
  if (!existsSync(dir))
    return null

  let entries: string[]
  try {
    entries = readdirSync(dir)
  }
  catch {
    return null
  }

  // 1) A .xcodeproj directly inside `dir` (React Native: ios/MyApp.xcodeproj).
  for (const entry of entries) {
    if (entry.endsWith('.xcodeproj')) {
      const pbxprojPath = join(dir, entry, 'project.pbxproj')
      if (existsSync(pbxprojPath)) {
        return pbxprojPath
      }
    }
  }

  // 2) A .xcodeproj one level down (Capacitor nests it at ios/App/App.xcodeproj).
  // Only reached when nothing matched directly, so the RN layout still wins first.
  for (const entry of entries) {
    const sub = join(dir, entry)
    let subEntries: string[]
    try {
      subEntries = readdirSync(sub)
    }
    catch {
      continue // not a directory / unreadable — skip
    }
    for (const subEntry of subEntries) {
      if (subEntry.endsWith('.xcodeproj')) {
        const pbxprojPath = join(sub, subEntry, 'project.pbxproj')
        if (existsSync(pbxprojPath)) {
          return pbxprojPath
        }
      }
    }
  }

  return null
}

/**
 * Convenience: find the Xcode project in projectDir and read both its path and content.
 * Returns `{ path: null, content: null }` if no project is found or `{ path, content: null }` if unreadable.
 */
export function readPbxprojWithPath(projectDir: string): { path: string | null, content: string | null } {
  const pbxprojPath = findXcodeProject(projectDir)
  if (!pbxprojPath)
    return { path: null, content: null }

  try {
    return { path: pbxprojPath, content: readFileSync(pbxprojPath, 'utf-8') }
  }
  catch {
    return { path: pbxprojPath, content: null }
  }
}

/**
 * Convenience: find the Xcode project in projectDir and read its pbxproj content.
 * Returns null if no project is found.
 */
export function readPbxproj(projectDir: string): string | null {
  return readPbxprojWithPath(projectDir).content
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Replace every `PRODUCT_BUNDLE_IDENTIFIER = <fromId>;` assignment in pbxproj
 * content with `<toId>` (tolerates optional quotes and surrounding whitespace).
 * Pure — returns the new content and the number of replacements made.
 *
 * Matching by exact value (rather than by config block) is deliberate: callers
 * pass the resolved Release build id as `fromId`, and real Capacitor/RN projects
 * give extensions a SUFFIXED id (com.app.ext), so only the main target's
 * assignment(s) match. A Debug config that shares the exact same value is
 * updated too (keeping Debug == Release); a Debug config with a different value
 * is left untouched.
 */
export function replaceBundleIdInPbxproj(
  content: string,
  fromId: string,
  toId: string,
): { content: string, changed: number } {
  if (!content || !fromId || fromId === toId)
    return { content, changed: 0 }
  let changed = 0
  const re = new RegExp(
    `(PRODUCT_BUNDLE_IDENTIFIER\\s*=\\s*)"?${escapeRegex(fromId)}"?(\\s*;)`,
    'g',
  )
  const next = content.replace(re, (_match, prefix, suffix) => {
    changed++
    return `${prefix}${toId}${suffix}`
  })
  return { content: next, changed }
}

/**
 * Locate the project's pbxproj (same search order as detectIosBundleIds) and
 * rewrite its `PRODUCT_BUNDLE_IDENTIFIER = <fromId>;` assignments to `<toId>`,
 * writing the file back only when something changed. Returns the number of
 * replacements (0 when no project or no matching assignment was found). Throws
 * only on a filesystem read/write error.
 */
export function writeReleaseBundleId(
  cwd: string,
  iosDir: string,
  fromId: string,
  toId: string,
): { changed: number } {
  const pbxprojPath = findXcodeProject(join(cwd, iosDir)) ?? findXcodeProject(cwd)
  if (!pbxprojPath)
    return { changed: 0 }
  const content = readFileSync(pbxprojPath, 'utf-8')
  const { content: next, changed } = replaceBundleIdInPbxproj(content, fromId, toId)
  if (changed > 0)
    writeFileSync(pbxprojPath, next, 'utf-8')
  return { changed }
}
