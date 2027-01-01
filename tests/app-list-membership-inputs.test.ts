import type { Node } from 'libpg-query'
import type { PoolClient } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { parse, parsePlPgSQL } from 'libpg-query'
import { afterAll, expect, it } from 'vitest'
import { cleanupPostgresClient, executeSQL, getPostgresClient } from './test-utils.ts'

afterAll(cleanupPostgresClient)

// libpg-query types its PL/pgSQL result as a SQL tree. Extract the static
// RETURN QUERY from the PL/pgSQL tree, then parse the SQL.
async function membershipPaths(definition: string, actor: string) {
  const queries: string[] = []
  function readBody(value: unknown) {
    if (!value || typeof value !== 'object')
      return
    const node = value as {
      PLpgSQL_stmt_return_query?: { query?: { PLpgSQL_expr: { query: string } } }
    }
    if (node.PLpgSQL_stmt_return_query)
      queries.push(node.PLpgSQL_stmt_return_query.query?.PLpgSQL_expr.query ?? '')
    Object.values(value).forEach(readBody)
  }

  readBody(await parsePlPgSQL(definition))
  expect(queries, 'Revisit the membership check if the function changes shape').toHaveLength(1)
  const stmt = (await parse(queries[0])).stmts?.[0].stmt
  if (!stmt || !('SelectStmt' in stmt))
    throw new Error('Expected a static membership SELECT')

  const ctes = new Map<string, Node>()
  for (const item of stmt.SelectStmt.withClause?.ctes ?? []) {
    if ('CommonTableExpr' in item && item.CommonTableExpr.ctename && item.CommonTableExpr.ctequery)
      ctes.set(item.CommonTableExpr.ctename, item.CommonTableExpr.ctequery)
  }

  // v7 repeats the actor filters in each UNION branch. The ID lookup
  // factors them into a shared CTE. Expand both to paths of inner joins
  // and AND terms, keeping OR groups intact. Reject unfamiliar shapes.
  function name(parts?: Node[]) {
    return parts?.map(part => 'String' in part ? part.String.sval : '').join('.') ?? ''
  }

  function expression(node?: Node): string {
    if (node && 'ColumnRef' in node) {
      const field = name(node.ColumnRef.fields?.slice(-1))
      return field === actor ? '$actor' : field
    }
    if (node && 'FuncCall' in node && !node.FuncCall.args) {
      const fn = name(node.FuncCall.funcname)
      return fn === 'pg_catalog.now' ? 'now()' : `${fn}()`
    }
    if (node && 'NullTest' in node)
      return `${expression(node.NullTest.arg)} ${node.NullTest.nulltesttype}`
    if (node && 'BooleanTest' in node)
      return `${expression(node.BooleanTest.arg)} ${node.BooleanTest.booltesttype}`
    if (node && 'BoolExpr' in node)
      return `${node.BoolExpr.boolop}(${node.BoolExpr.args?.map(expression).sort().join(', ')})`
    if (node && 'A_Expr' in node && node.A_Expr.kind === 'AEXPR_OP') {
      const { lexpr, rexpr } = node.A_Expr
      const op = name(node.A_Expr.name)
      if (op === '=' && rexpr && 'A_Const' in rexpr && rexpr.A_Const.boolval?.boolval)
        return expression(lexpr)
      const sides = [expression(lexpr), expression(rexpr)]
      if (op === '=') {
        // Preserve the difference between a join on two like-named
        // columns and a comparison of a column with itself.
        if (lexpr && 'ColumnRef' in lexpr && rexpr && 'ColumnRef' in rexpr
          && name(lexpr.ColumnRef.fields) === name(rexpr.ColumnRef.fields))
          throw new Error(`Self-comparison on ${sides[0]}`)
        sides.sort()
      }
      return sides.join(` ${op} `)
    }
    throw new Error(`Review new membership predicate: ${JSON.stringify(node)}`)
  }

  function terms(node?: Node): string[] {
    if (!node)
      return []
    if ('BoolExpr' in node && node.BoolExpr.boolop === 'AND_EXPR')
      return node.BoolExpr.args!.flatMap(terms)
    // An inner equality already excludes nulls on either side. v7
    // additionally spells out these checks on org, app and channel IDs.
    if ('A_Expr' in node && name(node.A_Expr.name) === '=') {
      const { lexpr, rexpr } = node.A_Expr
      if (lexpr && 'ColumnRef' in lexpr && rexpr && 'ColumnRef' in rexpr)
        return [expression(node), `${expression(lexpr)} IS_NOT_NULL`, `${expression(rexpr)} IS_NOT_NULL`]
    }
    return [expression(node)]
  }

  function paths(node: Node): string[][] {
    if ('RangeVar' in node) {
      const { schemaname, relname } = node.RangeVar
      const cte = !schemaname && relname && ctes.get(relname)
      return cte ? paths(cte) : [[`table ${schemaname}.${relname}`]]
    }
    if ('RangeFunction' in node) {
      // v6 adds the same key scope outside v7. pgTAP checks the intersection.
      const functions = node.RangeFunction.functions
      const fn = functions?.length === 1 && functions[0]
      if (fn && 'List' in fn && expression(fn.List.items?.[0]) === 'public.get_user_org_ids()')
        return [[]]
    }
    if ('JoinExpr' in node) {
      const join = node.JoinExpr
      const left = paths(node.JoinExpr.larg!)
      // Left joins supply billing, labels and counts without excluding IDs.
      if (join.jointype === 'JOIN_LEFT')
        return left
      if (join.jointype === 'JOIN_INNER' && join.quals) {
        const right = paths(join.rarg!)
        const on = terms(join.quals)
        return left.flatMap(a => right.map(b => [...a, ...b, ...on]))
      }
    }
    if ('SelectStmt' in node) {
      const select = node.SelectStmt
      if (select.havingClause || select.limitCount || select.limitOffset)
        throw new Error('Review new membership restriction')
      if (select.op === 'SETOP_UNION')
        return [...paths({ SelectStmt: node.SelectStmt.larg! }), ...paths({ SelectStmt: node.SelectStmt.rarg! })]
      if (select.op === 'SETOP_NONE' && select.fromClause?.length === 1)
        return paths(select.fromClause[0]).map(path => [...path, ...terms(select.whereClause)])
    }
    throw new Error(`Review membership query shape: ${Object.keys(node)}`)
  }

  // The group-only branch over actor_bindings cannot match the user arm.
  return paths(stmt)
    .map(path => new Set(path))
    .filter(path => !(path.has('principal_type = public.rbac_principal_user()') && path.has('principal_type = public.rbac_principal_group()')))
    .map(path => [...path].sort().join('\n'))
    .sort()
}

