import type { Context } from 'hono'
import type { JsonInput, PostgresClient } from 'reylo'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { PgQueryClient } from '../../utils/pg.ts'
import type { RlsPrincipal } from '../../utils/pg_rls.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { sql } from '../../plugin_runtime/utils/pg_sql.ts'
import { HTTPException } from 'hono/http-exception'
import { buildAppCreatorEventDetails } from '../../utils/app_creator.ts'
import { buildAppOnboardingStepPosthogEvent } from '../../utils/app_onboarding_posthog.ts'
import { appendAppOnboardingStepHistory, applyAppOnboardingStepAnnotations, filterAppOnboardingReportedPatch, getAppOnboardingStepHistoryChanges, parseAppOnboarding, parseAppOnboardingPatch } from '../../utils/appOnboarding.ts'
import { lockAppOnboardingForWrite, retryAppOnboardingWrite } from '../../utils/appOnboardingWriteLock.ts'
import { deleteAppStatus } from '../../utils/appStatus.ts'
import { trackBentoEvent } from '../../utils/bento.ts'
import { createIfNotExistStoreInfo } from '../../utils/cloudflare.ts'
import { lockOnboardingApp, unlockOnboardingApp } from '../../utils/demo.ts'
import { DEVICE_DATA_COLLECTION_KEYS, mergeDeviceDataCollection } from '../../utils/deviceDataCollection.ts'
import { quickError, simpleError } from '../../utils/hono.ts'
import { cloudlog } from '../../utils/logging.ts'
import { buildOnboardingIntentBentoEventData, parseOrgOnboardingIntent } from '../../utils/org_onboarding_intent.ts'
import { closeClient, getPgExecutor, getPgClient } from '../../utils/pg.ts'
import { apikeyPrincipal, applyRlsContext, authPrincipal, queryJsonOne, servicePrincipal, withRlsContext } from '../../utils/pg_rls.ts'
import { trackPosthogEvent } from '../../utils/posthog.ts'
import { checkPermission, checkPermissionPg } from '../../utils/rbac.ts'
import { limit, where } from '../../utils/reylo_clauses.ts'
import { atMostOne } from '../../utils/reylo_rows.ts'
import { appsFull, appsOnboarding, channelsRef } from '../../utils/shared_queries/tenancy.generated.ts'
import { createSignedImageUrl, getStorageAllowedOrigins, resolveWritableImageValue } from '../../utils/storage.ts'
import { MAX_BUILD_TIMEOUT_SECONDS, MIN_BUILD_TIMEOUT_SECONDS, normalizeBuildTimeoutSeconds } from '../../utils/build_timeout.ts'
import { isBundleIncompatibleAlert } from '../../utils/bundle_compatibility_recovery.ts'
import { backgroundTask, isValidAppId } from '../../utils/utils.ts'
import {
  completePendingAppOnboarding,
  getCurrentRlsSessionSettings,
  getOrgForOnboardingCompletion,
  mergeAppOnboardingSetup,
  restoreRlsSessionSettings,
  tryCompletePendingOnboarding,
  updateAppOnboarding,
} from '../app_queries.generated.ts'

import { parseServingRegions, parseServingRegionMode } from '../../plugin_runtime/utils/servingRegions.ts'

interface UpdateApp {
  serving_regions?: unknown
  serving_region_mode?: unknown
  name?: string
  icon?: string
  retention?: number
  expose_metadata?: boolean
  allow_device_custom_id?: boolean
  allow_preview?: boolean
  build_timeout_seconds?: number
  default_upload_channel?: string
  bundle_incompatible_alert?: 'default' | 'all'
  need_onboarding?: boolean
  existing_app?: boolean
  block_provider_infra_requests?: boolean
  device_data_collection?: unknown
  ios_store_url?: string | null
  android_store_url?: string | null
  onboarding?: unknown
}

type AppSettings = Pick<Database['public']['Tables']['apps']['Update'], 'name' | 'icon_url' | 'retention' | 'expose_metadata' | 'allow_device_custom_id'
  | 'need_onboarding' | 'existing_app' | 'block_provider_infra_requests' | 'device_data_collection'
  | 'allow_preview' | 'build_timeout_seconds' | 'default_upload_channel' | 'bundle_incompatible_alert'
  | 'ios_store_url' | 'android_store_url' | 'serving_regions' | 'serving_region_mode'>

