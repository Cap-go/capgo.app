export interface AnalyticsEngineSqlLintIssue {
  rule: string
  message: string
}

interface AnalyticsEngineSqlLintRule {
  id: string
  test: (sql: string) => boolean
  message: string
}

function isBareNullArg(arg: string): boolean {
  return arg.trim().toLowerCase() === 'null'
}

function skipSqlQuote(sql: string, quoteIndex: number): number {
  let i = quoteIndex + 1
  while (i < sql.length) {
    if (sql[i] === '\\') {
      i += 2
      continue
    }
    if (sql[i] === "'" && sql[i + 1] === "'") {
      i += 2
      continue
    }
    if (sql[i] === "'")
      return i + 1
    i++
  }
  return sql.length
}

function skipSqlComment(sql: string, index: number): number {
  if (sql.startsWith('--', index)) {
    let i = index + 2
    while (i < sql.length && sql[i] !== '\n')
      i++
    return i < sql.length ? i + 1 : i
  }
  if (sql.startsWith('/*', index)) {
    let i = index + 2
    while (i < sql.length) {
      if (sql[i] === '*' && sql[i + 1] === '/')
        return i + 2
      i++
    }
    return sql.length
  }
  return index
}

function extractParenArgs(strippedSql: string, openParenIndex: number): string[] {
  const args: string[] = []
  let depth = 0
  let start = openParenIndex + 1
  for (let i = openParenIndex; i < strippedSql.length; i++) {
    const char = strippedSql[i]
    if (char === '(') {
      depth++
    }
    else if (char === ',' && depth === 1) {
      args.push(strippedSql.slice(start, i).trim())
      start = i + 1
    }
    else if (char === ')') {
      if (depth === 1) {
        args.push(strippedSql.slice(start, i).trim())
        return args
      }
      depth--
    }
  }
  return args
}

function collectIfCallArgs(rawSql: string): string[][] {
  const sql = stripSqlCommentsAndStrings(rawSql)
  const calls: string[][] = []
  for (const match of sql.matchAll(/\bif\s*\(/gi))
    calls.push(extractParenArgs(sql, match.index + match[0].length - 1))
  return calls
}

function sqlHasBareCall(sql: string, call: RegExp): boolean {
  let i = 0
  while (i < sql.length) {
    if (sql[i] === "'") {
      i = skipSqlQuote(sql, i)
      continue
    }
    const afterComment = skipSqlComment(sql, i)
    if (afterComment !== i) {
      i = afterComment
      continue
    }
    const prev = i === 0 ? '' : sql[i - 1]
    if (!/\w/.test(prev ?? '') && call.test(sql.slice(i)))
      return true
    i++
  }
  return false
}

function hasUntypedNullIfBranch(sql: string): boolean {
  return collectIfCallArgs(sql).some(args => args.some(isBareNullArg))
}

function stripOuterParens(expr: string): string {
  let current = expr.trim()
  while (current.startsWith('(') && current.endsWith(')')) {
    if (!callSpansWholeExpr(current, 0))
      break
    current = current.slice(1, -1).trim()
  }
  return current
}

function callSpansWholeExpr(expr: string, openParenIndex: number): boolean {
  if (!expr.endsWith(')'))
    return false
  let depth = 0
  for (let i = openParenIndex; i < expr.length - 1; i++) {
    if (expr[i] === '(')
      depth++
    else if (expr[i] === ')')
      depth--
    if (depth === 0)
      return false
  }
  return depth === 1
}

function splitTopLevelArithmetic(expr: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]
    if (ch === '(') {
      depth++
    }
    else if (ch === ')') {
      depth--
    }
    else if (depth === 0 && (ch === '*' || ch === '/' || ch === '+' || ch === '-')) {
      const left = expr.slice(start, i).trim()
      if (left.length > 0) {
        parts.push(left)
        start = i + 1
      }
    }
  }
  if (parts.length > 0)
    parts.push(expr.slice(start).trim())
  return parts
}