async function plpgsqlTree(definition: string) {
  return parsePlPgSQL(definition)
}

function returnQueries(tree: unknown) {
  const queries: string[] = []
  function readBody(value: unknown) {
    if (!value || typeof value !== 'object')
      return
    const node = value as {
      PLpgSQL_stmt_return_query?: { query?: { PLpgSQL_expr: { query: string } } }
    }
    if (node.PLpgSQL_stmt_return_query)
      queries.push(node.PLpgSQL_stmt_return_query.query?.PLpgSQL_expr.query ?? '')
    Object.values(value).forEach(readBody)
  }
  readBody(tree)
  return queries
}

// Pin the installed control flow. A new guard before RETURN QUERY, such as
// an account-disabled early return, changes these counts or conditions.
function controlFlow(tree: unknown) {
  const stmts: Record<string, number> = {}
  const ifs: string[] = []
  const raises: string[] = []
  function walk(value: unknown) {
    if (!value || typeof value !== 'object')
      return
    const node = value as {
      PLpgSQL_stmt_if?: { cond?: { PLpgSQL_expr?: { query?: string } }, else_body?: unknown }
      PLpgSQL_stmt_raise?: { message?: string }
    }
    if (node.PLpgSQL_stmt_if) {
      if (node.PLpgSQL_stmt_if.else_body)
        throw new Error('Review new membership ELSE branch')
      ifs.push(node.PLpgSQL_stmt_if.cond?.PLpgSQL_expr?.query ?? '')
    }
    if (node.PLpgSQL_stmt_raise)
      raises.push(node.PLpgSQL_stmt_raise.message ?? '')
    for (const [key, child] of Object.entries(value)) {
      if (key.startsWith('PLpgSQL_stmt_'))
        stmts[key] = (stmts[key] ?? 0) + 1
      walk(child)
    }
  }
  walk(tree)
  return { stmts, ifs, raises }
}

function fnName(node?: Node) {
  if (node && 'FuncCall' in node)
    return node.FuncCall.funcname?.map(part => 'String' in part ? part.String.sval : '').join('.') ?? ''
  return ''
}

function rangeFn(node?: Node) {
  if (!node || !('RangeFunction' in node))
    return ''
  const functions = node.RangeFunction.functions
  const fn = functions?.length === 1 && functions[0]
  if (fn && 'List' in fn)
    return fnName(fn.List.items?.[0])
  return ''
}

