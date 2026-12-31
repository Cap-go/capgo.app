import type { Context } from 'hono'
import { Buffer } from 'node:buffer'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import type { MiddlewareKeyVariables } from './hono.ts'
import { isAnalyticsEngineIndexValid, toAnalyticsEngineIndex, writeAnalyticsDataPoint } from '../plugin_runtime/utils/analyticsEngineWrite.ts'
import { escapeSqlString, formatDateCF, normalizeAnalyticsLimit, runQueryToCFA } from './cloudflare.ts'
import { quickError, simpleError } from './hono.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { getEnv } from './utils.ts'

const NOTIFICATION_BUCKET_COUNT = 256
const NOTIFICATION_REGISTRY_RETENTION_DAYS = 92
const DEFAULT_NOTIFICATION_REGISTRY_DATASET = 'notification_registry'
const DEFAULT_NOTIFICATION_EVENTS_DATASET = 'notification_events'
const MAX_TAGS = 32
const MAX_TAG_LENGTH = 64
const MAX_ATTRIBUTES_BLOB_LENGTH = 2048

function rejectFailedNotificationWrite(
  wrote: boolean,
  status503: { code: string, message: string },
) {
  if (!wrote)
    throw quickError(503, status503.code, status503.message)
}
const IDENTITY_PROOF_PREFIX = 'identity-proof:v1'
const EVENT_PROOF_PREFIX = 'event-proof:v1'
const DELIVERY_EVENT_PROOF_PREFIX = 'delivery-event-proof:v1'
const AES_GCM_AUTH_TAG_LENGTH = 16
export const CF_QUEUE_SEND_BATCH_MAX = 100
// Cloudflare Queues caps sendBatch() at 256 KB (262,144 bytes) including per-message envelope metadata.
export const CF_QUEUE_SEND_BATCH_MAX_BYTES = 200_000
const CF_QUEUE_SEND_BATCH_ITEM_OVERHEAD_BYTES = 64

export interface NotificationQueueBinding {
  send?: (body: NativeNotificationQueueMessage, options?: { delaySeconds?: number }) => Promise<unknown>
  sendBatch?: (messages: Array<{ body: NativeNotificationQueueMessage, delaySeconds?: number }>) => Promise<unknown>
}

export type NativeNotificationPlatform = 'ios' | 'android'
export type NativeNotificationProvider = 'fcm' | 'apns'
export type NativeNotificationPermission = 'unknown' | 'prompt' | 'granted' | 'denied'
export type NativeNotificationEvent
  = | 'queued'
    | 'sent'
    | 'provider_accepted'
    | 'received'
    | 'opened'
    | 'failed'
    | 'permission_changed'
    | 'background_started'
    | 'background_finished'
    | 'badge_set'
    | 'badge_applied'

export interface NativeNotificationTarget {
  externalId?: string
  recipientKey?: string
  deviceKey?: string
  tag?: string
  broadcast?: boolean
}

export interface NativeNotificationProviderConfig {
  provider: NativeNotificationProvider
  status: string
  config: Record<string, unknown>
  secretRef?: string | null
  secretCiphertext?: string | null
}

export interface NativeNotificationRegisterInput {
  appId: string
  externalId: string
  nativeInstallId: string
  pushToken: string
  provider: NativeNotificationProvider
  platform: NativeNotificationPlatform
  locale?: string
  timezone?: string
  appVersion?: string
  pluginVersion?: string
  tags?: string[]
  attributes?: Record<string, unknown>
  permission?: NativeNotificationPermission
  badge?: number
  badgeRevision?: number
  active?: boolean
  consent?: boolean
}

export interface NativeNotificationResolvedIdentity {
  appId: string
  recipientKey: string
  deviceKey: string
  bucket: string
  index: string
}

export interface NativeNotificationRegistryRow {
  device_key: string
  recipient_key: string
  encrypted_token: string
  token_hash: string
  provider: NativeNotificationProvider
  platform: NativeNotificationPlatform
  locale: string
  timezone: string
  app_version: string
  plugin_version: string
  tags: string
  attributes: string
  active: number
  badge: number
  badge_revision?: number
  permission: number
  consent: number
  updated_at: string
}

