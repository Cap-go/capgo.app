import { sValidator } from '@hono/standard-validator'
import { createHono, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { getPgClient, getPgExecutor } from '../utils/pg.ts'
import { version } from '../utils/version.ts'
import { listAssignableRoles, listAssignableRolesByScope } from './auth_queries.generated.ts'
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
    const roles = await listAssignableRoles.run(pgSession)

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
    const roles = await listAssignableRolesByScope.run(pgSession, { scopeType })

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
