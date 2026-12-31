import type { Context } from 'hono'
import type { JsonInput } from 'reylo'
import { BENTO_EMPTY_FIELD_VALUE, isBentoConfigured, trackBentoEvents, updateBentoFields } from './bento.ts'
import {
  getUserBentoEventsState,
  lockUserBentoEventsState,
  patchUserBentoEvents,
} from './billing_queries.generated.ts'
import { cloudlogErr, serializeError } from './logging.ts'
import { beginWriteTransaction, checkoutPgClient, closeClient, getPgClient, releasePgClient } from './pg.ts'
import { backgroundTask } from './utils.ts'

export type TelemetryValue = string | number | boolean
type UserBentoDetails = Record<string, TelemetryValue>

type DetailField
  = | { key: string, type: 'boolean' }
    | { key: string, type: 'integer', min: number, max: number }
    | { key: string, type: 'string', maxLength: number }

interface UserBentoEventMapping {
  bentoEvent: UserBentoEventName
  delivery: 'every' | 'once'
  fields: readonly DetailField[]
}

export const USER_BENTO_EVENT_NAMES = [
  'cli:command_invoked',
  'cli:login_successful',
  'cli:onboarding_run_started',
  'user:desktop_handoff_requested',
  'user:login',
] as const

export type UserBentoEventName = typeof USER_BENTO_EVENT_NAMES[number]

const USER_BENTO_EVENT_REGISTRY = {
  'CLI Command Invoked': {
    bentoEvent: 'cli:command_invoked',
    delivery: 'once',
    fields: [
      { key: 'command_path', type: 'string', maxLength: 128 },
      { key: 'flags', type: 'string', maxLength: 512 },
      { key: 'flags_count', type: 'integer', min: 0, max: 128 },
      { key: 'positional_arg_count', type: 'integer', min: 0, max: 128 },
    ],
  },
  'User CLI login': {
    bentoEvent: 'cli:login_successful',
    delivery: 'once',
    fields: [],
  },
  'User Login': {
    bentoEvent: 'user:login',
    delivery: 'every',
    fields: [],
  },
  // Phone signups who chose "continue on my computer". The in-app magic link expires after 1 hour,
  // so a Bento automation sends a durable link to /onboarding/app and a reminder until the first upload.
  'onboarding_desktop_handoff_email_requested': {
    bentoEvent: 'user:desktop_handoff_requested',
    delivery: 'once',
    fields: [
      { key: 'status', type: 'string', maxLength: 16 },
    ],
  },
  'onboarding-run-started': {
    bentoEvent: 'cli:onboarding_run_started',
    delivery: 'once',
    fields: [
      { key: 'onboarding_event_version', type: 'integer', min: 1, max: 100 },
      { key: 'onboarding_journey_id', type: 'string', maxLength: 80 },
      { key: 'onboarding_run_id', type: 'string', maxLength: 80 },
      { key: 'resume_available', type: 'boolean' },
      { key: 'resume_journey_id', type: 'string', maxLength: 80 },
      { key: 'resumed_from_run_id', type: 'string', maxLength: 80 },
      { key: 'saved_step', type: 'integer', min: 0, max: 1_000 },
      { key: 'total_steps', type: 'integer', min: 0, max: 1_000 },
    ],
  },
} as const satisfies Record<string, UserBentoEventMapping>

type SourceEventName = keyof typeof USER_BENTO_EVENT_REGISTRY

export interface MappedUserBentoEvent {
  bentoEvent: UserBentoEventName
  delivery: UserBentoEventMapping['delivery']
  details: UserBentoDetails
}

export interface StoredUserBentoEvent {
  details: UserBentoDetails[]
  occurrence_count: number
  sent_at?: string
}

export type StoredUserBentoEvents = Partial<Record<UserBentoEventName, StoredUserBentoEvent>>

export const MAX_USER_BENTO_DETAILS = 5

const USER_BENTO_TIMEOUT_MS = 5_000
const ONBOARDING_FOLLOWUP_DELAY_MS = 15 * 60 * 1_000

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// A real app name can be "none" or start with "none:". Store such names with a
// "none:" prefix so the templates can tell them apart from the cleared
// placeholder ("none", BENTO_EMPTY_FIELD_VALUE), and strip one prefix when rendering.
const ENCODED_APP_NAME_PREFIX = 'none:'

