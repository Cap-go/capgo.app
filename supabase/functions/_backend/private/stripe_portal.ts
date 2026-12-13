import type { ReyloRows } from '../reylo.generated.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PortalFlow } from '../utils/stripe.ts'
import { Hono } from 'hono/tiny'
import { parseBody, quickError, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlog } from '../utils/logging.ts'
import { authPrincipal, queryJsonOne, withRlsContext } from '../utils/pg_rls.ts'
import { checkPermission } from '../utils/rbac.ts'
import { createPortal } from '../utils/stripe.ts'
import { ensureOrgStripeCustomerId } from '../utils/stripe_org.ts'

interface PortalData {
  callbackUrl: string
  orgId: string
  flow?: PortalFlow
}

export const app = new Hono<MiddlewareKeyVariables>()

app.use('/', useCors)

app.post('/', middlewareAuth, async (c) => {
  const body = await parseBody<PortalData>(c)
  cloudlog({ requestId: c.get('requestId'), message: 'post stripe portal body', body })
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw simpleError('invalid_json_body', 'Invalid json body')
  if (typeof body.orgId !== 'string' || !body.orgId.trim())
    throw simpleError('no_org_id_provided', 'No org_id provided')
  if (typeof body.callbackUrl !== 'string' || !body.callbackUrl.trim())
    throw simpleError('invalid_redirect_url', 'Invalid return_url', { field: 'return_url' })

  const authorization = c.get('authorization')
  if (!authorization)
    throw simpleError('not_authorized', 'Not authorized')

  // Get current user ID from JWT
  const authContext = c.get('auth')
  if (!authContext?.userId)
    throw simpleError('not_authorized', 'Not authorized')

  cloudlog({ requestId: c.get('requestId'), message: 'auth', auth: authContext.userId })
  // Authenticated context - RLS will enforce access based on JWT
  let org: { customer_id: string | null } | null = null
  try {
    org = await withRlsContext(c, authPrincipal(c), client => queryJsonOne<ReyloRows['json.private_stripe_portal']>(
      client,
      'SELECT customer_id FROM public.orgs WHERE id = $1',
      [body.orgId],
    ))
  }
  catch {}
  if (!org)
    throw simpleError('not_authorized', 'Not authorized')

  if (!await checkPermission(c, 'org.update_billing', { orgId: body.orgId }))
    throw simpleError('not_authorize', 'Not authorize')

  if (!org.customer_id)
    throw simpleError('no_customer', 'No customer')

  const customerId = await ensureOrgStripeCustomerId(c, body.orgId, org.customer_id)
  if (!customerId)
    throw quickError(503, 'customer_provisioning', 'Billing account setup is still in progress. Please try again in a moment.', { retryAfterSeconds: 5 })

  cloudlog({ requestId: c.get('requestId'), message: 'org', org: { customer_id: customerId } })
  const flow = body.flow === 'cancel_subscription' ? body.flow : undefined
  const link = await createPortal(c, customerId, body.callbackUrl, flow)
  return c.json({ url: link.url })
})