function validateDeviceDataCollectionPatch(patch: unknown): Record<string, boolean> {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch))
    throw simpleError('invalid_device_data_collection', 'device_data_collection must be an object')
  const allowedKeys: readonly string[] = DEVICE_DATA_COLLECTION_KEYS
  for (const [key, value] of Object.entries(patch)) {
    if (!allowedKeys.includes(key))
      throw simpleError('invalid_device_data_collection', `Unknown device_data_collection key: ${key}`, { key })
    if (typeof value !== 'boolean')
      throw simpleError('invalid_device_data_collection', `device_data_collection.${key} must be a boolean`, { key })
  }
  return patch as Record<string, boolean>
}

type AppRow = Database['public']['Tables']['apps']['Row']

function normalizeAppRow(row: appsFull.Row): AppRow {
  return {
    ...row,
    retention: Number(row.retention),
    channel_device_count: Number(row.channel_device_count),
    manifest_bundle_count: Number(row.manifest_bundle_count),
    build_timeout_seconds: Number(row.build_timeout_seconds),
    rollout_channel_count: Number(row.rollout_channel_count),
  } as unknown as AppRow
}

async function getAppByAppId(client: PostgresClient, appId: string) {
  return atMostOne(await appsFull.extend(where`${appsFull.$app_id} = ${appId}`).run(client))
}

async function updateAppSettings(client: PgQueryClient, appId: string, settings: AppSettings): Promise<{ data: AppRow | undefined, error: unknown }> {
  const columns = Object.entries(settings).filter(([, value]) => value !== undefined).map(([column]) => column)
  // PostgREST answered an empty PATCH with PGRST116 under .single()
  if (columns.length === 0)
    return { data: undefined, error: { code: 'PGRST116', message: 'Cannot coerce the result to a single JSON object' } }
  try {
    // json_populate_record applies the same JSON-to-column conversion PostgREST used.
    const data = await queryJsonOne<AppRow>(
      client,
      `UPDATE public.apps AS a SET ${columns.map(column => `"${column}" = p."${column}"`).join(', ')}
       FROM pg_catalog.json_populate_record(NULL::public.apps, $2::json) AS p
       WHERE a.app_id = $1
       RETURNING a.*`,
      [appId, JSON.stringify(settings)],
    )
    return { data: data ?? undefined, error: data ? null : { code: 'PGRST116', message: 'Cannot coerce the result to a single JSON object' } }
  }
  catch (error) {
    return { data: undefined, error }
  }
}

type OnboardingTransaction = Parameters<Parameters<typeof retryAppOnboardingWrite>[1]>[0]

async function authorizeAndApplySettings(
  c: Context<MiddlewareKeyVariables>,
  tx: OnboardingTransaction,
  appId: string,
  ownerOrg: string,
  apikey: Database['public']['Tables']['apikeys']['Row'],
  settings?: AppSettings,
): Promise<AppRow | undefined> {
  const auth = c.get('auth')
  const userId = auth?.userId ?? apikey.user_id
  const key = auth?.apikey?.key ?? c.get('capgkey') ?? (auth?.authType === 'jwt' ? null : apikey.key)
  // Recheck under the same lock held by RBAC revocations, not the earlier
  // request-level permission snapshot.
  const canUpdateSettings = await checkPermissionPg(c, 'app.update_settings', { appId }, tx, userId, key)
  if (!canUpdateSettings && (settings
    || !(await checkPermissionPg(c, 'org.create_app', { orgId: ownerOrg }, tx, userId, key)))) {
    throw quickError(401, 'cannot_access_app', 'You can\'t access this app', { app_id: appId })
  }
  if (!settings)
    return undefined
  let principal: RlsPrincipal = { kind: 'anon' }
  if (auth?.authType === 'jwt')
    principal = { kind: 'jwt', userId, claims: auth.claims }
  else if (key)
    principal = apikeyPrincipal(c, key)
  return writeOnboardingSettings(c, tx, appId, ownerOrg, settings, principal)
}

