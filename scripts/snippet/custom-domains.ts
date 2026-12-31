import { MAX_RULE_EXPRESSION_LENGTH } from './catalog.ts'
import { OWNED_PLUGIN_EXPRESSION } from './owned-expression.ts'

// Zone invariant: all SaaS custom hostnames serve the Live Updates API. They are
// created and removed in the console, and this predicate routes all of them, so
// the rule never lists a customer host. Capgo-owned hosts are owned-expression.ts.
// Exact paths mirror the public plugin routes, including the legacy aliases and
// manifest-size endpoint. Host normalization excludes case and DNS-root-dot
// variants of internal targets too. Methods remain the Worker's responsibility,
// including CORS preflight and channel GET/PUT/DELETE; do not restrict to POST.
// /files is included because a custom hostname only routes to the plugin worker,
// which has no /files: the snippet sends it to a host the files worker serves.
// api.capgo.com.cn/files* already has a files worker route.
export const CUSTOM_DOMAIN_PLUGIN_EXPRESSION = [
  '(not (lower(trim_end(http.host, ".")) eq "capgo.app"',
  'or ends_with(lower(trim_end(http.host, ".")), ".capgo.app")',
  'or lower(trim_end(http.host, ".")) eq "usecapgo.com"',
  'or ends_with(lower(trim_end(http.host, ".")), ".usecapgo.com")',
  'or lower(trim_end(http.host, ".")) eq "workers.dev"',
  'or ends_with(lower(trim_end(http.host, ".")), ".workers.dev"))',
  'and (http.request.uri.path in {"/updates" "/stats" "/channel_self" "/updates/manifest_size"',
  '"/plugin/updates" "/plugin/stats" "/plugin/channel_self" "/plugin/updates/manifest_size"}',
  'or (http.host ne "api.capgo.com.cn" and (http.request.uri.path eq "/files" or starts_with(http.request.uri.path, "/files/")))))',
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

function comparisonTokens(expression: string): string {
  // Preserve entire quoted literals and token boundaries; only spacing outside
  // strings is insignificant. Raw strings may contain quotes and whitespace.
  return JSON.stringify(expression.match(/r(#*)"[\s\S]*?"\1|"(?:[^"\\]|\\.)*"|[a-z_][a-z0-9_.]*|[^\s]/gi))
}

function signature(expression: string): string {
  return JSON.stringify(unconditionalAlternatives(expression.trim()).map(comparisonTokens).sort())
}

// The plugin rule is set entirely from the repository: Capgo-owned hosts, then
// the predicate that routes every customer custom domain. Customer domains are
// managed in the console (public.org_custom_domains) and never get their own
// branch, so a live branch outside these two is removed on the next release.
export const PLUGIN_ROUTING_EXPRESSION = `${OWNED_PLUGIN_EXPRESSION} or ${CUSTOM_DOMAIN_PLUGIN_EXPRESSION}`

// A removed branch whose literals all name Capgo hosts is public and is logged
// in full. Any other removed branch may name a customer and is only counted.
// The whole literal must be a Capgo hostname (a leading wildcard allowed) and,
// for URI wildcards, a dot-free path; a Capgo name inside a longer host is not.
const CAPGO_LITERAL = /^"(?:https?:\/\/)?\*?\.?(?:[a-z0-9-]+\.)*(?:capgo\.app|capgo\.com\.cn|usecapgo\.com)\.?(?:\/[\w/*-]*)?"$/i

export interface PluginRoutingPlan {
  expression: string
  changed: boolean
  /** Removed live branches that may name a customer host. */
  removedCustomer: number
  /** Removed live branches that only name Capgo hosts. */
  removedCapgo: string[]
  /** The live expression could not be parsed; it is replaced as a whole. */
  unparsed: boolean
}

export function planPluginExpression(live: string): PluginRoutingPlan {
  const expression = PLUGIN_ROUTING_EXPRESSION
  if (expression.length > MAX_RULE_EXPRESSION_LENGTH)
    throw new Error(`Plugin routing expression exceeds the ${MAX_RULE_EXPRESSION_LENGTH}-character expression limit (planned=${expression.length})`)
  let alternatives: string[]
  try {
    alternatives = live.trim() ? unconditionalAlternatives(live.trim()) : []
  }
  catch {
    return { expression, changed: true, removedCustomer: 0, removedCapgo: [], unparsed: true }
  }
  const desired = new Set(unconditionalAlternatives(expression).map(comparisonTokens))
  const removedCapgo: string[] = []
  let removedCustomer = 0
  for (const alternative of alternatives) {
    if (desired.has(comparisonTokens(alternative)))
      continue
    const literals = alternative.match(/r#*"|"(?:[^"\\]|\\.)*"/g) ?? []
    if (literals.length && literals.every(literal => CAPGO_LITERAL.test(literal)))
      removedCapgo.push(alternative)
    else
      removedCustomer++
  }
  return { expression, changed: signature(live) !== signature(expression), removedCustomer, removedCapgo, unparsed: false }
}