export interface NativeNotificationEventInput {
  appId: string
  event: NativeNotificationEvent
  campaignId?: string
  notificationId?: string
  externalId?: string
  nativeInstallId?: string
  recipientKey?: string
  deviceKey?: string
  provider?: NativeNotificationProvider
  platform?: NativeNotificationPlatform
  error?: string
  badge?: number
  badgeRevision?: number
  eventId?: string
  occurredAt?: string
}

export interface NativeNotificationQueueMessage {
  kind: 'send' | 'badge' | 'update_check'
  appId: string
  campaignId: string
  payload: Record<string, unknown>
  target?: NativeNotificationTarget
  buckets?: string[]
  registryCursorDeviceKey?: string
  devices?: NativeNotificationRegistryRow[]
  limit?: number
  badge?: number
  badgeRevision?: number
  providerConfigs?: NativeNotificationProviderConfig[]
  attempt?: number
  sendBatchSize?: number
  skipQueuedEvents?: boolean
}

export interface NativeNotificationStatsRow {
  event: string
  count: number
}

export interface NativeNotificationBadgeStateRow {
  badge: number
  badge_revision: number
  event_id: string
  updated_at: string
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/

export function sha256HexSync(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function deriveNotificationHmacKeyBuffer(secret: string): Buffer {
  return Buffer.from(secret, 'utf8')
}

export function deriveNotificationAesKeyBuffer(secret: string): Buffer {
  return createHash('sha256').update(secret, 'utf8').digest()
}

function hmacHexSync(key: string | Buffer, value: string): string {
  return createHmac('sha256', key).update(value, 'utf8').digest('hex')
}

function getNotificationHashSecret(c: Context): string {
  const secret = getEnv(c, 'NOTIFICATIONS_HMAC_SECRET') || getEnv(c, 'API_SECRET')
  if (!secret)
    throw simpleError('missing_notifications_hmac_secret', 'Missing notification HMAC secret')
  return secret
}

function getNotificationTokenSecret(c: Context): string {
  const secret = getEnv(c, 'NOTIFICATIONS_TOKEN_SECRET') || getEnv(c, 'API_SECRET')
  if (!secret)
    throw simpleError('missing_notifications_token_secret', 'Missing notification token secret')
  return secret
}

function safeDatasetName(name: string, fallback: string): string {
  return /^\w+$/.test(name) ? name : fallback
}

function getRegistryDataset(c: Context): string {
  return safeDatasetName(getEnv(c, 'NOTIFICATION_REGISTRY_DATASET') || DEFAULT_NOTIFICATION_REGISTRY_DATASET, DEFAULT_NOTIFICATION_REGISTRY_DATASET)
}

function getEventsDataset(c: Context): string {
  return safeDatasetName(getEnv(c, 'NOTIFICATION_EVENTS_DATASET') || DEFAULT_NOTIFICATION_EVENTS_DATASET, DEFAULT_NOTIFICATION_EVENTS_DATASET)
}

function permissionToNumber(permission: NativeNotificationPermission | undefined): number {
  switch (permission) {
    case 'granted': return 2
    case 'denied': return 3
    case 'prompt': return 1
    default: return 0
  }
}

export function shouldTrackNotificationPermissionChanged(previous: NativeNotificationPermission | undefined, next: NativeNotificationPermission | undefined): boolean {
  return !previous || previous !== next
}

function trimText(value: string | undefined, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

export function normalizeNotificationTag(tag: string | undefined): string {
  return typeof tag === 'string' ? tag.trim().toLowerCase().replace(/[^a-z0-9_.:-]/g, '_').slice(0, MAX_TAG_LENGTH) : ''
}

function normalizeTags(tags: string[] | undefined): string {
  if (!Array.isArray(tags))
    return ''
  const normalized = [...new Set(tags
    .filter(tag => typeof tag === 'string')
    .map(tag => normalizeNotificationTag(tag))
    .filter(Boolean))]
    .slice(0, MAX_TAGS)
  return normalized.length ? `|${normalized.join('|')}|` : ''
}

function normalizeAttributes(attributes: Record<string, unknown> | undefined): string {
  if (!attributes || typeof attributes !== 'object')
    return ''
  const json = JSON.stringify(attributes)
  return json.length > MAX_ATTRIBUTES_BLOB_LENGTH ? '' : json
}

export function getNotificationBucket(key: string): string {
  const prefix = key.toLowerCase().replace(/[^a-f0-9]/g, '').slice(0, 2)
  return prefix.padEnd(2, '0')
}

export function getAllNotificationBuckets(): string[] {
  return Array.from({ length: NOTIFICATION_BUCKET_COUNT }, (_, index) => index.toString(16).padStart(2, '0'))
}

/** Registry index of one recipient bucket, mapped to fit the Analytics Engine index limit. */
export function getNotificationIndex(appId: string, bucket: string): string {
  return toAnalyticsEngineIndex(`${appId}:${bucket}`)
}

/**
 * Events index: the app id, or `${appId}:${campaignId}` (cut to 96 chars, as
 * stored since launch) for campaign events. When the composite cannot fit the
 * index limit, campaign events fall back to the app index: campaign reads also
 * filter on blob2, and app-wide reads still match them.
 */
export function getNotificationEventIndex(appId: string, campaignId?: string): string {
  const appIndex = toAnalyticsEngineIndex(appId)
  if (!campaignId || appIndex !== appId)
    return appIndex
  const campaignIndex = `${appId}:${campaignId}`.slice(0, 96)
  return isAnalyticsEngineIndexValid(campaignIndex) ? campaignIndex : appIndex
}

function isCampaignScopedNotificationEvent(event: NativeNotificationEvent) {
  return event !== 'permission_changed' && event !== 'badge_applied'
}

export async function deriveNativeNotificationIdentity(
  c: Context,
  appId: string,
  externalId: string,
  nativeInstallId: string,
): Promise<NativeNotificationResolvedIdentity> {
  const secret = getNotificationHashSecret(c)
  const recipientKey = hmacHexSync(secret, `recipient:${appId}:${externalId}`)
  const deviceKey = hmacHexSync(secret, `device:${appId}:${nativeInstallId}`)
  const bucket = getNotificationBucket(recipientKey)
  return {
    appId,
    recipientKey,
    deviceKey,
    bucket,
    index: getNotificationIndex(appId, bucket),
  }
}

export async function deriveRecipientKey(c: Context, appId: string, externalId: string): Promise<string> {
  return hmacHexSync(getNotificationHashSecret(c), `recipient:${appId}:${externalId}`)
}

export async function deriveDeviceKey(c: Context, appId: string, nativeInstallId: string): Promise<string> {
  return hmacHexSync(getNotificationHashSecret(c), `device:${appId}:${nativeInstallId}`)
}

function secureCompare(left: string, right: string): boolean {
  if (!left || !right)
    return false
  let diff = left.length ^ right.length
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index++)
    diff |= (left.codePointAt(index % left.length) ?? 0) ^ (right.codePointAt(index % right.length) ?? 0)
  return diff === 0
}

export async function createNotificationIdentityProof(c: Context, appId: string, externalId: string): Promise<string> {
  return hmacHexSync(getNotificationHashSecret(c), `${IDENTITY_PROOF_PREFIX}:${appId}:${externalId}`)
}

export async function verifyNotificationIdentityProof(c: Context, appId: string, externalId: string, proof: string): Promise<boolean> {
  return secureCompare(proof, await createNotificationIdentityProof(c, appId, externalId))
}

export async function createNotificationEventProof(c: Context, appId: string, recipientKey: string, deviceKey: string): Promise<string> {
  return hmacHexSync(getNotificationHashSecret(c), `${EVENT_PROOF_PREFIX}:${appId}:${recipientKey}:${deviceKey}`)
}

export async function verifyNotificationEventProof(c: Context, appId: string, recipientKey: string, deviceKey: string, proof: string): Promise<boolean> {
  return secureCompare(proof, await createNotificationEventProof(c, appId, recipientKey, deviceKey))
}

export function createNotificationDeliveryEventProofSync(key: string | Buffer, params: {
  appId: string
  recipientKey: string
  deviceKey: string
  campaignId: string
  notificationId: string
  event: NativeNotificationEvent
}): string {
  return hmacHexSync(key, `${DELIVERY_EVENT_PROOF_PREFIX}:${params.appId}:${params.recipientKey}:${params.deviceKey}:${params.campaignId}:${params.notificationId}:${params.event}`)
}

export async function createNotificationDeliveryEventProofFromSecret(secret: string, params: {
  appId: string
  recipientKey: string
  deviceKey: string
  campaignId: string
  notificationId: string
  event: NativeNotificationEvent
}): Promise<string> {
  return createNotificationDeliveryEventProofSync(secret, params)
}

export async function createNotificationDeliveryEventProof(c: Context, params: {
  appId: string
  recipientKey: string
  deviceKey: string
  campaignId: string
  notificationId: string
  event: NativeNotificationEvent
}): Promise<string> {
  return createNotificationDeliveryEventProofFromSecret(getNotificationHashSecret(c), params)
}

export async function verifyNotificationDeliveryEventProof(c: Context, params: {
  appId: string
  recipientKey: string
  deviceKey: string
  campaignId: string
  notificationId: string
  event: NativeNotificationEvent
  proof: string
}): Promise<boolean> {
  return secureCompare(params.proof, await createNotificationDeliveryEventProof(c, params))
}

export function getNotificationDeliveryEventId(params: {
  appId: string
  event: NativeNotificationEvent
  campaignId: string
  notificationId: string
  deviceKey: string
}): string {
  return `${params.event}:${params.appId}:${params.campaignId}:${params.notificationId}:${params.deviceKey}`
}

function encryptWithSecretKey(secret: string, plaintext: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', deriveNotificationAesKeyBuffer(secret), iv, { authTagLength: AES_GCM_AUTH_TAG_LENGTH })
  const encrypted = cipher.update(plaintext, 'utf8')
  const final = cipher.final()
  const authTag = cipher.getAuthTag()
  const payload = final.length === 0 ? Buffer.concat([encrypted, authTag]) : Buffer.concat([encrypted, final, authTag])
  return `v1:${iv.toString('base64url')}:${payload.toString('base64url')}`
}

export function decryptNotificationCiphertextSync(key: Buffer, ciphertext: string): string {
  const parts = ciphertext.split(':')
  if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2] || !BASE64URL_RE.test(parts[1]) || !BASE64URL_RE.test(parts[2]))
    throw simpleError('invalid_notification_secret_ciphertext', 'Invalid notification secret ciphertext')
  const iv = Buffer.from(parts[1], 'base64url')
  const payload = Buffer.from(parts[2], 'base64url')
  if (iv.length === 0 || payload.length < AES_GCM_AUTH_TAG_LENGTH)
    throw simpleError('invalid_notification_secret_ciphertext', 'Invalid notification secret ciphertext')
  const tagOffset = payload.length - AES_GCM_AUTH_TAG_LENGTH
  const encrypted = payload.subarray(0, tagOffset)
  const authTag = payload.subarray(tagOffset)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AES_GCM_AUTH_TAG_LENGTH })
    decipher.setAuthTag(authTag)
    const decrypted = decipher.update(encrypted)
    const final = decipher.final()
    return final.length === 0 ? decrypted.toString('utf8') : Buffer.concat([decrypted, final]).toString('utf8')
  }
  catch {
    throw simpleError('invalid_notification_secret_ciphertext', 'Invalid notification secret ciphertext')
  }
}

