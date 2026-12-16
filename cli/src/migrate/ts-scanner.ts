const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'default',
  'delete',
  'void',
  'typeof',
  'in',
  'instanceof',
  'new',
  'yield',
  'await',
  'else',
  'do',
])

const CONTROL_HEADER_KEYWORDS = new Set([
  'if',
  'while',
  'with',
  'switch',
  'catch',
])

const BLOCK_PRECEDING_KEYWORDS = new Set([
  'else',
  'do',
  'try',
  'finally',
  'catch',
])

const EXPR_PREFIX_KEYWORDS = new Set([
  'return',
  'throw',
  'yield',
  'await',
  'typeof',
  'void',
  'delete',
  'in',
  'instanceof',
  'new',
  'of',
])

const EXPR_PREFIX_PUNCTUATION = new Set([
  '(',
  '[',
  ',',
  '=',
  '?',
  '!',
  '~',
  '+',
  '-',
  '*',
  '/',
  '%',
  '&',
  '|',
  '^',
  '<',
  '>',
])

const FOR_OF_NON_LHS_KEYWORDS = new Set([
  'let',
  'const',
  'var',
  ...REGEX_PRECEDING_KEYWORDS,
])

function isLineTerminator(ch: string): boolean {
  return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029'
}

const REGEX_PRECEDING_PUNCTUATION = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '?',
  '!',
  '&',
  '|',
  '^',
  '~',
  '+',
  '-',
  '*',
  '%',
  '<',
  '>',
])

function isIdentifierPart(ch: string): boolean {
  return /[\w$]/.test(ch)
}

interface MaskTsJsOptions {
  /** When true, also mask string, template, and regex literals with spaces. */
  maskStrings: boolean
}

interface ParenContext {
  kind: 'for-head' | 'for-body' | 'control-head' | 'other'
  braceDepth: number
  bracketDepth: number
  templateDepth: number
}

/**
 * Scans TS/JS source and replaces line (`//`) and block (`/* ... *\/`) comments
 * with spaces while preserving exact character and newline offsets (`\r`, `\n`).
 *
 * When `maskStrings` is true, string literals, template literals, and regex
 * literals are also masked with spaces. When false, those literals are kept
 * verbatim while still preventing comment delimiters inside them (such as
 * `https://...`) from starting comments.
 */
