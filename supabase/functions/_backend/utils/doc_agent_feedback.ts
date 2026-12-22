import type { Context } from 'hono'
import type { PgQueryClient } from './pg.ts'
import { z } from 'zod'
import { sha256Hex } from '../mcp/oauth_utils.ts'
import { CACHE_QUOTA_READ_UNAVAILABLE, CacheHelper } from './cache.ts'
import { getClientIP } from './rate_limit.ts'
import { closeClient, getPgClient, withPgTransaction } from './pg.ts'
import {
  cleanupIdleDocFeedbackQuota,
  findRecentDocFeedback,
  insertDocFeedback,
  lockDocFeedbackDedupe,
  updateDocFeedbackRepeat,
  upsertDocFeedbackQuota,
} from './queries.generated.ts'

export const DOC_FEEDBACK_KINDS = ['question', 'frustration', 'bug', 'suggestion'] as const
export type DocFeedbackKind = typeof DOC_FEEDBACK_KINDS[number]

export const DOC_FEEDBACK_SOURCES = ['mcp', 'cli'] as const
export type DocFeedbackSource = typeof DOC_FEEDBACK_SOURCES[number]

export const DOC_FEEDBACK_MAX_MESSAGE_LENGTH = 4000
export const DOC_FEEDBACK_MAX_CONTEXT_LENGTH = 2000
export const DOC_FEEDBACK_DEDUPE_WINDOW_SECONDS = 7 * 24 * 60 * 60

const DOC_FEEDBACK_PAGE_HOST = 'capgo.app'

const API_KEY_RATE_LIMIT = { max: 120, ttlSeconds: 60 * 60 }
const IP_RATE_LIMIT = { max: 30, ttlSeconds: 60 * 60 }
const RATE_LIMIT_IP_PATH = '/rate-limit/doc-feedback/ip'
const RATE_LIMIT_KEY_PATH = '/rate-limit/doc-feedback/apikey'
const RATE_LIMIT_KEY_LOOKUP_PATH = '/rate-limit/doc-feedback/key-lookup'
// Requests that carry an API key, per client IP, before the key is looked up in the database.
// Twice the per-key allowance, so one valid key on one IP always reaches its own 120 per hour.
const KEY_LOOKUP_RATE_LIMIT = { max: 240, ttlSeconds: 60 * 60 }

