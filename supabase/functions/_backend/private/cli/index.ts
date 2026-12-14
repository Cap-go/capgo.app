import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { PgQueryClient } from '../../utils/pg.ts'
import type { Permission } from '../../utils/rbac.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { Hono } from 'hono/tiny'
import { z } from 'zod'
import { versionedRoute } from '../../utils/api_version.ts'
import { parseBody, quickError, simpleError, useCors } from '../../utils/hono.ts'
import { middlewareKey } from '../../utils/hono_middleware.ts'
import { apikeyPrincipal, withRlsContext } from '../../utils/pg_rls.ts'
import { checkPermission, checkPermissionsBatch } from '../../utils/rbac.ts'
import { safeParseSchema } from '../../utils/schema_validation.ts'
import { MAX_MANIFEST_ENTRIES } from '../../utils/manifest_limits.ts'
import { isValidAppId } from '../../utils/utils.ts'
import {
  checkOrgMembers2faEnabled,
  checkOrgMembersPasswordPolicy,
  findAppOwnerOrgByAppId,
  getCliPlanStatusForApp,
  getCliPlanStatusForOrgAll,
  getCliPlanStatusForOrgUpload,
  getCliPreflightIdentity,
  getHas2faEnabled,
  getLatestCliBundle,
  getOrgCliWarnings,
  getRequestActorEmail,
  getRequestActorUserId,
  listCliChannelsPage,
  listCliManifestPage,
  listCliOrganizations,
  setCliBundlesDeleted,
} from '../queries.generated.ts'
import { uploadCliAppIcon } from './storage_icon.ts'

/**
 * CLI API. Every route dispatches on the `capgo_api` header (see versionedRoute):
 * a breaking change ships as a new version key while released CLIs keep theirs.
 * Routes are command-level: the backend owns permission / 2FA / plan rules and the
 * CLI only renders the outcome, so storage can change without a CLI release.
 */
const CLI_API_2025_10_01 = '2025-10-01'

// RBAC keys look like `scope.action`; unknown keys are simply denied by the RBAC check.
const permissionKeySchema = z.string().regex(/^[a-z]+\.[a-z_]+$/)

const orgIdQuerySchema = z.object({
  org_id: z.uuid(),
})

const organizationsQuerySchema = z.object({
  permission: permissionKeySchema.optional(),
})

const permissionsBodySchema = z.object({
  permissions: z.array(permissionKeySchema).min(1).max(20),
  org_id: z.uuid().optional(),
  app_id: z.string().min(1).optional(),
  channel_id: z.number().int().positive().optional(),
}).refine(body => body.org_id || body.app_id || body.channel_id, { message: 'org_id, app_id or channel_id is required' })

const preflightBodySchema = z.object({
  app_id: z.string().min(1).optional(),
  org_id: z.uuid().optional(),
  channel_id: z.number().int().positive().optional(),
  /** RBAC permission the command needs (scoped to channel, app or org). */
  permission: permissionKeySchema.optional(),
  /** Enforce org 2FA policy (default true). */
  check_2fa: z.boolean().optional(),
  /** Metered plan gate: `all` for usage commands, `upload` for storage-only. */
  plan: z.enum(['all', 'upload']).optional(),
  /** Return org CLI warnings targeted at this CLI version. */
  cli_version: z.string().min(1).optional(),
})

const appIdQuerySchema = z.object({
  app_id: z.string().min(1),
})

const channelsQuerySchema = z.object({
  app_id: z.string().min(1),
  name: z.string().min(1).optional(),
  linked_version_id: z.coerce.number().int().positive().optional(),
})

const CHANNELS_PAGE_SIZE = 1000
const CHANNELS_MAX_PAGES = 50

const MANIFEST_PAGE_SIZE = 1000
// MAX_MANIFEST_ENTRIES (10k) rows plus one page of headroom.
const MANIFEST_MAX_PAGES = Math.ceil(MAX_MANIFEST_ENTRIES / MANIFEST_PAGE_SIZE) + 1