function maskTsJsSource(source: string, options: MaskTsJsOptions): string {
  const { maskStrings } = options
  const out: string[] = []
  const templateExprBraceStack: number[] = []
  const parenContextStack: ParenContext[] = []
  const braceContextStack: Array<'block' | 'object'> = []
  const ternaryDepthStack: number[] = [0]
  let prevKeyword = ''
  let prevNonWsChar = ''
  let prevTokenKind: 'lhs-end' | 'other' = 'other'
  let prevTokenRole: 'none' | 'stmt-end' | 'block-open' | 'control-close' | 'block-keyword' | 'arrow' | 'expr-prefix' | 'colon' | 'other' = 'none'
  let inTemplateText = false
  let canStartRegex = true
  let i = 0

  const getTopLevelForHead = (): ParenContext | undefined => {
    const top = parenContextStack[parenContextStack.length - 1]
    if (
      top?.kind === 'for-head'
      && top.braceDepth === 0
      && top.bracketDepth === 0
      && templateExprBraceStack.length === top.templateDepth
    ) {
      return top
    }
    return undefined
  }

  const pushMasked = (ch: string) => {
    out.push(isLineTerminator(ch) ? ch : ' ')
  }

  const pushLiteral = (ch: string) => {
    if (maskStrings)
      pushMasked(ch)
    else
      out.push(ch)
  }

  while (i < source.length) {
    if (inTemplateText) {
      const ch = source[i]
      if (ch === '\\') {
        pushLiteral(ch)
        i += 1
        if (i < source.length) {
          pushLiteral(source[i])
          i += 1
        }
        continue
      }
      if (ch === '$' && source[i + 1] === '{') {
        pushLiteral('$')
        pushLiteral('{')
        i += 2
        inTemplateText = false
        templateExprBraceStack.push(1)
        ternaryDepthStack.push(0)
        canStartRegex = true
        prevKeyword = ''
        prevNonWsChar = '{'
        prevTokenKind = 'other'
        prevTokenRole = 'expr-prefix'
        continue
      }
      if (ch === '`') {
        pushLiteral(ch)
        i += 1
        inTemplateText = false
        canStartRegex = false
        prevKeyword = ''
        prevNonWsChar = '`'
        prevTokenKind = 'other'
        prevTokenRole = 'other'
        continue
      }
      pushLiteral(ch)
      i += 1
      continue
    }

    const ch = source[i]
    const next = source[i + 1]

    // Single-line comment: // ...
    if (ch === '/' && next === '/') {
      while (i < source.length && !isLineTerminator(source[i])) {
        pushMasked(source[i])
        i += 1
      }
      continue
    }

    // Multi-line block comment: /* ... */
    if (ch === '/' && next === '*') {
      pushMasked(ch)
      pushMasked(next)
      i += 2
      while (i < source.length) {
        if (source[i] === '*' && source[i + 1] === '/') {
          pushMasked('*')
          pushMasked('/')
          i += 2
          break
        }
        pushMasked(source[i])
        i += 1
      }
      continue
    }

    // Single-quoted or double-quoted string literal
    if (ch === '\'' || ch === '"') {
      const quote = ch
      pushLiteral(ch)
      i += 1
      while (i < source.length) {
        const cur = source[i]
        if (cur === '\\') {
          pushLiteral(cur)
          i += 1
          if (i < source.length) {
            pushLiteral(source[i])
            i += 1
          }
          continue
        }
        pushLiteral(cur)
        i += 1
        if (cur === quote)
          break
      }
      canStartRegex = false
      prevKeyword = ''
      prevNonWsChar = quote
      prevTokenKind = 'other'
      prevTokenRole = 'other'
      continue
    }

    // Template literal start
    if (ch === '`') {
      pushLiteral(ch)
      i += 1
      inTemplateText = true
      prevKeyword = ''
      prevTokenKind = 'other'
      prevTokenRole = 'other'
      continue
    }

    // Regex literal: /pattern/flags
    if (ch === '/' && canStartRegex) {
      let j = i + 1
      let inCharClass = false
      let closed = false
      while (j < source.length) {
        const cur = source[j]
        if (isLineTerminator(cur))
          break
        if (cur === '\\') {
          if (j + 1 >= source.length || isLineTerminator(source[j + 1]))
            break
          j += 2
          continue
        }
        if (cur === '[') {
          inCharClass = true
          j += 1
          continue
        }
        if (cur === ']' && inCharClass) {
          inCharClass = false
          j += 1
          continue
        }
        if (cur === '/' && !inCharClass) {
          closed = true
          j += 1
          while (j < source.length && /[a-z]/i.test(source[j]))
            j += 1
          break
        }
        j += 1
      }
      if (closed) {
        while (i < j) {
          pushLiteral(source[i])
          i += 1
        }
        canStartRegex = false
        prevKeyword = ''
        prevNonWsChar = '/'
        prevTokenKind = 'other'
        prevTokenRole = 'other'
        continue
      }
    }

    // Track brace depth inside template literal `${ ... }` expressions
    if (templateExprBraceStack.length > 0) {
      if (ch === '{') {
        templateExprBraceStack[templateExprBraceStack.length - 1] += 1
      }
      else if (ch === '}') {
        templateExprBraceStack[templateExprBraceStack.length - 1] -= 1
        if (templateExprBraceStack[templateExprBraceStack.length - 1] === 0) {
          templateExprBraceStack.pop()
          if (ternaryDepthStack.length > 1)
            ternaryDepthStack.pop()
          pushLiteral(ch)
          i += 1
          inTemplateText = true
          prevTokenKind = 'other'
          prevTokenRole = 'other'
          continue
        }
      }
    }

    // Identifier / keyword token
    if (/[a-z_$]/i.test(ch)) {
      const start = i
      while (i < source.length && isIdentifierPart(source[i])) {
        out.push(source[i])
        i += 1
      }
      const word = source.slice(start, i)
      const isPropertyName = prevNonWsChar === '.'
      if (isPropertyName) {
        canStartRegex = false
        prevKeyword = ''
        prevTokenKind = 'lhs-end'
        prevTokenRole = 'other'
      }
      else {
        const topForHead = getTopLevelForHead()
        if (word === 'of' && topForHead && prevTokenKind === 'lhs-end') {
          canStartRegex = true
          topForHead.kind = 'for-body'
          prevTokenKind = 'other'
          prevTokenRole = 'expr-prefix'
        }
        else {
          canStartRegex = REGEX_PRECEDING_KEYWORDS.has(word)
          if (word === 'in' && topForHead)
            topForHead.kind = 'for-body'
          prevTokenKind = FOR_OF_NON_LHS_KEYWORDS.has(word) ? 'other' : 'lhs-end'
          if (word === 'default' && prevKeyword === 'export')
            prevTokenRole = 'expr-prefix'
          else if (EXPR_PREFIX_KEYWORDS.has(word))
            prevTokenRole = 'expr-prefix'
          else if (BLOCK_PRECEDING_KEYWORDS.has(word))
            prevTokenRole = 'block-keyword'
          else
            prevTokenRole = 'other'
        }
        if (word === 'export')
          prevKeyword = 'export'
        else if (word === 'for')
          prevKeyword = 'for'
        else if (word === 'await' && prevKeyword === 'for')
          prevKeyword = 'for'
        else if (CONTROL_HEADER_KEYWORDS.has(word))
          prevKeyword = word
        else
          prevKeyword = ''
      }
      prevNonWsChar = source[i - 1]
      continue
    }

    // Numeric literal
    if (/\d/.test(ch)) {
      while (i < source.length && /[\w.]/.test(source[i])) {
        out.push(source[i])
        i += 1
      }
      canStartRegex = false
      prevKeyword = ''
      prevNonWsChar = source[i - 1]
      prevTokenKind = 'other'
      prevTokenRole = 'other'
      continue
    }

    if (ch === '=' && next === '>') {
      out.push(ch, next)
      i += 2
      canStartRegex = true
      prevKeyword = ''
      prevNonWsChar = '>'
      prevTokenKind = 'other'
      prevTokenRole = 'arrow'
      continue
    }

    if (ch === '?' && next === '?') {
      out.push(ch, next)
      i += 2
      canStartRegex = true
      prevKeyword = ''
      prevNonWsChar = '?'
      prevTokenKind = 'other'
      prevTokenRole = 'expr-prefix'
      continue
    }

    if (ch === '?' && next === '.' && !/\d/.test(source[i + 2] ?? '')) {
      out.push(ch, next)
      i += 2
      canStartRegex = false
      prevKeyword = ''
      prevNonWsChar = '.'
      prevTokenKind = 'other'
      prevTokenRole = 'other'
      continue
    }

    out.push(ch)
    if (!/\s/.test(ch)) {
      const topParen = parenContextStack[parenContextStack.length - 1]
      const inCurrentForHead = topParen?.kind === 'for-head'
        && templateExprBraceStack.length === topParen.templateDepth
      let closedParen: ParenContext | undefined
      let closedBlock = false
      if (ch === '(') {
        const parenKind: ParenContext['kind'] = prevKeyword === 'for'
          ? 'for-head'
          : CONTROL_HEADER_KEYWORDS.has(prevKeyword)
            ? 'control-head'
            : 'other'
        parenContextStack.push({
          kind: parenKind,
          braceDepth: 0,
          bracketDepth: 0,
          templateDepth: templateExprBraceStack.length,
        })
        ternaryDepthStack.push(0)
        prevTokenKind = 'other'
        prevTokenRole = 'expr-prefix'
      }
      else if (ch === ')') {
        closedParen = parenContextStack.pop()
        if (ternaryDepthStack.length > 1)
          ternaryDepthStack.pop()
        prevTokenKind = 'lhs-end'
        const isControlClose = closedParen?.kind === 'control-head' || closedParen?.kind === 'for-head' || closedParen?.kind === 'for-body'
        prevTokenRole = isControlClose ? 'control-close' : 'other'
      }
      else if (ch === '[') {
        if (inCurrentForHead)
          topParen.bracketDepth += 1
        ternaryDepthStack.push(0)
        prevTokenKind = 'other'
        prevTokenRole = 'expr-prefix'
      }
      else if (ch === ']') {
        if (inCurrentForHead && topParen.bracketDepth > 0)
          topParen.bracketDepth -= 1
        if (ternaryDepthStack.length > 1)
          ternaryDepthStack.pop()
        prevTokenKind = 'lhs-end'
        prevTokenRole = 'other'
      }
      else if (ch === '{') {
        if (inCurrentForHead)
          topParen.braceDepth += 1
        const topBrace = braceContextStack[braceContextStack.length - 1]
        const isObjectLiteral: boolean = prevTokenRole === 'expr-prefix'
          || (prevTokenRole === 'colon' && topBrace === 'object')
        braceContextStack.push(isObjectLiteral ? 'object' : 'block')
        ternaryDepthStack.push(0)
        prevTokenKind = 'other'
        prevTokenRole = isObjectLiteral ? 'other' : 'block-open'
      }
      else if (ch === '}') {
        if (inCurrentForHead && topParen.braceDepth > 0)
          topParen.braceDepth -= 1
        const closedBraceKind = braceContextStack.pop()
        if (ternaryDepthStack.length > 1)
          ternaryDepthStack.pop()
        closedBlock = closedBraceKind === 'block'
        prevTokenKind = 'lhs-end'
        prevTokenRole = closedBlock ? 'stmt-end' : 'other'
      }
      else {
        const topForHead = getTopLevelForHead()
        if ((ch === ';' || ch === '=' || ch === ',') && topForHead)
          topForHead.kind = 'for-body'
        prevTokenKind = 'other'
        if (ch === '?') {
          ternaryDepthStack[ternaryDepthStack.length - 1] += 1
          prevTokenRole = 'expr-prefix'
        }
        else if (ch === ':') {
          if (ternaryDepthStack[ternaryDepthStack.length - 1] > 0) {
            ternaryDepthStack[ternaryDepthStack.length - 1] -= 1
            prevTokenRole = 'expr-prefix'
          }
          else {
            prevTokenRole = 'colon'
          }
        }
        else if (ch === ';') {
          prevTokenRole = 'stmt-end'
        }
        else if (EXPR_PREFIX_PUNCTUATION.has(ch)) {
          prevTokenRole = 'expr-prefix'
        }
        else {
          prevTokenRole = 'other'
        }
      }
      prevKeyword = ''
      if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
        out.push(next)
        i += 2
        canStartRegex = false
        prevNonWsChar = next
        prevTokenRole = 'other'
        continue
      }
      const closedControlHeader = ch === ')'
        && (closedParen?.kind === 'control-head' || closedParen?.kind === 'for-head' || closedParen?.kind === 'for-body')
      canStartRegex = closedControlHeader || closedBlock || REGEX_PRECEDING_PUNCTUATION.has(ch) || ch === '/'
      prevNonWsChar = ch
    }
    i += 1
  }

  return out.join('')
}

