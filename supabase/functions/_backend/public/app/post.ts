import type { Context } from 'hono'
import type { JsonInput } from 'reylo'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { getOrCreateUserABTests } from '../../utils/ab_tests.ts'
import { addAppCreatorToOnboarding, resolveAppCreatorEmail } from '../../utils/app_creator.ts'
import { markAppOnboardingLogin } from '../../utils/app_onboarding_login.ts'
import { applyAppOnboardingPatch, isAppOnboardingSource } from '../../utils/appOnboarding.ts'
import { quickError, simpleError } from '../../utils/hono.ts'
import { cloudlogErr, serializeError } from '../../utils/logging.ts'
import { closeClient, getPgClient, logPgError } from '../../utils/pg.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { createSignedImageUrl, getStorageAllowedOrigins, resolveWritableImageValue } from '../../utils/storage.ts'
import { isValidAppIdByteLength } from '../../plugin_runtime/utils/analyticsEngineWrite.ts'
import { backgroundTask, canRunInBackground, isValidAppId } from '../../utils/utils.ts'
import { getUserEmailById } from '../../utils/shared_queries/lookups.ts'
import { createAppWithCreatorBinding } from '../app_queries.generated.ts'
import { autoSaveStoreListings } from './store_listing_lookup.ts'

export interface CreateApp {
  app_id: string
  name: string
  owner_org: string
  icon?: string
  need_onboarding?: boolean
  created_from_onboarding?: boolean
  existing_app?: boolean
  ios_store_url?: string
  android_store_url?: string
  /**
   * Look up the App Store / Google Play listing by app ID and save exact matches
   * in the background. Defaults to true; clients that ask the user to confirm
   * the detected listing themselves (CLI >= this release) send false.
   */
  detect_store_urls?: boolean
  onboarding?: {
    source?: string
  }
}

