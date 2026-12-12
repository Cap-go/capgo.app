import type { ReyloRows } from '../reylo.generated.ts'
import { sValidator } from '@hono/standard-validator'
import { sql } from '../plugin_runtime/utils/pg_sql.ts'
import { createHono, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { getPgExecutor, getPgClient } from '../utils/pg.ts'
import { version } from '../utils/version.ts'
import { invalidScopeTypeHook, roleScopeParamSchema } from './rbac_validation.ts'

export const app = createHono('', version)

app.use('*', useCors)
app.use('*', middlewareAuth)

// GET /private/roles - Liste des rôles assignables
app.get('/', async (c) => {
  const userId = c.get('auth')?.userId

  if (!userId) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  try {
    const pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)

    // Récupérer tous les rôles assignables
    const roles = await pgSession.execute<ReyloRows['roles.roles']>(sql`
      SELECT roles.id,
             roles.name,
             roles.scope_type,
             roles.description,
             roles.priority_rank,
             roles.is_assignable
      FROM public.roles
      WHERE roles.is_assignable = true
      ORDER BY roles.priority_rank
    `).then(result => result.rows)

    return c.json(roles)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'roles_fetch_failed',
      userId,
      error,
    })
    return c.json({ error: 'Internal server error' }, 500)
  }
})

// GET /private/roles/:scope_type - Liste des rôles par scope
app.get('/:scope_type', sValidator('param', roleScopeParamSchema, invalidScopeTypeHook), async (c) => {
  const { scope_type: scopeType } = c.req.valid('param')
  const userId = c.get('auth')?.userId

  if (!userId) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  try {
    const pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)

    // Récupérer les rôles pour ce scope
    const roles = await pgSession.execute<ReyloRows['roles.roles2']>(sql`
      SELECT roles.id,
             roles.name,
             roles.scope_type,
             roles.description,
             roles.priority_rank,
             roles.is_assignable
      FROM public.roles
      WHERE (roles.scope_type = ${scopeType} AND roles.is_assignable = true)
      ORDER BY roles.priority_rank
    `).then(result => result.rows)

    return c.json(roles)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'roles_fetch_by_scope_failed',
      userId,
      scopeType,
      error,
    })
    return c.json({ error: 'Internal server error' }, 500)
  }
})