// Issued keys are `capgo_${crypto.randomUUID()}` (public/apikey/post.ts, apikey/put.ts, default_apikeys.ts).
// Underscores end the match so MCP tool names such as capgo_submit_doc_feedback stay readable.
const CAPGO_API_KEY = /\bcapgo_[a-z0-9-]{16,}/gi
const UNKNOWN_IP_BUCKET = 'unknown'
const QUOTA_CLEANUP_PROBABILITY = 0.01
// Any bearer credential (opaque tokens too), not only three-segment JWTs.
const BEARER_TOKEN = /\bBearer\s+[\w.~+/=-]+/gi
const GENERIC_JWT = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi
// Plain `password=x` / `token: x`, quoted JSON fields such as `"password": "x"` (escaped quotes
// included), and env-style names such as AWS_SECRET_ACCESS_KEY or GITHUB_TOKEN.
// Assignments are found in one left-to-right pass: a field name can only start where no word
// character precedes it, so a long run such as 'token'.repeat(800) is scanned in linear time.
// The field name is then checked for a secret keyword, instead of nesting repeated prefixes and
// suffixes around the keyword (which backtracked catastrophically).
// Only horizontal whitespace may follow `:` or `=`, so a newline starts a YAML value on the next line.
const ASSIGNMENT_HEAD = /(?<![\w-])(["']?)([\w-]+)\1\s*[:=][ \t]*/g
const SECRET_FIELD_NAME = /password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|token|credential/i
// Unquoted values run to the next space or separator. Quoted values use findQuotedEnd instead.
const PLAIN_VALUE = /[^\s,;}]+/y
const PLAIN_BEARER_PREFIX = /^Bearer\s+[\w.~+/=-]+/i
// YAML block scalar header (`|`, `>`, `|-`, `>+`, `|2`, optionally followed by a comment).
const BLOCK_SCALAR_HEADER = /[|>](?:[+-]?\d?|\d[+-])[ \t]*(?:#[^\r\n]*)?(?=\r?\n|$)/y
// Only plain heading anchors are kept in the stored page URL.
// Docs heading slugs are lowercase words joined by hyphens.
const SAFE_PAGE_ANCHOR = /^#[a-z0-9]+(?:-[a-z0-9]+)*$/
const SECRET_SHAPED_URL_PART = /[0-9a-f]{8}-[0-9a-f]{4}|[a-z0-9]{24,}/i
// URL schemes are case-insensitive (RFC 3986), so HTTPS://capgo.app/docs is absolute too.
const ABSOLUTE_HTTP_URL = /^https?:\/\//i
// A YAML block mapping key: only indentation or sequence dashes before it on its line.
const YAML_KEY_LINE_PREFIX = /^[ \t]*(?:-[ \t]+)*$/
const VERSION_PATTERN = /^[\w.+-]{1,64}$/
// PostgreSQL text and jsonb cannot store U+0000, so it is an input error rather than a 500.
const hasNoNul = (value: string) => !value.includes(String.fromCharCode(0))
// PostgreSQL jsonb rejects unpaired UTF-16 surrogates (such as the JSON escape \ud800), so they are
// an input error rather than a 500. Valid pairs, such as emoji, are kept.
const UNPAIRED_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const hasWellFormedUnicode = (value: string) => !UNPAIRED_SURROGATE.test(value)
// A stalled edge cache write must not eat the request budget; Postgres still enforces the quota.
const RATE_LIMIT_CACHE_WRITE_TIMEOUT_MS = 500

export const docFeedbackInputSchema = z.object({
  page: z.string().trim().min(1).max(2048),
  kind: z.enum(DOC_FEEDBACK_KINDS),
  message: z.string().trim().min(1).max(DOC_FEEDBACK_MAX_MESSAGE_LENGTH).refine(hasNoNul, 'must not contain NUL characters').refine(hasWellFormedUnicode, 'must not contain unpaired surrogates'),
  context: z.string().trim().max(DOC_FEEDBACK_MAX_CONTEXT_LENGTH).refine(hasNoNul, 'must not contain NUL characters').refine(hasWellFormedUnicode, 'must not contain unpaired surrogates').optional(),
  orgId: z.string().uuid().optional(),
  cliVersion: z.string().trim().regex(VERSION_PATTERN).optional(),
  sdkVersion: z.string().trim().regex(VERSION_PATTERN).optional(),
})

export type DocFeedbackInput = z.infer<typeof docFeedbackInputSchema>

export interface DocFeedbackSubmitIdentity {
  userId: string | null
  /** Only set after the caller's API key was checked for org.read on input.orgId. */
  orgId: string | null
  apikeyId: number | null
}

export interface DocFeedbackAck {
  id: string
  deduplicated: boolean
  repeatCount: number
}

export function scrubDocFeedbackText(value: string): string {
  // Secret field values are parsed from the original text before standalone email or token
  // markers run, so an email inside `password: user@example.test demo tail` is not split early.
  return redactStandaloneCredentials(redactSecretAssignments(value))
}

function redactStandaloneCredentials(text: string): string {
  return redactPrivateKeyBlocks(text)
    .replace(CAPGO_API_KEY, '[redacted-api-key]')
    .replace(BEARER_TOKEN, 'Bearer [redacted-token]')
    .replace(GENERIC_JWT, '[redacted-jwt]')
    .replace(EMAIL_PATTERN, '[redacted-email]')
}

const PEM_BEGIN = '-----BEGIN'
const PEM_END = '-----END'

/**
 * End index (exclusive) of the PEM block starting at `start`: through the matching `-----END ...-----`
 * marker, or to the end of the text when the marker is missing. Uses indexOf, so it stays linear.
 */
function pemHeaderLabel(text: string, begin: number): string {
  const labelStart = begin + PEM_BEGIN.length
  const headerEnd = text.indexOf('-----', labelStart)
  return headerEnd === -1 ? '' : text.slice(labelStart, headerEnd).trim()
}

function findPemEnd(text: string, start: number): number {
  const label = pemHeaderLabel(text, start)
  let searchFrom = start + PEM_BEGIN.length
  while (searchFrom < text.length) {
    const endMarker = text.indexOf(PEM_END, searchFrom)
    if (endMarker === -1)
      return text.length
    const endLabelStart = endMarker + PEM_END.length
    const markerClose = text.indexOf('-----', endLabelStart)
    const endLabel = text.slice(endLabelStart, markerClose === -1 ? text.length : markerClose).trim()
    if (endLabel === label)
      return markerClose === -1 ? text.length : markerClose + 5
    searchFrom = endMarker + PEM_END.length
  }
  return text.length
}

/** PEM private keys pasted anywhere, not only after a field name. */
function redactPrivateKeyBlocks(text: string): string {
  let output = ''
  let copiedUntil = 0
  let searchFrom = 0
  for (let begin = text.indexOf(PEM_BEGIN); begin !== -1; begin = text.indexOf(PEM_BEGIN, searchFrom)) {
    const headerEnd = text.indexOf('-----', begin + PEM_BEGIN.length)
    const header = headerEnd === -1 ? '' : text.slice(begin, headerEnd)
    if (!/PRIVATE KEY/i.test(header)) {
      searchFrom = begin + PEM_BEGIN.length
      continue
    }
    output += `${text.slice(copiedUntil, begin)}[redacted-private-key]`
    copiedUntil = findPemEnd(text, begin)
    searchFrom = copiedUntil
  }
  return output + text.slice(copiedUntil)
}

/**
 * End index (exclusive) of the JSON-like object or array starting at `start`, skipping brackets
 * inside quoted strings. One linear pass. An unbalanced container runs to the end of the text,
 * which redacts everything after the secret field rather than leaving part of it.
 */
function findContainerEnd(text: string, start: number): number {
  const open = text[start]
  if (open !== '{' && open !== '[')
    return start + 1
  const expectedClosers: string[] = [open === '{' ? '}' : ']']
  let quote: string | null = null
  for (let i = start + 1; i < text.length; i++) {
    const char = text[i]
    if (quote) {
      if (char === '\\' && quote === '"')
        i++
      else if (char === quote) {
        if (quote === '\'' && text[i + 1] === '\'') {
          i++
          continue
        }
        quote = null
      }
      continue
    }
    if (char === '"' || char === '\'') {
      quote = char
    }
    else if (char === '{' || char === '[') {
      expectedClosers.push(char === '{' ? '}' : ']')
    }
    else if (char === '}' || char === ']') {
      const expected = expectedClosers[expectedClosers.length - 1]
      if (char !== expected)
        return text.length
      expectedClosers.pop()
      if (expectedClosers.length === 0)
        return i + 1
    }
  }
  return text.length
}

/**
 * End index (exclusive) of the quoted value whose opening quote is at `start`, or -1 when it is
 * never closed. A backslash escapes the next character (JSON, env files, code). Inside single
 * quotes a doubled apostrophe (`''`, the YAML escape) is part of the value, not its end, so no
 * part of a YAML single-quoted secret is left behind. One linear pass.
 */
/**
 * Quote that can open a config/env value wrapping a nested secret assignment (`config="pw=x"`,
 * `config=$'pw=x'`, `config = "pw=x"`). Prose contractions such as `rock 'n roll` are not openers.
 */
function isEnclosingAssignmentQuoteStart(text: string, index: number): boolean {
  const ch = text[index]
  if (ch !== '"' && ch !== '\'')
    return false
  if (index === 0)
    return true
  const prev = text[index - 1]
  if (prev === '$' || prev === '=')
    return true
  if (ch === '"')
    return /\s/.test(prev) || ',:[]{}?-'.includes(prev)
  return ',:[]{}?-'.includes(prev)
}

/** Opening quote index and exclusive end of the quoted scalar containing `index`, if any. */
function quoteSpanContaining(text: string, index: number): { open: number, close: number } | null {
  for (let i = 0; i < index; i++) {
    const ch = text[i]
    if (ch !== '"' && ch !== '\'')
      continue
    if (!isEnclosingAssignmentQuoteStart(text, i))
      continue
    const close = findQuotedEnd(text, i)
    if (close === -1)
      return null
    if (index > i && index < close)
      return { open: i, close }
    i = close - 1
  }
  return null
}

function findQuotedEnd(text: string, start: number): number {
  const quote = text[start]
  for (let i = start + 1; i < text.length; i++) {
    const char = text[i]
    if (char === '\\') {
      i++
    }
    else if (char === quote) {
      if (quote === '\'' && text[i + 1] === '\'') {
        i++
        continue
      }
      return i + 1
    }
  }
  return -1
}

function blockScalarHeaderEnd(text: string, valueStart: number): number {
  BLOCK_SCALAR_HEADER.lastIndex = valueStart
  return BLOCK_SCALAR_HEADER.test(text) ? BLOCK_SCALAR_HEADER.lastIndex : -1
}

/** Number of leading spaces and tabs on the line that contains `index`. */
function lineIndent(text: string, index: number): number {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1
  let end = lineStart
  while (end < index && (text[end] === ' ' || text[end] === '\t'))
    end++
  return end - lineStart
}

/**
 * Column of a YAML mapping key on its line, used for continuation boundaries. Sequence entries
 * (`- password:`) use the key column, not the dash column, so a sibling at the same indent is kept.
 */
function yamlMappingKeyIndent(text: string, keyIndex: number): number {
  const lineStart = text.lastIndexOf('\n', keyIndex - 1) + 1
  return keyIndex - lineStart
}

/**
 * End index (exclusive) of a YAML block scalar whose header (`|`, `>-`, ...) starts at
 * `headerEnd` in a line indented by `keyIndent`: every following line that is blank or indented
 * deeper than the key belongs to the value. One linear pass over the lines.
 */
function findBlockScalarEnd(text: string, headerEnd: number, keyIndent: number): number {
  let end = headerEnd
  let lineStart = text.indexOf('\n', headerEnd)
  while (lineStart !== -1) {
    lineStart++
    let next = text.indexOf('\n', lineStart)
    if (next === -1)
      next = text.length
    const line = text.slice(lineStart, next)
    const trimmed = line.trimStart()
    const indent = line.length - trimmed.length
    if (trimmed.length > 0 && indent <= keyIndent)
      break
    if (trimmed.length > 0)
      end = next
    if (next === text.length)
      break
    lineStart = next
  }
  return end
}

/**
 * Index after any leading YAML node properties at `start`: tags (`!!str`, `!tag`) and anchors
 * (`&name`), each followed by spaces or tabs. Returns `start` when there are none.
 */
function skipYamlNodeProperties(text: string, start: number): number {
  let index = start
  while (text[index] === '!' || text[index] === '&') {
    let end = index + 1
    while (end < text.length && !/[\s,;}\]]/.test(text[end]))
      end++
    while (text[end] === ' ' || text[end] === '\t')
      end++
    index = end
  }
  return index
}