function encodeBentoAppName(value: string) {
  return value === 'none' || value.startsWith(ENCODED_APP_NAME_PREFIX)
    ? ENCODED_APP_NAME_PREFIX + value
    : value
}

function truncate(value: string, maxLength: number) {
  return Array.from(value).slice(0, maxLength).join('')
}

function validIsoDate(value: unknown): value is string {
  if (typeof value !== 'string')
    return false
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value
}

export function buildUserBentoFieldUpdate(input: {
  observedAt: string
  sourceEvent: string
  tags?: Record<string, unknown>
}): Record<string, string> | undefined {
  if (!validIsoDate(input.observedAt))
    return undefined

  if (input.sourceEvent === 'onboarding_resume_restarted') {
    // Bento ignores "" field values, so reset with its empty placeholder.
    return {
      preorg_app_id: BENTO_EMPTY_FIELD_VALUE,
      preorg_app_name: BENTO_EMPTY_FIELD_VALUE,
      preorg_app_name_followup_at: BENTO_EMPTY_FIELD_VALUE,
      preorg_intent: BENTO_EMPTY_FIELD_VALUE,
    }
  }

  if (input.sourceEvent !== 'onboarding_step_completed' || input.tags?.flow !== 'pre_org')
    return undefined

  const step = input.tags.step
  if (step === 'intent' && typeof input.tags.intent === 'string' && input.tags.intent.length > 0)
    return { preorg_intent: truncate(input.tags.intent, 32) }

  const followupAt = new Date(Date.parse(input.observedAt) + ONBOARDING_FOLLOWUP_DELAY_MS).toISOString()
  if (step === 'app_name' && typeof input.tags.app_name === 'string' && input.tags.app_name.length > 0) {
    return {
      ...(typeof input.tags.app_id === 'string' && input.tags.app_id.length > 0
        ? { preorg_app_id: truncate(input.tags.app_id, 255) }
        : {}),
      // Keep a real name like "none" distinct from the cleared placeholder.
      preorg_app_name: encodeBentoAppName(truncate(input.tags.app_name, 255)),
      preorg_app_name_followup_at: followupAt,
    }
  }
  if (step === 'app_id' && typeof input.tags.app_id === 'string' && input.tags.app_id.length > 0) {
    return {
      preorg_app_id: truncate(input.tags.app_id, 255),
      preorg_app_name_followup_at: followupAt,
    }
  }
  return undefined
}

function sourceMapping(event: string) {
  if (!Object.hasOwn(USER_BENTO_EVENT_REGISTRY, event))
    return undefined
  return USER_BENTO_EVENT_REGISTRY[event as SourceEventName]
}

function mappingForBentoEvent(event: UserBentoEventName) {
  return (Object.entries(USER_BENTO_EVENT_REGISTRY) as Array<[
    SourceEventName,
    UserBentoEventMapping,
  ]>).find(([, mapping]) => mapping.bentoEvent === event)
}

function copyMappedFields(
  target: UserBentoDetails,
  tags: Record<string, unknown> | undefined,
  fields: readonly DetailField[],
) {
  for (const field of fields) {
    const value = tags?.[field.key]
    if (field.type === 'string' && typeof value === 'string' && value.length > 0) {
      target[field.key] = truncate(value, field.maxLength)
    }
    else if (field.type === 'boolean' && typeof value === 'boolean') {
      target[field.key] = value
    }
    else if (
      field.type === 'integer'
      && typeof value === 'number'
      && Number.isInteger(value)
      && value >= field.min
      && value <= field.max
    ) {
      target[field.key] = value
    }
  }
}

export function buildMappedUserBentoEvent(input: {
  appId?: string
  observedAt: string
  orgId?: string
  sourceEvent: string
  tags?: Record<string, unknown>
}): MappedUserBentoEvent | undefined {
  const mapping = sourceMapping(input.sourceEvent)
  if (!mapping || !validIsoDate(input.observedAt))
    return undefined

  const details: UserBentoDetails = {
    observed_at: input.observedAt,
    source_event: input.sourceEvent,
  }
  if (input.orgId)
    details.org_id = truncate(input.orgId, 64)
  if (input.appId)
    details.app_id = truncate(input.appId, 255)
  copyMappedFields(details, input.tags, mapping.fields)
  return { bentoEvent: mapping.bentoEvent, delivery: mapping.delivery, details }
}