const manifestQuerySchema = z.object({
  app_version_id: z.coerce.number().int().positive(),
})

const setBundlesDeletedBodySchema = z.object({
  app_id: z.string().min(1),
  names: z.array(z.string().min(1)).min(1).max(100),
  deleted: z.boolean(),
})

type CliContext = Context<MiddlewareKeyVariables>
type CallerClient = PgQueryClient

/** One transaction bound to the caller API key: RLS and RBAC RPC checks apply. */
function withCaller<T>(c: CliContext, run: (client: CallerClient) => Promise<T>): Promise<T> {
  return withRlsContext(c, apikeyPrincipal(c, c.get('capgkey') as string), client => run(client))
}

/** Statement result as supabase-js returned it: `{ data, error }` instead of a throw. */
async function settle<T>(query: Promise<T>): Promise<{ data: T, error: null } | { data: null, error: unknown }> {
  try {
    return { data: await query, error: null }
  }
  catch (error) {
    return { data: null, error }
  }
}

/** Validate selected query params; empty strings count as missing. */
function parseQuery<S extends z.ZodType>(c: CliContext, schema: S, keys: string[]): z.infer<S> {
  const raw = Object.fromEntries(keys.map(key => [key, c.req.query(key) || undefined]))
  const parsed = safeParseSchema(schema, raw)
  if (!parsed.success) {
    throw simpleError('invalid_query', 'Invalid query', { error: parsed.error })
  }
  return parsed.data
}

async function parseJson<S extends z.ZodType>(c: CliContext, schema: S): Promise<z.infer<S>> {
  const parsed = safeParseSchema(schema, await parseBody<unknown>(c))
  if (!parsed.success) {
    throw simpleError('invalid_body', 'Invalid body', { error: parsed.error })
  }
  return parsed.data
}

/** Unwrap a PostgREST result or throw the given Capgo error. */
function unwrap<T>(result: { data: T, error: unknown }, code: string, message: string): T {
  if (result.error) {
    throw simpleError(code, message, { error: result.error })
  }
  return result.data
}

/** The API key's user id, or null when the key does not resolve to a user. */
async function actorUserId(supabase: CallerClient): Promise<string | null> {
  const row = unwrap(await settle(getRequestActorUserId.run(supabase, {})), 'cannot_resolve_identity', 'Cannot resolve CLI identity')
  return row?.value || null
}

function invalidApikey() {
  return quickError(401, 'invalid_apikey', 'Invalid apikey or insufficient permissions')
}

type CliPlanAction = Database['public']['Enums']['action_type']
type CliPlanStatus = 'allowed' | 'billing_denied' | 'permission_denied'

// Bandwidth is unlimited on every plan, so it is never checked.
const ALL_PLAN_ACTIONS: CliPlanAction[] = ['mau', 'storage', 'build_time']

interface CliScope {
  org_id?: string
  app_id?: string
  channel_id?: number
}

function permissionScope(scope: CliScope) {
  return {
    ...(scope.org_id ? { orgId: scope.org_id } : {}),
    ...(scope.app_id ? { appId: scope.app_id } : {}),
    ...(scope.channel_id ? { channelId: scope.channel_id } : {}),
  }
}

function assertValidAppId(appId: string | undefined) {
  if (appId && !isValidAppId(appId))
    throw quickError(400, 'invalid_app_id', 'App ID must be a reverse domain string', { app_id: appId })
}

interface PlanCheck {
  status: CliPlanStatus
  /** Days left in an unpaid trial (no paid plan, no usage credits), else null. */
  trialDaysLeft: number | null
}

/**
 * App-scoped checks run with the caller key, so a denial there while the org-wide
 * check passes means the key cannot read app billing, not that the plan is exhausted.
 */