async function writeOnboardingSettings(
  c: Context<MiddlewareKeyVariables>,
  tx: OnboardingTransaction,
  appId: string,
  ownerOrg: string,
  settings: AppSettings,
  callerPrincipal: RlsPrincipal,
) {
  if (settings.icon_url) {
    settings = { ...settings, icon_url: resolveWritableImageValue(settings.icon_url, { orgId: ownerOrg, appId }, getStorageAllowedOrigins(c)) ?? undefined }
    if (!settings.icon_url)
      throw simpleError('invalid_icon_path', 'Icon path must belong to this app organization')
  }
  // Settings retain caller RLS inside this same transaction. Restore the
  // internal role/context before merging backend-owned progress fields.
  const saved = await getCurrentRlsSessionSettings.run(tx)
  const connection = tx.$client as PgQueryClient
  await applyRlsContext(connection, callerPrincipal)
  const updated = await updateAppSettings(connection, appId, settings)
  if (updated.error && !updated.data && (updated.error as { code?: string }).code !== 'PGRST116')
    throw updated.error
  const app = updated.data
  if (!app)
    throw quickError(401, 'cannot_access_app', 'You can\'t access this app', { app_id: appId })
  await tx.execute(sql`SET LOCAL ROLE ${sql.identifier(saved.role)}`)
  await restoreRlsSessionSettings.run(tx, {
    claims: saved.claims ?? '',
    sub: saved.sub ?? '',
    claimRole: saved.claimRole ?? '',
    headers: saved.headers ?? '',
  })
  return app
}

export async function persistAppOnboarding(
  c: Context<MiddlewareKeyVariables>,
  appId: string,
  patch: NonNullable<ReturnType<typeof parseAppOnboardingPatch>> | undefined,
  apikey: Database['public']['Tables']['apikeys']['Row'],
  transactionClient?: PgQueryClient,
  completePendingOnboarding = false,
  settings?: AppSettings,
) {
  const pool = transactionClient ? null : await getPgClient(c)
  try {
    const pgSession = getPgExecutor(transactionClient ?? pool!, { logger: false })
    return await retryAppOnboardingWrite(pgSession, async (tx) => {
      const current = await lockAppOnboardingForWrite(tx, appId)
      if (!current)
        return undefined
      let app = await authorizeAndApplySettings(c, tx, appId, current.owner_org, apikey, settings)
      let completed = !!app && current.need_onboarding && !app.need_onboarding
      if (completePendingOnboarding) {
        const completionRow = await completePendingAppOnboarding.run(tx, { appId })
        app = completionRow ? normalizeAppRow(completionRow) : undefined
        completed = !!app
      }

      if (!patch) {
        const refreshed = app
          ? null
          : await getAppByAppId(tx, appId)
        app ??= refreshed ? normalizeAppRow(refreshed) : undefined
        return app ? { app, completed, historyChanges: [] } : undefined
      }

      const currentOnboarding = current.onboarding

      patch = filterAppOnboardingReportedPatch(currentOnboarding, patch)
      const mergeResult = await mergeAppOnboardingSetup.run(tx, {
        currentOnboarding: (currentOnboarding ?? null) as JsonInput | null,
        patch: patch as unknown as JsonInput,
      })
      if (!mergeResult)
        throw new Error('Cannot merge app onboarding progress')
      const annotatedOnboarding = applyAppOnboardingStepAnnotations(currentOnboarding, mergeResult.onboarding, patch)
      const onboarding = appendAppOnboardingStepHistory(currentOnboarding, annotatedOnboarding, patch)
      const historyChanges = getAppOnboardingStepHistoryChanges(currentOnboarding, onboarding, patch)
      const updatedRow = await updateAppOnboarding.run(tx, {
        onboarding: onboarding as unknown as JsonInput,
        appId,
      })
      if (!updatedRow)
        throw new Error('App disappeared during onboarding progress update')
      const row = normalizeAppRow(updatedRow)
      const completeResult = await tryCompletePendingOnboarding.run(tx, { appId })
      completed ||= completeResult.completed === true
      const refreshed = await getAppByAppId(tx, appId)
      return {
        app: refreshed ? normalizeAppRow(refreshed) : row,
        completed,
        historyChanges,
      }
    })
  }
  finally {
    if (pool)
      await closeClient(c, pool)
  }
}

async function loadOrgForOnboardingCompletion(c: Context<MiddlewareKeyVariables>, orgId: string) {
  const pg = await getPgClient(c)
  try {
    const row = await getOrgForOnboardingCompletion.run(pg, { orgId })
    return { data: row, error: null }
  }
  catch (error) {
    return { data: null, error }
  }
  finally {
    closeClient(c, pg)
  }
}