/** True when the assignment at `headIndex` is a `key: value` line of a YAML block mapping. */
function isYamlBlockMappingKey(text: string, headIndex: number, head: string): boolean {
  if (!head.trimEnd().endsWith(':'))
    return false
  const lineStart = text.lastIndexOf('\n', headIndex - 1) + 1
  if (!YAML_KEY_LINE_PREFIX.test(text.slice(lineStart, headIndex)))
    return false
  // `password:` with its value on the next line: only a deeper indented line belongs to it.
  const valueStart = headIndex + head.length
  return !head.includes('\n') || lineIndent(text, valueStart) > yamlMappingKeyIndent(text, headIndex)
}

/**
 * End index (exclusive) of a YAML plain scalar starting at `valueStart`: the rest of its line, cut
 * before a ` #` comment, plus every following line indented deeper than the key (YAML folds
 * those into the same value). A sibling key at the same indent ends it. Linear in the text.
 */
function findYamlPlainScalarEnd(text: string, valueStart: number, keyIndent: number): number {
  let lineEnd = text.indexOf('\n', valueStart)
  if (lineEnd === -1)
    lineEnd = text.length
  const line = text.slice(valueStart, lineEnd)
  const comment = line.search(/[ \t]#/)
  const firstLineEnd = valueStart + (comment === -1 ? line.trimEnd().length : line.slice(0, comment).trimEnd().length)
  const continuationEnd = findBlockScalarEnd(text, lineEnd, keyIndent)
  return continuationEnd > lineEnd ? continuationEnd : firstLineEnd
}

/**
 * True when a quote at `index` can open a quoted scalar: at the start of the text or right after
 * whitespace or a YAML indicator (comma, colon, brackets, braces, and the like). A quote right
 * after a plain scalar character, such as the apostrophe in `don't`, is part of that
 * plain scalar.
 */
function isYamlScalarStart(text: string, index: number): boolean {
  if (index === 0)
    return true
  const prev = text[index - 1]
  return /\s/.test(prev) || ',:[]{}?-='.includes(prev)
}

/**
 * End index (exclusive) of the quoted scalar that opens at `start`, or -1 when it is not closed.
 * Double-quoted scalars honor backslash escapes, single-quoted ones the doubled apostrophe.
 */
function findYamlQuotedScalarEnd(text: string, start: number): number {
  const quote = text[start]
  for (let i = start + 1; i < text.length; i++) {
    const char = text[i]
    if (quote === '"' && char === '\\') {
      i++
    }
    else if (char === quote) {
      if (quote === "'" && text[i + 1] === "'") {
        i++
        continue
      }
      return i + 1
    }
  }
  return -1
}

/** Last closing single quote on the same line (YAML block secrets with literal `\'` inside). */
function findYamlBlockSingleQuotedEnd(text: string, valueStart: number): number {
  const lineBreak = text.indexOf('\n', valueStart)
  const lineEnd = lineBreak === -1 ? text.length : lineBreak
  let end = -1
  for (let i = valueStart + 1; i < lineEnd; i++) {
    if (text[i] === '\'' && text[i + 1] === '\'') {
      i++
      continue
    }
    if (text[i] === '\'')
      end = i + 1
  }
  return end === -1 ? findYamlQuotedScalarEnd(text, valueStart) : end
}

/**
 * Open flow collection depth (brackets not yet closed) before each index of the text. Brackets
 * inside a closed quoted scalar are scalar content and do not change the depth. A quote only
 * opens a scalar at a scalar start, so an apostrophe in a plain scalar cannot hide the
 * collection, and an unclosed quote is treated as a plain character. Computed once per scrub.
 */
function flowDepths(text: string): Int32Array {
  const depths = new Int32Array(text.length + 1)
  let depth = 0
  // After a failed search, no later opener of that quote style can close either.
  let noDoubleClose = false
  let noSingleClose = false
  let i = 0
  while (i < text.length) {
    depths[i] = depth
    const char = text[i]
    if ((char === '"' || char === "'") && isYamlScalarStart(text, i)) {
      const double = char === '"'
      if (!(double ? noDoubleClose : noSingleClose)) {
        const end = findYamlQuotedScalarEnd(text, i)
        if (end !== -1) {
          for (let j = i + 1; j < end; j++)
            depths[j] = depth
          i = end
          continue
        }
        if (double)
          noDoubleClose = true
        else
          noSingleClose = true
      }
    }
    if (char === '{' || char === '[')
      depth++
    else if ((char === '}' || char === ']') && depth > 0)
      depth--
    i++
  }
  depths[text.length] = depth
  return depths
}

/**
 * True when the assignment at `headIndex` is a `key: value` entry of a YAML flow mapping: the key
 * directly follows `{` or `[`, or follows `,` while a flow collection is still open.
 */
function isYamlFlowMappingKey(text: string, headIndex: number, head: string, depths: Int32Array): boolean {
  if (!head.trimEnd().endsWith(':'))
    return false
  let before = headIndex - 1
  while (before >= 0 && /\s/.test(text[before]))
    before--
  if (before < 0)
    return false
  if (text[before] === '{' || text[before] === '[')
    return true
  return text[before] === ',' && depths[before] > 0
}

/**
 * End index (exclusive) of a YAML plain scalar inside a flow collection: YAML allows spaces in it,
 * and it runs to the next flow delimiter (`,`, `}`, `]`), line break or ` #` comment, with
 * trailing spaces left outside the value.
 */
function findYamlFlowPlainScalarEnd(text: string, valueStart: number): number {
  let end = valueStart
  while (end < text.length) {
    const char = text[end]
    if (char === ',' || char === '}' || char === ']')
      break
    if (char === '#' && end > valueStart && (text[end - 1] === ' ' || text[end - 1] === '\t'))
      break
    end++
  }
  while (end > valueStart && (text[end - 1] === ' ' || text[end - 1] === '\t'))
    end--
  return end
}

/**
 * End index (exclusive) of an unquoted secret assignment value. Empty YAML block values stop at the
 * end of the line (plus deeper-indented continuation). Bearer credentials are redacted whole.
 */
function findUnquotedSecretValueEnd(
  text: string,
  valueStart: number,
  headIndex: number,
  whole: string,
  depths: Int32Array | undefined,
): number {
  let start = valueStart
  while (start < text.length && (text[start] === ' ' || text[start] === '\t'))
    start++
  const isFlow = Boolean(depths && isYamlFlowMappingKey(text, headIndex, whole, depths))
  const isBlock = !isFlow && isYamlBlockMappingKey(text, headIndex, whole)
  if (start >= text.length || text[start] === '\n' || text[start] === '\r') {
    if (isFlow) {
      let pos = start
      while (pos < text.length && (text[pos] === '\n' || text[pos] === '\r' || text[pos] === ' ' || text[pos] === '\t'))
        pos++
      if (pos < text.length && (text[pos] === '"' || text[pos] === '\'')) {
        const quotedEnd = findYamlQuotedScalarEnd(text, pos)
        return quotedEnd === -1 ? text.length : quotedEnd
      }
      return pos < text.length ? findYamlFlowPlainScalarEnd(text, pos) : start
    }
    if (!isBlock)
      return start
    const keyIndent = yamlMappingKeyIndent(text, headIndex)
    const lineBreak = text.indexOf('\n', valueStart)
    const lineEnd = lineBreak === -1 ? text.length : lineBreak
    const continuation = findBlockScalarEnd(text, lineEnd, keyIndent)
    return continuation > lineEnd ? continuation : lineEnd
  }
  if (!isBlock && !isFlow) {
    const bearer = PLAIN_BEARER_PREFIX.exec(text.slice(start))
    if (bearer)
      return start + bearer[0].length
  }
  PLAIN_VALUE.lastIndex = start
  const value = PLAIN_VALUE.exec(text)
  if (!value)
    return start
  let valueEnd = start + value[0].length
  const keyIndent = yamlMappingKeyIndent(text, headIndex)
  if (isBlock)
    valueEnd = findYamlPlainScalarEnd(text, start, keyIndent)
  else if (isFlow)
    valueEnd = Math.max(valueEnd, findYamlFlowPlainScalarEnd(text, start))
  return valueEnd
}

function redactSecretAssignments(text: string): string {
  let output = ''
  let copiedUntil = 0
  let depths: Int32Array | undefined
  ASSIGNMENT_HEAD.lastIndex = 0
  for (let head = ASSIGNMENT_HEAD.exec(text); head; head = ASSIGNMENT_HEAD.exec(text)) {
    const [whole, quote, field] = head
    // Non secret fields are skipped past their delimiter only, so a secret assignment nested
    // in their value is still found.
    if (!SECRET_FIELD_NAME.test(field))
      continue
    // YAML tags (`!!str`) and anchors (`&name`) may precede the value and are part of the secret.
    const valueStart = skipYamlNodeProperties(text, head.index + whole.length)
    const hasProperties = valueStart > head.index + whole.length
    let valueEnd: number
    if (text[valueStart] === '{' || text[valueStart] === '[') {
      // A secret field holding an object or array (`"credentials": {...}`) is redacted whole,
      // so nothing nested inside it survives.
      valueEnd = findContainerEnd(text, valueStart)
    }
    else if (text.startsWith(PEM_BEGIN, valueStart)) {
      valueEnd = findPemEnd(text, valueStart)
    }
    else if (blockScalarHeaderEnd(text, valueStart) !== -1) {
      // `password: |` followed by indented lines: the whole block is the secret, not just the `|`.
      valueEnd = findBlockScalarEnd(text, blockScalarHeaderEnd(text, valueStart), yamlMappingKeyIndent(text, head.index))
    }
    else {
      const opening = text[valueStart]
      if (opening === '"' || opening === '\'') {
        depths ??= flowDepths(text)
        const yamlBlock = isYamlBlockMappingKey(text, head.index, whole)
        const yamlFlow = isYamlFlowMappingKey(text, head.index, whole, depths)
        const quotedEnd = yamlBlock && opening === '\''
          ? findYamlBlockSingleQuotedEnd(text, valueStart)
          : (yamlBlock || yamlFlow)
              ? findYamlQuotedScalarEnd(text, valueStart)
              : findQuotedEnd(text, valueStart)
        valueEnd = quotedEnd === -1 ? text.length : quotedEnd
      }
      else {
        const foreignQuote = quoteSpanContaining(text, head.index)
        if (foreignQuote && text[valueStart] !== '"' && text[valueStart] !== '\'') {
          // `config="password=first second"`: do not leave the suffix inside the enclosing scalar.
          const closing = text[foreignQuote.close - 1]
          const closingQuote = closing === '"' || closing === '\'' ? closing : ''
          output += `${text.slice(copiedUntil, head.index)}[redacted]${closingQuote}`
          copiedUntil = foreignQuote.close
          ASSIGNMENT_HEAD.lastIndex = copiedUntil
          continue
        }
        depths ??= flowDepths(text)
        valueEnd = findUnquotedSecretValueEnd(text, valueStart, head.index, whole, depths)
        if (valueEnd <= valueStart && !hasProperties && !isYamlBlockMappingKey(text, head.index, whole))
          continue
      }
    }
    output += `${text.slice(copiedUntil, head.index)}${quote}${field}${quote}: [redacted]`
    copiedUntil = valueEnd
    ASSIGNMENT_HEAD.lastIndex = copiedUntil
  }
  return output + text.slice(copiedUntil)
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

export function normalizeDocFeedbackMessageForHash(message: string): string {
  return collapseWhitespace(scrubDocFeedbackText(message)).toLowerCase()
}

export async function hashDocFeedbackMessage(message: string): Promise<string> {
  return sha256Hex(normalizeDocFeedbackMessageForHash(message))
}

const REDACTED_PATH_SEGMENT = 'redacted'

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  }
  catch {
    return segment
  }
}