async function decryptWithSecretKey(secret: string, ciphertext: string): Promise<string> {
  return decryptNotificationCiphertextSync(deriveNotificationAesKeyBuffer(secret), ciphertext)
}

export function getNotificationTokenSecretFromValue(secret: string): string {
  if (!secret)
    throw simpleError('missing_notifications_token_secret', 'Missing notification token secret')
  return secret
}

export async function encryptNotificationToken(c: Context, token: string): Promise<string> {
  return encryptWithSecretKey(getNotificationTokenSecret(c), token)
}

export async function decryptNotificationToken(c: Context, encryptedToken: string): Promise<string> {
  return decryptWithSecretKey(getNotificationTokenSecret(c), encryptedToken)
}

export async function encryptProviderSecret(c: Context, secretMaterial: string): Promise<string> {
  return encryptWithSecretKey(getNotificationTokenSecret(c), secretMaterial)
}

export async function decryptProviderSecretWithSecretKey(secretKey: string, ciphertext: string): Promise<string> {
  return decryptWithSecretKey(getNotificationTokenSecretFromValue(secretKey), ciphertext)
}

export function parseProviderSecretMaterial(secretMaterial: string): unknown {
  const trimmed = secretMaterial.trim()
  if (!trimmed)
    throw simpleError('missing_notification_secret_material', 'Missing notification platform secret material')
  if (trimmed.includes('-----BEGIN'))
    return trimmed
  try {
    return JSON.parse(trimmed)
  }
  catch {
    return trimmed
  }
}

