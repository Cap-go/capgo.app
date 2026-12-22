import type { PostgresClient } from 'reylo'
import type { CreateBindingParams } from '../../private/role_bindings.ts'
import type { Database } from '../../utils/supabase.types.ts'
import type { ClientBindingInput } from './scope.ts'
import { createRoleBindingBatchCache, createRoleBindingForPrincipal, lockRbacOrgs, prefetchRolesForBindings } from '../../private/role_bindings.ts'
import { getErrorStatus } from '../../utils/errors.ts'
import { honoFactory, parseBody, quickError, simpleError } from '../../utils/hono.ts'
import { middlewareAuth } from '../../utils/hono_middleware.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import { closeClient, getPgExecutor, getPgClient } from '../../utils/pg.ts'
import { normalizePgUuid, requireOrgBillingActive, requireOrgsBillingActive, withServicePg } from '../../utils/org_billing_gate.ts'
import { checkPermissionsBatchPg, getRequestApikeyString } from '../../utils/rbac.ts'
import { assertExpirationMatchesOrgPolicies, validateExpirationDate } from '../../utils/supabase.ts'
import { isStripeConfigured } from '../../utils/utils.ts'
import {
  insertApikey,
  listAppsByUuids,
  listOrgApikeyExpirationPolicies,
} from '../app_queries.generated.ts'
import { parseApiKeyGlobalPermissions, replaceApiKeyGlobalPermissions, validateApiKeyGlobalPermissionsForBindings } from './global_permissions.ts'
import { assertApiKeyManagerCanAssignBindings, ensureApiKeyManagementAllowed, requireApiKeyManagementAuth, requireJwtMfaForPrivilegedAction, sanitizeClientBindings } from './scope.ts'

type BindingInput = ClientBindingInput
type ApiKeyRow = Database['public']['Tables']['apikeys']['Row']

type QueryExecutor = PostgresClient

interface CreateApiKeyRecordParams {
  userId: string
  name: string
  expiresAt: string | null
  isHashed: boolean
}

const app = honoFactory.createApp()

