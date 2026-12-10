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
  'of',
  'yield',
  'await',
  'else',
  'do',
])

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

export function isIdentifierPart(ch: string): boolean {
  return /[\w$]/.test(ch)
}

export interface MaskTsJsOptions {
  /** When true, also mask string, template, and regex literals with spaces. */
  maskStrings: boolean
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
export function maskTsJsSource(source: string, options: MaskTsJsOptions): string {
  const { maskStrings } = options
  const out: string[] = []
  const templateExprBraceStack: number[] = []
  let inTemplateText = false
  let canStartRegex = true
  let i = 0

  const pushMasked = (ch: string) => {
    out.push(ch === '\n' || ch === '\r' ? ch : ' ')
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
        canStartRegex = true
        continue
      }
      if (ch === '`') {
        pushLiteral(ch)
        i += 1
        inTemplateText = false
        canStartRegex = false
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
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') {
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
      continue
    }

    // Template literal start
    if (ch === '`') {
      pushLiteral(ch)
      i += 1
      inTemplateText = true
      continue
    }

    // Regex literal: /pattern/flags
    if (ch === '/' && canStartRegex) {
      let j = i + 1
      let inCharClass = false
      let closed = false
      while (j < source.length) {
        const cur = source[j]
        if (cur === '\n' || cur === '\r')
          break
        if (cur === '\\') {
          if (j + 1 >= source.length || source[j + 1] === '\n' || source[j + 1] === '\r')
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
          pushLiteral(ch)
          i += 1
          inTemplateText = true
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
      canStartRegex = REGEX_PRECEDING_KEYWORDS.has(word)
      continue
    }

    // Numeric literal
    if (/\d/.test(ch)) {
      while (i < source.length && /[\w.]/.test(source[i])) {
        out.push(source[i])
        i += 1
      }
      canStartRegex = false
      continue
    }

    out.push(ch)
    if (!/\s/.test(ch)) {
      if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
        out.push(next)
        i += 2
        canStartRegex = false
        continue
      }
      canStartRegex = REGEX_PRECEDING_PUNCTUATION.has(ch) || ch === '/'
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