export async function trackNotificationRegistrationCF(c: Context<MiddlewareKeyVariables>, input: NativeNotificationRegisterInput) {
  if (!c.env.NOTIFICATION_REGISTRY) {
    cloudlog({ requestId: c.get('requestId'), message: 'NOTIFICATION_REGISTRY not available, native notification registration rejected' })
    throw simpleError('notification_registry_not_configured', 'Notification registry is not configured')
  }

  const identity = await deriveNativeNotificationIdentity(c, input.appId, input.externalId, input.nativeInstallId)
  const encryptedToken = await encryptNotificationToken(c, input.pushToken)
  const tokenHash = sha256HexSync(input.pushToken)

  const wroteRegistry = writeAnalyticsDataPoint(c.env.NOTIFICATION_REGISTRY, {
    blobs: [
      identity.deviceKey,
      identity.recipientKey,
      encryptedToken,
      tokenHash,
      input.provider,
      input.platform,
      trimText(input.locale, 32),
      trimText(input.timezone, 64),
      trimText(input.appVersion, 80),
      trimText(input.pluginVersion, 32),
      normalizeTags(input.tags),
      normalizeAttributes(input.attributes),
    ],
    doubles: [
      input.active === false ? 0 : 1,
      Math.max(0, Math.trunc(input.badge ?? 0)),
      permissionToNumber(input.permission),
      input.consent === false ? 0 : 1,
      Math.max(0, Math.trunc(input.badgeRevision ?? 0)),
    ],
    indexes: [identity.index],
  }, { requestId: c.get?.('requestId'), source: 'NOTIFICATION_REGISTRY' })
  rejectFailedNotificationWrite(wroteRegistry, {
    code: 'notification_registry_write_failed',
    message: 'Notification registry is unavailable',
  })

  return identity
}