export async function put(c: Context<MiddlewareKeyVariables>, appId: string, body: UpdateApp, apikey: Database['public']['Tables']['apikeys']['Row']): Promise<Response> {
  if (!appId) {
    throw quickError(400, 'missing_app_id', 'Missing app_id')
  }
  if (!isValidAppId(appId)) {
    throw quickError(400, 'invalid_app_id', 'App ID must be a reverse domain string', { app_id: appId })
  }

  let normalizedName: string | undefined
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || body.name.trim() === '') {
      throw quickError(400, 'invalid_name', 'App name must be a non-empty string', { name: body.name })
    }
    normalizedName = body.name.trim()
  }

  if (body.retention !== undefined) {
    const rawRetention: unknown = body.retention
    if (typeof rawRetention !== 'number' || !Number.isFinite(rawRetention)) {
      throw quickError(400, 'invalid_retention', 'Retention must be a finite number', { retention: body.retention })
    }
    if (rawRetention >= 63113904) {
      throw quickError(400, 'retention_to_big', 'Retention cannot be bigger than 63113903 (2 years)', { retention: body.retention })
    }
    if (rawRetention < 0) {
      throw quickError(400, 'retention_to_small', 'Retention cannot be smaller than 0', { retention: body.retention })
    }
  }
  if (body.allow_preview !== undefined && typeof body.allow_preview !== 'boolean')
    throw quickError(400, 'invalid_allow_preview', 'allow_preview must be a boolean', { allow_preview: body.allow_preview })
  let normalizedDefaultUploadChannel: string | undefined
  if (body.default_upload_channel !== undefined) {
    if (typeof body.default_upload_channel !== 'string' || body.default_upload_channel.trim() === '')
      throw quickError(400, 'invalid_default_upload_channel', 'default_upload_channel must be a channel name', { default_upload_channel: body.default_upload_channel })
    normalizedDefaultUploadChannel = body.default_upload_channel.trim()
  }
  if (body.bundle_incompatible_alert !== undefined && !isBundleIncompatibleAlert(body.bundle_incompatible_alert))
    throw quickError(400, 'invalid_bundle_incompatible_alert', 'bundle_incompatible_alert must be default or all', { bundle_incompatible_alert: body.bundle_incompatible_alert })

  if (body.build_timeout_seconds !== undefined) {
    // Validate the raw value: normalizeBuildTimeoutSeconds clamps, so checking after it never fails.
    const rawTimeout: unknown = body.build_timeout_seconds
    if (typeof rawTimeout !== 'number' || !Number.isFinite(rawTimeout)
      || rawTimeout < MIN_BUILD_TIMEOUT_SECONDS || rawTimeout > MAX_BUILD_TIMEOUT_SECONDS) {
      throw quickError(400, 'invalid_build_timeout_seconds', 'Build timeout must be between 5 and 360 minutes', { build_timeout_seconds: body.build_timeout_seconds })
    }
    body.build_timeout_seconds = normalizeBuildTimeoutSeconds(rawTimeout)
  }

  let servingRegions: string[] | undefined
  let servingRegionMode: string | undefined
  try {
    servingRegions = body.serving_regions === undefined ? undefined : parseServingRegions(body.serving_regions)
    servingRegionMode = body.serving_region_mode === undefined ? undefined : parseServingRegionMode(body.serving_region_mode)
  }
  catch {
    throw quickError(400, 'invalid_serving_policy', 'Choose supported serving regions and route or block mode')
  }

  const onboardingPatch = parseAppOnboardingPatch(body.onboarding)
  const canUpdateSettings = await checkPermission(c, 'app.update_settings', { appId })
  const auth = c.get('auth')
  const callerPrincipal = auth ? authPrincipal(c, auth) : apikeyPrincipal(c, apikey.key)

  // Service-role load is used when the key cannot update settings: pending
  // onboarding completion, or a valid onboarding progress patch. Authorization
  // still runs after this read and blocks unauthorized callers.
  const previousAppPrincipal = canUpdateSettings || (body.need_onboarding !== false && !onboardingPatch)
    ? callerPrincipal
    : servicePrincipal
  type PreviousApp = Pick<AppRow, 'need_onboarding' | 'owner_org' | 'name' | 'app_id' | 'onboarding' | 'device_data_collection'>
  let previousApp: PreviousApp | null = null
  let previousAppError: unknown = null
  try {
    const row = await withRlsContext(c, previousAppPrincipal, async client =>
      atMostOne(await appsOnboarding.extend(where`${appsOnboarding.$app_id} = ${appId}`).run(client)))
    previousApp = row
      ? {
          need_onboarding: row.need_onboarding,
          owner_org: row.owner_org,
          name: row.name,
          app_id: row.app_id,
          onboarding: row.onboarding,
          device_data_collection: row.device_data_collection,
        } as PreviousApp
      : null
  }
  catch (error) {
    previousAppError = error
  }

  if (previousAppError || !previousApp) {
    if (!canUpdateSettings) {
      throw quickError(401, 'cannot_access_app', 'You can\'t access this app', { app_id: appId })
    }
    throw simpleError('cannot_load_app', 'Cannot load app before update', { supabaseError: previousAppError })
  }

  const shouldSerializeOnboardingCompletion = previousApp.need_onboarding === true && body.need_onboarding === false
  const canCompleteOnboarding = !canUpdateSettings
    && shouldSerializeOnboardingCompletion
    && await checkPermission(c, 'org.create_app', { orgId: previousApp.owner_org })
  const canReportOnboarding = !!onboardingPatch
    && (canUpdateSettings || await checkPermission(c, 'org.create_app', { orgId: previousApp.owner_org }))

  if (!canUpdateSettings && !canCompleteOnboarding && !canReportOnboarding) {
    throw quickError(401, 'cannot_access_app', 'You can\'t access this app', { app_id: appId })
  }

  // Completing pending onboarding with only org.create_app must not allow arbitrary
  // settings changes. Restrict the writable fields in that case.
  // Single source of truth for settings fields. `need_onboarding` is writable on the
  // onboarding-completion path, so it is tracked separately.
  const extraSettingsValues = [
    body.serving_regions,
    body.serving_region_mode,
    body.name,
    body.icon,
    body.retention,
    body.expose_metadata,
    body.allow_device_custom_id,
    body.allow_preview,
    body.build_timeout_seconds,
    body.default_upload_channel,
    body.bundle_incompatible_alert,
    body.existing_app,
    body.block_provider_infra_requests,
    body.allow_preview,
    body.build_timeout_seconds,
    body.default_upload_channel,
    body.device_data_collection,
    body.ios_store_url,
    body.android_store_url,
  ]
  if (!canUpdateSettings && (canCompleteOnboarding || canReportOnboarding)) {
    const disallowedFields = extraSettingsValues.some(value => value !== undefined)
    if (disallowedFields) {
      throw quickError(401, 'cannot_access_app', 'You can\'t access this app', { app_id: appId })
    }
  }

  let normalizedIcon: string | undefined
  if (body.icon === undefined) {
    normalizedIcon = undefined
  }
  else if (body.icon === '') {
    normalizedIcon = ''
  }
  else {
    normalizedIcon = resolveWritableImageValue(
      body.icon,
      { orgId: previousApp.owner_org, appId },
      getStorageAllowedOrigins(c),
    ) ?? undefined
  }
  if (body.icon !== undefined && body.icon !== '' && !normalizedIcon)
    throw simpleError('invalid_icon_path', 'Icon path must belong to this app organization')
  if (normalizedDefaultUploadChannel !== undefined) {
    let uploadChannel: { id: bigint } | null = null
    try {
      uploadChannel = await withRlsContext(c, callerPrincipal, async client => atMostOne(await channelsRef.extend(
        where`${channelsRef.$app_id} = ${appId}`,
        where`${channelsRef.$name} = ${normalizedDefaultUploadChannel}`,
        limit(2),
      ).run(client)))
    }
    catch (error) {
      throw quickError(500, 'cannot_load_channel', 'Cannot verify default_upload_channel', { app_id: appId, channel: normalizedDefaultUploadChannel }, error)
    }
    if (!uploadChannel)
      throw quickError(400, 'channel_not_found', 'default_upload_channel must be an existing channel of this app', { app_id: appId, channel: normalizedDefaultUploadChannel })
  }
  // Validate before taking the onboarding lock so a bad payload cannot leak it.
  const deviceDataCollection = body.device_data_collection !== undefined
    ? mergeDeviceDataCollection(previousApp.device_data_collection, validateDeviceDataCollectionPatch(body.device_data_collection))
    : undefined
  const onboardingLock = shouldSerializeOnboardingCompletion
    ? await lockOnboardingApp(c, appId)
    : null

  const hasSettingsPayload = [
    ...extraSettingsValues,
    body.need_onboarding,
  ].some(value => value !== undefined)

  const settingsPayload: AppSettings = {
    serving_regions: servingRegions,
    serving_region_mode: servingRegionMode,
    name: normalizedName,
    icon_url: normalizedIcon ?? body.icon,
    retention: body.retention,
    expose_metadata: body.expose_metadata,
    allow_device_custom_id: body.allow_device_custom_id,
    allow_preview: body.allow_preview,
    build_timeout_seconds: body.build_timeout_seconds,
    default_upload_channel: normalizedDefaultUploadChannel,
    bundle_incompatible_alert: body.bundle_incompatible_alert,
    need_onboarding: body.need_onboarding,
    existing_app: body.existing_app,
    block_provider_infra_requests: body.block_provider_infra_requests,
    device_data_collection: deviceDataCollection,
    ios_store_url: body.ios_store_url,
    android_store_url: body.android_store_url,
  }

  let data: Database['public']['Tables']['apps']['Row'] | undefined
  let dbError: unknown = null
  let completedPendingOnboarding = false
  let onboardingStepHistoryChanges: ReturnType<typeof getAppOnboardingStepHistoryChanges> = []

  try {
    if (!canUpdateSettings && canCompleteOnboarding) {
      // Bypass RLS for the narrow onboarding-completion path after explicit authz.
      // Reuse the advisory-lock session and one transaction for completion and history.
      try {
        if (!onboardingLock)
          throw new Error('Missing onboarding completion lock')
        const persisted = await persistAppOnboarding(c, appId, onboardingPatch ?? undefined, apikey, onboardingLock.client, true)
        data = persisted?.app
        completedPendingOnboarding = persisted?.completed ?? false
        onboardingStepHistoryChanges = persisted?.historyChanges ?? []
        if (!data)
          dbError = { message: 'App not found during onboarding completion' }
      }
      catch (error) {
        if (error instanceof HTTPException)
          throw error
        dbError = { message: (error as Error)?.message }
      }
    }
    else if (onboardingPatch) {
      try {
        const persisted = await persistAppOnboarding(c, appId, onboardingPatch, apikey, onboardingLock?.client, false, hasSettingsPayload ? settingsPayload : undefined)
        if (!persisted) {
          dbError = { message: 'App not found during onboarding progress update' }
        }
        else {
          data = persisted.app
          completedPendingOnboarding = persisted.completed
          onboardingStepHistoryChanges = persisted.historyChanges
        }
      }
      catch (error) {
        if (error instanceof HTTPException)
          throw error
        dbError = { message: (error as Error)?.message }
      }
    }
    else {
      const updateResult = await withRlsContext(c, callerPrincipal, client => updateAppSettings(client, appId, settingsPayload))
      data = updateResult.data
      dbError = updateResult.error
      if (data)
        completedPendingOnboarding = previousApp.need_onboarding === true && data.need_onboarding === false
    }
  }
  finally {
    if (onboardingLock) {
      await unlockOnboardingApp(c, onboardingLock, appId)
    }
  }

  if (dbError || !data) {
    throw simpleError('cannot_update_app', 'Cannot update app', { supabaseError: dbError })
  }
  if (auth && onboardingStepHistoryChanges.length > 0) {
    const setup = parseAppOnboarding(data.onboarding)
    await backgroundTask(c, Promise.all(onboardingStepHistoryChanges.map(change => trackPosthogEvent(c, buildAppOnboardingStepPosthogEvent({
      appId: data.app_id,
      auth,
      change,
      orgId: data.owner_org,
      setup,
    })))))
  }
  try {
    await deleteAppStatus(c, appId)
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: 'Failed to delete app status cache after app update', error, app_id: appId })
  }

  if (data.icon_url) {
    const signedIcon = await createSignedImageUrl(c, data.icon_url, {
      orgId: data.owner_org,
      appId: data.app_id,
    })
    data.icon_url = signedIcon ?? ''
  }

  if (completedPendingOnboarding) {
    const { data: orgData, error: orgError } = await loadOrgForOnboardingCompletion(c, data.owner_org)

    if (orgError || !orgData) {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot load organization for onboarding completion side effects', error: orgError, app_id: appId })
    }
    else {
      const creatorDetails = buildAppCreatorEventDetails(data.onboarding)
      await trackBentoEvent(c, orgData.management_email, {
        ...buildOnboardingIntentBentoEventData(c, parseOrgOnboardingIntent(orgData.onboarding), {
          id: data.owner_org,
          name: orgData.name,
          website: orgData.website,
        }),
        app_name: data.name,
        ...creatorDetails,
      }, 'app:created')
    }

    await createIfNotExistStoreInfo(c, {
      app_id: data.app_id,
      updates: 1,
      onprem: true,
      capacitor: true,
      capgo: true,
    })
  }

  return c.json(data)
}