/**
 * Masks TS/JS comments, string/template literals, and regex literals with spaces
 * while preserving exact string length and newline offsets (`\r`, `\n`).
 */
export function maskTsJsCommentsAndStrings(source: string): string {
  return maskTsJsSource(source, { maskStrings: true })
}

/**
 * Masks TS/JS line (`//`) and block (`/* ... *\/`) comments with spaces while
 * preserving string, template, and regex literals as well as exact character
 * and newline offsets (`\r`, `\n`).
 */
export function maskTsJsCommentsPreserveStrings(source: string): string {
  return maskTsJsSource(source, { maskStrings: false })
}

const NON_CONFIG_IDENTIFIERS = new Set([
  'async',
  'await',
  'class',
  'delete',
  'false',
  'function',
  'new',
  'null',
  'true',
  'typeof',
  'undefined',
  'void',
  'yield',
])

const CONTINUATION_PUNCTUATION = new Set([
  '.',
  '?',
  ':',
  '+',
  '-',
  '*',
  '/',
  '%',
  '&',
  '|',
  '^',
  '~',
  '=',
  '!',
  '<',
  '>',
  '(',
  '[',
  ',',
])

const TYPE_PREFIX_KEYWORDS = new Set([
  'infer',
  'keyof',
  'readonly',
  'typeof',
  'unique',
])

export function skipWhitespace(src: string, pos: number): number {
  let i = pos
  while (i < src.length && /\s/.test(src[i]))
    i += 1
  return i
}

function skipHorizontalWhitespace(src: string, pos: number): number {
  let i = pos
  while (i < src.length && (src[i] === ' ' || src[i] === '\t'))
    i += 1
  return i
}

