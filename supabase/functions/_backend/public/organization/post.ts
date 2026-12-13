import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import type { AuthInfo, MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { BillingAccount } from '../../utils/stripe_billing.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { z } from 'zod'
import { resolveNewOrgTrialEnd } from '../../utils/direct_offer.ts'
import { gotrueAdmin } from '../../utils/gotrue_admin.ts'
import { quickError, simpleError } from '../../utils/hono.ts'
import { assertJwtMfaAssurance } from '../../utils/jwt_mfa_assurance.ts'
import { cloudlogErr } from '../../utils/logging.ts'
import { parseOrgOnboardingDevelopmentEnvironment, parseOrgOnboardingIntent } from '../../utils/org_onboarding_intent.ts'
import type { PgClient } from '../../utils/pg.ts'
import { beginWriteTransaction, checkoutPgClient, closeClient, getPgClient, releasePgClient } from '../../utils/pg.ts'
import { authPrincipal, queryJsonOne, setRequestApikeyHeader, withRlsContext } from '../../utils/pg_rls.ts'
import { safeParseSchema } from '../../utils/schema_validation.ts'
import { getPlanProductId } from '../../utils/stripe.ts'
import { canChooseUsBillingAccount, resolveNewOrgBillingAccount } from '../../utils/stripe_billing.ts'
import { normalizeWebsiteUrl } from './website.ts'

const MAX_ESTIMATED_MAU = 1_000_000

const estimatedMauSchema = z.number().int().min(0).refine(
  value => value <= MAX_ESTIMATED_MAU,
  { message: `a value <= ${MAX_ESTIMATED_MAU}` },
)

const bodySchema = z.object({
  name: z.string().trim().min(3),
  email: z.string().trim().toLowerCase().pipe(z.email()).optional(),
  estimatedMau: estimatedMauSchema.optional(),
  website: z.string().optional(),
  intent: z.enum(['ota', 'builder', 'both', 'exploring', 'publish', 'unknown']).optional(),
  startingOut: z.boolean().optional(),
  developmentEnvironment: z.enum(['hosted_builder', 'ai_assistant', 'hand_coded', 'other', 'local_project', 'exploring', 'skipped']).optional(),
  billingAccount: z.enum(['ee', 'us']).optional(),
})

interface PgTransactionClient {
  query: <T = unknown>(text: string, params?: unknown[]) => Promise<{ rows: T[], rowCount?: number | null }>
}

async function getInitialPlanForMau(pg: PgClient, estimatedMau: number) {
  let plan: { name: string, stripe_id: string, stripe_id_us: string | null, mau: number } | null = null
  let error: unknown = null
  try {
    plan = await queryJsonOne(
      pg,
      'SELECT name, stripe_id, stripe_id_us, mau FROM public.plans WHERE mau >= $1 ORDER BY mau ASC LIMIT 1',
      [estimatedMau],
    )
  }
  catch (planError) {
    error = planError
  }

  if (error || !plan) {
    throw simpleError('cannot_get_plan', 'Cannot get plan', { error: (error as Error | null)?.message, estimatedMau })
  }

  return plan
}

// A plan without US Stripe ids must not block org creation when US was only suggested: bill it on EE instead.
// An explicit US choice must not be silently moved to another billing entity.
function resolvePlanBillingAccount(c: Context<MiddlewareKeyVariables>, plan: { name: string, stripe_id: string, stripe_id_us: string | null }, billingAccount: BillingAccount, explicit: boolean): BillingAccount {
  if (billingAccount !== 'us')
    return billingAccount
  try {
    getPlanProductId(plan, 'us')
    return 'us'
  }
  catch {
    if (explicit)
      throw simpleError('cannot_get_plan', 'Cannot get plan', { plan: plan.name, billingAccount })
    cloudlogErr({ requestId: c.get('requestId'), message: 'Plan missing US Stripe ids, falling back to ee', plan: plan.name })
    return 'ee'
  }
}

async function createPendingStripeInfo(c: Context<MiddlewareKeyVariables>, pg: PgClient, orgId: string, creatorId: string, estimatedMau: number, requestedBillingAccount: BillingAccount, explicit: boolean) {
  const plan = await getInitialPlanForMau(pg, estimatedMau)
  const billingAccount = resolvePlanBillingAccount(c, plan, requestedBillingAccount, explicit)
  const pendingCustomerId = `pending_${orgId}`
  // Direct-offer (paid ads) creators get no trial; everyone else gets the standard trial.
  // A failed lookup aborts org creation rather than granting a trial by mistake.
  const trialAt = await resolveNewOrgTrialEnd(c, gotrueAdmin(c), creatorId).catch((error: unknown) => {
    throw simpleError('cannot_create_org_plan', 'Cannot create org plan', { error: error instanceof Error ? error.message : String(error) })
  })

  try {
    await pg.query(
      `INSERT INTO public.stripe_info (customer_id, product_id, billing_account, trial_at, status, is_good_plan)
       VALUES ($1, $2, $3, $4, NULL, true)`,
      [pendingCustomerId, getPlanProductId(plan, billingAccount), billingAccount, trialAt.toISOString()],
    )
  }
  catch (error) {
    throw simpleError('cannot_create_org_plan', 'Cannot create org plan', { error: (error as Error).message, estimatedMau, plan: plan.name })
  }

  return pendingCustomerId
}

async function getOwnerEmail(c: Context<MiddlewareKeyVariables>, auth: AuthInfo) {
  if (auth.authType === 'jwt') {
    const principal = authPrincipal(c, auth)
    let self: { email: string | null } | null = null
    let error: unknown = null
    try {
      self = await withRlsContext(c, principal, client => queryJsonOne<ReyloRows['json.getOwnerEmail']>(
        client,
        'SELECT email FROM public.users WHERE id = $1',
        [auth.userId],
      ))
    }
    catch (lookupError) {
      error = lookupError
    }

    if (error || !self?.email) {
      throw simpleError('cannot_get_user', 'Cannot get user', { error: (error as Error | null)?.message })
    }

    return self.email
  }

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const result = await pgClient.query<ReyloRows['getOwnerEmail']>(
      'SELECT email FROM public.users WHERE id = $1::uuid LIMIT 1',
      [auth.userId],
    )
    const email = result.rows[0]?.email
    if (!email) {
      throw simpleError('cannot_get_user', 'Cannot get user')
    }

    return email
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
}

async function ensureApiKeyCanCreateOrganization(c: Context<MiddlewareKeyVariables>, auth: AuthInfo) {
  if (auth.authType !== 'apikey') {
    return
  }

  const apikeyString = auth.apikey?.key ?? c.get('capgkey')
  if (!apikeyString) {
    throw quickError(401, 'invalid_apikey', 'Invalid apikey')
  }

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const result = await pgClient.query<ReyloRows['ensureApiKeyCanCreateOrganization']>(
      'SELECT public.apikey_has_global_permission($1::text, public.rbac_perm_org_create()) AS allowed',
      [apikeyString],
    )
    if (result.rows[0]?.allowed !== true) {
      throw quickError(403, 'permission_denied', 'Permission denied: org.create')
    }
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
}

async function insertOrgForApiKey(
  c: Context<MiddlewareKeyVariables>,
  auth: AuthInfo,
  org: {
    id: string
    name: string
    created_by: string
    management_email: string
    customer_id: string
    website: string | null
    onboarding: { intent: string, starting_out: boolean, development_environment: string }
  },
) {
  const apikeyRbacId = auth.apikey?.rbac_id
  if (!apikeyRbacId) {
    throw quickError(401, 'invalid_apikey', 'Invalid apikey')
  }
  const apikeyValue = c.get('capgkey') ?? auth.apikey?.key
  if (!apikeyValue) {
    throw quickError(401, 'invalid_apikey', 'Invalid apikey')
  }

  // API-key Supabase clients run as anon, so this checked endpoint owns the write path instead of reopening direct anon RLS inserts.
  let pgPool: Awaited<ReturnType<typeof getPgClient>> | null = null
  let dbClient: PgTransactionClient | null = null
  let transactionStarted = false
  try {
    pgPool = await getPgClient(c)
    dbClient = await checkoutPgClient(pgPool) as PgTransactionClient
    const capabilityResult = await dbClient.query<ReyloRows['insertOrgForApiKey.capabilityResult']>(
      'SELECT public.apikey_has_current_org_create_capability($1::uuid) AS allowed',
      [apikeyRbacId],
    )
    if (capabilityResult.rows[0]?.allowed !== true) {
      throw quickError(403, 'permission_denied', 'Permission denied: org.create')
    }

    await beginWriteTransaction(dbClient)
    transactionStarted = true
    await setRequestApikeyHeader(dbClient, apikeyValue)

    const roleResult = await dbClient.query<ReyloRows['insertOrgForApiKey.roleResult']>(
      'SELECT id FROM public.roles WHERE name = public.rbac_role_org_super_admin() AND scope_type = public.rbac_scope_org() LIMIT 1',
    )
    const orgSuperAdminRoleId = roleResult.rows[0]?.id
    if (!orgSuperAdminRoleId) {
      throw simpleError('cannot_create_org', 'Cannot create org', { error: 'missing_org_super_admin_role' })
    }

    await dbClient.query(
      `INSERT INTO public.orgs (
         id,
         name,
         created_by,
         management_email,
         website,
         onboarding,
         default_channels_enabled
       )
       VALUES ($1::uuid, $2::varchar, $3::uuid, $4::varchar, $5::varchar, $6::jsonb, true)`,
      [org.id, org.name, org.created_by, org.management_email, org.website, JSON.stringify(org.onboarding)],
    )

    await dbClient.query(
      `INSERT INTO public.role_bindings (
         principal_type,
         principal_id,
         role_id,
         scope_type,
         org_id,
         granted_by,
         granted_at,
         reason,
         is_direct
       )
       VALUES (
         public.rbac_principal_apikey(),
         $1::uuid,
         $2::uuid,
         public.rbac_scope_org(),
         $3::uuid,
         $4::uuid,
         pg_catalog.now(),
         'Auto-granted to API key on org creation',
         true
       )
       ON CONFLICT DO NOTHING`,
      [apikeyRbacId, orgSuperAdminRoleId, org.id, auth.userId],
    )

    await dbClient.query('COMMIT')
  }
  catch (error) {
    if (dbClient && transactionStarted) {
      try {
        await dbClient.query('ROLLBACK')
      }
      catch {
        // Keep the original error as the one reported to the caller.
      }
    }
    throw error
  }
  finally {
    releasePgClient(pgPool, dbClient)
    if (pgPool) {
      await closeClient(c, pgPool)
    }
  }
}

export async function post(
  c: Context<MiddlewareKeyVariables>,
  bodyRaw: unknown,
  _apikey: Database['public']['Tables']['apikeys']['Row'] | null | undefined,
): Promise<Response> {
  const bodyParsed = safeParseSchema(bodySchema, bodyRaw)
  if (!bodyParsed.success) {
    throw simpleError('invalid_body', 'Invalid body', { error: bodyParsed.error })
  }
  const body = bodyParsed.data
  const website = normalizeWebsiteUrl(body.website)
  const estimatedMau = body.estimatedMau ?? 0

  const auth = c.get('auth') as AuthInfo | undefined
  if (!auth?.userId) {
    throw simpleError('not_authorized', 'Not authorized')
  }

  await ensureApiKeyCanCreateOrganization(c, auth)
  const ownerEmail = await getOwnerEmail(c, auth)
  const orgId = crypto.randomUUID()
  // An explicit US choice must not be silently moved to the EE entity.
  if (body.billingAccount === 'us' && !canChooseUsBillingAccount(c))
    throw simpleError('billing_account_unavailable', 'US billing is not available', { billingAccount: 'us' })
  const billingAccount = resolveNewOrgBillingAccount(c, body.billingAccount)
  const pg = await getPgClient(c)
  try {
    const pendingCustomerId = await createPendingStripeInfo(c, pg, orgId, auth.userId, estimatedMau, billingAccount, body.billingAccount === 'us')
    const onboarding = {
      intent: parseOrgOnboardingIntent({ intent: body.intent }),
      starting_out: body.startingOut ?? false,
      development_environment: parseOrgOnboardingDevelopmentEnvironment({
        development_environment: body.developmentEnvironment,
      }),
    }
    const newOrg = {
      id: orgId,
      name: body.name,
      created_by: auth.userId,
      management_email: body.email ?? ownerEmail,
      customer_id: pendingCustomerId,
      website,
      onboarding,
    }

    try {
      if (auth.authType === 'apikey') {
        await insertOrgForApiKey(c, auth, newOrg)
      }
      else {
        await assertJwtMfaAssurance(c, auth)

        // Omit customer_id: org-create trigger links pre-created pending stripe_info.
        const { id, name, created_by, management_email, website: orgWebsite, onboarding: orgOnboarding } = newOrg
        const principal = authPrincipal(c, auth)
        try {
          await withRlsContext(c, principal, client => client.query(
            `INSERT INTO public.orgs (id, name, created_by, management_email, website, onboarding, default_channels_enabled)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, true)`,
            [id, name, created_by, management_email, orgWebsite, JSON.stringify(orgOnboarding)],
          ))
        }
        catch (errorOrg) {
          throw simpleError('cannot_create_org', 'Cannot create org', { error: (errorOrg as Error).message })
        }
      }
    }
    catch (error) {
      await pg.query('DELETE FROM public.stripe_info WHERE customer_id = $1', [pendingCustomerId]).catch((cleanupError: unknown) => {
        cloudlogErr({ requestId: c.get('requestId'), message: 'Cannot clean up pending stripe_info', pendingCustomerId, error: cleanupError })
      })

      throw error
    }

    return c.json({ id: orgId })
  }
  finally {
    await closeClient(c, pg)
  }
}