function sanitizeStoredDetail(
  event: UserBentoEventName,
  value: unknown,
): UserBentoDetails | undefined {
  if (!isJsonObject(value) || !validIsoDate(value.observed_at))
    return undefined
  const mapped = mappingForBentoEvent(event)
  if (!mapped)
    return undefined
  const [sourceEvent, mapping] = mapped
  const details: UserBentoDetails = {
    observed_at: value.observed_at,
    source_event: sourceEvent,
  }
  if (typeof value.org_id === 'string' && value.org_id.length > 0)
    details.org_id = truncate(value.org_id, 64)
  if (typeof value.app_id === 'string' && value.app_id.length > 0)
    details.app_id = truncate(value.app_id, 255)
  copyMappedFields(details, value, mapping.fields)
  return details
}

export function parseUserBentoEvents(onboarding: unknown): StoredUserBentoEvents {
  if (!isJsonObject(onboarding) || !isJsonObject(onboarding.bento_events))
    return {}

  const result: StoredUserBentoEvents = {}
  for (const event of USER_BENTO_EVENT_NAMES) {
    const raw = onboarding.bento_events[event]
    if (!isJsonObject(raw))
      continue
    const sanitizedDetails = (Array.isArray(raw.details) ? raw.details : [])
      .map(detail => sanitizeStoredDetail(event, detail))
      .filter((detail): detail is UserBentoDetails => detail !== undefined)
    const details = sanitizedDetails.length <= MAX_USER_BENTO_DETAILS
      ? sanitizedDetails
      : [
          sanitizedDetails[0]!,
          ...sanitizedDetails.slice(-(MAX_USER_BENTO_DETAILS - 1)),
        ]
    const sentAt = validIsoDate(raw.sent_at) ? raw.sent_at : undefined
    const storedCount = typeof raw.occurrence_count === 'number'
      && Number.isSafeInteger(raw.occurrence_count)
      && raw.occurrence_count >= 0
      ? raw.occurrence_count
      : 0
    if (!sentAt && details.length === 0)
      continue
    result[event] = {
      details,
      occurrence_count: Math.max(storedCount, sanitizedDetails.length),
      ...(sentAt ? { sent_at: sentAt } : {}),
    }
  }
  return result
}

export function appendUserBentoObservation(
  events: StoredUserBentoEvents,
  observation: MappedUserBentoEvent,
): StoredUserBentoEvents {
  const current = events[observation.bentoEvent]
  if (validIsoDate(current?.sent_at))
    return events

  const details = [...(current?.details ?? []), observation.details]
  const retained = details.length <= MAX_USER_BENTO_DETAILS
    ? details
    : [details[0]!, ...details.slice(-(MAX_USER_BENTO_DETAILS - 1))]
  const storedCount = typeof current?.occurrence_count === 'number'
    && Number.isSafeInteger(current.occurrence_count)
    && current.occurrence_count >= 0
    ? current.occurrence_count
    : 0
  const currentCount = Math.max(storedCount, current?.details.length ?? 0)
  const occurrenceCount = Math.min(Number.MAX_SAFE_INTEGER, currentCount + 1)
  return {
    ...events,
    [observation.bentoEvent]: {
      details: retained,
      occurrence_count: occurrenceCount,
    },
  }
}

export function getPendingUserBentoEvents(
  events: StoredUserBentoEvents,
): Array<{
  event: UserBentoEventName
  state: StoredUserBentoEvent
}> {
  return USER_BENTO_EVENT_NAMES.flatMap((event) => {
    const state = events[event]
    return state && !validIsoDate(state.sent_at) && state.details.length > 0
      ? [{ event, state }]
      : []
  })
}

export interface RecordUserBentoEventInput {
  appId?: string
  observedAt?: string
  orgId?: string
  sourceEvent: string
  tags?: Record<string, unknown>
  userId: string
}

function logUserBentoError(
  c: Context,
  phase: 'observe' | 'deliver',
  userId: string,
  event: string | undefined,
  error: unknown,
) {
  cloudlogErr({
    requestId: c.get('requestId'),
    message: 'user Bento event delivery failed',
    phase,
    userId,
    event,
    error: serializeError(error),
  })
}

