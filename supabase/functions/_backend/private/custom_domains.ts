import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { z } from 'zod'
import { cloudflareCustomHostname, customDomainConfig, customDomainInstructions, hostnameSchema } from '../utils/custom-domains.ts'
import { BRES, createHono, parseBody, quickError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { requireEnterprisePlan } from '../utils/plan-gating.ts'
import { checkPermission } from '../utils/rbac.ts'
import { requireOrgBillingActive } from '../utils/org_billing_gate.ts'
import { version } from '../utils/version.ts'
import {
  deleteOrgCustomDomain,
  findOrgCustomDomainExists,
  getOrgCustomDomainProvider,
  lockOrgCustomDomainForDelete,
  lockOrgForCustomDomain,
  reserveOrgCustomDomain,
  setOrgCustomDomainProvider,
} from './queries.generated.ts'

export const app = createHono('', version)
app.use('*', useCors)
app.use('*', middlewareAuth)

// Viewing and removing an existing domain stay open for unpaid orgs.

async function authorize(c: Context<MiddlewareKeyVariables>) {
  const orgId = c.req.param('orgId')
  if (!orgId || !z.uuid().safeParse(orgId).success)
    quickError(400, 'invalid_org_id', 'Invalid organization ID')
  if (!await checkPermission(c, 'org.update_settings', { orgId }))
    quickError(403, 'not_authorized', 'Not authorized')
  return orgId
}

app.get('/:orgId', async (c) => {
  const orgId = await authorize(c)
  const pool = await getPgClient(c)
  try {
    const row = await getOrgCustomDomainProvider.run(pool, { orgId })
    if (!row)
      return c.json({ domain: null })
    if (!row.provider_id)
      quickError(409, 'custom_domain_incomplete', 'This domain needs support review. Contact support.')
    const host = await cloudflareCustomHostname(c, 'GET', row.provider_id)
    return c.json({ domain: customDomainInstructions(host!, customDomainConfig(c).target) })
  }
  finally {
    closeClient(c, pool)
  }
})

app.post('/:orgId', async (c) => {
  const orgId = await authorize(c)
  // Paywall (no-op without Stripe); authorize() already validated orgId and org.update_settings.
  await requireOrgBillingActive(c, { orgId }, { callerAuthorized: true })
  await requireEnterprisePlan(c, orgId, 'Custom domains', true)
  const body = await parseBody<{ hostname?: string }>(c)
  const parsed = hostnameSchema.safeParse(body.hostname)
  if (!parsed.success)
    return quickError(400, 'invalid_hostname', 'Enter a hostname such as updates.example.com, without a URL or wildcard.')
  const config = customDomainConfig(c)
  const pool = await getPgClient(c)
  let createdId: string | undefined
  let createdRouteId: string | undefined
  try {
    const result = await withPgTransaction(pool, async (client) => {
      // Serialize create/delete for this org without scanning other tenants.
      await lockOrgForCustomDomain.run(client, { orgId })
      const existing = await findOrgCustomDomainExists.run(client, { orgId })
      if (existing)
        quickError(409, 'custom_domain_exists', 'Remove the existing domain before adding another.')
      // Reserve the unique hostname before calling Cloudflare to prevent tenant races.
      // Availability is public DNS information; report only a conflict, never the owning org.
      const reserved = await reserveOrgCustomDomain.run(client, { orgId, hostname: parsed.data })
      if (!reserved)
        quickError(409, 'custom_domain_exists', 'This hostname is unavailable.')
      const host = await cloudflareCustomHostname(c, 'POST', '', parsed.data)
      createdId = host!.id
      createdRouteId = host!.worker_route_id
      await setOrgCustomDomainProvider.run(client, {
        orgId,
        providerId: createdId,
        providerRouteId: createdRouteId ?? null,
      })
      return customDomainInstructions(host!, config.target)
    })
    return c.json({ domain: result })
  }
  catch (error) {
    if (createdId) {
      await cloudflareCustomHostname(c, 'DELETE', createdId, undefined, createdRouteId).catch(cleanupError => cloudlogErr({ requestId: c.get('requestId'), message: 'Custom hostname rollback cleanup failed', error: cleanupError }))
    }
    throw error
  }
  finally {
    closeClient(c, pool)
  }
})

app.delete('/:orgId', async (c) => {
  // Allow cleanup after an Enterprise downgrade.
  const orgId = await authorize(c)
  const pool = await getPgClient(c)
  try {
    await withPgTransaction(pool, async (client) => {
      await lockOrgForCustomDomain.run(client, { orgId })
      const row = await lockOrgCustomDomainForDelete.run(client, { orgId })
      if (row?.provider_id)
        await cloudflareCustomHostname(c, 'DELETE', row.provider_id, undefined, row.provider_route_id ?? undefined)
      await deleteOrgCustomDomain.run(client, { orgId })
    })
    return c.json(BRES)
  }
  finally {
    closeClient(c, pool)
  }
})
