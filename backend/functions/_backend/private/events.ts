import type { Context } from 'hono'
import type { BundleIncompatibleEmailOutcome } from '../utils/bundle_compatibility_recovery.ts'
import type { AcceptedEventIdentity } from '../utils/event_identity.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PgClient, PgQueryClient } from '../utils/pg.ts'
import type { BentoTrackingPayload, SendEventToTrackingPayload, TrackOptions } from '../utils/tracking.ts'
import { Hono } from 'hono/tiny'
import { markAiOnboardingAgentConnected } from '../utils/ai_onboarding_agent.ts'
import { buildAppUpdatedBentoEvent } from '../utils/app_onboarding_bento.ts'
import { markAppOnboardingLoginFromTracking } from '../utils/app_onboarding_login.ts'
import { APP_TOO_LARGE_EVENT, buildAppTooLargeBentoEvent } from '../utils/app_too_large_tracking.ts'
import { markBuilderChecklistFromAnalytics } from '../utils/builder_onboarding_checklist.ts'
import { buildBuilderOnboardingBentoEvent, BUILDER_RECOVERY_MILESTONES } from '../utils/builder_onboarding_recovery.ts'
import { buildBundleCompatibilityBentoEvent, BUNDLE_INCOMPATIBLE_EVENT, bundleIncompatibleEmailOutcome, isBreakingChangeGatedByChannelStrategy, isBundleIncompatibleAlertForChannel, isCliTrueTag } from '../utils/bundle_compatibility_recovery.ts'
import { buildPlanCheckoutStartedBentoEvent, PLAN_CHECKOUT_STARTED_EVENT, PRICING_ADDON_ENABLE_REQUESTED_EVENT } from '../utils/checkout_tracking.ts'
import { acceptEventIdentity, isValidClientEventId } from '../utils/event_identity.ts'
import { BRES, parseBody, quickError, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_middleware.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { APP_ONBOARDING_READY_EVENT, buildAppOnboardingReadyBentoEvent } from '../utils/onboarding_app_ready_tracking.ts'
import { buildAiInstructionsCopiedBentoEvent } from '../utils/onboarding_copy_tracking.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { authPrincipal, withRlsTransaction } from '../utils/pg_rls.ts'
import { isPostHogSkippedEvent } from '../utils/posthog_event_filter.ts'
import { enqueuePostHog, PostHogQueueError, snapshotProperties } from '../utils/posthog_queue.ts'
import { checkPermission } from '../utils/rbac.ts'
import { broadcastCLIEvent } from '../utils/realtime_broadcast.ts'
import { addAuthenticatedApiKeyIdToTrackingPayload, sendEventToTracking } from '../utils/tracking.ts'
import { recordUserBentoEvent } from '../utils/user_bento_events.ts'
import { backgroundTask } from '../utils/utils.ts'
import { limit, where } from '../utils/reylo_clauses.ts'
import { atMostOne } from '../utils/reylo_rows.ts'
import { appsOnboarding, appsRef, appVersionsRef } from '../utils/shared_queries/tenancy.generated.ts'
import {
  getEventChannelAlertSettings,
  getEventOrgIdName,
  getEventOrgOnboardingReady,
} from './queries.generated.ts'

// PostHog event recording whether the org-member incompatibility email was sent
// or skipped (and why). Powers the weekly sent-vs-skipped breakdown.
const BUNDLE_INCOMPATIBLE_EMAIL_EVENT = 'Bundle Incompatible Email'

export const app = new Hono<MiddlewareKeyVariables>()

app.use('/', useCors)

interface ResolvedTrackingId {
  trackingUserId: string
  // Only set when we've verified the id refers to an organization the caller
  // can access. Events for a bare authenticated user (no requestedUserId, or
  // requestedUserId === authUserId) leave this undefined so we don't pollute
  // the PostHog `organization` group with user UUIDs.
  orgId?: string
}

export interface TrackEventBody extends TrackOptions {
  // Older clients may still send these fields. They are discarded for
  // analytics; icon is read only by the explicit Realtime console path.
  icon?: string
  notify?: boolean
  notifyConsole?: boolean
  org_id?: string
  parser?: 'markdown' | 'text'
  tracking_version?: number | string
  nonPersonTags?: Record<string, unknown>
}

interface CallerDb {
  run: <T>(fn: (client: PgQueryClient) => Promise<T>) => Promise<T>
  close: () => Promise<void>
}

// Lookups run as the caller (RLS), each in its own transaction like the
// PostgREST requests they replace. The connection opens on first use only.
function createCallerDb(c: Context<MiddlewareKeyVariables>): CallerDb {
  let pg: Promise<PgClient> | undefined
  return {
    async run<T>(fn: (client: PgQueryClient) => Promise<T>) {
      const principal = authPrincipal(c, c.get('auth')!)
      pg ??= getPgClient(c)
      return withRlsTransaction(await pg, principal, fn)
    },
    async close() {
      if (pg)
        await pg.then(client => closeClient(c, client), () => {})
    },
  }
}

// `.single()`: exactly one row, otherwise an error like PostgREST's PGRST116.
async function single<T>(db: CallerDb, fn: (client: PgQueryClient) => Promise<T | null>): Promise<{ data: T | null, error: unknown }> {
  try {
    const row = await db.run(fn)
    if (row === null)
      return { data: null, error: Object.assign(new Error('JSON object requested, multiple (or no) rows returned'), { code: 'PGRST116' }) }
    return { data: row, error: null }
  }
  catch (error) {
    return { data: null, error }
  }
}

async function getEventApp(client: PgQueryClient, appId: string) {
  return atMostOne(await appsRef.extend(where`${appsRef.$app_id} = ${appId}`, limit(2)).run(client))
}

async function getEventAppOnboardingReady(client: PgQueryClient, appId: string) {
  const app = atMostOne(await appsOnboarding.extend(where`${appsOnboarding.$app_id} = ${appId}`, limit(2)).run(client))
  return app
    ? { app_id: app.app_id, existing_app: app.existing_app, name: app.name, need_onboarding: app.need_onboarding, onboarding: app.onboarding }
    : null
}

function isTrackingV2(version: unknown) {
  return version === 2 || version === '2'
}

// Coerce a tag/DB value (string id, numeric/bigint id, or missing) into a
// non-empty string id or undefined — keeps the Bento payload *_id fields clean.
function toIdString(value: unknown): string | undefined {
  if (typeof value === 'string')
    return value.length > 0 ? value : undefined
  if (typeof value === 'number' || typeof value === 'bigint')
    return String(value)
  return undefined
}

async function resolveTrackingUserId(
  c: Context<MiddlewareKeyVariables>,
  db: CallerDb,
  requestedUserId: string | undefined,
  requestedOrgId: string | undefined,
  appId: string | undefined,
  trackingV2 = false,
  notifyConsole = false,
): Promise<ResolvedTrackingId> {
  const forbiddenError = notifyConsole ? 'Forbidden' : 'no_permission'
  const authUserId = c.get('auth')?.userId ?? ''

  if (trackingV2) {
    if (!requestedOrgId) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'tracking v2 event missing org_id; sending actor-scoped event without organization group',
      })
      return { trackingUserId: authUserId }
    }

    if (appId) {
      if (!(await checkPermission(c, 'app.read', { appId }))) {
        throw quickError(403, forbiddenError, 'You cannot send events for this organization')
      }

      const { data: app, error } = await single(db, client => getEventApp(client, appId))

      if (error || app?.owner_org !== requestedOrgId) {
        throw quickError(403, forbiddenError, 'You cannot send events for this organization')
      }

      return { trackingUserId: authUserId, orgId: requestedOrgId }
    }

    if (await checkPermission(c, 'org.read', { orgId: requestedOrgId })) {
      return { trackingUserId: authUserId, orgId: requestedOrgId }
    }

    throw quickError(403, forbiddenError, 'You cannot send events for this organization')
  }

  if (!requestedUserId || requestedUserId === authUserId) {
    return { trackingUserId: authUserId }
  }

  if (appId) {
    if (!(await checkPermission(c, 'app.read', { appId }))) {
      throw quickError(403, forbiddenError, 'You cannot send events for this organization')
    }

    const { data: app, error } = await single(db, client => getEventApp(client, appId))

    if (error || app?.owner_org !== requestedUserId) {
      throw quickError(403, forbiddenError, 'You cannot send events for this organization')
    }

    return { trackingUserId: requestedUserId, orgId: requestedUserId }
  }

  if (await checkPermission(c, 'org.read', { orgId: requestedUserId })) {
    return { trackingUserId: requestedUserId, orgId: requestedUserId }
  }

  throw quickError(403, forbiddenError, 'You cannot send events for this organization')
}