async function createApiKeyRecord(
  db: QueryExecutor,
  params: CreateApiKeyRecordParams,
): Promise<ApiKeyRow> {
  const plainKey = `capgo_${crypto.randomUUID()}`
  const inserted = await insertApikey.run(db, {
    userId: params.userId,
    isHashed: params.isHashed,
    plainKey,
    name: params.name,
    expiresAt: params.expiresAt ? new Date(params.expiresAt).toISOString() : null,
  })

  if (!inserted) {
    throw new Error('API key insert returned no rows')
  }

  return {
    ...inserted,
    id: Number(inserted.id),
    key: plainKey,
  } as ApiKeyRow
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// org.manage_apikeys allows any binding in the org. Without it, app owners
// (app.manage_apikeys, granted to app_admin) may still issue keys whose
// bindings are limited to their own apps or channels.
async function assertCanManageApiKeyBindingsPg(
  c: Parameters<typeof checkPermissionsBatchPg>[0],
  pgSession: ReturnType<typeof getPgExecutor>,
  userId: string,
  apikeyString: string | null,
  bindings: BindingInput[],
): Promise<void> {
  // 1) org.manage_apikeys for every distinct org, in one statement.
  const orgIds = [...new Set(bindings.map(binding => binding.org_id))]
  const orgAllowed = await checkPermissionsBatchPg(
    c,
    orgIds.map(orgId => ({ permission: 'org.manage_apikeys' as const, scope: { orgId } })),
    pgSession,
    userId,
    apikeyString,
  )
  const canManageOrg = new Map(orgIds.map((orgId, idx) => [orgId, orgAllowed[idx] === true]))

  // 2) Resolve every app the remaining app/channel bindings point at, in one query.
  const appFallbackBindings = bindings.filter(binding => !canManageOrg.get(binding.org_id)
    && binding.scope_type !== 'org'
    && !!binding.app_id
    && UUID_REGEX.test(binding.app_id))
  const appUuids = [...new Set(appFallbackBindings.map(binding => binding.app_id as string))]
  const appIdByUuidAndOrg = new Map<string, string>()
  if (appUuids.length > 0) {
    const apps = await listAppsByUuids.run(pgSession, { appUuids })
    for (const app of apps)
      appIdByUuidAndOrg.set(`${app.id.toLowerCase()}|${app.owner_org.toLowerCase()}`, app.app_id)
  }
  const appKey = (binding: BindingInput) => `${(binding.app_id as string).toLowerCase()}|${binding.org_id.toLowerCase()}`

  // 3) app.manage_apikeys for every distinct (org, app) pair, in one statement.
  const appChecks = [...new Map(appFallbackBindings
    .map(binding => ({ orgId: binding.org_id, appId: appIdByUuidAndOrg.get(appKey(binding)) }))
    .filter((check): check is { orgId: string, appId: string } => !!check.appId)
    .map(check => [`${check.orgId}|${check.appId}`, check] as const)).values()]
  const appAllowed = await checkPermissionsBatchPg(
    c,
    appChecks.map(scope => ({ permission: 'app.manage_apikeys' as const, scope })),
    pgSession,
    userId,
    apikeyString,
  )
  const canManageApp = new Map(appChecks.map((check, idx) => [`${check.orgId}|${check.appId}`, appAllowed[idx] === true]))

  // 4) Same decision and error, in binding order, as the per-binding checks.
  for (const binding of bindings) {
    const orgId = binding.org_id
    if (canManageOrg.get(orgId))
      continue

    if (binding.scope_type !== 'org' && binding.app_id && UUID_REGEX.test(binding.app_id)) {
      const appId = appIdByUuidAndOrg.get(appKey(binding))
      if (appId && canManageApp.get(`${orgId}|${appId}`))
        continue
    }

    throw quickError(403, 'forbidden_binding', `Forbidden - API key management rights required for org ${orgId}`)
  }
}

async function assertExpirationMatchesOrgPoliciesPg(
  db: QueryExecutor,
  orgIds: string[],
  expiresAt: string | null,
): Promise<void> {
  if (orgIds.length === 0) {
    return
  }

  const rows = await listOrgApikeyExpirationPolicies.run(db, { orgIds })

  assertExpirationMatchesOrgPolicies(rows, expiresAt)
}

app.post('/', middlewareAuth(), async (c) => {
  const startedAt = Date.now()
  const auth = requireApiKeyManagementAuth(c, 'not_authorized', 'API key management requires authentication')
  if (auth.authType !== 'jwt' || !auth.userId) {
    if (auth.authType === 'apikey') {
      throw simpleError('cannot_create_apikey', 'API keys cannot create other API keys')
    }
    throw simpleError('not_authorized', 'Only user sessions can create API keys')
  }

  await requireJwtMfaForPrivilegedAction(c, auth)

  const authApikey = c.get('apikey') as ApiKeyRow | undefined
  await ensureApiKeyManagementAllowed(c, auth, authApikey, 'cannot_create_apikey')

  const body = await parseBody<any>(c)

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const expiresAt = body.expires_at ?? null
  const isHashed = body.hashed === true

  // Validate and parse bindings array
  if (body.bindings !== undefined && !Array.isArray(body.bindings)) {
    throw simpleError('invalid_bindings', 'bindings must be an array')
  }
  const bindings: BindingInput[] = Array.isArray(body.bindings) ? sanitizeClientBindings(body.bindings) : []

  const hasBindings = bindings.length > 0

  if (!name) {
    throw simpleError('name_is_required', 'Name is required')
  }
  if (!hasBindings) {
    throw simpleError('bindings_required', 'API key bindings are required')
  }

  // Validate expiration date format (throws if invalid) and normalize to ISO-8601 UTC
  // so Reylo's strict timestamptz parameter check accepts date-only inputs like "2030-01-01".
  validateExpirationDate(expiresAt)
  const normalizedExpiresAt = expiresAt ? new Date(expiresAt).toISOString() : null

  const resolvedBindings = bindings
  const globalPermissions = parseApiKeyGlobalPermissions(body.global_permissions, c.get('requestId')) ?? []
  validateApiKeyGlobalPermissionsForBindings(globalPermissions, resolvedBindings, c.get('requestId'))

  const allOrgIds = [...new Set(resolvedBindings.map(binding => binding.org_id))]
  // Paywall (no-op without Stripe). Check app-scoped targets too so app-only admins
  // (app.manage_apikeys without org.manage_apikeys) cannot issue keys in unpaid orgs,
  // while unauthorized callers still see no billing oracle before forbidden_binding.
  if (isStripeConfigured(c)) {
    const requestedAppPairs = resolvedBindings.flatMap((binding) => {
      if (binding.scope_type === 'org')
        return []
      const appUuid = normalizePgUuid(binding.app_id)
      const orgId = normalizePgUuid(binding.org_id)
      return appUuid && orgId ? [{ appUuid, orgId }] : []
    })
    const appUuids = [...new Set(requestedAppPairs.map(pair => pair.appUuid))]
    if (appUuids.length > 0) {
      const apps = await withServicePg(c, pg => listAppsByUuids.run(pg, { appUuids }))
      const appIdByUuidAndOrg = new Map(apps.map(app => [`${app.id.toLowerCase()}|${app.owner_org.toLowerCase()}`, app.app_id]))
      const targetAppIds = [...new Set(requestedAppPairs
        .map(pair => appIdByUuidAndOrg.get(`${pair.appUuid}|${pair.orgId}`))
        .filter((appId): appId is string => !!appId))]
      for (const appId of targetAppIds)
        await requireOrgBillingActive(c, { appId })
    }
    await requireOrgsBillingActive(c, allOrgIds, auth.userId)
  }

  let apikeyData: ApiKeyRow | null = null

  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)
    const createdBindings: unknown[] = []
    const callerPrincipalId = auth.userId

    await pgSession.transaction(async (tx) => {
      const txPgSession = tx as unknown as ReturnType<typeof getPgExecutor>
      await lockRbacOrgs(txPgSession, allOrgIds)

      const apikeyString = auth.apikey?.key ?? c.get('capgkey') ?? null
      await assertCanManageApiKeyBindingsPg(c, txPgSession, auth.userId, apikeyString, resolvedBindings)
      await assertApiKeyManagerCanAssignBindings(c, auth, resolvedBindings, txPgSession)
      await assertExpirationMatchesOrgPoliciesPg(tx, allOrgIds, normalizedExpiresAt)

      apikeyData = await createApiKeyRecord(tx, {
        userId: auth.userId,
        name,
        expiresAt: normalizedExpiresAt,
        isHashed,
      })

      if (!apikeyData.rbac_id) {
        throw new Error('Created API key is missing rbac_id')
      }

      // Resolve every role once for the whole binding set.
      const batchCache = createRoleBindingBatchCache()
      await prefetchRolesForBindings(txPgSession, batchCache, resolvedBindings.map(binding => binding.role_name))

      for (const binding of resolvedBindings) {
        const bindingParams: CreateBindingParams = {
          principal_type: 'apikey',
          principal_id: apikeyData.rbac_id,
          role_name: binding.role_name,
          scope_type: binding.scope_type,
          org_id: binding.org_id,
          app_id: binding.app_id,
          channel_id: binding.channel_id,
          reason: binding.reason,
        }
        const result = await createRoleBindingForPrincipal(
          txPgSession,
          bindingParams,
          auth.userId,
          'jwt',
          callerPrincipalId,
          {
            skipOrgLock: true,
            skipPrincipalValidation: true,
            batchCache,
            callerApikey: getRequestApikeyString(c),
          },
        )

        if (!result.ok) {
          cloudlogErr({
            requestId: c.get('requestId'),
            message: 'apikey_binding_failed',
            binding,
            error: result.error,
          })
          throw quickError(result.status, 'binding_failed', result.error)
        }

        createdBindings.push(result.data)
      }

      if (globalPermissions.length > 0) {
        await replaceApiKeyGlobalPermissions(tx, apikeyData.rbac_id, globalPermissions, auth.userId)
      }
    })

    cloudlog({
      requestId: c.get('requestId'),
      message: 'apikey_bindings_created',
      apikeyId: (apikeyData as ApiKeyRow | null)?.id,
      bindingsCount: createdBindings.length,
      durationMs: Date.now() - startedAt,
    })
  }
  catch (error: unknown) {
    if (getErrorStatus(error)) {
      throw error
    }
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'apikey_bindings_unexpected_error',
      error,
    })
    throw simpleError('binding_creation_failed', 'Failed to create role bindings for the API key')
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }

  if (!apikeyData) {
    throw simpleError('binding_creation_failed', 'Failed to create role bindings for the API key')
  }

  return c.json({
    ...(apikeyData as ApiKeyRow as Record<string, unknown>),
    global_permissions: globalPermissions,
  })
})

export default app
