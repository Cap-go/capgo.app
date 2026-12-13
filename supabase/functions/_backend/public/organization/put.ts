import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import type { AuthInfo, MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { RlsPrincipal } from '../../utils/pg_rls.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { quickError, simpleError } from '../../utils/hono.ts'
import { beginWriteTransaction, checkoutPgClient, closeClient, getPgClient, releasePgClient } from '../../utils/pg.ts'
import { apikeyPrincipal, applyRlsContext, authPrincipal } from '../../utils/pg_rls.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { safeParseSchema } from '../../utils/schema_validation.ts'
import { emailPreferencesPatchSchema, ORG_SETTINGS_EMAIL_PREFERENCE_KEYS } from '../../utils/settings_email_preferences.ts'
import { createSignedImageUrl, getStorageAllowedOrigins, resolveWritableImageValue } from '../../utils/storage.ts'
import { getStripeCustomerName, isDeterministicStripeCustomerUpdateError, updateCustomerOrganizationName } from '../../utils/stripe.ts'
import { apikeyHasOrgRightWithPolicy } from '../../utils/supabase.ts'
import { normalizeWebsiteUrl } from './website.ts'

const passwordPolicyMinLengthSchema = z.number().int().min(6).refine(
  value => value <= 72,
  { message: 'a value <= 72' },
)

const passwordPolicyConfigSchema = z.object({
  enabled: z.boolean(),
  min_length: passwordPolicyMinLengthSchema,
  require_uppercase: z.boolean(),
  require_number: z.boolean(),
  require_special: z.boolean(),
})

const bodySchema = z.object({
  orgId: z.string(),
  logo: z.string().optional(),
  name: z.string().optional(),
  website: z.string().nullable().optional(),
  management_email: z.email().optional(),
  require_apikey_expiration: z.boolean().optional(),
  max_apikey_expiration_days: z.number().nullable().optional(),
  enforce_hashed_api_keys: z.boolean().optional(),
  enforce_encrypted_bundles: z.boolean().optional(),
  required_encryption_key: z.string().nullable().optional(),
  enforcing_2fa: z.boolean().optional(),
  password_policy_config: passwordPolicyConfigSchema.nullable().optional(),
  email_preferences: emailPreferencesPatchSchema(ORG_SETTINGS_EMAIL_PREFERENCE_KEYS).optional(),
})

type OrgRow = Database['public']['Tables']['orgs']['Row']
type OrgUpdateFields = Partial<Database['public']['Tables']['orgs']['Update']>
type PasswordPolicyConfig = z.infer<typeof passwordPolicyConfigSchema>

interface OrganizationPutBody {
  orgId: string
  logo?: string
  name?: string
  website?: string | null
  management_email?: string
  require_apikey_expiration?: boolean
  max_apikey_expiration_days?: number | null
  enforce_hashed_api_keys?: boolean
  enforce_encrypted_bundles?: boolean
  required_encryption_key?: string | null
  enforcing_2fa?: boolean
  password_policy_config?: PasswordPolicyConfig | null
  email_preferences?: Record<string, boolean>
}

interface PgTransactionClient {
  query: <T = unknown>(text: string, params?: unknown[]) => Promise<{ rows: T[], rowCount?: number | null }>
}

export const ORGANIZATION_UPDATE_COLUMNS = {
  logo: 'logo',
  name: 'name',
  website: 'website',
  management_email: 'management_email',
  require_apikey_expiration: 'require_apikey_expiration',
  max_apikey_expiration_days: 'max_apikey_expiration_days',
  enforce_hashed_api_keys: 'enforce_hashed_api_keys',
  enforce_encrypted_bundles: 'enforce_encrypted_bundles',
  required_encryption_key: 'required_encryption_key',
  enforcing_2fa: 'enforcing_2fa',
  password_policy_config: 'password_policy_config', // NOSONAR: SQL column identifier, not a credential.
  email_preferences: 'email_preferences',
} as const

// JSONB columns patched by merging into the stored object instead of replacing it.
const ORGANIZATION_MERGE_COLUMNS = new Set<string>(['email_preferences'])

function getOrganizationUpdateColumn(field: string) {
  const column = ORGANIZATION_UPDATE_COLUMNS[field as keyof typeof ORGANIZATION_UPDATE_COLUMNS]
  if (!column)
    throw new Error('invalid_organization_update_field')
  return column
}

export function buildOrganizationUpdateQuery(
  orgId: string,
  updateFields: OrgUpdateFields,
  options?: { expectedCurrentName?: string, expectedCurrentFields?: OrgUpdateFields, replaceMergedColumns?: boolean },
) {
  const params: unknown[] = []
  const assignments: string[] = []
  for (const [field, value] of Object.entries(updateFields)) {
    if (value === undefined)
      continue
    const column = getOrganizationUpdateColumn(field)
    // Rollbacks restore the exact previous value, so they must not merge into the current one.
    if (ORGANIZATION_MERGE_COLUMNS.has(field) && !options?.replaceMergedColumns) {
      params.push(JSON.stringify(value))
      assignments.push(`${column} = COALESCE(${column}, '{}'::jsonb) || $${params.length}::jsonb`)
      continue
    }
    params.push(value)
    assignments.push(`${column} = $${params.length}`)
  }

  params.push(orgId)
  const conditions = [`id = $${params.length}::uuid`]
  const addExpectedCondition = (field: string, value: unknown) => {
    const column = getOrganizationUpdateColumn(field)
    if (value === null) {
      conditions.push(`${column} IS NULL`)
      return
    }
    params.push(value)
    conditions.push(`${column} = $${params.length}`)
  }

  if (options?.expectedCurrentName !== undefined)
    addExpectedCondition('name', options.expectedCurrentName)
  if (options?.expectedCurrentFields) {
    for (const [field, value] of Object.entries(options.expectedCurrentFields)) {
      if (value !== undefined)
        addExpectedCondition(field, value)
    }
  }

  const where = conditions.join(' AND ')
  return assignments.length === 0
    ? { query: `SELECT * FROM public.orgs WHERE ${where}`, params }
    : { query: `UPDATE public.orgs SET ${assignments.join(', ')} WHERE ${where} RETURNING *`, params }
}

function organizationUpdatePrincipal(c: Context<MiddlewareKeyVariables>, auth: AuthInfo): RlsPrincipal {
  if (auth.authType === 'jwt')
    return { kind: 'jwt', userId: auth.userId, claims: auth.claims }
  const apikey = c.get('capgkey') ?? auth.apikey?.key
  if (!apikey)
    throw simpleError('cannot_access_organization', 'You can\'t access this organization')
  return { kind: 'apikey', apikey }
}

function parseOrganizationBody(bodyRaw: unknown): OrganizationPutBody {
  const bodyParsed = safeParseSchema(bodySchema, bodyRaw)
  if (!bodyParsed.success) {
    throw simpleError('invalid_body', 'Invalid body', { error: bodyParsed.error })
  }
  return bodyParsed.data
}

async function ensureOrgAccess(
  c: Context<MiddlewareKeyVariables>,
  apikey: Database['public']['Tables']['apikeys']['Row'] | null | undefined,
  orgId: string,
  principal: RlsPrincipal,
) {
  if (!(await checkPermission(c, 'org.update_settings', { orgId }))) {
    throw simpleError('cannot_access_organization', 'You can\'t access this organization', { orgId })
  }

  if (!apikey) {
    return
  }

  const orgCheck = await apikeyHasOrgRightWithPolicy(c, apikey, orgId, principal)
  if (orgCheck.valid) {
    return
  }
  if (orgCheck.error === 'org_requires_expiring_key') {
    throw quickError(401, 'org_requires_expiring_key', 'This organization requires API keys with an expiration date. Please use a different key or update this key with an expiration date.')
  }
  throw simpleError('cannot_access_organization', 'You can\'t access this organization', { orgId })
}

function validateMaxExpirationDays(maxDays?: number | null) {
  if (maxDays === undefined || maxDays === null) {
    return
  }
  if (!Number.isInteger(maxDays) || maxDays < 1 || maxDays > 365) {
    throw simpleError('invalid_max_expiration_days', 'Maximum expiration days must be between 1 and 365')
  }
}

function normalizeRequiredEncryptionKey(requiredEncryptionKey?: string | null) {
  if (requiredEncryptionKey === undefined) {
    return undefined
  }
  const normalized = requiredEncryptionKey?.trim() ?? null
  return normalized === '' ? null : normalized
}

function validateRequiredEncryptionKey(requiredKey?: string | null) {
  const normalized = normalizeRequiredEncryptionKey(requiredKey)
  if (normalized === undefined || normalized === null) {
    return normalized
  }
  if (normalized.length !== 20 && normalized.length !== 21) {
    throw simpleError('invalid_required_encryption_key', 'Encryption key fingerprint must be 20 or 21 characters')
  }
  return normalized
}

function buildUpdateFields(
  body: OrganizationPutBody,
  sanitizedName?: string,
  allowedOrigins: string[] = [],
) {
  const updateFields: OrgUpdateFields = {}
  if (body.name !== undefined)
    updateFields.name = sanitizedName ?? body.name
  if (body.website !== undefined)
    updateFields.website = normalizeWebsiteUrl(body.website)
  if (body.logo !== undefined) {
    if (body.logo === '') {
      updateFields.logo = ''
    }
    else {
      const allowedLogo = resolveWritableImageValue(
        body.logo,
        { orgId: body.orgId },
        allowedOrigins,
      )
      if (!allowedLogo)
        throw simpleError('invalid_logo_path', 'Logo path must belong to this organization')
      updateFields.logo = allowedLogo
    }
  }
  if (body.management_email !== undefined)
    updateFields.management_email = body.management_email
  if (body.require_apikey_expiration !== undefined)
    updateFields.require_apikey_expiration = body.require_apikey_expiration
  if (body.max_apikey_expiration_days !== undefined)
    updateFields.max_apikey_expiration_days = body.max_apikey_expiration_days
  if (body.enforce_hashed_api_keys !== undefined)
    updateFields.enforce_hashed_api_keys = body.enforce_hashed_api_keys
  if (body.enforce_encrypted_bundles !== undefined)
    updateFields.enforce_encrypted_bundles = body.enforce_encrypted_bundles
  if (body.required_encryption_key !== undefined)
    updateFields.required_encryption_key = validateRequiredEncryptionKey(body.required_encryption_key)
  if (body.enforcing_2fa !== undefined)
    updateFields.enforcing_2fa = body.enforcing_2fa
  if (body.password_policy_config !== undefined)
    updateFields.password_policy_config = body.password_policy_config
  if (body.email_preferences !== undefined)
    updateFields.email_preferences = body.email_preferences
  return updateFields
}

async function sanitizeOrgNameForSync(
  c: Context<MiddlewareKeyVariables>,
  name: string,
) {
  // Direct SQL avoids Kong/PostgREST upstream flakes under parallel test load.
  const pgPool = await getPgClient(c)
  let client: PgTransactionClient | null = null
  try {
    client = await checkoutPgClient(pgPool) as PgTransactionClient
    const result = await client.query<ReyloRows['sanitizeOrgNameForSync']>(
      'SELECT public.strip_html($1) AS strip_html',
      [name],
    )
    const data = result.rows[0]?.strip_html
    if (data === null || data === undefined) {
      throw simpleError('cannot_update_org', 'Cannot update org', {
        error: 'cannot_sanitize_org_name',
      })
    }

    const sanitizedName = data.trim()
    if (!sanitizedName) {
      throw simpleError('invalid_body', 'Invalid body', {
        error: 'sanitized_name_empty',
      })
    }

    return sanitizedName
  }
  finally {
    releasePgClient(pgPool, client)
    await closeClient(c, pgPool)
  }
}

async function enforceSelf2faRequirement(authUserId: string, c: Context<MiddlewareKeyVariables>) {
  const pg = await getPgClient(c)
  let has2faEnabled: boolean | null | undefined
  try {
    const result = await pg.query<ReyloRows['enforceSelf2faRequirement']>(
      'SELECT public.has_2fa_enabled(user_id => $1::uuid) AS has_2fa_enabled',
      [authUserId],
    )
    has2faEnabled = result.rows[0]?.has_2fa_enabled
  }
  catch (error) {
    throw quickError(500, 'cannot_check_2fa', 'Cannot verify your 2FA status', { error: (error as Error).message })
  }
  finally {
    closeClient(c, pg)
  }
  if (!has2faEnabled) {
    throw simpleError('requires_2fa_to_enforce_2fa', 'You must enable 2FA before enforcing it for your organization')
  }
}

async function updateOrg(
  c: Context<MiddlewareKeyVariables>,
  auth: AuthInfo,
  orgId: string,
  updateFields: OrgUpdateFields,
  options?: { expectedCurrentName?: string, expectedCurrentFields?: OrgUpdateFields, replaceMergedColumns?: boolean },
) {
  let pgPool: Awaited<ReturnType<typeof getPgClient>> | null = null
  let dbClient: PgTransactionClient | null = null
  let transactionStarted = false
  let data: OrgRow | undefined
  try {
    pgPool = await getPgClient(c)
    dbClient = await checkoutPgClient(pgPool) as PgTransactionClient
    await beginWriteTransaction(dbClient)
    transactionStarted = true
    // Use the primary connection with the request role and claims so RLS and audit triggers remain authoritative.
    await applyRlsContext(dbClient, organizationUpdatePrincipal(c, auth))
    const { query, params } = buildOrganizationUpdateQuery(orgId, updateFields, options)
    data = (await dbClient.query<OrgRow>(query, params)).rows[0]
    await dbClient.query('COMMIT')
  }
  catch (error) {
    if (dbClient && transactionStarted) {
      try {
        await dbClient.query('ROLLBACK')
      }
      catch {
        // Keep the original database error as the response cause.
      }
    }
    throw simpleError('cannot_update_org', 'Cannot update org', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
  finally {
    releasePgClient(pgPool, dbClient)
    if (pgPool)
      await closeClient(c, pgPool)
  }

  if (!data) {
    throw simpleError('cannot_update_org', 'Cannot update org', {
      error: 'org_name_changed',
      orgId,
    })
  }

  return data
}

function buildRollbackFields(
  currentOrg: OrgRow,
  updateFields: OrgUpdateFields,
) {
  const rollbackFields: OrgUpdateFields = {}

  for (const key of Object.keys(updateFields) as Array<keyof OrgUpdateFields>) {
    rollbackFields[key] = currentOrg[key as keyof OrgRow] as never
  }

  return rollbackFields
}

function buildExpectedCurrentFields(
  currentOrg: OrgRow,
  updateFields: OrgUpdateFields,
) {
  const expectedCurrentFields: OrgUpdateFields = {}

  for (const key of Object.keys(updateFields) as Array<keyof OrgUpdateFields>) {
    expectedCurrentFields[key] = currentOrg[key as keyof OrgRow] as never
  }

  return expectedCurrentFields
}

async function getOrgForNameSync(
  c: Context<MiddlewareKeyVariables>,
  orgId: string,
): Promise<OrgRow> {
  // Direct SQL avoids Kong/PostgREST upstream flakes under parallel test load.
  const pgPool = await getPgClient(c)
  let client: PgTransactionClient | null = null
  try {
    client = await checkoutPgClient(pgPool) as PgTransactionClient
    const result = await client.query<OrgRow>(
      'SELECT * FROM public.orgs WHERE id = $1::uuid LIMIT 1',
      [orgId],
    )
    const data = result.rows[0]
    if (!data) {
      throw simpleError('cannot_get_org', 'Cannot get org', { error: 'org_not_found' })
    }
    return data
  }
  finally {
    releasePgClient(pgPool, client)
    await closeClient(c, pgPool)
  }
}

function getErrorDetail(error: unknown) {
  if (error instanceof HTTPException) {
    const httpErrorDetail = (error.cause as { moreInfo?: { error?: unknown } } | undefined)?.moreInfo?.error
    if (httpErrorDetail !== undefined)
      return httpErrorDetail
  }

  if (error instanceof Error)
    return error.message

  return error
}

export async function put(
  c: Context<MiddlewareKeyVariables>,
  bodyRaw: unknown,
  apikey: Database['public']['Tables']['apikeys']['Row'] | null | undefined,
): Promise<Response> {
  const body = parseOrganizationBody(bodyRaw)
  const auth = c.get('auth')
  if (!auth?.userId) {
    throw simpleError('cannot_access_organization', 'You can\'t access this organization', { orgId: body.orgId })
  }

  const principal = auth.authType === 'jwt' && auth.jwt
    ? authPrincipal(c, auth)
    : apikeyPrincipal(c, apikey?.key)
  const authUserId = auth.userId

  // Auth context is already set by middlewareAuth
  await ensureOrgAccess(c, apikey, body.orgId, principal)

  if (body.enforcing_2fa) {
    await enforceSelf2faRequirement(authUserId, c)
  }

  validateMaxExpirationDays(body.max_apikey_expiration_days)
  validateRequiredEncryptionKey(body.required_encryption_key)
  const sanitizedOrgName = body.name !== undefined
    ? await sanitizeOrgNameForSync(c, body.name)
    : undefined
  const updateFields = buildUpdateFields(body, sanitizedOrgName, getStorageAllowedOrigins(c))
  const shouldSyncStripeName = body.name !== undefined
  const currentOrg = shouldSyncStripeName
    ? await getOrgForNameSync(c, body.orgId)
    : null

  const dataOrg: Database['public']['Tables']['orgs']['Row'] = await updateOrg(c, auth, body.orgId, updateFields, {
    expectedCurrentName: shouldSyncStripeName ? currentOrg?.name : undefined,
  })

  const committedCustomerId = dataOrg.customer_id

  if (shouldSyncStripeName && currentOrg && committedCustomerId && !committedCustomerId.startsWith('pending_')) {
    try {
      await updateCustomerOrganizationName(c, committedCustomerId, dataOrg.name)
    }
    catch (stripeError) {
      const stripeCustomerName = await getStripeCustomerName(c, committedCustomerId)

      if (stripeCustomerName === dataOrg.name) {
        // Stripe can time out after persisting the update; don't roll back the DB in that case.
      }
      else if (stripeCustomerName !== undefined || isDeterministicStripeCustomerUpdateError(stripeError)) {
        const rollbackFields = buildRollbackFields(currentOrg, updateFields)

        try {
          await updateOrg(c, auth, body.orgId, rollbackFields, {
            expectedCurrentName: dataOrg.name,
            expectedCurrentFields: buildExpectedCurrentFields(dataOrg, updateFields),
            replaceMergedColumns: true,
          })
        }
        catch (rollbackError) {
          throw simpleError('cannot_update_org', 'Cannot update org', {
            error: getErrorDetail(stripeError),
            rollbackError: getErrorDetail(rollbackError),
          })
        }

        throw simpleError('cannot_update_org', 'Cannot update org', {
          error: getErrorDetail(stripeError),
        })
      }
      else {
        throw simpleError('cannot_update_org', 'Cannot update org', {
          error: getErrorDetail(stripeError),
          stripeSyncState: 'unknown',
        })
      }
    }
  }

  if (dataOrg.logo) {
    const signedLogo = await createSignedImageUrl(c, dataOrg.logo, { orgId: dataOrg.id })
    dataOrg.logo = signedLogo ?? null
  }

  return c.json({ status: 'Organization updated', id: dataOrg.id, data: dataOrg }, 200)
}
