import type { rolesFull } from '../utils/shared_queries/identity.generated.ts'
import { sValidator } from '@hono/standard-validator'
import { createHono, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { orgBillingGate } from '../utils/org_billing_gate.ts'
import { getPgClient, getPgExecutor } from '../utils/pg.ts'
import { version } from '../utils/version.ts'
import { assignableRoles, assignableRolesByScope } from './identity_queries.ts'
import { invalidScopeTypeHook, roleScopeParamSchema } from './rbac_validation.ts'

export const app = createHono('', version)

/** The role columns the API exposes (the shared base also holds `created_at` and `created_by`). */
function toPublicRole({ id, name, scope_type, description, priority_rank, is_assignable }: rolesFull.Row) {
  return { id, name, scope_type, description, priority_rank, is_assignable }
}

app.use('*', useCors)
app.use('*', middlewareAuth)
// Paywall (no-op without Stripe): the caller needs at least one org in good standing.
app.use('*', orgBillingGate({ resolve: () => null, userFallback: true }))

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
    const roles = (await assignableRoles().run(pgSession)).map(toPublicRole)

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
    const roles = (await assignableRolesByScope(scopeType).run(pgSession)).map(toPublicRole)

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