async function deliverEveryUserBentoEvent(
  c: Context,
  email: string,
  observation: MappedUserBentoEvent,
) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), USER_BENTO_TIMEOUT_MS)
  try {
    await trackBentoEvents(c, email, [{ event: observation.bentoEvent, data: observation.details }], controller.signal)
  }
  finally {
    clearTimeout(timeout)
  }
}

async function deliverUserBentoFields(
  c: Context,
  email: string,
  fields: Record<string, string>,
) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), USER_BENTO_TIMEOUT_MS)
  try {
    await updateBentoFields(c, email, fields, controller.signal)
  }
  finally {
    clearTimeout(timeout)
  }
}

function rollbackReleaseError(error: unknown): Error {
  return error instanceof Error ? error : new Error('PostgreSQL rollback failed')
}

async function persistUserBentoObservation(
  c: Context,
  userId: string,
  observation: MappedUserBentoEvent,
): Promise<boolean> {
  let pool: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pool = await getPgClient(c)
    const client = await checkoutPgClient(pool)
    let transactionOpen = false
    let rollbackError: Error | undefined
    try {
      await beginWriteTransaction(client)
      transactionOpen = true
      const lockedUser = await lockUserBentoEventsState.run(client, { userId })
      if (!lockedUser) {
        await client.query('COMMIT')
        transactionOpen = false
        return false
      }

      const storedEvents = parseUserBentoEvents(lockedUser.onboarding)
      if (validIsoDate(storedEvents[observation.bentoEvent]?.sent_at)) {
        await client.query('COMMIT')
        transactionOpen = false
        return getPendingUserBentoEvents(storedEvents).length > 0
      }

      const nextEvents = appendUserBentoObservation(storedEvents, observation)
      const changedEvent = nextEvents[observation.bentoEvent]
      await patchUserBentoEvents.run(client, {
        userId,
        eventsPatch: { [observation.bentoEvent]: changedEvent } as unknown as JsonInput,
      })
      await client.query('COMMIT')
      transactionOpen = false
      return getPendingUserBentoEvents(nextEvents).length > 0
    }
    catch (error) {
      if (transactionOpen) {
        try {
          await client.query('ROLLBACK')
          transactionOpen = false
        }
        catch (error) {
          rollbackError = rollbackReleaseError(error)
          logUserBentoError(c, 'observe', userId, observation.bentoEvent, error)
        }
      }
      logUserBentoError(c, 'observe', userId, observation.bentoEvent, error)
      return false
    }
    finally {
      try {
        releasePgClient(pool, client, rollbackError)
      }
      catch (error) {
        logUserBentoError(c, 'observe', userId, observation.bentoEvent, error)
      }
    }
  }
  catch (error) {
    logUserBentoError(c, 'observe', userId, observation.bentoEvent, error)
    return false
  }
  finally {
    if (pool) {
      try {
        await closeClient(c, pool)
      }
      catch (error) {
        logUserBentoError(c, 'observe', userId, observation.bentoEvent, error)
      }
    }
  }
}