export function tombstoneNotificationRegistrationCF(c: Context<MiddlewareKeyVariables>, params: {
  appId: string
  recipientKey: string
  deviceKey: string
  provider?: NativeNotificationProvider
  platform?: NativeNotificationPlatform
  badge?: number
  permission?: NativeNotificationPermission
}) {
  if (!c.env.NOTIFICATION_REGISTRY)
    return

  const tombstoneIndex = getNotificationIndex(params.appId, getNotificationBucket(params.recipientKey))
  const wrote = writeAnalyticsDataPoint(c.env.NOTIFICATION_REGISTRY, {
    blobs: [
      params.deviceKey,
      params.recipientKey,
      '',
      '',
      params.provider ?? '',
      params.platform ?? '',
      '',
      '',
      '',
      '',
      '',
      '',
    ],
    doubles: [
      0,
      Math.max(0, Math.trunc(params.badge ?? 0)),
      permissionToNumber(params.permission),
      0,
      0,
    ],
    indexes: [tombstoneIndex],
  }, { requestId: c.get?.('requestId'), source: 'NOTIFICATION_REGISTRY_tombstone' })
  rejectFailedNotificationWrite(wrote, {
    code: 'notification_registry_tombstone_failed',
    message: 'Notification registry tombstone failed',
  })
}