function getRequestedOrgId(body: TrackEventBody, trackingV2: boolean) {
  if (trackingV2 && typeof body.org_id === 'string' && body.org_id.length > 0)
    return body.org_id
  if (body.notifyConsole && typeof body.user_id === 'string' && body.user_id.length > 0)
    return body.user_id
  return undefined
}

function getAppId(body: TrackEventBody) {
  if (typeof body.tags?.['app-id'] === 'string')
    return body.tags['app-id']
  if (typeof body.tags?.app_id === 'string')
    return body.tags.app_id
  return undefined
}

function buildTrackedBody(
  trackingV2: boolean,
  verifiedOrgId: string | undefined,
  requestedUserId: string | undefined,
  trackingUserId: string,
  trackOptions: TrackOptions,
) {
  const trackedTags = trackingV2 && verifiedOrgId
    ? { ...(trackOptions.tags || {}), org_id: verifiedOrgId }
    : trackOptions.tags
  if (trackingV2)
    return { ...trackOptions, user_id: trackingUserId, tags: trackedTags }
  if (requestedUserId)
    return { ...trackOptions, user_id: trackingUserId }
  return trackOptions
}

async function handleNotifyConsole(
  c: Context<MiddlewareKeyVariables>,
  trackedBody: TrackOptions,
  icon: string | undefined,
  appId: string | undefined,
  verifiedOrgId: string | undefined,
) {
  if (!verifiedOrgId)
    throw simpleError('missing_org_id', 'Missing org ID for console notification')

  await backgroundTask(c, broadcastCLIEvent(c, {
    event: trackedBody.event,
    channel: trackedBody.channel,
    description: trackedBody.description,
    icon,
    app_id: appId,
    org_id: verifiedOrgId,
    channel_name: typeof trackedBody.tags?.channel === 'string' ? trackedBody.tags.channel : undefined,
    bundle_name: typeof trackedBody.tags?.bundle === 'string' ? trackedBody.tags.bundle : undefined,
    timestamp: new Date().toISOString(),
  }))
}

