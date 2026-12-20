import type { CapgoClient } from '../utils'
import type { ChannelAddOptions } from '../schemas/channel'
import { intro, log, outro } from '@clack/prompts'
import { trackEvent } from '../analytics/track'
import { checkAppExistsAndHasPermissionOrgErr } from '../api/app'
import { createChannel, findChannel } from '../api/channels'
import { isChannelAlreadyExistsError } from '../init/channel-conflict'
import { CliUserError } from '../shared/cli-user-error'
import {
  createCapgoClient,
  findSavedKey,
  formatCapgoCliInvokeError,
  formatError,
  getAppId,
  getCapgoCliHttpStatus,
  getConfig,
  getOrganizationId,
  readCapgoCliApiErrorPayload,
  sendEvent,
} from '../utils'

export async function isChannelReadableByCaller(
  client: CapgoClient,
  appId: string,
  channelName: string,
): Promise<boolean | null> {
  const { data, error } = await findChannel(client, appId, channelName)
  if (error)
    return null
  return !!data
}

export type ChannelAddDuplicateOutcome = 'duplicate_readable' | 'duplicate_inaccessible' | 'not_duplicate'

function isChannelExistsPayload(error: unknown): boolean {
  if (!error || typeof error !== 'object')
    return false
  const candidate = error as { error?: unknown, code?: unknown }
  return candidate.error === 'channel_exists' || candidate.code === 'channel_exists'
}

export async function resolveChannelAddDuplicateOutcome(
  params: {
    createError: unknown
    client: CapgoClient
    appId: string
    channelName: string
    createOnly?: boolean
    httpStatus?: number
  },
  deps: {
    isChannelReadableByCaller?: typeof isChannelReadableByCaller
  } = {},
): Promise<ChannelAddDuplicateOutcome> {
  // POST /channel verifies app.create_channel before returning HTTP 409 channel_exists
  // for create_only requests, so treat it directly as an existing channel even if a
  // follow-up read lags behind a write or returns no row.
  if (params.createOnly === true && params.httpStatus === 409 && isChannelExistsPayload(params.createError))
    return 'duplicate_readable'

  if (!isChannelAlreadyExistsError(params.createError))
    return 'not_duplicate'

  const readable = await (deps.isChannelReadableByCaller ?? isChannelReadableByCaller)(
    params.client,
    params.appId,
    params.channelName,
  )

  if (readable === true)
    return 'duplicate_readable'
  if (readable === false)
    return 'duplicate_inaccessible'

  throw new Error('Cannot verify channel access for this API key. Grant app.read_channels or channel.read, then retry.')
}

export type ChannelAddOutcome = 'created' | 'exists'