function prevNonWhitespaceChar(src: string, pos: number): string | undefined {
  for (let i = pos - 1; i >= 0; i--) {
    if (!/\s/.test(src[i]))
      return src[i]
  }
  return undefined
}

export function readIdentAt(src: string, pos: number): { name: string, start: number, end: number } | undefined {
  if (pos >= src.length || !/[a-z_$]/i.test(src[pos]))
    return undefined
  let end = pos + 1
  while (end < src.length && isIdentifierPart(src[end]))
    end += 1
  return { name: src.slice(pos, end), start: pos, end }
}

const HEX_2_RE = /^[0-9a-fA-F]{2}$/
const HEX_4_RE = /^[0-9a-fA-F]{4}$/
const HEX_1_PLUS_RE = /^[0-9a-fA-F]+$/

/**
 * Decodes the body of a JS/TS string or template literal according to ECMAScript
 * escape rules. Returns `undefined` for malformed escapes or legacy octal /
 * non-octal decimal escapes (`\1`–`\9`, `\0` followed by a decimal digit) so
 * callers treat them as dynamic rather than producing corrupted values.
 */
export function decodeJsStringLiteralBody(raw: string): string | undefined {
  let out = ''
  let i = 0
  while (i < raw.length) {
    const ch = raw[i]
    if (ch !== '\\') {
      out += ch
      i += 1
      continue
    }

    if (i + 1 >= raw.length)
      return undefined

    const esc = raw[i + 1]
    // Line continuations: \<LF>, \<CR><LF>, \<CR>, \<LS>, \<PS>
    if (esc === '\n' || esc === '\u2028' || esc === '\u2029') {
      i += 2
      continue
    }
    if (esc === '\r') {
      i += raw[i + 2] === '\n' ? 3 : 2
      continue
    }

    // Standard single-character escapes
    if (esc === 'n') {
      out += '\n'
      i += 2
      continue
    }
    if (esc === 'r') {
      out += '\r'
      i += 2
      continue
    }
    if (esc === 't') {
      out += '\t'
      i += 2
      continue
    }
    if (esc === 'b') {
      out += '\b'
      i += 2
      continue
    }
    if (esc === 'f') {
      out += '\f'
      i += 2
      continue
    }
    if (esc === 'v') {
      out += '\v'
      i += 2
      continue
    }
    if (esc === '\\' || esc === '\'' || esc === '"' || esc === '`') {
      out += esc
      i += 2
      continue
    }

    // Null escape \0 (only when NOT followed by a decimal digit;
    // \00–\09 and \1–\9 are legacy octal / non-octal decimal escapes)
    if (esc === '0') {
      const next = raw[i + 2]
      if (next !== undefined && next >= '0' && next <= '9')
        return undefined
      out += '\0'
      i += 2
      continue
    }
    if (esc >= '1' && esc <= '9')
      return undefined

    // Hex escape: \xHH
    if (esc === 'x') {
      const hex = raw.slice(i + 2, i + 4)
      if (!HEX_2_RE.test(hex))
        return undefined
      out += String.fromCharCode(Number.parseInt(hex, 16))
      i += 4
      continue
    }

    // Unicode escape: \uHHHH or \u{H...}
    if (esc === 'u') {
      if (raw[i + 2] === '{') {
        const closeBrace = raw.indexOf('}', i + 3)
        if (closeBrace < 0)
          return undefined
        const hex = raw.slice(i + 3, closeBrace)
        if (!HEX_1_PLUS_RE.test(hex))
          return undefined
        const trimmed = hex.replace(/^0+/, '') || '0'
        if (trimmed.length > 6)
          return undefined
        const codePoint = Number.parseInt(trimmed, 16)
        if (Number.isNaN(codePoint) || codePoint > 0x10FFFF)
          return undefined
        out += String.fromCodePoint(codePoint)
        i = closeBrace + 1
        continue
      }
      const hex = raw.slice(i + 2, i + 6)
      if (!HEX_4_RE.test(hex))
        return undefined
      out += String.fromCharCode(Number.parseInt(hex, 16))
      i += 6
      continue
    }

    // ECMAScript NonEscapeCharacter: evaluates to the character itself (e.g. \/, \-, \$)
    out += esc
    i += 2
  }

  return out
}

/**
 * Parses a single-quoted or double-quoted JS/TS string literal starting at `start`
 * and decodes its escape sequences. Returns `null` if the literal is malformed,
 * unterminated, or contains unsupported escapes (such as legacy octal escapes).
 */
export function parseJsStringLiteralAt(src: string, start: number): { value: string, end: number } | null {
  const quote = src[start]
  if (quote !== '\'' && quote !== '"')
    return null
  let i = start + 1
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\n' || ch === '\r')
      return null
    if (ch === '\\') {
      if (i + 1 >= src.length)
        return null
      if (src[i + 1] === '\r' && src[i + 2] === '\n') {
        i += 3
        continue
      }
      i += 2
      continue
    }
    if (ch === quote) {
      const value = decodeJsStringLiteralBody(src.slice(start + 1, i))
      if (value === undefined)
        return null
      return { value, end: i + 1 }
    }
    i += 1
  }
  return null
}

/**
 * Parses a static (no-substitution) JS/TS template literal starting at `start`
 * and decodes its escape sequences with ECMAScript line-terminator normalization
 * (`\r\n` and `\r` -> `\n`). Returns `null` if the template contains `${...}`
 * interpolation, is unterminated, or contains malformed/unsupported escapes.
 */