function isSecretShapedPathSegment(segment: string): boolean {
  if (!segment)
    return false
  const decoded = decodePathSegment(segment)
  return [segment, decoded].some(value => SECRET_SHAPED_URL_PART.test(value) || scrubDocFeedbackText(value) !== value)
}

export function normalizeDocFeedbackPage(page: string): { pagePath: string, pageUrl: string } {
  const trimmed = page.trim()
  const isAbsolute = ABSOLUTE_HTTP_URL.test(trimmed)
  const relativePath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  let parsed: URL
  try {
    parsed = isAbsolute ? new URL(trimmed) : new URL(relativePath, `https://${DOC_FEEDBACK_PAGE_HOST}`)
  }
  catch {
    throw new Error('invalid_doc_page')
  }
  if (parsed.hostname !== DOC_FEEDBACK_PAGE_HOST && parsed.hostname !== `www.${DOC_FEEDBACK_PAGE_HOST}`)
    throw new Error('invalid_doc_page_host')
  let pathname = parsed.pathname.replace(/\/{2,}/g, '/')
  if (pathname.length > 1 && pathname.endsWith('/'))
    pathname = pathname.slice(0, -1)
  if (pathname !== '/docs' && !pathname.startsWith('/docs/'))
    throw new Error('invalid_doc_page_path')
  // Path segments that look like a credential, an email or a token are replaced, so a key pasted
  // into the page path (for example /docs/cli/capgo_<uuid>) never reaches page_path or page_url.
  pathname = pathname.split('/').map(segment => isSecretShapedPathSegment(segment) ? REDACTED_PATH_SEGMENT : segment).join('/')
  // The query string is dropped and only plain anchors are kept, so tokens or emails pasted
  // into the page URL are never stored.
  const hash = parsed.hash
  const keepAnchor = hash.length <= 101 && SAFE_PAGE_ANCHOR.test(hash) && !SECRET_SHAPED_URL_PART.test(hash) && scrubDocFeedbackText(hash) === hash
  const anchor = keepAnchor ? hash : ''
  const pageUrl = `https://${DOC_FEEDBACK_PAGE_HOST}${pathname}${anchor}`
  return { pagePath: pathname, pageUrl }
}