async function buildOnboardingBentoEvent(
  c: Context<MiddlewareKeyVariables>,
  db: CallerDb,
  onboardingOrgId: string | undefined,
  appId: string | undefined,
  trackedBody: TrackOptions,
) {
  if (!onboardingOrgId || !appId || trackedBody.event !== 'onboarding-step-done')
    return undefined

  const orgResult = await single(db, client => getEventOrgIdName.run(client, { orgId: onboardingOrgId }))
  const appResult = await single(db, client => getEventApp(client, appId))
  if (orgResult.error || !orgResult.data || appResult.error || !appResult.data) {
    throw simpleError('error_fetching_organization_or_app', 'Error fetching organization or app', { org: orgResult.error, app: appResult.error })
  }

  return buildAppUpdatedBentoEvent({ appId, orgId: orgResult.data.id, orgName: orgResult.data.name, appName: appResult.data.name })
}

async function buildTrackedAppOnboardingReadyBentoEvent(
  c: Context<MiddlewareKeyVariables>,
  db: CallerDb,
  onboardingOrgId: string | undefined,
  appId: string | undefined,
  trackedBody: TrackOptions,
) {
  if (!onboardingOrgId || !appId || trackedBody.event !== APP_ONBOARDING_READY_EVENT)
    return undefined

  const orgResult = await single(db, client => getEventOrgOnboardingReady.run(client, { orgId: onboardingOrgId }))
  const appResult = await single(db, client => getEventAppOnboardingReady(client, appId))

  if (orgResult.error || !orgResult.data || appResult.error || !appResult.data) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'app onboarding ready Bento lookup failed; skipping signal',
      org: orgResult.error,
      app: appResult.error,
    })
    return undefined
  }

  return buildAppOnboardingReadyBentoEvent(
    c,
    trackedBody.event,
    orgResult.data as Parameters<typeof buildAppOnboardingReadyBentoEvent>[2],
    appResult.data as Parameters<typeof buildAppOnboardingReadyBentoEvent>[3],
  )
}