export function parseJsTemplateLiteralAt(src: string, start: number): { value: string, end: number } | null {
  if (src[start] !== '`')
    return null
  let i = start + 1
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\\') {
      if (i + 1 >= src.length)
        return null
      if (src[i + 1] === '\r' && src[i + 2] === '\n') {
        i += 3
        continue
      }
      i += 2
      continue
    }
    if (ch === '$' && src[i + 1] === '{')
      return null
    if (ch === '`') {
      const normalizedBody = src.slice(start + 1, i).replace(/\r\n?/g, '\n')
      const value = decodeJsStringLiteralBody(normalizedBody)
      if (value === undefined)
        return null
      return { value, end: i + 1 }
    }
    i += 1
  }
  return null
}

export function findMatchingClose(src: string, openPos: number, openChar: string, closeChar: string): number {
  if (src[openPos] !== openChar)
    return -1
  let depth = 0
  for (let i = openPos; i < src.length; i++) {
    if (src[i] === openChar) {
      depth += 1
    }
    else if (src[i] === closeChar) {
      depth -= 1
      if (depth === 0)
        return i
    }
  }
  return -1
}

function skipTypeAnnotationToEquals(src: string, colonPos: number): number {
  let brace = 0
  let paren = 0
  let bracket = 0
  let angle = 0
  let i = colonPos + 1
  while (i < src.length) {
    const ch = src[i]
    const next = src[i + 1]
    if (ch === '=' && (next === '>' || next === '=')) {
      i += 2
      continue
    }
    if (ch === '{') {
      brace += 1
    }
    else if (ch === '}') {
      brace -= 1
      if (brace < 0)
        return -1
    }
    else if (ch === '(') {
      paren += 1
    }
    else if (ch === ')') {
      paren -= 1
      if (paren < 0)
        return -1
    }
    else if (ch === '[') {
      bracket += 1
    }
    else if (ch === ']') {
      bracket -= 1
      if (bracket < 0)
        return -1
    }
    else if (ch === '<') {
      angle += 1
    }
    else if (ch === '>') {
      angle -= 1
      if (angle < 0)
        return -1
    }
    else if (brace === 0 && paren === 0 && bracket === 0 && angle === 0) {
      if (ch === '=')
        return i
      if (ch === ';')
        return -1
    }
    i += 1
  }
  return -1
}

export function skipTrailingTsTypeAssertions(src: string, pos: number): number {
  let cur = pos
  while (cur < src.length) {
    const keywordStart = skipHorizontalWhitespace(src, cur)
    const keyword = readIdentAt(src, keywordStart)
    if (!keyword || (keyword.name !== 'as' && keyword.name !== 'satisfies'))
      break

    let i = keyword.end
    let brace = 0
    let paren = 0
    let bracket = 0
    let angle = 0
    let expectingType = true

    while (i < src.length) {
      const ch = src[i]
      const next = src[i + 1]

      if (ch === '\r' || ch === '\n') {
        if (brace === 0 && paren === 0 && bracket === 0 && angle === 0 && !expectingType) {
          const nextNonWs = skipWhitespace(src, i)
          const peek = src[nextNonWs]
          if (peek !== '|' && peek !== '&' && peek !== '.' && peek !== '<' && peek !== '[')
            break
        }
        i += 1
        continue
      }

      if (ch === ' ' || ch === '\t') {
        i += 1
        continue
      }

      if (ch === '=' && next === '>') {
        expectingType = true
        i += 2
        continue
      }

      if (ch === '{') {
        brace += 1
        expectingType = false
        i += 1
        continue
      }
      if (ch === '}') {
        if (brace === 0)
          break
        brace -= 1
        expectingType = false
        i += 1
        continue
      }
      if (ch === '(') {
        paren += 1
        expectingType = false
        i += 1
        continue
      }
      if (ch === ')') {
        if (paren === 0)
          break
        paren -= 1
        expectingType = false
        i += 1
        continue
      }
      if (ch === '[') {
        bracket += 1
        expectingType = false
        i += 1
        continue
      }
      if (ch === ']') {
        if (bracket === 0)
          break
        bracket -= 1
        expectingType = false
        i += 1
        continue
      }
      if (ch === '<') {
        angle += 1
        expectingType = true
        i += 1
        continue
      }
      if (ch === '>') {
        if (angle === 0)
          break
        angle -= 1
        expectingType = false
        i += 1
        continue
      }

      if (brace === 0 && paren === 0 && bracket === 0 && angle === 0) {
        if (ch === ';' || ch === ',')
          break
        if (ch === '|' || ch === '&' || ch === '.') {
          expectingType = true
          i += 1
          continue
        }
        const ident = readIdentAt(src, i)
        if (ident) {
          if (!expectingType)
            break
          expectingType = TYPE_PREFIX_KEYWORDS.has(ident.name)
          i = ident.end
          continue
        }
        break
      }

      i += 1
    }

    if (expectingType)
      break
    cur = i
  }
  return cur
}

function isExpressionTerminated(src: string, pos: number): boolean {
  const afterSpaces = skipHorizontalWhitespace(src, pos)
  if (afterSpaces >= src.length || src[afterSpaces] === ';')
    return true
  if (isLineTerminator(src[afterSpaces])) {
    const next = skipWhitespace(src, afterSpaces)
    if (next >= src.length)
      return true
    if (CONTINUATION_PUNCTUATION.has(src[next]))
      return false
    const nextIdent = readIdentAt(src, next)
    if (nextIdent && (nextIdent.name === 'in' || nextIdent.name === 'instanceof'))
      return false
    return true
  }
  return false
}

const CONTROL_FLOW_PAREN_KEYWORDS = new Set(['if', 'for', 'while', 'with'])
const NON_STATEMENT_BOUNDARY_KEYWORDS = new Set([
  'else',
  'do',
  'return',
  'throw',
  'yield',
  'await',
  'case',
  'default',
  'export',
  'typeof',
  'void',
  'delete',
  'in',
  'instanceof',
  'new',
])