export async function deliverPendingUserBentoEvents(
  c: Context,
  userId: string,
): Promise<boolean> {
  if (!isBentoConfigured(c))
    return false

  let pool: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pool = await getPgClient(c)
    const client = await checkoutPgClient(pool)
    let transactionOpen = false
    let rollbackError: Error | undefined
    try {
      await beginWriteTransaction(client)
      transactionOpen = true
      const lockedUser = await lockUserBentoEventsState.run(client, { userId })
      if (!lockedUser) {
        await client.query('COMMIT')
        transactionOpen = false
        return true
      }

      const pending = getPendingUserBentoEvents(parseUserBentoEvents(lockedUser.onboarding))
      if (pending.length === 0) {
        await client.query('COMMIT')
        transactionOpen = false
        return true
      }

      // Keep this per-user lock through the bounded Bento request intentionally:
      // concurrent deliveries must observe sent_at before deciding to send again.
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), USER_BENTO_TIMEOUT_MS)
      let accepted: boolean | undefined
      try {
        accepted = await trackBentoEvents(c, lockedUser.email, pending.map(item => ({
          event: item.event,
          data: {
            occurrence_count: item.state.occurrence_count,
            observations: item.state.details,
          },
        })), controller.signal)
      }
      finally {
        clearTimeout(timeout)
      }
      if (accepted !== true)
        throw new Error('Bento did not accept the complete user event batch')

      const sentAt = new Date().toISOString()
      const sentPatch = Object.fromEntries(pending.map(item => [
        item.event,
        { ...item.state, sent_at: sentAt },
      ]))
      await patchUserBentoEvents.run(client, {
        userId,
        eventsPatch: sentPatch as unknown as JsonInput,
      })
      await client.query('COMMIT')
      transactionOpen = false
      return true
    }
    catch (error) {
      if (transactionOpen) {
        try {
          await client.query('ROLLBACK')
          transactionOpen = false
        }
        catch (error) {
          rollbackError = rollbackReleaseError(error)
          logUserBentoError(c, 'deliver', userId, undefined, error)
        }
      }
      logUserBentoError(c, 'deliver', userId, undefined, error)
      return false
    }
    finally {
      try {
        releasePgClient(pool, client, rollbackError)
      }
      catch (error) {
        logUserBentoError(c, 'deliver', userId, undefined, error)
      }
    }
  }
  catch (error) {
    logUserBentoError(c, 'deliver', userId, undefined, error)
    return false
  }
  finally {
    if (pool) {
      try {
        await closeClient(c, pool)
      }
      catch (error) {
        logUserBentoError(c, 'deliver', userId, undefined, error)
      }
    }
  }
}

export async function recordUserBentoEvent(
  c: Context,
  input: RecordUserBentoEventInput,
): Promise<void> {
  const observedAt = input.observedAt ?? new Date().toISOString()
  const fieldUpdate = buildUserBentoFieldUpdate({
    observedAt,
    sourceEvent: input.sourceEvent,
    tags: input.tags,
  })
  const observation = buildMappedUserBentoEvent({
    appId: input.appId,
    observedAt,
    orgId: input.orgId,
    sourceEvent: input.sourceEvent,
    tags: input.tags,
  })
  const delivery = fieldUpdate
    ? { fields: fieldUpdate, type: 'fields' as const }
    : observation
      ? { observation, type: 'event' as const }
      : undefined
  if (!delivery)
    return

  try {
    let fastPool: Awaited<ReturnType<typeof getPgClient>> | undefined
    let fastEmail: string | undefined
    let fastState: StoredUserBentoEvents
    try {
      fastPool = await getPgClient(c)
      const fastRow = await getUserBentoEventsState.run(fastPool, { userId: input.userId })
      fastEmail = fastRow?.email
      fastState = parseUserBentoEvents(fastRow?.onboarding)
    }
    finally {
      if (fastPool)
        await closeClient(c, fastPool)
    }

    const fastPending = getPendingUserBentoEvents(fastState)
    if (delivery.type === 'fields') {
      if (fastEmail)
        await backgroundTask(c, deliverUserBentoFields(c, fastEmail, delivery.fields))
      else
        logUserBentoError(c, 'deliver', input.userId, '$update_fields', new Error('User email unavailable'))
      if (fastPending.length > 0)
        await backgroundTask(c, deliverPendingUserBentoEvents(c, input.userId))
      return
    }

    const mappedObservation = delivery.observation
    if (mappedObservation.delivery === 'every') {
      if (fastEmail)
        await backgroundTask(c, deliverEveryUserBentoEvent(c, fastEmail, mappedObservation))
      else
        logUserBentoError(c, 'deliver', input.userId, mappedObservation.bentoEvent, new Error('User email unavailable'))
      if (fastPending.length > 0)
        await backgroundTask(c, deliverPendingUserBentoEvents(c, input.userId))
      return
    }

    const currentSent = validIsoDate(fastState[mappedObservation.bentoEvent]?.sent_at)
    if (currentSent && fastPending.length === 0)
      return

    const hasPending = currentSent
      ? fastPending.length > 0
      : await persistUserBentoObservation(c, input.userId, mappedObservation)
    if (hasPending)
      await backgroundTask(c, deliverPendingUserBentoEvents(c, input.userId))
  }
  catch (error) {
    logUserBentoError(c, 'observe', input.userId, delivery.type === 'fields' ? '$update_fields' : delivery.observation.bentoEvent, error)
  }
}