async function buildBuilderBentoEvent(
  c: Context<MiddlewareKeyVariables>,
  db: CallerDb,
  body: TrackEventBody,
  onboardingOrgId: string | undefined,
  appId: string | undefined,
  trackedBody: TrackOptions,
) {
  const builderStep = typeof body.tags?.step === 'string' ? body.tags.step : undefined
  const builderPlatform = typeof body.tags?.platform === 'string' ? body.tags.platform : undefined
  if (
    !onboardingOrgId || !appId
    || trackedBody.event !== 'Builder Onboarding Step'
    || !builderStep || !BUILDER_RECOVERY_MILESTONES.has(builderStep)
  ) {
    return undefined
  }

  const orgResult = await single(db, client => getEventOrgIdName.run(client, { orgId: onboardingOrgId }))
  const appResult = await single(db, client => getEventApp(client, appId))
  if (orgResult.error || appResult.error) {
    // Best-effort recovery signal: never fail the wizard's request, and don't
    // emit a Bento event with empty org/app names. Log and skip instead.
    cloudlog({ requestId: c.get('requestId'), message: 'builder onboarding bento lookup failed; skipping signal', org: orgResult.error, app: appResult.error })
    return undefined
  }

  return buildBuilderOnboardingBentoEvent({
    event: trackedBody.event,
    step: builderStep,
    orgId: onboardingOrgId,
    appId,
    platform: builderPlatform,
    orgName: orgResult.data?.name ?? undefined,
    appName: appResult.data?.name ?? undefined,
  })
}

async function buildAppTooLargeTrackedBentoEvent(
  c: Context<MiddlewareKeyVariables>,
  db: CallerDb,
  onboardingOrgId: string | undefined,
  appId: string | undefined,
  trackedBody: TrackOptions,
) {
  if (!onboardingOrgId || !appId || trackedBody.event !== APP_TOO_LARGE_EVENT)
    return undefined

  const orgResult = await single(db, client => getEventOrgIdName.run(client, { orgId: onboardingOrgId }))
  const appResult = await single(db, client => getEventApp(client, appId))
  if (orgResult.error || appResult.error) {
    cloudlog({ requestId: c.get('requestId'), message: 'app too large bento lookup failed; skipping signal', org: orgResult.error, app: appResult.error })
    return undefined
  }

  return buildAppTooLargeBentoEvent({
    event: trackedBody.event,
    orgId: onboardingOrgId,
    appId,
    orgName: orgResult.data?.name ?? undefined,
    appName: appResult.data?.name ?? undefined,
    tags: trackedBody.tags,
  })
}

function optionalTagString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function optionalNonEmptyTagString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function optionalTagNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

async function buildPlanCheckoutStartedTrackedBentoEvent(
  c: Context<MiddlewareKeyVariables>,
  db: CallerDb,
  onboardingOrgId: string | undefined,
  trackedBody: TrackOptions,
) {
  if (!onboardingOrgId || trackedBody.event !== PLAN_CHECKOUT_STARTED_EVENT)
    return undefined

  const { data: orgData, error: orgError } = await single(db, client => getEventOrgIdName.run(client, { orgId: onboardingOrgId }))

  if (orgError || !orgData) {
    cloudlog({ requestId: c.get('requestId'), message: 'plan checkout bento lookup failed; skipping signal', org: orgError })
    return undefined
  }

  const tags = trackedBody.tags ?? {}
  return buildPlanCheckoutStartedBentoEvent({
    event: trackedBody.event,
    orgId: onboardingOrgId,
    orgName: orgData.name,
    productId: optionalTagString(tags.product_id),
    planName: optionalTagString(tags.plan_name),
    recurrence: optionalTagString(tags.recurrence),
    checkoutSource: optionalTagString(tags.checkout_source),
    currentPlanName: optionalTagString(tags.current_plan_name),
    planPrice: optionalTagNumber(tags.plan_price),
    planPriceMonthly: optionalTagNumber(tags.plan_price_monthly),
    planPriceYearly: optionalTagNumber(tags.plan_price_yearly),
  })
}

async function trackBundleIncompatibleEmail(
  c: Context<MiddlewareKeyVariables>,
  input: {
    userId: unknown
    identity: AcceptedEventIdentity
    orgId: string
    appId: string
    channelName: string | undefined
    incompatibilityAccepted: boolean
    gatedByStrategy: boolean
    outcome?: BundleIncompatibleEmailOutcome
    updateStrategy?: string | null
    apikeyId: string | undefined
  },
) {
  const tags: Record<string, string | number | boolean> = {
    outcome: input.outcome ?? bundleIncompatibleEmailOutcome(input.incompatibilityAccepted, input.gatedByStrategy),
    app_id: input.appId,
  }
  if (input.updateStrategy !== undefined)
    tags.update_strategy = input.updateStrategy ?? 'unknown'
  if (input.channelName)
    tags.channel_name = input.channelName

  const identity = await acceptEventIdentity({
    actorId: 'bundle_incompatible_email',
    clientEventId: input.identity.event_id,
    orgId: input.orgId,
    timestamp: Date.parse(input.identity.occurred_at),
    acceptedAt: Date.parse(input.identity.accepted_at),
  })
  return enqueueTrackingSnapshot(c, {
    ...identity,
    event: BUNDLE_INCOMPATIBLE_EMAIL_EVENT,
    user_id: typeof input.userId === 'string' ? input.userId : undefined,
    channel: 'bundle',
    setPersonProperties: false,
    groups: { organization: input.orgId },
    tags,
    nonPersonTags: input.apikeyId === undefined ? undefined : { apikey_id: input.apikeyId },
  }, input.identity)
}