function findMatchingOpenBackward(src: string, closePos: number, openChar: string, closeChar: string): number {
  let depth = 0
  for (let i = closePos; i >= 0; i--) {
    const ch = src[i]
    if (ch === closeChar) {
      depth += 1
    }
    else if (ch === openChar) {
      depth -= 1
      if (depth === 0)
        return i
    }
  }
  return -1
}

function readIdentEndingAt(src: string, endInclusive: number): { name: string, start: number, end: number } | null {
  if (endInclusive < 0 || !isIdentifierPart(src[endInclusive]))
    return null
  let start = endInclusive
  while (start > 0 && isIdentifierPart(src[start - 1]))
    start -= 1
  if (!/[a-z_$]/i.test(src[start]))
    return null
  return { name: src.slice(start, endInclusive + 1), start, end: endInclusive + 1 }
}

function prevNonWhitespaceIndex(src: string, pos: number): number {
  let i = pos - 1
  while (i >= 0 && /\s/.test(src[i]))
    i -= 1
  return i
}

/**
 * Verifies that a top-level CommonJS export assignment (`module.exports = ...`
 * or `exports.default = ...`) begins an unconditional statement rather than
 * being the body of an unbraced control-flow statement (`if (...)`, `else`,
 * `while (...)`, `for (...)`, `with (...)`, `do`) or part of a larger expression.
 */
function isUnconditionalTopLevelStatement(masked: string, withoutComments: string, stmtStart: number): boolean {
  const prevIdx = prevNonWhitespaceIndex(withoutComments, stmtStart)
  if (prevIdx < 0)
    return true

  const prevChar = withoutComments[prevIdx]
  if (prevChar === ';' || prevChar === '}')
    return true

  let hasLineBreak = false
  for (let k = prevIdx + 1; k < stmtStart; k++) {
    if (isLineTerminator(withoutComments[k])) {
      hasLineBreak = true
      break
    }
  }

  if (prevChar === ')') {
    const openPos = findMatchingOpenBackward(masked, prevIdx, '(', ')')
    if (openPos < 0)
      return false
    const beforeOpenIdx = prevNonWhitespaceIndex(masked, openPos)
    const beforeIdent = readIdentEndingAt(masked, beforeOpenIdx)
    if (beforeIdent) {
      if (CONTROL_FLOW_PAREN_KEYWORDS.has(beforeIdent.name))
        return false
      if (beforeIdent.name === 'await') {
        const beforeAwaitIdx = prevNonWhitespaceIndex(masked, beforeIdent.start)
        const beforeAwaitIdent = readIdentEndingAt(masked, beforeAwaitIdx)
        if (beforeAwaitIdent?.name === 'for')
          return false
      }
    }
    return hasLineBreak
  }

  if (isIdentifierPart(prevChar)) {
    const prevIdent = readIdentEndingAt(masked, prevIdx)
    if (prevIdent && NON_STATEMENT_BOUNDARY_KEYWORDS.has(prevIdent.name))
      return false
    return hasLineBreak
  }

  if (prevChar === '\'' || prevChar === '"' || prevChar === '`' || prevChar === ']' || /\d/.test(prevChar))
    return hasLineBreak

  if (prevChar === '/')
    return hasLineBreak && masked[prevIdx] === ' '

  return false
}

type ExportExpression
  = | { kind: 'object', openBrace: number, closeBrace: number }
    | { kind: 'identifier', name: string, identStart: number, identEnd: number }
    | { kind: 'dynamic' }

function parseStaticObjectOrIdentExpr(src: string, startPos: number): ExportExpression {
  let pos = skipWhitespace(src, startPos)
  let openParens = 0
  while (pos < src.length && src[pos] === '(') {
    openParens += 1
    pos = skipWhitespace(src, pos + 1)
  }
  if (pos >= src.length)
    return { kind: 'dynamic' }

  let parsed: ExportExpression
  let after: number
  if (src[pos] === '{') {
    const closeBrace = findMatchingClose(src, pos, '{', '}')
    if (closeBrace < 0)
      return { kind: 'dynamic' }
    parsed = { kind: 'object', openBrace: pos, closeBrace }
    after = closeBrace + 1
  }
  else {
    const ident = readIdentAt(src, pos)
    if (!ident || NON_CONFIG_IDENTIFIERS.has(ident.name))
      return { kind: 'dynamic' }
    parsed = { kind: 'identifier', name: ident.name, identStart: ident.start, identEnd: ident.end }
    after = ident.end
  }

  after = skipTrailingTsTypeAssertions(src, after)
  for (let p = 0; p < openParens; p++) {
    after = skipWhitespace(src, after)
    if (src[after] !== ')')
      return { kind: 'dynamic' }
    after = skipTrailingTsTypeAssertions(src, after + 1)
  }

  if (!isExpressionTerminated(src, after))
    return { kind: 'dynamic' }
  return parsed
}