function buildContextPayload(input: DocFeedbackInput): Record<string, string> | null {
  const parts: Record<string, string> = {}
  if (input.context)
    parts.agent_context = scrubDocFeedbackText(input.context)
  if (input.cliVersion)
    parts.cli_version = scrubDocFeedbackText(input.cliVersion)
  if (input.sdkVersion)
    parts.sdk_version = scrubDocFeedbackText(input.sdkVersion)
  return Object.keys(parts).length ? parts : null
}

interface DocFeedbackRateWindow {
  count: number
  resetAt: number
}

/**
 * Fixed-window counter: the window expiry is set by the first request and every later write
 * keeps only the remaining TTL, so regular callers are not pushed into a rolling block.
 * Requests over the limit are rejected without extending or rewriting the window.
 */
export async function bumpDocFeedbackRateLimit(
  c: Context,
  path: string,
  keyParams: Record<string, string>,
  limit: { max: number, ttlSeconds: number },
  now = Date.now(),
): Promise<boolean> {
  const cache = new CacheHelper(c)
  const cacheKey = cache.buildRequest(path, keyParams)
  const existing = await cache.matchJsonForQuota<DocFeedbackRateWindow>(cacheKey)
  if (existing === CACHE_QUOTA_READ_UNAVAILABLE)
    return true
  const active = existing && typeof existing.resetAt === 'number' && existing.resetAt > now ? existing : null
  if (active && active.count >= limit.max)
    return true
  const resetAt = active?.resetAt ?? now + limit.ttlSeconds * 1000
  const count = (active?.count ?? 0) + 1
  const remainingSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000))
  const stored = await cache.putJson(cacheKey, { count, resetAt } satisfies DocFeedbackRateWindow, remainingSeconds, { timeoutMs: RATE_LIMIT_CACHE_WRITE_TIMEOUT_MS })
  if (stored === false && path === RATE_LIMIT_KEY_LOOKUP_PATH)
    return true
  return false
}