async function lookupChannelAlertSettings(
  db: CallerDb,
  appId: string,
  channelName: string | undefined,
) {
  return single(db, client => getEventChannelAlertSettings.run(client, {
    appId,
    channelName: channelName ?? null,
  }))
}

async function lookupVersionMinUpdate(
  db: CallerDb,
  appId: string,
  versionNewName: string | undefined,
): Promise<{ versionNewId: string | undefined, minUpdateVersion: string | null }> {
  if (!versionNewName)
    return { versionNewId: undefined, minUpdateVersion: null }
  const { data: versionNewData } = await single(db, async client => atMostOne(await appVersionsRef.extend(
    where`${appVersionsRef.$app_id} = ${appId}`,
    where`${appVersionsRef.$name} = ${versionNewName}`,
    limit(2),
  ).run(client)))
  return {
    versionNewId: toIdString(versionNewData?.id),
    minUpdateVersion: versionNewData?.min_update_version ?? null,
  }
}

async function buildBundleIncompatibleBentoEvent(
  c: Context<MiddlewareKeyVariables>,
  db: CallerDb,
  onboardingOrgId: string | undefined,
  appId: string | undefined,
  trackedBody: TrackOptions,
  identity: AcceptedEventIdentity,
) {
  const channelOverwritten = isCliTrueTag(trackedBody.tags?.channel_overwritten)
  if (!onboardingOrgId || !appId || trackedBody.event !== BUNDLE_INCOMPATIBLE_EVENT || !channelOverwritten)
    return undefined

  const tags = trackedBody.tags ?? {}
  const incompatibilityAccepted = isCliTrueTag(tags.incompatibility_accepted)
  const incompatibleChannel = optionalTagString(tags.channel)
  const apikeyId = toIdString(c.get('apikey')?.id)
  const emailBase = {
    userId: trackedBody.user_id,
    identity,
    orgId: onboardingOrgId,
    appId,
    channelName: incompatibleChannel,
    apikeyId,
  }

  if (incompatibilityAccepted) {
    await trackBundleIncompatibleEmail(c, {
      ...emailBase,
      incompatibilityAccepted: true,
      gatedByStrategy: false,
    })
    return undefined
  }

  const appResult = await single(db, client => getEventApp(client, appId))
  if (appResult.error || !appResult.data) {
    cloudlog({ requestId: c.get('requestId'), message: 'bundle incompatible bento lookup failed; skipping signal', app: appResult.error })
    return undefined
  }

  const { data: channelSettings, error: channelError } = await lookupChannelAlertSettings(db, appId, incompatibleChannel)
  if (!channelSettings) {
    cloudlog({ requestId: c.get('requestId'), message: 'bundle incompatible channel lookup failed; skipping signal', channel: incompatibleChannel, error: channelError })
    return undefined
  }
  if (!isBundleIncompatibleAlertForChannel({
    alert: appResult.data.bundle_incompatible_alert,
    isDefaultDownload: channelSettings.default_download === true,
    override: channelSettings.bundle_alert_enabled,
  })) {
    await trackBundleIncompatibleEmail(c, {
      ...emailBase,
      incompatibilityAccepted: false,
      gatedByStrategy: false,
      outcome: 'skipped_non_default_channel',
    })
    return undefined
  }

  const updateStrategy = channelSettings.disable_auto_update ?? null
  const versionNewName = optionalNonEmptyTagString(tags.version_new_name)
  const versionOldName = optionalTagString(tags.version_old_name)
  const { versionNewId, minUpdateVersion } = await lookupVersionMinUpdate(db, appId, versionNewName)

  // Gated by the channel strategy: devices on the previous (incompatible) native
  // build never receive this bundle, so the breaking change was done correctly.
  const gatedByStrategy = isBreakingChangeGatedByChannelStrategy({
    strategy: updateStrategy,
    versionOldName,
    versionNewName,
    minUpdateVersion,
  })

  if (gatedByStrategy && tags.source === 'promotion') {
    await trackBundleIncompatibleEmail(c, { ...emailBase, incompatibilityAccepted: false, gatedByStrategy, updateStrategy, outcome: 'skipped_protected_promotion' })
    return undefined
  }

  const orgResult = await single(db, client => getEventOrgIdName.run(client, { orgId: onboardingOrgId }))
  if (orgResult.error || !orgResult.data) {
    // Best-effort signal: never fail the CLI's request, and don't emit a Bento
    // event with empty org/app context. Log and skip instead.
    cloudlog({ requestId: c.get('requestId'), message: 'bundle incompatible bento lookup failed; skipping signal', org: orgResult.error })
    return undefined
  }

  // Track sent/sent_expected only after lookup succeeds so PostHog matches Bento.
  await trackBundleIncompatibleEmail(c, {
    ...emailBase,
    incompatibilityAccepted: false,
    gatedByStrategy,
    updateStrategy,
  })

  return buildBundleCompatibilityBentoEvent({
    event: trackedBody.event,
    orgId: onboardingOrgId,
    appId,
    channelOverwritten,
    channel: incompatibleChannel,
    source: optionalTagString(tags.source),
    versionNewId,
    versionNewName,
    versionOldId: toIdString(tags.version_old_id),
    versionOldName,
    orgName: orgResult.data?.name ?? undefined,
    appName: appResult.data?.name ?? undefined,
    disableAutoUpdate: updateStrategy,
    minUpdateVersion,
    incompatibilityAccepted,
  })
}

