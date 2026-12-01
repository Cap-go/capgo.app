import { MAX_RULE_EXPRESSION_LENGTH } from './catalog.ts'
import { OWNED_PLUGIN_EXPRESSION } from './owned-expression.ts'

// Zone invariant: all SaaS custom hostnames, including manually configured ones,
// serve the Live Updates API. Capgo-owned hosts are set from owned-expression.ts.
// Branches that are neither that expression nor the predicate below are customer
// hostname alternatives: keep their live text, and do not store it in the repo.
// Exact paths mirror the public plugin routes, including the legacy aliases and
// manifest-size endpoint. Host normalization excludes case and DNS-root-dot
// variants of internal targets too. Methods remain the Worker's responsibility,
// including CORS preflight and channel GET/PUT/DELETE; do not restrict to POST.
export const CUSTOM_DOMAIN_PLUGIN_EXPRESSION = [
  '(not (lower(trim_end(http.host, ".")) eq "capgo.app"',
  'or ends_with(lower(trim_end(http.host, ".")), ".capgo.app")',
  'or lower(trim_end(http.host, ".")) eq "workers.dev"',
  'or ends_with(lower(trim_end(http.host, ".")), ".workers.dev"))',
  'and http.request.uri.path in {"/updates" "/stats" "/channel_self" "/updates/manifest_size"',
  '"/plugin/updates" "/plugin/stats" "/plugin/channel_self" "/plugin/updates/manifest_size"})',
].join(' ')

// Split only unconditional OR alternatives. A branch inside AND, NOT, or a
// quoted string must not count as coverage. Preserve the original live text.
function scanExpression(expression: string): { parts: string[], outerGroup: boolean } {
  const parts: string[] = []
  let start = 0
  let depth = 0
  let firstGroupEnd = -1
  for (let i = 0; i < expression.length; i++) {
    if (expression[i] === '"' || (expression[i] === 'r' && /^r#*"/.test(expression.slice(i)))) {
      const raw = /^r(#*)"/.exec(expression.slice(i))
      const close = raw ? `"${raw[1]}` : '"'
      i += raw ? raw[0].length : 1
      while (i < expression.length && !expression.startsWith(close, i)) {
        if (!raw && expression[i] === '\\') i++
        i++
      }
      if (i >= expression.length)
        throw new Error('Cannot safely parse the live plugin snippet expression')
      i += close.length - 1
      continue
    }
    if (expression[i] === '(') depth++
    if (expression[i] === ')') {
      depth--
      if (depth === 0 && firstGroupEnd === -1) firstGroupEnd = i
    }
    if (depth < 0)
      throw new Error('Cannot safely parse the live plugin snippet expression')
    const separatorLength = depth !== 0 ? 0 : expression.startsWith('||', i)
      ? 2
      : expression.startsWith('or', i)
        && !/[\w.]/.test(expression[i - 1] ?? '') && !/[\w.]/.test(expression[i + 2] ?? '')
        ? 2
        : 0
    if (separatorLength) {
      parts.push(expression.slice(start, i).trim())
      i += separatorLength - 1
      start = i + 1
    }
  }
  if (depth !== 0)
    throw new Error('Cannot safely parse the live plugin snippet expression')
  if (parts.length) {
    parts.push(expression.slice(start).trim())
    return { parts, outerGroup: false }
  }
  return { parts: [expression], outerGroup: expression.startsWith('(') && firstGroupEnd === expression.length - 1 }
}

function unconditionalAlternatives(expression: string): string[] {
  const { parts, outerGroup } = scanExpression(expression)
  if (parts.length > 1)
    return parts.flatMap(part => unconditionalAlternatives(part))
  if (outerGroup)
    return unconditionalAlternatives(expression.slice(1, -1).trim())
  return [expression]
}

function topLevelOrParts(expression: string): string[] {
  let current = expression.trim()
  for (;;) {
    const { parts, outerGroup } = scanExpression(current)
    if (parts.length > 1)
      return parts
    if (!outerGroup)
      return [current]
    const inner = current.slice(1, -1).trim()
    // Unwrap only a group that hides its own OR. A parenthesized customer
    // host stays intact, including its parentheses.
    if (scanExpression(inner).parts.length < 2)
      return [current]
    current = inner
  }
}

function comparisonTokens(expression: string): string {
  // Preserve entire quoted literals and token boundaries; only spacing outside
  // strings is insignificant. Raw strings may contain quotes and whitespace.
  return JSON.stringify(expression.match(/r(#*)"[\s\S]*?"\1|"(?:[^"\\]|\\.)*"|[a-z_][a-z0-9_.]*|[^\s]/gi))
}

function branchKey(part: string): string | null {
  const alternatives = unconditionalAlternatives(part)
  if (alternatives.length !== 1)
    return null
  return comparisonTokens(alternatives[0])
}

function signature(expression: string): string {
  return JSON.stringify(unconditionalAlternatives(expression.trim()).map(comparisonTokens).sort())
}

// Set the Capgo-owned expression from the repository. Keep live branches that
// are not that expression and not the stable custom-domain predicate. Those
// branches are customer hostnames and must not be copied into source.
export function reconcilePluginExpression(expression: string): { expression: string, changed: boolean } {
  if (!expression.trim())
    throw new Error('Cannot safely parse the live plugin snippet expression')
  const ownedTokens = new Set(topLevelOrParts(OWNED_PLUGIN_EXPRESSION).map(part => branchKey(part)))
  const predicateKey = branchKey(CUSTOM_DOMAIN_PLUGIN_EXPRESSION)
  if (ownedTokens.has(null) || predicateKey === null)
    throw new Error('Cannot safely parse the owned plugin snippet expression')
  const customers: string[] = []
  for (const part of topLevelOrParts(expression.trim())) {
    const alternatives = unconditionalAlternatives(part)
    const unknown = alternatives.filter(alternative => {
      const key = comparisonTokens(alternative)
      return key !== predicateKey && !ownedTokens.has(key)
    })
    if (unknown.length === 0)
      continue
    // A part that is only customer text keeps its live spelling. A part that
    // also contains owned or predicate branches keeps only the customer leaves.
    customers.push(...(unknown.length === alternatives.length ? [part.trim()] : unknown))
  }
  const desired = [OWNED_PLUGIN_EXPRESSION, ...customers, CUSTOM_DOMAIN_PLUGIN_EXPRESSION].join(' or ')
  const changed = signature(desired) !== signature(expression)
  const updated = changed ? desired : expression
  if (updated.length > MAX_RULE_EXPRESSION_LENGTH)
    throw new Error(`Plugin routing expression would exceed the ${MAX_RULE_EXPRESSION_LENGTH}-character expression limit (current=${expression.length}, planned=${updated.length})`)
  return { expression: updated, changed }
}