async function meteredPlanCheck(supabase: CallerClient, orgId: string, plan: 'all' | 'upload', appId?: string): Promise<PlanCheck> {
  const actions: CliPlanAction[] = plan === 'upload' ? ['storage'] : ALL_PLAN_ACTIONS
  const row = unwrap(
    await settle(
      appId
        ? getCliPlanStatusForApp.run(supabase, { orgId, actions, appId })
        : plan === 'all'
          ? getCliPlanStatusForOrgAll.run(supabase, { orgId })
          : getCliPlanStatusForOrgUpload.run(supabase, { orgId, actions }),
    ),
    'cannot_check_billing',
    'Cannot check org plan status',
  )
  const appAllowed = row?.app_allowed === true
  const orgAllowed = row?.org_allowed === true
  let status: CliPlanStatus
  if (appId)
    status = appAllowed ? 'allowed' : orgAllowed ? 'permission_denied' : 'billing_denied'
  else
    status = orgAllowed ? 'allowed' : 'billing_denied'
  if (status !== 'allowed')
    return { status, trialDaysLeft: null }
  const trialDays = row?.trial_days
  if (row?.is_paying === true || row?.has_credits === true || typeof trialDays !== 'number' || trialDays <= 0)
    return { status, trialDaysLeft: null }
  return { status, trialDaysLeft: trialDays }
}

interface PreflightIdentityRow {
  user_id: string | null
  rejected_2fa: boolean | null
  app: { app_id: string, owner_org: string } | null
}

async function preflightIdentity(supabase: CallerClient, body: CliPreflightBody): Promise<PreflightIdentityRow> {
  const row = unwrap(
    await settle(getCliPreflightIdentity.run(supabase, {
      appId: body.app_id ?? null,
      orgId: body.org_id ?? null,
      check2fa: body.check_2fa !== false,
    })),
    'cannot_resolve_identity',
    'Cannot resolve CLI identity',
  )
  return {
    user_id: row?.user_id || null,
    rejected_2fa: row?.rejected_2fa === true,
    app: (row?.app as { app_id: string, owner_org: string } | null) ?? null,
  }
}

async function visibleApp(supabase: CallerClient, appId: string) {
  return unwrap(
    await settle(findAppOwnerOrgByAppId.run(supabase, { appId })),
    'cannot_get_app',
    'Cannot get app',
  )
}

async function cliWarnings(supabase: CallerClient, orgId: string, cliVersion: string): Promise<unknown[]> {
  const row = unwrap(
    await settle(getOrgCliWarnings.run(supabase, { orgId, cliVersion })),
    'cannot_get_cli_warnings',
    'Cannot get CLI warnings',
  )
  return Array.isArray(row?.value) ? row.value : []
}

export const app = new Hono<MiddlewareKeyVariables>()

app.use('*', useCors)

app.get('/identity', middlewareKey(), versionedRoute<CliContext>({
  [CLI_API_2025_10_01]: async (c) => {
    const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
    const { userId, email, has2fa } = await withCaller(c, async (supabase) => {
      const userId = await actorUserId(supabase)
      if (!userId)
        return invalidApikey()

      const [emailResult, has2faResult] = await Promise.all([
        settle(getRequestActorEmail.run(supabase, {})),
        settle(getHas2faEnabled.run(supabase, {})),
      ])
      const email = unwrap(emailResult, 'cannot_resolve_identity_email', 'Cannot resolve CLI identity email')?.value ?? null
      const has2fa = unwrap(has2faResult, 'cannot_resolve_identity_2fa', 'Cannot resolve CLI identity 2FA status')?.value ?? null
      return { userId, email, has2fa }
    })

    return c.json({
      userId,
      email: email ?? null,
      has2fa: has2fa === true,
      apikey_id: apikey.id,
    })
  },
}))