export function buildNotificationRegistryLookupQuery(params: {
  dataset: string
  appId: string
  buckets?: string[]
  recipientKey?: string
  deviceKey?: string
  deviceKeyAfter?: string
  tag?: string
  limit?: number
  orderByDeviceKey?: boolean
  now?: Date
}) {
  const since = new Date((params.now?.getTime() ?? Date.now()) - NOTIFICATION_REGISTRY_RETENTION_DAYS * 24 * 60 * 60 * 1000)
  const indexes = resolveNotificationBuckets(params).map(bucket => `'${escapeSqlString(getNotificationIndex(params.appId, bucket))}'`).join(', ')
  const innerConditions = [
    `index1 IN (${indexes})`,
    `timestamp >= toDateTime('${formatDateCF(since)}')`,
  ]
  const outerConditions = ['active = 1', 'consent = 1']

  if (params.deviceKey)
    innerConditions.push(`blob1 = '${escapeSqlString(params.deviceKey)}'`)
  if (params.deviceKeyAfter)
    innerConditions.push(`blob1 > '${escapeSqlString(params.deviceKeyAfter)}'`)
  if (params.recipientKey)
    outerConditions.push(`recipient_key = '${escapeSqlString(params.recipientKey)}'`)
  if (params.deviceKey)
    outerConditions.push(`device_key = '${escapeSqlString(params.deviceKey)}'`)
  if (params.deviceKeyAfter)
    outerConditions.push(`device_key > '${escapeSqlString(params.deviceKeyAfter)}'`)
  const tag = normalizeNotificationTag(params.tag)
  if (tag)
    outerConditions.push(`position('|${escapeSqlString(tag)}|' IN tags) > 0`)

  const limit = normalizeAnalyticsLimit(params.limit, 1000)
  return `SELECT *
FROM (
  SELECT
    argMax(blob1, timestamp) AS device_key,
    argMax(blob2, timestamp) AS recipient_key,
    argMax(blob3, timestamp) AS encrypted_token,
    argMax(blob4, timestamp) AS token_hash,
    argMax(blob5, timestamp) AS provider,
    argMax(blob6, timestamp) AS platform,
    argMax(blob7, timestamp) AS locale,
    argMax(blob8, timestamp) AS timezone,
    argMax(blob9, timestamp) AS app_version,
    argMax(blob10, timestamp) AS plugin_version,
    argMax(blob11, timestamp) AS tags,
    argMax(blob12, timestamp) AS attributes,
    argMax(double1, timestamp) AS active,
    argMax(double2, timestamp) AS badge,
    argMax(double3, timestamp) AS permission,
    argMax(double4, timestamp) AS consent,
    argMax(double5, timestamp) AS badge_revision,
    max(timestamp) AS updated_at
  FROM ${params.dataset}
  WHERE ${innerConditions.join(' AND ')}
  GROUP BY blob1
)
WHERE ${outerConditions.join(' AND ')}
ORDER BY ${params.orderByDeviceKey ? 'device_key ASC' : 'updated_at DESC'}
LIMIT ${limit}`
}

function resolveNotificationBuckets(params: {
  buckets?: string[]
  recipientKey?: string
  deviceKey?: string
}) {
  if (params.buckets?.length)
    return params.buckets
  if (params.recipientKey)
    return [getNotificationBucket(params.recipientKey)]
  return getAllNotificationBuckets()
}

export async function readNotificationRegistrationsCF(c: Context<MiddlewareKeyVariables>, params: {
  appId: string
  recipientKey?: string
  deviceKey?: string
  deviceKeyAfter?: string
  tag?: string
  buckets?: string[]
  limit?: number
  orderByDeviceKey?: boolean
}) {
  if (!getEnv(c, 'CF_ANALYTICS_TOKEN') || !getEnv(c, 'CF_ACCOUNT_ANALYTICS_ID'))
    return [] as NativeNotificationRegistryRow[]

  const query = buildNotificationRegistryLookupQuery({
    dataset: getRegistryDataset(c),
    appId: params.appId,
    buckets: resolveNotificationBuckets(params),
    recipientKey: params.recipientKey,
    deviceKey: params.deviceKey,
    deviceKeyAfter: params.deviceKeyAfter,
    tag: params.tag,
    limit: params.limit,
    orderByDeviceKey: params.orderByDeviceKey,
  })

  cloudlog({ requestId: c.get('requestId'), message: 'readNotificationRegistrationsCF query', query })
  try {
    return await runQueryToCFA<NativeNotificationRegistryRow>(c, query)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'readNotificationRegistrationsCF error', error: serializeError(error) })
    throw simpleError('notification_registry_query_failed', 'Notification registry lookup failed')
  }
}

export const MAX_ORG_NOTIFICATION_STATS_APPS = 64

/** Dedup key for AE event rows without blob9: CFA has no concat/toString. */
export const NOTIFICATION_STATS_EVENT_DEDUP_EXPR
  = `if(blob9 = '', format('{}:{}:{}:{}', timestamp, blob1, blob3, blob4), blob9)`