export async function addChannelInternal(
  channelId: string,
  appId: string,
  options: ChannelAddOptions,
  silent = false,
): Promise<Record<string, unknown> & { name: string, outcome: ChannelAddOutcome }> {
  if (!silent)
    intro('Create channel')

  options.apikey = options.apikey || findSavedKey()
  const extConfig = appId ? undefined : await getConfig(silent).catch(() => undefined)
  appId = getAppId(appId, extConfig?.config)

  if (!options.apikey) {
    if (!silent)
      log.error('Missing API key, you need to provide an API key to upload your bundle')
    throw new Error('Missing API key')
  }

  if (!appId) {
    if (!silent)
      log.error('Missing argument, you need to provide a appId, or be in a capacitor project')
    throw new CliUserError('Missing appId')
  }

  const client = await createCapgoClient(options.apikey, options.apiHost, silent)
  // Creating a channel needs the exact RBAC permission. The backend and channels
  // INSERT RLS remain authoritative, so a key without app.create_channel is denied.
  const preflight = await checkAppExistsAndHasPermissionOrgErr(client, options.apikey, appId, 'app.create_channel', silent)

  // --default creates or flips a channel to public, which the backend only
  // allows with app.update_settings (Write/Developer keys hold
  // app.create_channel without it). Check it up front when the channel is
  // missing or still private so the key owner gets the missing permission,
  // not a bare cannot_access_app. POST /channel is an upsert and skips that
  // guard when the channel is already public, so match that boundary. If
  // this key cannot read the channel, or when createOnly is set (where an
  // unreadable existing private channel should return channel_exists instead
  // of failing an update preflight), skip the client-side preflight and let
  // the backend verify creation/update permissions authoritatively.
  if (options.default && !options.createOnly) {
    const existing = await findChannel(client, appId, channelId)
    if (!existing.error && existing.data?.public !== true) {
      try {
        await checkAppExistsAndHasPermissionOrgErr(client, options.apikey, appId, 'app.update_settings', silent, true)
      }
      catch (error) {
        if (!silent && error instanceof CliUserError)
          log.warn('--default makes the channel public for every device, so it needs app.update_settings. Use an admin or all-access key, or create the channel without --default.')
        throw error
      }
    }
  }

  if (!silent)
    log.info(`Creating channel ${appId}#${channelId} to Capgo`)

  const orgId = preflight?.orgId ?? await getOrganizationId(options.apikey!, appId, { apiHost: client.apiHost })
  const res = await createChannel({
    apikey: options.apikey!,
    silent,
    apiHost: client.apiHost,
  }, {
    channel: channelId,
    app_id: appId,
    version: null,
    allow_device_self_set: options.selfAssign ?? false,
    public: options.default ?? false,
    ...(options.createOnly ? { create_only: true } : {}),
  })

  if (res.error) {
    const httpStatus = getCapgoCliHttpStatus(res.error)
    const errorPayload = await readCapgoCliApiErrorPayload(res.error)
    const createErrorDetail = await formatCapgoCliInvokeError(res.error)
    let duplicateOutcome: ChannelAddDuplicateOutcome
    try {
      duplicateOutcome = await resolveChannelAddDuplicateOutcome({
        createError: isChannelExistsPayload(errorPayload) ? errorPayload : createErrorDetail,
        client,
        appId,
        channelName: channelId,
        createOnly: options.createOnly,
        httpStatus,
      })
    }
    catch (ownershipError) {
      const message = formatError(ownershipError)
      if (!silent)
        log.error(`Cannot create Channel 🙀\n${message}`)
      throw new Error(`Cannot create channel: ${message}`)
    }

    if (duplicateOutcome === 'duplicate_readable') {
      void trackEvent({
        channel: 'channel',
        event: 'CLI Recovered Channel Already Exists',
        appId,
        apikey: options.apikey!,
        orgId,
        apiHost: client.apiHost,
        tags: { channel: channelId },
      })

      if (!silent) {
        log.success(
          options.createOnly
            ? `Channel "${channelId}" already exists; preserved existing configuration`
            : `Channel ${channelId} already exists ✅`,
        )
        outro('Done ✅')
      }

      return { name: channelId, outcome: 'exists' }
    }

    if (duplicateOutcome === 'duplicate_inaccessible') {
      const message = `Channel ${channelId} already exists but is not accessible with this API key`
      if (!silent)
        log.error(`Cannot create Channel 🙀\n${message}`)
      throw new Error(`Cannot create channel: ${message}`)
    }

    const message = createErrorDetail
    if (!silent)
      log.error(`Cannot create Channel 🙀\n${message}`)
    throw new Error(`Cannot create channel: ${message}`)
  }

  await sendEvent(options.apikey, {
    channel: 'channel',
    event: 'Create channel',
    org_id: orgId,
    tracking_version: 2,
    tags: {
      'app-id': appId,
      'channel': channelId,
    },
  }, false, undefined, client.apiHost).catch(() => {})

  if (!silent) {
    log.success('Channel created ✅')
    outro('Done ✅')
  }

  // POST /channel returns { status: 'ok' } when creating without a bundle promote;
  // add the channel name and outcome so callers can distinguish created vs existing.
  const data = res.data && typeof res.data === 'object' ? res.data as Record<string, unknown> : {}
  return { ...data, name: channelId, outcome: 'created' }
}

export async function addChannel(channelId: string, appId: string, options: ChannelAddOptions) {
  await addChannelInternal(channelId, appId, {
    ...options,
    createOnly: Boolean(options.createOnly),
  }, false)
}
