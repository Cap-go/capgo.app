import type { ColumnRef, FuncCall, JoinExpr, Node, RangeVar } from 'libpg-query'
import { parse, parsePlPgSQL } from 'libpg-query'
import { afterAll, expect, it } from 'vitest'
import { cleanupPostgresClient, executeSQL } from './test-utils.ts'

afterAll(cleanupPostgresClient)

// libpg-query types its PL/pgSQL result as a SQL tree. Only read the variable
// names and static RETURN QUERY from the PL/pgSQL tree, then parse the SQL.
async function membershipInputs(definition: string) {
  const variables = new Set<string>()
  const queries: string[] = []
  function readBody(value: unknown) {
    if (!value || typeof value !== 'object')
      return
    const node = value as {
      PLpgSQL_var?: { refname: string }
      PLpgSQL_stmt_return_query?: { query?: { PLpgSQL_expr: { query: string } } }
    }
    if (node.PLpgSQL_var)
      variables.add(node.PLpgSQL_var.refname)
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

  // Follow only reachable CTEs. The projections and the right side of LEFT
  // JOINs supply extra fields (billing, labels, etc.) without excluding IDs.
  const inputs = new Set<string>()
  const visited = new Set<string>()
  function visit(value: unknown, predicate = false): void {
    if (!value || typeof value !== 'object')
      return
    const node = value as { JoinExpr?: JoinExpr, RangeVar?: RangeVar, ColumnRef?: ColumnRef, FuncCall?: FuncCall }
    if (node.JoinExpr?.jointype === 'JOIN_LEFT')
      return visit(node.JoinExpr.larg)
    if (node.RangeVar?.relname) {
      const { schemaname, relname } = node.RangeVar
      if (schemaname || !ctes.has(relname))
        inputs.add(`table ${schemaname ?? ''}.${relname}`)
      else if (!visited.has(relname)) {
        visited.add(relname)
        visit(ctes.get(relname))
      }
    }
    // Drop relation aliases. Same-named columns can overlap, so keep the
    // behavioral cases for those (e.g. app_id on invitations and grants).
    const fields = node.ColumnRef?.fields
    const field = fields?.at(-1)
    const column = field && 'String' in field ? field.String.sval : undefined
    if (predicate && column && (fields?.length !== 1 || !variables.has(column)))
      inputs.add(`column ${column}`)
    if (predicate && node.FuncCall?.funcname)
      inputs.add(`function ${node.FuncCall.funcname.map(part => 'String' in part ? part.String.sval : '').join('.')}`)
    for (const [key, child] of Object.entries(value)) {
      if (key !== 'withClause' && key !== 'targetList')
        visit(child, predicate || key === 'whereClause' || key === 'havingClause' || key === 'quals')
    }
  }

  visit(stmt)
  expect([...inputs].some(input => input.startsWith('column '))).toBe(true)
  return [...inputs].sort()
}

// Compare the installed functions, independent of formatting and aliases.
// This catches new policy inputs. pgTAP covers changes in how inputs are used.
it('keeps GET /app and get_orgs_v7 membership filters on the same inputs', async () => {
  const [row] = await executeSQL<{ fast: string, legacy: string }>(`
    SELECT pg_catalog.pg_get_functiondef('public.get_app_list_org_ids()'::regprocedure) AS fast,
           pg_catalog.pg_get_functiondef('public.get_orgs_v7(uuid)'::regprocedure) AS legacy
  `)
  expect(await membershipInputs(row.fast)).toEqual(await membershipInputs(row.legacy))
})