/** Thrown when the authoritative per-identity insert limit in Postgres is reached. */
export const DOC_FEEDBACK_RATE_LIMITED = 'doc_feedback_rate_limited'

async function clientIpHash(c: Context): Promise<string | null> {
  const ip = getClientIP(c)
  if (ip === 'unknown')
    return null
  return sha256Hex(`doc-feedback-ip:${ip}`)
}

/**
 * Runs before checkKey for requests that send an API key, so invalid or over-limit callers cannot
 * force a database lookup per request.
 */
export async function isDocFeedbackKeyLookupRateLimited(c: Context): Promise<boolean> {
  const ipKey = await clientIpHash(c) ?? UNKNOWN_IP_BUCKET
  return bumpDocFeedbackRateLimit(c, RATE_LIMIT_KEY_LOOKUP_PATH, { ip: ipKey }, KEY_LOOKUP_RATE_LIMIT)
}

export async function isDocFeedbackRateLimited(c: Context, identity: DocFeedbackSubmitIdentity): Promise<boolean> {
  if (identity.apikeyId !== null) {
    return bumpDocFeedbackRateLimit(c, RATE_LIMIT_KEY_PATH, { apikey_id: String(identity.apikeyId) }, API_KEY_RATE_LIMIT)
  }
  // Anonymous callers without a client IP share one bucket instead of skipping the limit.
  const ipKey = await clientIpHash(c) ?? UNKNOWN_IP_BUCKET
  return bumpDocFeedbackRateLimit(c, RATE_LIMIT_IP_PATH, { ip: ipKey }, IP_RATE_LIMIT)
}