const INTEGER_LITERAL = /^[+-]?\d+$/
const DOUBLE_LITERAL = /^[+-]?\d+\.\d+$/
const DOUBLE_COLUMN = /^double\d+$/i
const INTEGER_COLUMN = /^_sample_interval$/i
const INTEGER_CAST_CALL = /^to(?:U?Int(?:8|16|32|64)|UnixTimestamp)\s*\(/i
const DOUBLE_CAST_CALL = /^toFloat(?:32|64)\s*\(/i
const IF_CALL_PREFIX = /^if\s*\(/i

function inferCallBranchType(expr: string): 'double' | 'integer' | 'other' {
  const intCast = INTEGER_CAST_CALL.exec(expr)
  if (intCast && callSpansWholeExpr(expr, intCast[0].length - 1))
    return 'integer'
  const doubleCast = DOUBLE_CAST_CALL.exec(expr)
  if (doubleCast && callSpansWholeExpr(expr, doubleCast[0].length - 1))
    return 'double'
  const ifMatch = IF_CALL_PREFIX.exec(expr)
  if (ifMatch && callSpansWholeExpr(expr, ifMatch[0].length - 1)) {
    const args = extractParenArgs(expr, ifMatch[0].length - 1)
    if (args.length === 3) {
      const left = inferNumericIfBranchType(args[1]!)
      const right = inferNumericIfBranchType(args[2]!)
      if (left === 'double' || right === 'double')
        return 'double'
      if (left === 'integer' && right === 'integer')
        return 'integer'
    }
  }
  return 'other'
}

function inferNumericIfBranchType(rawExpr: string): 'double' | 'integer' | 'other' {
  const expr = stripOuterParens(rawExpr)
  if (!expr)
    return 'other'
  if (INTEGER_LITERAL.test(expr) || INTEGER_COLUMN.test(expr))
    return 'integer'
  if (DOUBLE_LITERAL.test(expr) || DOUBLE_COLUMN.test(expr))
    return 'double'
  const parts = splitTopLevelArithmetic(expr)
  if (parts.length > 1) {
    const types = parts.map(inferNumericIfBranchType)
    if (types.includes('double'))
      return 'double'
    return types.every(t => t === 'integer') ? 'integer' : 'other'
  }
  return inferCallBranchType(expr)
}

function hasDoubleIntegerIfMismatch(sql: string): boolean {
  return collectIfCallArgs(sql).some((args) => {
    if (args.length !== 3)
      return false
    const left = inferNumericIfBranchType(args[1]!)
    const right = inferNumericIfBranchType(args[2]!)
    return (left === 'double' && right === 'integer') || (left === 'integer' && right === 'double')
  })
}

function hasConditionalAggIf(sql: string): boolean {
  return sqlHasBareCall(sql, /^(?:avgIf|sumIf|countIf)\s*\(/i)
}

const ORDER_BY_CLAUSE = /\bORDER\s+BY\b([^)]*)/gi
const ALIASED_SOURCE_COLUMN = /\b(blob\d+|double\d+|index\d+|timestamp)\s+AS\s+(\w+)/gi

// Analytics Engine resolves ORDER BY against the projected columns only: once
// `blob2 AS action` is selected, `ORDER BY blob2` fails with
// "unable to find type of column".
function stripSqlCommentsAndStrings(sql: string): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    if (sql[i] === "'") {
      i = skipSqlQuote(sql, i)
      out += "''"
      continue
    }
    const afterComment = skipSqlComment(sql, i)
    if (afterComment !== i) {
      i = afterComment
      out += ' '
      continue
    }
    out += sql[i]
    i++
  }
  return out
}

function ordersByAliasedSourceColumn(rawSql: string): boolean {
  const sql = stripSqlCommentsAndStrings(rawSql)
  const aliasedColumns = new Set<string>()
  for (const [, column, alias] of sql.matchAll(ALIASED_SOURCE_COLUMN)) {
    if (column!.toLowerCase() !== alias!.toLowerCase())
      aliasedColumns.add(column!.toLowerCase())
  }
  if (aliasedColumns.size === 0)
    return false

  for (const [, clause] of sql.matchAll(ORDER_BY_CLAUSE)) {
    const orderBy = clause!.split(/\b(?:LIMIT|FORMAT)\b/i)[0]!
    for (const [word] of orderBy.matchAll(/\b\w+\b/g)) {
      if (aliasedColumns.has(word.toLowerCase()))
        return true
    }
  }
  return false
}

export const ANALYTICS_ENGINE_SQL_LINT_RULES: AnalyticsEngineSqlLintRule[] = [
  {
    id: 'no-count-star',
    test: sql => /\bCOUNT\s*\(\s*\*\s*\)/i.test(sql),
    message: 'Analytics Engine SQL requires COUNT() or COUNT(DISTINCT column), not COUNT(*)',
  },
  {
    id: 'no-case-in-argmax',
    test: sql => /\bargMax\s*\([^)]*CASE\s+WHEN/i.test(sql),
    message: 'CASE WHEN inside argMax is unsupported by Analytics Engine SQL',
  },
  {
    id: 'no-join',
    test: sql => /\bJOIN\b/i.test(sql),
    message: 'JOIN clauses are unsupported by Analytics Engine SQL',
  },
  {
    id: 'no-multiif',
    test: sql => /\bmultiIf\b/i.test(sql),
    message: 'multiIf is unsupported by Analytics Engine SQL; use nested if() instead',
  },
  {
    id: 'no-to-string',
    test: sql => /\btoString\s*\(/i.test(sql),
    message: 'toString is unsupported by Analytics Engine SQL; use a supported formatter instead',
  },
  {
    id: 'no-concat',
    test: sql => /\bconcat\s*\(/i.test(sql),
    message: 'concat is unsupported by Analytics Engine SQL; group the dimensions instead',
  },
  {
    id: 'no-select-alias-dependency',
    test: sql => /\bif\(\s*(?:installs|failures|fails)\s*\+/i.test(sql),
    message: 'Analytics Engine SQL cannot reference SELECT aliases inside other projected expressions',
  },
  {
    id: 'no-from-table-alias',
    test: sql => /\b(?:FROM|JOIN)\s+[\w.]+\s+(?:AS\s+)?[a-z]\w*\s+(?:,|WHERE|LEFT|RIGHT|INNER|JOIN|GROUP|ORDER|LIMIT|$)/i.test(sql),
    message: 'Table aliases in FROM/JOIN are unsupported by Analytics Engine SQL',
  },
  {
    id: 'no-if-untyped-null',
    test: hasUntypedNullIfBranch,
    message: 'Analytics Engine SQL IF() branches must share a type; untyped NULL cannot pair with Double or DateTime',
  },
  {
    id: 'no-if-double-integer-mismatch',
    test: hasDoubleIntegerIfMismatch,
    message: 'Analytics Engine SQL IF() branches must share a type; Double and Integer cannot be mixed (use 0.0 / 1.0 or an explicit integer cast)',
  },
  {
    id: 'no-conditional-agg-if',
    test: hasConditionalAggIf,
    message: 'avgIf/sumIf/countIf expand to if(expr, NULL) which Analytics Engine rejects (Double/DateTime vs Null). Use if(cond, value, 0.0) or a typed DateTime sentinel instead.',
  },
  {
    id: 'no-order-by-aliased-source-column',
    test: ordersByAliasedSourceColumn,
    message: 'Analytics Engine SQL ORDER BY only sees projected columns; order by the SELECT alias instead of the aliased source column',
  },
]

export function lintAnalyticsEngineSql(sql: string): AnalyticsEngineSqlLintIssue[] {
  const normalized = sql.trim()
  if (!normalized)
    return []

  return ANALYTICS_ENGINE_SQL_LINT_RULES
    .filter(rule => rule.test(normalized))
    .map(rule => ({ rule: rule.id, message: rule.message }))
}

export function assertAnalyticsEngineSqlValid(sql: string, queryName?: string): void {
  const issues = lintAnalyticsEngineSql(sql)
  if (issues.length === 0)
    return

  const prefix = queryName ? `[${queryName}] ` : ''
  const details = issues.map(issue => `${issue.rule}: ${issue.message}`).join('; ')
  throw new Error(`${prefix}Invalid Analytics Engine SQL: ${details}`)
}

const CLOUDFLARE_ANALYTICS_SQL_URL = 'https://api.cloudflare.com/client/v4/accounts'

export function prepareAnalyticsEngineSqlForLiveValidation(sql: string): string | null {
  const trimmed = sql.trim()
  if (!trimmed)
    return null

  if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(trimmed))
    return null

  if (/\bLIMIT\s+\d+/i.test(trimmed))
    return trimmed

  return `${trimmed}\nLIMIT 1`
}

export interface AnalyticsEngineSqlLiveValidationResult {
  ok: true
}

export interface AnalyticsEngineSqlLiveValidationFailure {
  ok: false
  status: number
  body: string
}

export async function validateAnalyticsEngineSqlLive(
  accountId: string,
  token: string,
  sql: string,
  preparedSql?: string,
): Promise<AnalyticsEngineSqlLiveValidationResult | AnalyticsEngineSqlLiveValidationFailure> {
  const prepared = preparedSql ?? prepareAnalyticsEngineSqlForLiveValidation(sql)
  if (!prepared)
    return { ok: true }

  const response = await fetch(`${CLOUDFLARE_ANALYTICS_SQL_URL}/${accountId}/analytics_engine/sql`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'text/plain; charset=utf-8',
    },
    body: prepared,
    signal: AbortSignal.timeout(30000),
  })

  const body = await response.text()
  if (!response.ok)
    return { ok: false, status: response.status, body }

  return { ok: true }
}

export function hasAnalyticsEngineLiveValidationConfig(): boolean {
  return Boolean(process.env.CF_ANALYTICS_TOKEN && process.env.CF_ACCOUNT_ANALYTICS_ID)
}