function findExportSites(src: string, withoutComments: string = src): ExportExpression[] {
  const sites: ExportExpression[] = []
  let braceDepth = 0
  let parenDepth = 0
  let bracketDepth = 0
  let i = 0

  while (i < src.length) {
    const ch = src[i]
    if (ch === '{') {
      braceDepth += 1
      i += 1
      continue
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1)
      i += 1
      continue
    }
    if (ch === '(') {
      parenDepth += 1
      i += 1
      continue
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1)
      i += 1
      continue
    }
    if (ch === '[') {
      bracketDepth += 1
      i += 1
      continue
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1)
      i += 1
      continue
    }

    const ident = readIdentAt(src, i)
    if (!ident) {
      i += 1
      continue
    }

    const depth = braceDepth + parenDepth + bracketDepth
    const prev = prevNonWhitespaceChar(src, ident.start)

    if (ident.name === 'export' && depth === 0 && prev !== '.') {
      const nextPos = skipWhitespace(src, ident.end)
      const nextIdent = readIdentAt(src, nextPos)
      if (nextIdent?.name === 'default') {
        sites.push(parseStaticObjectOrIdentExpr(src, nextIdent.end))
        i = nextIdent.end
        continue
      }
      if (src[nextPos] === '{') {
        const closeBrace = findMatchingClose(src, nextPos, '{', '}')
        if (closeBrace > nextPos) {
          const inner = src.slice(nextPos + 1, closeBrace)
          const afterClose = skipWhitespace(src, closeBrace + 1)
          const afterIdent = readIdentAt(src, afterClose)
          const defaultAsMatch = /\bas\s+default\b/.exec(inner)
          if (defaultAsMatch) {
            if (afterIdent?.name === 'from') {
              sites.push({ kind: 'dynamic' })
            }
            else {
              const parts = inner.split(',')
              let matchedSpecifier: ExportExpression | undefined
              for (const part of parts) {
                const m = /^\s*([a-z_$][\w$]*)\s+as\s+default\s*$/i.exec(part)
                if (m) {
                  const localName = m[1]
                  const offsetInInner = inner.indexOf(part)
                  const nameOffset = part.indexOf(localName)
                  const identStart = nextPos + 1 + offsetInInner + nameOffset
                  matchedSpecifier = {
                    kind: 'identifier',
                    name: localName,
                    identStart,
                    identEnd: identStart + localName.length,
                  }
                }
              }
              sites.push(matchedSpecifier ?? { kind: 'dynamic' })
            }
          }
          i = closeBrace + 1
          continue
        }
      }
    }
    else if (ident.name === 'module' && prev !== '.') {
      const nextPos = skipWhitespace(src, ident.end)
      const isPropertyKey = (prev === '{' || prev === ',') && src[nextPos] === ':'
      if (!isPropertyKey) {
        if (src[nextPos] === '.') {
          const afterDot = skipWhitespace(src, nextPos + 1)
          if (src[afterDot] === '\\') {
            sites.push({ kind: 'dynamic' })
            i = afterDot + 1
            continue
          }
          const prop = readIdentAt(src, afterDot)
          if (prop && src[prop.end] === '\\') {
            sites.push({ kind: 'dynamic' })
            i = prop.end + 1
            continue
          }
          if (prop?.name === 'exports') {
            const afterProp = skipWhitespace(src, prop.end)
            if (
              depth === 0
              && isUnconditionalTopLevelStatement(src, withoutComments, ident.start)
              && src[afterProp] === '='
              && src[afterProp + 1] !== '='
              && src[afterProp + 1] !== '>'
            ) {
              sites.push(parseStaticObjectOrIdentExpr(src, afterProp + 1))
            }
            else {
              sites.push({ kind: 'dynamic' })
            }
            i = prop.end
            continue
          }
        }
        else if (
          src[nextPos] === '['
          || (src[nextPos] === '?' && src[nextPos + 1] === '.' && src[nextPos + 2] === '[')
        ) {
          const bracketStart = src[nextPos] === '[' ? nextPos : nextPos + 2
          const closeBracket = findMatchingClose(src, bracketStart, '[', ']')
          if (closeBracket < 0) {
            sites.push({ kind: 'dynamic' })
          }
          else {
            const innerStart = skipWhitespace(withoutComments, bracketStart + 1)
            let innerEnd = closeBracket
            while (innerEnd > innerStart && /\s/.test(withoutComments[innerEnd - 1]))
              innerEnd -= 1
            let staticKey: string | undefined
            if ((withoutComments[innerStart] === '\'' || withoutComments[innerStart] === '"') && src[innerStart] === ' ') {
              const lit = parseJsStringLiteralAt(withoutComments, innerStart)
              if (lit && skipWhitespace(withoutComments, lit.end) >= innerEnd)
                staticKey = lit.value
            }
            else if (withoutComments[innerStart] === '`' && src[innerStart] === ' ') {
              const lit = parseJsTemplateLiteralAt(withoutComments, innerStart)
              if (lit && skipWhitespace(withoutComments, lit.end) >= innerEnd)
                staticKey = lit.value
            }
            const afterBracket = skipWhitespace(src, closeBracket + 1)
            const isAssignment = src[afterBracket] === '=' && src[afterBracket + 1] !== '=' && src[afterBracket + 1] !== '>'
            // Treat bracket writes to `module['exports']`, dynamic `module[key]`,
            // or any computed write on `module` as a dynamic export site.
            if (staticKey === undefined || staticKey === 'exports' || isAssignment) {
              sites.push({ kind: 'dynamic' })
            }
          }
        }
      }
    }
    else if (ident.name === 'exports' && prev !== '.') {
      const nextPos = skipWhitespace(src, ident.end)
      const isPropertyKey = (prev === '{' || prev === ',') && src[nextPos] === ':'
      if (!isPropertyKey) {
        if (src[nextPos] === '.') {
          const prop = readIdentAt(src, skipWhitespace(src, nextPos + 1))
          if (prop?.name === 'default') {
            const afterProp = skipWhitespace(src, prop.end)
            if (
              depth === 0
              && isUnconditionalTopLevelStatement(src, withoutComments, ident.start)
              && src[afterProp] === '='
              && src[afterProp + 1] !== '='
              && src[afterProp + 1] !== '>'
            ) {
              sites.push(parseStaticObjectOrIdentExpr(src, afterProp + 1))
              i = prop.end
              continue
            }
          }
        }
        sites.push({ kind: 'dynamic' })
      }
    }

    i = ident.end
  }

  return sites
}