/** Exported so tests run the worker's quota upsert against Postgres. */
export const DOC_FEEDBACK_QUOTA_UPSERT_SQL = upsertDocFeedbackQuota.bindParams({
  identityKey: '',
  ttlSeconds: 0,
}).query.sql

/**
 * Authoritative fixed-window quota in Postgres, counting every admitted submission
 * (deduplicated ones included). The upsert takes a row lock per identity, so concurrent
 * requests cannot share the last slot, and a cache outage cannot admit extra requests.
 * The window starts with the first counted request and resets after ttlSeconds, like the
 * cache counter. A rejected request rolls back with the transaction and is not counted.
 */
async function consumeDocFeedbackQuota(tx: PgQueryClient, identity: DocFeedbackSubmitIdentity, ipHash: string | null) {
  const limit = identity.apikeyId !== null ? API_KEY_RATE_LIMIT : IP_RATE_LIMIT
  const identityKey = identity.apikeyId !== null ? `apikey:${identity.apikeyId}` : `ip:${ipHash ?? UNKNOWN_IP_BUCKET}`
  const quota = await upsertDocFeedbackQuota.run(tx, { identityKey, ttlSeconds: limit.ttlSeconds })
  if (Number(quota?.request_count ?? 0) > limit.max)
    throw new Error(DOC_FEEDBACK_RATE_LIMITED)
  // Keep the quota table small: occasionally drop identities idle for more than a day.
  // SKIP LOCKED leaves rows held by concurrent submissions alone, so two cleanups cannot wait on
  // each other's quota rows and deadlock. Unlocked idle rows stay eligible.
  if (Math.random() < QUOTA_CLEANUP_PROBABILITY)
    await cleanupIdleDocFeedbackQuota.run(tx, {})
}