// v6 must stay a thin wrapper: v7 IDs inner-joined to get_user_org_ids(),
// with no extra WHERE.
async function wrapperIntersection(definition: string, actor: string) {
  const queries = returnQueries(await plpgsqlTree(definition))
  expect(queries, 'Revisit the wrapper check if the function changes shape').toHaveLength(1)
  const stmt = (await parse(queries[0])).stmts?.[0].stmt
  if (!stmt || !('SelectStmt' in stmt))
    throw new Error('Expected a static wrapper SELECT')
  const select = stmt.SelectStmt
  if (select.whereClause || select.havingClause || select.limitCount || select.limitOffset || select.withClause)
    throw new Error('Review new wrapper restriction')
  const from = select.fromClause?.[0]
  if (!from || !('JoinExpr' in from) || from.JoinExpr.jointype !== 'JOIN_INNER' || !from.JoinExpr.quals)
    throw new Error('Expected the v6 inner join to get_user_org_ids()')
  const left = rangeFn(from.JoinExpr.larg)
  const right = rangeFn(from.JoinExpr.rarg)
  if (left !== 'public.get_orgs_v7')
    throw new Error(`Review wrapper source: ${left}`)
  if (right !== 'public.get_user_org_ids')
    throw new Error(`Review wrapper scope: ${right}`)
  const quals = from.JoinExpr.quals
  if (!('A_Expr' in quals) || quals.A_Expr.kind !== 'AEXPR_OP')
    throw new Error('Review wrapper join predicate')
  const sides = [quals.A_Expr.lexpr, quals.A_Expr.rexpr].map((side) => {
    if (!side || !('ColumnRef' in side))
      throw new Error('Review wrapper join columns')
    return side.ColumnRef.fields?.map(part => 'String' in part ? part.String.sval : '').at(-1) ?? ''
  }).sort()
  expect(sides).toEqual(['gid', 'org_id'])
  const call = from.JoinExpr.larg && 'RangeFunction' in from.JoinExpr.larg
    ? from.JoinExpr.larg.RangeFunction.functions?.[0]
    : undefined
  const arg = call && 'List' in call ? call.List.items?.[0] : undefined
  const argName = arg && 'FuncCall' in arg && arg.FuncCall.args?.[0] && 'ColumnRef' in arg.FuncCall.args[0]
    ? arg.FuncCall.args[0].ColumnRef.fields?.map(part => 'String' in part ? part.String.sval : '').at(-1)
    : ''
  expect(argName).toBe(actor)
}

// The ID lookup still intersects actor membership with get_user_org_ids().
async function keepsKeyScope(definition: string) {
  const queries = returnQueries(await plpgsqlTree(definition))
  expect(queries).toHaveLength(1)
  const stmt = (await parse(queries[0])).stmts?.[0].stmt
  if (!stmt || !('SelectStmt' in stmt))
    throw new Error('Expected a static membership SELECT')
  let found = false
  function walk(node?: Node) {
    if (!node || typeof node !== 'object')
      return
    if ('JoinExpr' in node && node.JoinExpr.jointype === 'JOIN_INNER' && rangeFn(node.JoinExpr.rarg) === 'public.get_user_org_ids')
      found = true
    Object.values(node).forEach(child => Array.isArray(child) ? child.forEach(walk) : walk(child as Node))
  }
  walk(stmt)
  expect(found, 'GET /app org lookup must keep the get_user_org_ids() intersection').toBe(true)
}

type LookupOutcome = { ids: string[] } | { error: string }

async function callLookup(run: (sql: string) => Promise<string[]>, sql: string): Promise<LookupOutcome> {
  try {
    return { ids: await run(sql) }
  }
  catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

function hasIds(outcome: LookupOutcome) {
  return 'ids' in outcome && outcome.ids.length > 0
}

// Both lookups share one snapshot. READ COMMITTED can see a later commit on the
// next statement, and test:all runs files in parallel.
async function lookupPair(setup: (client: PoolClient) => Promise<void>) {
  const db = await getPostgresClient()
  const client = await db.connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
    await client.query('SELECT set_config($1, $2, true)', ['request.headers', '{}'])
    await setup(client)
    const run = async (sql: string) => {
      await client.query('SAVEPOINT lookup')
      try {
        const result = await client.query<{ gid: string }>(sql)
        await client.query('RELEASE SAVEPOINT lookup')
        return result.rows.map(row => row.gid)
      }
      catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT lookup')
        throw error
      }
    }
    return {
      fast: await callLookup(run, 'SELECT gid FROM public.get_app_list_org_ids() ORDER BY gid'),
      legacy: await callLookup(run, 'SELECT gid FROM public.get_orgs_v6() ORDER BY gid'),
    }
  }
  finally {
    try {
      await client.query('ROLLBACK')
    }
    catch {
      // The connection is released either way.
    }
    client.release()
  }
}