app.get('/organizations', middlewareKey(), versionedRoute<CliContext>({
  [CLI_API_2025_10_01]: async (c) => {
    const { permission } = parseQuery(c, organizationsQuerySchema, ['permission'])
    const organizations = await withCaller(c, async (supabase) => {
      if (!(await actorUserId(supabase)))
        return invalidApikey()

      // PostgREST capped RPC results at max_rows (1000).
      const rows = unwrap(await settle(listCliOrganizations.run(supabase, {})), 'cannot_list_organizations', 'Cannot list organizations') ?? []
      return rows.map(row => ({
        ...row,
        app_count: row.app_count === null ? null : Number(row.app_count),
        credit_available: row.credit_available === null ? null : Number(row.credit_available),
        credit_total: row.credit_total === null ? null : Number(row.credit_total),
      }))
    })
    if (!permission)
      return c.json(organizations as unknown)

    // `allowed` tells the CLI which orgs the key may use for this command.
    // One pooled client and one batched statement for every org.
    const allowed = await checkPermissionsBatch(c, organizations.map(org => ({
      permission: permission as Permission,
      scope: { orgId: org.gid ?? '' },
    })))
    const rows = organizations.map((org, idx) => ({ ...org, allowed: allowed[idx] }))
    return c.json(rows)
  },
}))

app.post('/permissions', middlewareKey(), versionedRoute<CliContext>({
  [CLI_API_2025_10_01]: async (c) => {
    const body = await parseJson(c, permissionsBodySchema)
    assertValidAppId(body.app_id)
    const scope = permissionScope(body)
    const permissions = [...new Set(body.permissions)]
    const allowed = await checkPermissionsBatch(c, permissions.map(permission => ({
      permission: permission as Permission,
      scope,
    })))
    const entries = permissions.map((permission, idx) => [permission, allowed[idx]] as const)
    return c.json({ permissions: Object.fromEntries(entries) })
  },
}))

export type CliPreflightBody = z.infer<typeof preflightBodySchema>

export interface CliPreflightResult {
  user_id: string
  org_id: string | null
  app_id: string | null
  trial_days_left: number | null
  warnings: unknown[]
}

/** Shared by the CLI preflight route and server-side flows (bundle upload sessions); failures throw typed errors. */
export async function runCliPreflight(c: CliContext, body: CliPreflightBody): Promise<CliPreflightResult> {
  assertValidAppId(body.app_id)
  return withCaller(c, supabase => runCliPreflightAsCaller(c, supabase, body))
}

async function runCliPreflightAsCaller(c: CliContext, supabase: CallerClient, body: CliPreflightBody): Promise<CliPreflightResult> {
  const identity = await preflightIdentity(supabase, body)
  const userId = identity.user_id
  if (!userId)
    return invalidApikey()

  // 2FA first: a key blocked by org policy learns nothing else about the app.
  if (identity.rejected_2fa) {
    return quickError(403, '2fa_required', 'Two-factor authentication is required by this organization', {
      app_id: body.app_id ?? null,
      org_id: body.org_id ?? null,
    })
  }

  // Only app-scoped permission and plan checks need the app row. Channel-scoped keys
  // may not see it (their channel permission decides), and a 2FA-only check must
  // not turn into an app visibility check.
  const channelScoped = body.channel_id !== undefined && body.permission?.startsWith('channel.') === true
  const needsApp = !channelScoped && (body.permission !== undefined || body.plan !== undefined)
  const appRow = body.app_id ? identity.app : null
  if (body.app_id && !appRow && needsApp)
    return quickError(404, 'app_not_found', 'App not found', { app_id: body.app_id })
  const orgId = body.org_id ?? appRow?.owner_org ?? null

  // The RBAC check needs the service role, so it runs on its own pooled connection
  // while the caller transaction reads plan status and warnings. Results are still
  // applied in the original order, so the first failing step decides the response.
  const plan = body.plan
  const [permissionResult, callerResult] = await Promise.all([
    body.permission ? settle(checkPermission(c, body.permission as Permission, permissionScope(body))) : null,
    // Each step is settled, so this never rejects; errors are rethrown below in order.
    (async () => {
      const planCheck = plan && orgId ? await settle(meteredPlanCheck(supabase, orgId, plan, body.app_id)) : null
      const allowed = !plan || planCheck?.data?.status === 'allowed'
      const warnings = allowed && body.cli_version && orgId ? await settle(cliWarnings(supabase, orgId, body.cli_version)) : null
      return { planCheck, warnings }
    })(),
  ])

  if (permissionResult) {
    if (permissionResult.error)
      throw permissionResult.error
    if (!permissionResult.data) {
      return quickError(403, 'permission_denied', `Missing permission ${body.permission}`, {
        permission: body.permission,
        app_id: body.app_id ?? null,
        org_id: body.org_id ?? null,
        channel_id: body.channel_id ?? null,
      })
    }
  }
  const { planCheck, warnings } = callerResult

  let trialDaysLeft: number | null = null
  if (plan) {
    if (!orgId)
      return quickError(404, 'app_not_found', 'App not found', { app_id: body.app_id ?? null })
    if (planCheck?.error)
      throw planCheck.error
    const { status, trialDaysLeft: daysLeft } = planCheck!.data!
    if (status === 'permission_denied')
      return quickError(403, 'plan_permission_denied', 'The API key cannot read plan usage for this app', { org_id: orgId, app_id: body.app_id ?? null })
    if (status === 'billing_denied')
      return quickError(402, 'plan_upgrade_required', 'Plan upgrade required', { org_id: orgId, plan })
    trialDaysLeft = daysLeft
  }

  if (warnings?.error)
    throw warnings.error

  return {
    user_id: userId,
    org_id: orgId,
    app_id: appRow?.app_id ?? null,
    trial_days_left: trialDaysLeft,
    warnings: warnings?.data ?? [],
  }
}