export function buildNotificationStatsQuery(params: {
  dataset: string
  appId?: string
  appIds?: string[]
  campaignId?: string
  days?: number
  now?: Date
}) {
  const rawDays = Number(params.days)
  const days = Number.isFinite(rawDays) ? Math.min(Math.max(Math.trunc(rawDays), 1), 92) : 30
  const since = new Date((params.now?.getTime() ?? Date.now()) - days * 24 * 60 * 60 * 1000)
  const appIds = (params.appIds?.length
    ? params.appIds
    : (params.appId ? [params.appId] : [])).filter(Boolean)
  if (!appIds.length)
    throw new Error('buildNotificationStatsQuery requires appId or appIds')

  let indexCondition: string
  if (params.campaignId) {
    if (appIds.length !== 1)
      throw new Error('campaign_id stats require a single appId')
    indexCondition = `index1 = '${escapeSqlString(getNotificationEventIndex(appIds[0]!, params.campaignId))}' AND blob2 = '${escapeSqlString(params.campaignId)}'`
  }
  else {
    indexCondition = appIds.map((appId) => {
      const appIndex = escapeSqlString(getNotificationEventIndex(appId))
      return `(index1 = '${appIndex}' OR startsWith(index1, '${appIndex}:'))`
    }).join(' OR ')
  }

  return `SELECT blob1 AS event, COUNT(DISTINCT ${NOTIFICATION_STATS_EVENT_DEDUP_EXPR}) AS count\n`
    + `FROM ${params.dataset}\n`
    + `WHERE timestamp >= toDateTime('${formatDateCF(since)}')\n`
    + `  AND (${indexCondition})\n`
    + `GROUP BY blob1\n`
    + `ORDER BY count DESC`
}

export async function readNotificationStatsCF(c: Context<MiddlewareKeyVariables>, params: {
  appId?: string
  appIds?: string[]
  campaignId?: string
  days?: number
  throwOnError?: boolean
}) {
  if (!getEnv(c, 'CF_ANALYTICS_TOKEN') || !getEnv(c, 'CF_ACCOUNT_ANALYTICS_ID'))
    return [] as NativeNotificationStatsRow[]
  const query = buildNotificationStatsQuery({
    dataset: getEventsDataset(c),
    appId: params.appId,
    appIds: params.appIds,
    campaignId: params.campaignId,
    days: params.days,
  })
  try {
    return await runQueryToCFA<NativeNotificationStatsRow>(c, query)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'readNotificationStatsCF error', error: serializeError(error) })
    if (params.throwOnError)
      throw error
    return [] as NativeNotificationStatsRow[]
  }
}

export function buildNotificationBadgeStateQuery(params: {
  dataset: string
  appId: string
  recipientKey: string
  deviceKey: string
  days?: number
  now?: Date
}) {
  const days = Math.min(Math.max(Math.trunc(params.days ?? 92), 1), 92)
  const since = new Date((params.now?.getTime() ?? Date.now()) - days * 24 * 60 * 60 * 1000)
  const appIndex = escapeSqlString(getNotificationEventIndex(params.appId))
  return `SELECT
  argMax(double1, timestamp) AS badge,
  argMax(double2, timestamp) AS badge_revision,
  argMax(blob9, timestamp) AS event_id,
  max(timestamp) AS updated_at
FROM ${params.dataset}
WHERE timestamp >= toDateTime('${formatDateCF(since)}')
  AND (index1 = '${appIndex}' OR startsWith(index1, '${appIndex}:'))
  AND blob1 = 'badge_set'
  AND blob4 = '${escapeSqlString(params.deviceKey)}'
  AND blob5 = '${escapeSqlString(params.recipientKey)}'
GROUP BY blob4
ORDER BY updated_at DESC
LIMIT 1`
}

export async function readNotificationBadgeStateCF(c: Context<MiddlewareKeyVariables>, params: {
  appId: string
  recipientKey: string
  deviceKey: string
}) {
  if (!getEnv(c, 'CF_ANALYTICS_TOKEN') || !getEnv(c, 'CF_ACCOUNT_ANALYTICS_ID'))
    return null
  const query = buildNotificationBadgeStateQuery({
    dataset: getEventsDataset(c),
    appId: params.appId,
    recipientKey: params.recipientKey,
    deviceKey: params.deviceKey,
  })
  try {
    const rows = await runQueryToCFA<NativeNotificationBadgeStateRow>(c, query)
    return rows[0] ?? null
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'readNotificationBadgeStateCF error', error: serializeError(error) })
    return null
  }
}

