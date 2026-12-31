import type { Node } from 'libpg-query'
import { parse, parsePlPgSQL } from 'libpg-query'
import { afterAll, expect, it } from 'vitest'
import { cleanupPostgresClient, executeSQL } from './test-utils.ts'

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

// Compare the installed actor filters. pgTAP checks the actual IDs, including
// projections, duplicate elimination, revocations and key scope.
it('keeps GET /app and get_orgs_v7 membership filters aligned on every path', async () => {
  const [row] = await executeSQL<{ fast: string, legacy: string }>(`
    SELECT pg_catalog.pg_get_functiondef('public.get_app_list_org_ids()'::regprocedure) AS fast,
           pg_catalog.pg_get_functiondef('public.get_orgs_v7(uuid)'::regprocedure) AS legacy
  `)
  expect(await membershipPaths(row.fast, 'v_user_id')).toEqual(await membershipPaths(row.legacy, 'userid'))
})