/**
 * One call per CLI command before it acts: 2FA policy, app visibility, RBAC
 * permission, metered plan and org CLI warnings. Failures are typed errors
 * (`2fa_required`, `app_not_found`, `permission_denied`, `plan_upgrade_required`,
 * `plan_permission_denied`); success carries what the CLI needs to continue.
 */
app.post('/preflight', middlewareKey(), versionedRoute<CliContext>({
  [CLI_API_2025_10_01]: async (c) => {
    const body = await parseJson(c, preflightBodySchema)
    // Json[] is recursive in generated Supabase types; avoid deep Hono json() inference.
    return c.json(await runCliPreflight(c, body) as unknown)
  },
}))

app.get('/members/2fa-status', middlewareKey(), versionedRoute<CliContext>({
  [CLI_API_2025_10_01]: async (c) => {
    const { org_id: orgId } = parseQuery(c, orgIdQuerySchema, ['org_id'])
    const data = unwrap(await withCaller(c, client => settle(checkOrgMembers2faEnabled.run(client, { orgId }))), 'cannot_check_members_2fa', 'Cannot check org members 2FA status')
    return c.json(data ?? [])
  },
}))

app.get('/members/password-policy', middlewareKey(), versionedRoute<CliContext>({
  [CLI_API_2025_10_01]: async (c) => {
    const { org_id: orgId } = parseQuery(c, orgIdQuerySchema, ['org_id'])
    const data = unwrap(await withCaller(c, client => settle(checkOrgMembersPasswordPolicy.run(client, { orgId }))), 'cannot_check_members_password_policy', 'Cannot check org members password policy')
    return c.json(data ?? [])
  },
}))

app.post('/storage/icon', middlewareKey(), versionedRoute<CliContext>({
  [CLI_API_2025_10_01]: async (c) => {
    const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
    return uploadCliAppIcon(c, apikey)
  },
}))

app.get('/apps/visible', middlewareKey(), versionedRoute<CliContext>({
  [CLI_API_2025_10_01]: async (c) => {
    const { app_id: appId } = parseQuery(c, appIdQuerySchema, ['app_id'])
    const data = await withCaller(c, client => visibleApp(client, appId))

    return c.json({ visible: !!data, app_id: data?.app_id ?? null, owner_org: data?.owner_org ?? null })
  },
}))