async function enqueueTrackingSnapshot(
  c: Context<MiddlewareKeyVariables>,
  payload: SendEventToTrackingPayload & { setPersonProperties?: boolean },
  primaryIdentity?: AcceptedEventIdentity,
) {
  // Accepted but never sent to PostHog; the caller still runs every other side effect.
  if (isPostHogSkippedEvent(payload.event))
    return
  try {
    await enqueuePostHog(c.env?.POSTHOG_QUEUE, {
      version: 1,
      source: 'private_events',
      event_id: payload.event_id,
      accepted_at: payload.accepted_at,
      request_id: c.get('requestId'),
      payload: {
        event: payload.event,
        channel: payload.channel,
        description: payload.description,
        distinct_id: payload.user_id || c.get('auth')!.userId,
        tags: snapshotProperties(payload.tags),
        nonPersonTags: snapshotProperties(payload.nonPersonTags),
        groups: payload.groups,
        ip: c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim(),
        timestamp: payload.occurred_at,
        setPersonProperties: payload.setPersonProperties,
      },
    })
    cloudlog({ requestId: c.get('requestId'), message: 'posthog_queue_enqueue', event_id: payload.event_id, outcome: 'persisted' })
  }
  catch (error) {
    const reason = error instanceof PostHogQueueError ? error.code : 'unavailable'
    cloudlogErr({ requestId: c.get('requestId'), message: 'posthog_queue_enqueue', event_id: payload.event_id, outcome: reason })
    if (reason === 'oversized')
      throw quickError(413, 'event_too_large', 'Event exceeds the analytics size limit')
    if (reason === 'invalid_payload')
      throw quickError(400, 'invalid_event_payload', 'Invalid analytics payload')
    if (primaryIdentity) {
      throw quickError(503, 'event_queue_unavailable', 'Primary event was queued but the derived event was not; retry with this client_event_id and timestamp', {
        client_event_id: primaryIdentity.client_event_id,
        event_id: primaryIdentity.event_id,
        timestamp: Date.parse(primaryIdentity.occurred_at),
        primary_event_queued: true,
        derived_event_queued: false,
      })
    }
    throw quickError(503, 'event_queue_unavailable', 'Event could not be persisted; retry with the same client_event_id')
  }
}

function logAcceptedEvent(c: Context, identity: AcceptedEventIdentity, acceptedAt: number) {
  cloudlog({
    requestId: c.get('requestId'),
    message: 'tracking_event_accepted',
    event_id: identity.event_id,
    occurred_at: identity.occurred_at,
    accepted_at: identity.accepted_at,
    id_source: identity.id_source,
    timestamp_source: identity.timestamp_source,
    duration_ms: Date.now() - acceptedAt,
  })
}