export async function submitAgentDocFeedback(
  c: Context,
  input: DocFeedbackInput,
  identity: DocFeedbackSubmitIdentity,
  source: DocFeedbackSource,
): Promise<DocFeedbackAck> {
  const { pagePath, pageUrl } = normalizeDocFeedbackPage(input.page)
  const message = scrubDocFeedbackText(input.message)
  if (!collapseWhitespace(message))
    throw new Error('empty_message')
  const messageHash = await hashDocFeedbackMessage(message)
  const context = buildContextPayload(input)
  const ipHash = await clientIpHash(c)

  const pg = await getPgClient(c, false)
  try {
    return await withPgTransaction(pg, async (tx) => {
      await consumeDocFeedbackQuota(tx, identity, ipHash)
      const dedupeScope = identity.orgId?.toLowerCase() ?? 'none'
      await lockDocFeedbackDedupe.run(tx, { lockKey: `agent_doc_feedback:${dedupeScope}:${pagePath}:${messageHash}` })
      const row = await findRecentDocFeedback.run(tx, {
        pagePath,
        messageHash,
        orgId: identity.orgId,
        dedupeWindowSeconds: DOC_FEEDBACK_DEDUPE_WINDOW_SECONDS,
      })
      if (row) {
        const repeatCount = Number(row.repeat_count) + 1
        const updated = await updateDocFeedbackRepeat.run(tx, { id: row.id, repeatCount })
        if (updated?.id)
          return { id: updated.id, deduplicated: true, repeatCount }
      }
      const inserted = await insertDocFeedback.run(tx, {
        pagePath,
        pageUrl,
        kind: input.kind,
        message,
        messageHash,
        context: context ?? null,
        userId: identity.userId,
        orgId: identity.orgId,
        apikeyId: identity.apikeyId,
        ipHash,
        source,
      })
      const id = inserted?.id
      if (!id)
        throw new Error('insert_failed')
      return { id, deduplicated: false, repeatCount: 1 }
    })
  }
  finally {
    closeClient(c, pg)
  }
}