export async function trackNotificationEventCF(c: Context<MiddlewareKeyVariables>, input: NativeNotificationEventInput) {
  if (!c.env.NOTIFICATION_EVENTS)
    return

  const campaignId = isCampaignScopedNotificationEvent(input.event) ? input.campaignId : undefined
  const notificationId = isCampaignScopedNotificationEvent(input.event) ? input.notificationId : undefined
  let recipientKey = input.recipientKey ?? ''
  let deviceKey = input.deviceKey ?? ''
  if (!recipientKey && input.externalId)
    recipientKey = await deriveRecipientKey(c, input.appId, input.externalId)
  if (!deviceKey && input.nativeInstallId)
    deviceKey = await deriveDeviceKey(c, input.appId, input.nativeInstallId)

  const index = getNotificationEventIndex(input.appId, campaignId)
  const wrote = writeAnalyticsDataPoint(c.env.NOTIFICATION_EVENTS, {
    blobs: [
      input.event,
      campaignId ?? '',
      notificationId ?? '',
      deviceKey,
      recipientKey,
      input.provider ?? '',
      input.error ?? '',
      input.platform ?? '',
      input.eventId ?? '',
      input.occurredAt ?? '',
    ],
    doubles: [
      Math.max(0, Math.trunc(input.badge ?? 0)),
      Math.max(0, Math.trunc(input.badgeRevision ?? 0)),
    ],
    indexes: [index],
  }, { requestId: c.get?.('requestId'), source: 'NOTIFICATION_EVENTS' })
  rejectFailedNotificationWrite(wrote, {
    code: 'notification_event_write_failed',
    message: 'Notification event write failed',
  })
}

function estimateQueueBatchItemBytes(body: NativeNotificationQueueMessage): number {
  return Buffer.byteLength(JSON.stringify(body), 'utf8') + CF_QUEUE_SEND_BATCH_ITEM_OVERHEAD_BYTES
}

export async function enqueueNativeNotificationMessages(
  queue: NotificationQueueBinding,
  messages: NativeNotificationQueueMessage[],
): Promise<void> {
  if (!messages.length)
    return
  if (typeof queue.sendBatch === 'function') {
    const sendBatch = queue.sendBatch.bind(queue)
    const batches: Array<Array<{ body: NativeNotificationQueueMessage }>> = []
    let currentBatch: Array<{ body: NativeNotificationQueueMessage }> = []
    let currentBytes = 0

    for (const body of messages) {
      const itemBytes = estimateQueueBatchItemBytes(body)
      if (
        currentBatch.length > 0
        && (currentBatch.length >= CF_QUEUE_SEND_BATCH_MAX || currentBytes + itemBytes > CF_QUEUE_SEND_BATCH_MAX_BYTES)
      ) {
        batches.push(currentBatch)
        currentBatch = []
        currentBytes = 0
      }
      currentBatch.push({ body })
      currentBytes += itemBytes
      if (currentBatch.length >= CF_QUEUE_SEND_BATCH_MAX || currentBytes >= CF_QUEUE_SEND_BATCH_MAX_BYTES) {
        batches.push(currentBatch)
        currentBatch = []
        currentBytes = 0
      }
    }
    if (currentBatch.length > 0)
      batches.push(currentBatch)

    await Promise.all(batches.map(batch => sendBatch(batch)))
    return
  }
  if (typeof queue.send !== 'function')
    throw new Error('Notification queue is not configured')
  const send = queue.send.bind(queue)
  await Promise.all(messages.map(message => send(message)))
}

export async function enqueueNativeNotification(c: Context<MiddlewareKeyVariables>, message: NativeNotificationQueueMessage) {
  const queue = c.env.NOTIFICATION_QUEUE as NotificationQueueBinding | undefined
  if (!queue || (typeof queue.send !== 'function' && typeof queue.sendBatch !== 'function'))
    return false
  if (typeof queue.send === 'function')
    await queue.send(message)
  else
    await queue.sendBatch!([{ body: message }])
  return true
}

export async function enqueueNativeNotificationFanout(c: Context<MiddlewareKeyVariables>, message: NativeNotificationQueueMessage, buckets: string[]) {
  const queue = c.env.NOTIFICATION_QUEUE as NotificationQueueBinding | undefined
  if (!queue || (typeof queue.send !== 'function' && typeof queue.sendBatch !== 'function'))
    return false

  if (message.limit) {
    const singleMessage: NativeNotificationQueueMessage = {
      ...message,
      buckets,
      devices: undefined,
    }
    if (typeof queue.send === 'function')
      await queue.send(singleMessage)
    else
      await queue.sendBatch!([{ body: singleMessage }])
    return true
  }

  const messages = buckets.map(bucket => ({
    ...message,
    buckets: [bucket],
    devices: undefined,
  }))
  await enqueueNativeNotificationMessages(queue, messages)
  return true
}