/** Accepts authenticated client events while reserving creation evidence for database handlers. */
app.post('/', middlewareAuth(), async (c) => {
  const body = await parseBody<TrackEventBody>(c)
  return c.json({ ...BRES, ...await acceptTrackEvent(c, body) })
})

/**
 * Processes one client event exactly like POST /private/events. Server-side flows
 * (bundle upload sessions) call it so their events keep the same tracking side effects.
 */
export async function acceptTrackEvent(c: Context<MiddlewareKeyVariables>, body: TrackEventBody): Promise<{ event_id: string }> {
  const db = createCallerDb(c)
  try {
    return await acceptTrackEventWithDb(c, db, body)
  }
  finally {
    await db.close()
  }
}

async function acceptTrackEventWithDb(c: Context<MiddlewareKeyVariables>, db: CallerDb, body: TrackEventBody): Promise<{ event_id: string }> {
  const acceptedAt = Date.now()
  if (body.event === 'Org Created')
    throw quickError(400, 'server_owned_event', 'This event is recorded from committed database changes')
  if (body.client_event_id !== undefined && !isValidClientEventId(body.client_event_id))
    throw quickError(400, 'invalid_client_event_id', 'client_event_id must be a UUID')
  const {
    client_event_id: clientEventId,
    icon,
    notify: _notify,
    notifyConsole = false,
    org_id: _orgId,
    parser: _parser,
    tracking_version: _trackingVersion,
    ...trackOptions
  } = body
  const trackingV2 = isTrackingV2(body.tracking_version)
  const requestedOrgId = getRequestedOrgId(body, trackingV2)
  const requestedUserId = typeof body.user_id === 'string' ? body.user_id : undefined
  const appId = getAppId(body)
  const { trackingUserId, orgId: verifiedOrgId } = await resolveTrackingUserId(c, db, requestedUserId, requestedOrgId, appId, trackingV2, Boolean(body.notifyConsole))
  const identity = await acceptEventIdentity({
    actorId: c.get('auth')!.userId,
    orgId: verifiedOrgId,
    clientEventId,
    timestamp: body.timestamp,
    acceptedAt,
  })
  const trackedBody = buildTrackedBody(trackingV2, verifiedOrgId, requestedUserId, trackingUserId, {
    ...trackOptions,
    event_id: identity.event_id,
    occurred_at: identity.occurred_at,
    accepted_at: identity.accepted_at,
    timestamp: Date.parse(identity.occurred_at),
  })

  if (trackedBody.event === PLAN_CHECKOUT_STARTED_EVENT) {
    if (!verifiedOrgId || !(await checkPermission(c, 'org.update_billing', { orgId: verifiedOrgId }))) {
      throw quickError(403, 'no_permission', 'You cannot send checkout events for this organization')
    }
  }

  if (trackedBody.event === PRICING_ADDON_ENABLE_REQUESTED_EVENT) {
    if (!verifiedOrgId || !(await checkPermission(c, 'org.update_billing', { orgId: verifiedOrgId }))) {
      throw quickError(403, 'no_permission', 'You cannot request paid add-ons for this organization')
    }
  }

  // notifyConsole: broadcast to Supabase Realtime only, skip all tracking
  if (notifyConsole) {
    await handleNotifyConsole(c, trackedBody, icon, appId, verifiedOrgId)
    // Browser-login confirmations skip analytics (no queue write), and with CLI telemetry
    // disabled they are the only login signal, so the AI onboarding page must see them too.
    await markAiOnboardingAgentConnected(c, trackedBody.channel, trackedBody.event)
    logAcceptedEvent(c, identity, acceptedAt)
    return { event_id: identity.event_id }
  }

  const apikeyId = c.get('apikey')?.id
  await enqueueTrackingSnapshot(c, addAuthenticatedApiKeyIdToTrackingPayload({
    ...trackedBody,
    groups: verifiedOrgId ? { organization: verifiedOrgId } : undefined,
  }, apikeyId))

  // Resolve the org from the verified org id (v2) or the legacy user_id-as-org
  // value (v1 only). Under tracking v2, trackedBody.user_id is the authenticated
  // *user*, so it must never be used to look up the organization — a v2 event
  // without an org_id simply skips the Bento notification.
  const onboardingOrgId = verifiedOrgId
    ?? (!trackingV2 && typeof trackedBody.user_id === 'string' ? trackedBody.user_id : undefined)
  const onboardingBentoEvent: BentoTrackingPayload | undefined = await buildOnboardingBentoEvent(c, db, onboardingOrgId, appId, trackedBody)

  // The setup screen is the first point where the pending app is ready for CLI
  // work. Keep this separate from app:created, which remains a later completion
  // signal after the CLI clears need_onboarding.
  const appOnboardingReadyBentoEvent: BentoTrackingPayload | undefined = await buildTrackedAppOnboardingReadyBentoEvent(c, db, onboardingOrgId, appId, trackedBody)

  // Builder native-build onboarding (capgo build init): emit start/finish signal
  // events to Bento so a later automation can recover users who started but never
  // finished. Mirrors the onboarding-step-done block above. Only the milestone
  // steps trigger the org/app lookup.
  const builderBentoEvent: BentoTrackingPayload | undefined = await buildBuilderBentoEvent(c, db, body, onboardingOrgId, appId, trackedBody)

  // Plan checkout start: the frontend emits this only when the user accepts the
  // Stripe navigation, not when the checkout URL is prefetched.
  const planCheckoutBentoEvent: BentoTrackingPayload | undefined = await buildPlanCheckoutStartedTrackedBentoEvent(c, db, onboardingOrgId, trackedBody)

  // Bundle compatibility failure (capgo bundle upload / bundle compatibility):
  // when the CLI reports an incompatible bundle, emit a Bento signal so a
  // lifecycle automation can react. Mirrors the builder block above; resolves
  // org/app names + the freshly created version id for the payload.
  // PostHog records every incompatible upload (tracking runs unconditionally
  // below). The org-member email is only relevant when the incompatible bundle
  // actually went live — i.e. the upload overwrote the channel's version. Which
  // of the two Bento events fires depends on the channel's update strategy: when
  // the version bump keeps the bundle off devices running the previous native
  // build, the breaking change was done correctly and the calmer
  // `bundle_incompatible_expected` event is emitted instead of the crash warning.
  // All three outcomes are recorded in PostHog (sent vs sent_expected vs skipped_accepted).
  const bundleIncompatibleBentoEvent: BentoTrackingPayload | undefined = await buildBundleIncompatibleBentoEvent(c, db, onboardingOrgId, appId, trackedBody, identity)
  const aiInstructionsCopiedBentoEvent = buildAiInstructionsCopiedBentoEvent({
    appId,
    event: trackedBody.event,
    nonPersonTags: body.nonPersonTags,
    orgId: onboardingOrgId,
  })

  // CLI bundle upload warning when the zip is over the 20 MB alert threshold
  // and the zip is actually uploaded (`--delta-only` skips it).
  // PostHog already records `App Too Large`; this Bento signal lets a lifecycle
  // automation email org admins (gated by the `app_too_large` preference).
  const appTooLargeBentoEvent: BentoTrackingPayload | undefined = await buildAppTooLargeTrackedBentoEvent(c, db, onboardingOrgId, appId, trackedBody)

  // Exactly one of these is ever set (distinct event names); `??` picks the active one.
  const bentoEvent = appOnboardingReadyBentoEvent ?? onboardingBentoEvent ?? builderBentoEvent ?? planCheckoutBentoEvent ?? bundleIncompatibleBentoEvent ?? aiInstructionsCopiedBentoEvent ?? appTooLargeBentoEvent
  await sendEventToTracking(c, addAuthenticatedApiKeyIdToTrackingPayload({
    ...trackedBody,
    bento: bentoEvent === bundleIncompatibleBentoEvent && bentoEvent?.data.gated ? { ...bentoEvent, event: 'bundle_safe_expected' } : bentoEvent,
    sentToBento: Boolean(bentoEvent),
    groups: verifiedOrgId ? { organization: verifiedOrgId } : undefined,
  }, apikeyId), { posthog: false })

  await markBuilderChecklistFromAnalytics(c, appId, trackedBody)

  await markAppOnboardingLoginFromTracking(c, trackedBody.channel, trackedBody.event)
  // AI onboarding page: tick "logged in" / "MCP installed" from the agent's first events.
  await markAiOnboardingAgentConnected(c, trackedBody.channel, trackedBody.event)

  await recordUserBentoEvent(c, {
    userId: c.get('auth')!.userId,
    sourceEvent: trackedBody.event,
    tags: { ...trackedBody.tags, ...body.nonPersonTags },
    orgId: verifiedOrgId,
    appId: verifiedOrgId ? appId : undefined,
  })

  // Acceptance confirms durable PostHog persistence, independently of provider delivery.
  logAcceptedEvent(c, identity, acceptedAt)
  return { event_id: identity.event_id }
}