app.get('/channels', middlewareKey(), versionedRoute<CliContext>({
  [CLI_API_2025_10_01]: async (c) => {
    const { app_id: appId, name, linked_version_id: linkedVersionId } = parseQuery(c, channelsQuerySchema, ['app_id', 'name', 'linked_version_id'])
    const rows = await withCaller(c, async (supabase) => {
      const rows: unknown[] = []
      // Page like the PostgREST version (1000 rows per response) so callers never see a truncated list.
      // One probe page past the cap: fail loudly instead of returning a silently truncated list.
      for (let page = 0; page <= CHANNELS_MAX_PAGES; page++) {
        const from = page * CHANNELS_PAGE_SIZE
        const rawData = unwrap(await settle(listCliChannelsPage.run(supabase, {
          appId,
          name: name ?? null,
          linkedVersionId: linkedVersionId ?? null,
          limit: CHANNELS_PAGE_SIZE,
          offset: from,
        })), 'cannot_get_channels', 'Cannot get channels') ?? []
        const data = rawData.map(row => ({
          ...row,
          id: Number(row.id),
          version: row.version === null ? null : Number(row.version),
          rollout_version: row.rollout_version === null ? null : Number(row.rollout_version),
          auto_pause_confidence: Number(row.auto_pause_confidence),
        }))
        if (page === CHANNELS_MAX_PAGES) {
          if (data.length > 0)
            throw simpleError('too_many_channels', 'Too many channels to list', { app_id: appId, limit: CHANNELS_MAX_PAGES * CHANNELS_PAGE_SIZE })
          break
        }
        rows.push(...data)
        if (data.length < CHANNELS_PAGE_SIZE)
          break
      }
      return rows
    })

    return c.json(rows)
  },
}))

app.get('/bundles/latest', middlewareKey(), versionedRoute<CliContext>({
  [CLI_API_2025_10_01]: async (c) => {
    const { app_id: appId } = parseQuery(c, appIdQuerySchema, ['app_id'])
    // Includes deleted bundles: callers use this for version name occupancy.
    const data = unwrap(await withCaller(c, client => settle(getLatestCliBundle.run(client, { appId }))), 'cannot_get_bundle', 'Cannot get latest bundle')

    return c.json(data ? { ...data, id: Number(data.id) } : null)
  },
}))

app.post('/bundles/deleted', middlewareKey(), versionedRoute<CliContext>({
  [CLI_API_2025_10_01]: async (c) => {
    const body = await parseJson(c, setBundlesDeletedBodySchema)
    // Soft-delete / restore without the channel-link guard of DELETE /bundle:
    // channel cleanup soft-deletes linked bundles before the channel is removed.
    const data = unwrap(await withCaller(c, client => settle(setCliBundlesDeleted.run(client, {
      deleted: body.deleted,
      appId: body.app_id,
      previousDeleted: !body.deleted,
      names: body.names,
    }))), 'cannot_update_bundle', 'Cannot update bundle deleted state')

    return c.json({ updated: (data ?? []).map(row => row.name) })
  },
}))

app.get('/manifest', middlewareKey(), versionedRoute<CliContext>({
  [CLI_API_2025_10_01]: async (c) => {
    const { app_version_id: appVersionId } = parseQuery(c, manifestQuerySchema, ['app_version_id'])
    const rows = await withCaller(c, async (supabase) => {
      const rows: { file_name: string | null, file_hash: string | null }[] = []
      // A bundle can hold up to MAX_MANIFEST_ENTRIES files: page explicitly (1000 rows, as
      // PostgREST capped responses) so large bundles are never silently truncated.
      for (let page = 0; page < MANIFEST_MAX_PAGES; page++) {
        const from = page * MANIFEST_PAGE_SIZE
        const data = unwrap(await settle(listCliManifestPage.run(supabase, {
          appVersionId,
          limit: MANIFEST_PAGE_SIZE,
          offset: from,
        })), 'cannot_get_manifest', 'Cannot get manifest') ?? []
        rows.push(...data)
        if (data.length < MANIFEST_PAGE_SIZE)
          return rows
      }
      return null
    })
    if (rows)
      return c.json(rows)

    // Every page came back full: more rows than any valid bundle can hold. Fail loudly
    // rather than return a silently truncated manifest.
    return quickError(500, 'manifest_too_large', 'Manifest exceeds the maximum number of entries', { app_version_id: appVersionId, max: MAX_MANIFEST_ENTRIES })
  },
}))