export async function post(c: Context<MiddlewareKeyVariables>, body: CreateApp): Promise<Response> {
  const auth = c.get('auth')
  if (!auth?.userId) {
    throw quickError(401, 'not_authenticated', 'Not authenticated')
  }

  const appId = typeof body.app_id === 'string' ? body.app_id.trim() : ''
  const appName = typeof body.name === 'string' ? body.name.trim() : ''
  const ownerOrg = typeof body.owner_org === 'string' ? body.owner_org.trim() : ''

  if (!appId) {
    throw simpleError('missing_app_id', 'Missing app_id', { body })
  }
  if (!isValidAppId(appId)) {
    throw simpleError('invalid_app_id', 'App ID must be a reverse domain string', { app_id: appId })
  }
  if (!isValidAppIdByteLength(appId)) {
    throw simpleError('invalid_app_id', 'App ID must be at most 93 bytes for analytics storage', { app_id: appId })
  }
  if (!appName) {
    throw simpleError('missing_name', 'Missing name', { body })
  }
  if (!ownerOrg) {
    throw quickError(400, 'missing_owner_org', 'Missing owner_org', { body })
  }

  // Check if the user is allowed to create an app in this organization (auth context set by middlewareKey)
  if (!(await checkPermission(c, 'org.create_app', { orgId: ownerOrg }))) {
    throw quickError(403, 'cannot_access_organization', 'You can\'t access this organization', { org_id: ownerOrg })
  }

  let normalizedIcon: string | null = null
  if (body.icon) {
    normalizedIcon = resolveWritableImageValue(
      body.icon,
      { orgId: ownerOrg, appId },
      getStorageAllowedOrigins(c),
    )
  }
  if (body.icon && !normalizedIcon)
    throw simpleError('invalid_icon_path', 'Icon path must belong to this app organization')
  // Ensure intent-gated assignment also exists for apps created outside the wizard.
  await getOrCreateUserABTests(c, auth.userId)
  let pgClient
  let data: Database['public']['Tables']['apps']['Row'] | undefined
  try {
    pgClient = await getPgClient(c)
    const storedCreator = auth.claims?.email
      ? undefined
      : await getUserEmailById(pgClient, auth.userId)
    const creatorEmail = resolveAppCreatorEmail(auth.claims?.email, storedCreator ?? undefined)
    if (!creatorEmail)
      throw new Error(`Cannot resolve email for app creator ${auth.userId}`)

    const dataInsert = {
      owner_org: ownerOrg,
      app_id: appId,
      icon_url: normalizedIcon ?? '',
      name: appName,
      retention: 2592000,
      default_upload_channel: 'dev',
      need_onboarding: body.need_onboarding ?? false,
      // Keep CLI init metrics independent from pending web-onboarding apps.
      created_from_onboarding: body.created_from_onboarding ?? body.need_onboarding ?? false,
      existing_app: body.existing_app ?? false,
      ios_store_url: body.ios_store_url ?? null,
      android_store_url: body.android_store_url ?? null,
      onboarding: applyAppOnboardingPatch(addAppCreatorToOnboarding({}, auth.userId, creatorEmail), {
        source: isAppOnboardingSource(body.onboarding?.source) ? body.onboarding.source : 'manual',
      }),
    }
    // The creator becomes app_admin of the new app when their org role does
    // not already let them administer every app (e.g. org_member, which can
    // create apps). Same statement, so the app never exists without it.
    const createdRow = await createAppWithCreatorBinding.run(pgClient, {
      creatorUserId: auth.userId,
      ownerOrg: dataInsert.owner_org,
      appId: dataInsert.app_id,
      iconUrl: dataInsert.icon_url,
      name: dataInsert.name,
      retention: dataInsert.retention,
      defaultUploadChannel: dataInsert.default_upload_channel,
      needOnboarding: dataInsert.need_onboarding,
      createdFromOnboarding: dataInsert.created_from_onboarding,
      existingApp: dataInsert.existing_app,
      iosStoreUrl: dataInsert.ios_store_url,
      androidStoreUrl: dataInsert.android_store_url,
      onboarding: dataInsert.onboarding as unknown as JsonInput,
    })
    data = createdRow
      ? {
          ...createdRow,
          retention: Number(createdRow.retention),
          channel_device_count: Number(createdRow.channel_device_count),
          manifest_bundle_count: Number(createdRow.manifest_bundle_count),
          build_timeout_seconds: Number(createdRow.build_timeout_seconds),
          rollout_channel_count: Number(createdRow.rollout_channel_count),
        } as unknown as Database['public']['Tables']['apps']['Row']
      : undefined
  }
  catch (error) {
    const pgError = error as { code?: string, constraint?: string, detail?: string, message?: string }
    logPgError(c, 'create_app', error)
    if (pgError.code === '23505') {
      // Intentionally expose duplicate app_id conflicts for this user-facing path.
      // The onboarding UI uses the 409 to suggest alternatives immediately, and
      // the oracle risk is acceptable here because app IDs are public identifiers
      // and the caller already needs organization write access to reach this code.
      throw quickError(409, 'app_id_already_exists', 'App ID already exists', {
        app_id: appId,
        constraint: pgError.constraint,
        detail: pgError.detail,
      })
    }
    throw simpleError('cannot_create_app', 'Cannot create app', { error: (error as Error)?.message })
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }

  if (!data) {
    throw simpleError('cannot_read_app', 'Cannot read created app')
  }

  // The CLI/MCP logs in before the app exists, so its login event had no checklist to mark.
  // Only callers that identify as the CLI, MCP or an AI agent count; plain API use does not.
  const onboardingSource = body.onboarding?.source
  if (auth.authType === 'apikey' && (onboardingSource === 'cli' || onboardingSource === 'mcp' || onboardingSource === 'ai')) {
    try {
      await markAppOnboardingLogin(c, onboardingSource)
    }
    catch (error) {
      // The app is already created; never turn checklist tracking into a failed request.
      cloudlogErr({ requestId: c.get('requestId'), message: 'app create onboarding login marker failed', error: serializeError(error) })
    }
  }

  // Learn which store listing belongs to the app without slowing app creation.
  // Where background work would block the response (local dev, tests, a
  // runtime without waitUntil), skip it: detection is optional.
  if (body.detect_store_urls !== false
    && canRunInBackground(c)
    && (!data.ios_store_url || !data.android_store_url)) {
    const createdAppId = data.app_id
    await backgroundTask(c, autoSaveStoreListings(c, createdAppId).catch((error) => {
      cloudlogErr({ requestId: c.get('requestId'), message: 'store listing auto-detect failed', app_id: createdAppId, error: serializeError(error) })
    }))
  }

  if (data.icon_url) {
    const signedIcon = await createSignedImageUrl(c, data.icon_url, {
      orgId: data.owner_org,
      appId: data.app_id,
    })
    data.icon_url = signedIcon ?? ''
  }

  return c.json(data)
}