function hasOtherIdentifierReferences(
  src: string,
  name: string,
  allowedSpans: Array<{ start: number, end: number }>,
): boolean {
  let idx = 0
  while (idx < src.length) {
    const found = src.indexOf(name, idx)
    if (found < 0)
      break
    const end = found + name.length
    const beforeOk = found === 0 || !isIdentifierPart(src[found - 1])
    const afterOk = end >= src.length || !isIdentifierPart(src[end])
    if (beforeOk && afterOk) {
      const isAllowed = allowedSpans.some(span => span.start === found && span.end === end)
      if (!isAllowed) {
        const prev = prevNonWhitespaceChar(src, found)
        const nextPos = skipWhitespace(src, end)
        const isMemberProp = prev === '.'
        const isObjectPropKey = (prev === '{' || prev === ',') && src[nextPos] === ':'
        if (!isMemberProp && !isObjectPropKey)
          return true
      }
    }
    idx = found + 1
  }
  return false
}

function findTopLevelVarObjectLiteral(
  src: string,
  targetName: string,
  exportIdentStart: number,
  exportIdentEnd: number,
): { openBrace: number, closeBrace: number } | null {
  let braceDepth = 0
  let parenDepth = 0
  let bracketDepth = 0
  let i = 0
  const matches: Array<{ openBrace: number, closeBrace: number, identStart: number, identEnd: number } | 'dynamic'> = []

  while (i < src.length) {
    const ch = src[i]
    if (ch === '{') {
      braceDepth += 1
      i += 1
      continue
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1)
      i += 1
      continue
    }
    if (ch === '(') {
      parenDepth += 1
      i += 1
      continue
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1)
      i += 1
      continue
    }
    if (ch === '[') {
      bracketDepth += 1
      i += 1
      continue
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1)
      i += 1
      continue
    }

    const ident = readIdentAt(src, i)
    if (!ident) {
      i += 1
      continue
    }

    const depth = braceDepth + parenDepth + bracketDepth
    const prev = prevNonWhitespaceChar(src, ident.start)
    if (depth === 0 && prev !== '.' && (ident.name === 'const' || ident.name === 'let' || ident.name === 'var')) {
      const varPos = skipWhitespace(src, ident.end)
      const varIdent = readIdentAt(src, varPos)
      if (varIdent?.name === targetName) {
        const afterVar = skipWhitespace(src, varIdent.end)
        let eqPos = -1
        if (src[afterVar] === ':')
          eqPos = skipTypeAnnotationToEquals(src, afterVar)
        else if (src[afterVar] === '=' && src[afterVar + 1] !== '=' && src[afterVar + 1] !== '>')
          eqPos = afterVar

        if (eqPos < 0) {
          matches.push('dynamic')
        }
        else {
          const expr = parseStaticObjectOrIdentExpr(src, eqPos + 1)
          if (expr.kind === 'object') {
            matches.push({
              openBrace: expr.openBrace,
              closeBrace: expr.closeBrace,
              identStart: varIdent.start,
              identEnd: varIdent.end,
            })
          }
          else {
            matches.push('dynamic')
          }
        }
      }
    }

    i = ident.end
  }

  if (matches.length !== 1 || matches[0] === 'dynamic')
    return null

  const decl = matches[0]
  if (hasOtherIdentifierReferences(src, targetName, [
    { start: decl.identStart, end: decl.identEnd },
    { start: exportIdentStart, end: exportIdentEnd },
  ])) {
    return null
  }

  return { openBrace: decl.openBrace, closeBrace: decl.closeBrace }
}

/**
 * Resolves the exact `{ openBrace, closeBrace }` span of the statically exported
 * Capacitor config object literal in a comment-and-string-masked TS/JS module.
 * Returns `null` if the export cannot be statically verified (e.g., dynamic
 * expression, mutated binding, or multiple export sites).
 */
export function locateExportedConfigObject(
  maskedContent: string,
  withoutComments: string = maskedContent,
): { openBrace: number, closeBrace: number } | null {
  const sites = findExportSites(maskedContent, withoutComments)
  if (sites.length !== 1)
    return null
  const site = sites[0]
  if (site.kind === 'object')
    return { openBrace: site.openBrace, closeBrace: site.closeBrace }
  if (site.kind === 'identifier')
    return findTopLevelVarObjectLiteral(maskedContent, site.name, site.identStart, site.identEnd)
  return null
}

/**
 * Splits a `{ ... }` object literal in a comment-and-string-masked TS/JS source
 * into its top-level (depth-1) comma-separated entry spans.
 */
export function splitTopLevelObjectEntries(
  maskedContent: string,
  openBrace: number,
  closeBrace: number,
): Array<{ start: number, end: number }> {
  const entries: Array<{ start: number, end: number }> = []
  let brace = 0
  let paren = 0
  let bracket = 0
  let entryStart = openBrace + 1

  for (let i = openBrace + 1; i < closeBrace; i++) {
    const ch = maskedContent[i]
    if (ch === '{') {
      brace += 1
    }
    else if (ch === '}') {
      brace = Math.max(0, brace - 1)
    }
    else if (ch === '(') {
      paren += 1
    }
    else if (ch === ')') {
      paren = Math.max(0, paren - 1)
    }
    else if (ch === '[') {
      bracket += 1
    }
    else if (ch === ']') {
      bracket = Math.max(0, bracket - 1)
    }
    else if (ch === ',' && brace === 0 && paren === 0 && bracket === 0) {
      entries.push({ start: entryStart, end: i })
      entryStart = i + 1
    }
  }
  entries.push({ start: entryStart, end: closeBrace })
  return entries
}