async function lookupAsUser(userId: string) {
  return lookupPair(async (client) => {
    await client.query('SET LOCAL ROLE authenticated')
    await client.query('SELECT set_config($1, $2, true)', ['request.jwt.claim.sub', userId])
    await client.query('SELECT set_config($1, $2, true)', [
      'request.jwt.claims',
      JSON.stringify({ sub: userId, role: 'authenticated', aud: 'authenticated' }),
    ])
  })
}

async function lookupAsKey(capgkey: string) {
  return lookupPair(async (client) => {
    await client.query('SET LOCAL ROLE anon')
    await client.query('SELECT set_config($1, $2, true)', ['request.jwt.claim.sub', ''])
    await client.query('SELECT set_config($1, $2, true)', ['request.headers', JSON.stringify({ capgkey })])
  })
}

// Compare the installed actor filters. pgTAP checks the actual IDs, including
// projections, duplicate elimination, revocations and key scope.
it('keeps GET /app and get_orgs_v7 membership filters aligned on every path', async () => {
  const [row] = await executeSQL<{ fast: string, legacy: string, wrapper: string }>(`
    SELECT pg_catalog.pg_get_functiondef('public.get_app_list_org_ids()'::regprocedure) AS fast,
           pg_catalog.pg_get_functiondef('public.get_orgs_v7(uuid)'::regprocedure) AS legacy,
           pg_catalog.pg_get_functiondef('public.get_orgs_v6()'::regprocedure) AS wrapper
  `)
  expect(await membershipPaths(row.fast, 'v_user_id')).toEqual(await membershipPaths(row.legacy, 'userid'))

  const fastFlow = controlFlow(await plpgsqlTree(row.fast))
  const v7Flow = controlFlow(await plpgsqlTree(row.legacy))
  const v6Flow = controlFlow(await plpgsqlTree(row.wrapper))
  expect(v7Flow).toEqual({
    stmts: { PLpgSQL_stmt_block: 1, PLpgSQL_stmt_return_query: 1, PLpgSQL_stmt_return: 1 },
    ifs: [],
    raises: [],
  })
  expect(fastFlow.ifs).toEqual(['v_user_id IS NULL', 'public.get_apikey_header() IS NOT NULL'])
  expect(fastFlow.raises).toEqual([
    'Invalid API key provided',
    'No authentication provided - API key or valid session required',
  ])
  expect(fastFlow.stmts).toEqual({
    PLpgSQL_stmt_block: 1,
    PLpgSQL_stmt_if: 2,
    PLpgSQL_stmt_raise: 2,
    PLpgSQL_stmt_return_query: 1,
    PLpgSQL_stmt_return: 1,
  })
  expect(v6Flow.ifs).toEqual(['v_apikey IS NOT NULL AND v_user_id IS NULL', 'v_user_id IS NULL'])
  expect(v6Flow.raises).toEqual(fastFlow.raises)
  expect(v6Flow.stmts.PLpgSQL_stmt_if).toBe(2)
  expect(v6Flow.stmts.PLpgSQL_stmt_return_query).toBe(1)

  await wrapperIntersection(row.wrapper, 'v_user_id')
  await keepsKeyScope(row.fast)
})

// Live catalog parity: every seeded user and plaintext key, including expired
// keys. This does not depend on the dedicated app-list fixtures.
it('matches get_orgs_v6 organization IDs for every seeded actor and key', async () => {
  const users = await executeSQL<{ id: string }>('SELECT id FROM public.users ORDER BY id')
  const keys = await executeSQL<{ key: string }>('SELECT key FROM public.apikeys WHERE key IS NOT NULL ORDER BY id')
  expect(users.length).toBeGreaterThan(0)
  expect(keys.length).toBeGreaterThan(0)

  let sawUserIds = false
  let sawKeyIds = false

  for (const user of users) {
    const outcome = await lookupAsUser(user.id)
    expect(outcome.fast, `JWT ${user.id}`).toEqual(outcome.legacy)
    if (hasIds(outcome.fast))
      sawUserIds = true
  }

  for (const key of keys) {
    const outcome = await lookupAsKey(key.key)
    expect(outcome.fast, `key ${key.key}`).toEqual(outcome.legacy)
    if (hasIds(outcome.fast))
      sawKeyIds = true
  }

  expect(sawUserIds, 'live parity must compare real organization IDs for at least one user').toBe(true)
  expect(sawKeyIds, 'live parity must compare real organization IDs for at least one key').toBe(true)
})
