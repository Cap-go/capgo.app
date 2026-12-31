import type { MessageBatch } from '@cloudflare/workers-types'
import { Buffer } from 'node:buffer'
import type {
  NativeNotificationProvider,
  NativeNotificationProviderConfig,
  NativeNotificationQueueMessage,
  NativeNotificationRegistryRow,
  NotificationQueueBinding,
} from './nativeNotifications.ts'
import {
  buildNotificationRegistryLookupQuery,
  createNotificationDeliveryEventProofSync,
  decryptNotificationCiphertextSync,
  deriveNotificationAesKeyBuffer,
  deriveNotificationHmacKeyBuffer,
  enqueueNativeNotificationMessages,
  getAllNotificationBuckets,
  getNotificationBucket,
  getNotificationEventIndex,
  getNotificationIndex,
  sha256HexSync,
} from './nativeNotifications.ts'
import { type AnalyticsEngineDatasetLike, writeAnalyticsDataPoint } from '../plugin_runtime/utils/analyticsEngineWrite.ts'

type NotificationEnv = Record<string, unknown>
const MAX_NOTIFICATION_RETRY_ATTEMPTS = 3
const DEFAULT_NOTIFICATION_SEND_BATCH_SIZE = 50
// Matches Cloudflare Workers' 6 simultaneous outbound connection limit per invocation; configurable via NOTIFICATION_SEND_CONCURRENCY.
export const NATIVE_NOTIFICATION_SEND_CONCURRENCY = 6
const MAX_NOTIFICATION_SEND_CONCURRENCY = 32
const DEFAULT_NOTIFICATION_RETRY_DELAY_SECONDS = 30
const DEFAULT_NOTIFICATION_REGISTRY_DATASET = 'notification_registry'

const MAX_ISOLATE_CACHE_ENTRIES = 64
const FCM_ACCESS_TOKEN_MAX_TTL_MS = 50 * 60 * 1000
const FCM_ACCESS_TOKEN_SAFETY_MARGIN_SECONDS = 120
// Apple requires provider tokens to be refreshed at most once every 20m and at least once every 60m.
const APNS_JWT_TTL_MS = 45 * 60 * 1000
const PROVIDER_SECRET_CACHE_TTL_MS = 10 * 60 * 1000
const DERIVED_KEY_CACHE_TTL_MS = 10 * 60 * 1000

interface TimedCacheEntry<T> {
  value: T
  expiresAt: number
}

interface CachedAesKey {
  key: Buffer
  keyDigest: string
}

interface FcmAccessTokenResult {
  token: string
  refreshable: boolean
  generation: number
}

interface ApnsJwtResult {
  jwt: string
  generation: number
}

interface CachedFcmTokenEntry {
  promise: Promise<FcmAccessTokenResult>
  resolvedToken?: string
}

interface CachedApnsJwtEntry {
  promise: Promise<ApnsJwtResult>
  resolvedJwt?: string
}

interface CredentialAuthRefreshState<T> {
  generation: number
  promise?: Promise<T>
  refreshedValue?: T
  terminalOutcome?: SendOutcome
}

// Isolate-level caches store ONLY resolved values with bounded size + TTL (never cross-request Promises).
const isolateAesKeyCache = new Map<string, TimedCacheEntry<CachedAesKey>>()
const isolateHmacKeyCache = new Map<string, TimedCacheEntry<Buffer>>()
const isolateProviderSecretCache = new Map<string, TimedCacheEntry<unknown>>()
const isolateFcmTokenCache = new Map<string, TimedCacheEntry<string>>()
const isolateApnsJwtCache = new Map<string, TimedCacheEntry<string>>()

export function clearNativeNotificationIsolateCaches(): void {
  isolateAesKeyCache.clear()
  isolateHmacKeyCache.clear()
  isolateProviderSecretCache.clear()
  isolateFcmTokenCache.clear()
  isolateApnsJwtCache.clear()
}

function getTimedCacheValue<T>(cache: Map<string, TimedCacheEntry<T>>, key: string, now = Date.now()): T | undefined {
  const entry = cache.get(key)
  if (!entry)
    return undefined
  if (entry.expiresAt <= now) {
    cache.delete(key)
    return undefined
  }
  // Refresh insertion order for LRU eviction.
  cache.delete(key)
  cache.set(key, entry)
  return entry.value
}

function setTimedCacheValue<T>(
  cache: Map<string, TimedCacheEntry<T>>,
  key: string,
  value: T,
  ttlMs: number,
  maxEntries = MAX_ISOLATE_CACHE_ENTRIES,
  now = Date.now(),
): void {
  if (ttlMs <= 0) {
    cache.delete(key)
    return
  }
  cache.delete(key)
  if (cache.size >= maxEntries) {
    for (const [entryKey, entry] of cache) {
      if (entry.expiresAt <= now)
        cache.delete(entryKey)
    }
    while (cache.size >= maxEntries) {
      const oldestKey = cache.keys().next().value
      if (oldestKey === undefined)
        break
      cache.delete(oldestKey)
    }
  }
  cache.set(key, { value, expiresAt: now + ttlMs })
}

interface SendOutcome {
  ok: boolean
  transient: boolean
  invalidToken?: boolean
  notificationId?: string
  error?: string
}

interface SendCredentialCache {
  aesKeys: Map<string, CachedAesKey>
  hmacKeys: Map<string, Buffer>
  providerCredentialKeys: Map<string, string>
  providerSecrets: Map<string, unknown>
  fcmAccessTokens: Map<string, CachedFcmTokenEntry>
  fcmTokenRetries: Map<string, number>
  fcmAuthRefreshes: Map<string, CredentialAuthRefreshState<FcmAccessTokenResult>>
  apnsJwtTokens: Map<string, CachedApnsJwtEntry>
  apnsAuthRefreshes: Map<string, CredentialAuthRefreshState<ApnsJwtResult>>
}

const MAX_FCM_TOKEN_TRANSIENT_RETRIES = 2

class FcmTokenExchangeError extends Error {
  readonly transient: boolean
  constructor(message: string, transient: boolean) {
    super(message)
    this.name = 'FcmTokenExchangeError'
    this.transient = transient
  }
}

interface ConcurrencyLimiter {
  run: <T>(task: () => Promise<T>) => Promise<T>
}

interface AnalyticsApiResponse {
  data: Array<Record<string, unknown>>
  meta?: Array<{ name: string, type: string }>
}

interface NativeNotificationProcessResult {
  retryDevices: NativeNotificationRegistryRow[]
  remainingDevices: NativeNotificationRegistryRow[]
  continuationMessage?: NativeNotificationQueueMessage
}

interface ResolvedDevicePage {
  devices: NativeNotificationRegistryRow[]
  remainingDevices: NativeNotificationRegistryRow[]
  continuationMessage?: NativeNotificationQueueMessage
}

const textEncoder = new TextEncoder()

function readEnv(env: NotificationEnv, name: string): string {
  const value = env[name]
  if (typeof value === 'string')
    return value
  if (value && typeof value === 'object' && 'value' in value && typeof (value as { value?: unknown }).value === 'string')
    return (value as { value: string }).value
  return ''
}

function readEnvInt(env: NotificationEnv, name: string, fallback: number, max: number): number {
  const raw = Number(readEnv(env, name))
  if (!Number.isFinite(raw) || raw <= 0)
    return fallback
  return Math.min(Math.max(1, Math.trunc(raw)), max)
}

function resolveSendBatchSize(env: NotificationEnv, message: NativeNotificationQueueMessage): number {
  return Math.min(
    Math.max(1, Math.trunc(message.sendBatchSize ?? readEnvInt(env, 'NOTIFICATION_SEND_BATCH_SIZE', DEFAULT_NOTIFICATION_SEND_BATCH_SIZE, 500))),
    500,
  )
}

function resolveSendConcurrency(env: NotificationEnv): number {
  return readEnvInt(env, 'NOTIFICATION_SEND_CONCURRENCY', NATIVE_NOTIFICATION_SEND_CONCURRENCY, MAX_NOTIFICATION_SEND_CONCURRENCY)
}

export function createConcurrencyLimiter(limit: number): ConcurrencyLimiter {
  const maxConcurrent = Math.max(1, Math.trunc(limit))
  let active = 0
  const waiting: Array<() => void> = []

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (active >= maxConcurrent) {
        await new Promise<void>((resolve) => {
          waiting.push(resolve)
        })
      }
      else {
        active += 1
      }
      try {
        return await task()
      }
      finally {
        const next = waiting.shift()
        if (next)
          next()
        else
          active -= 1
      }
    },
  }
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (!items.length)
    return
  const workerCount = Math.min(Math.max(1, Math.trunc(concurrency)), items.length)
  let nextIndex = 0
  let aborted = false
  let firstError: unknown
  let hasError = false
  await Promise.allSettled(Array.from({ length: workerCount }, async () => {
    while (!aborted) {
      const currentIndex = nextIndex
      if (currentIndex >= items.length)
        return
      nextIndex += 1
      try {
        await worker(items[currentIndex]!, currentIndex)
      }
      catch (error) {
        if (!hasError) {
          hasError = true
          firstError = error
        }
        aborted = true
        return
      }
    }
  }))
  if (hasError)
    throw firstError
}

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url')
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const base64 = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '')
  const decoded = Buffer.from(base64, 'base64')
  return decoded.buffer.slice(decoded.byteOffset, decoded.byteOffset + decoded.byteLength)
}

function jsonBase64Url(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
}

function getAesKey(secret: string, cache: SendCredentialCache): CachedAesKey {
  const batchCached = cache.aesKeys.get(secret)
  if (batchCached)
    return batchCached
  const isolateCached = getTimedCacheValue(isolateAesKeyCache, secret)
  if (isolateCached) {
    cache.aesKeys.set(secret, isolateCached)
    return isolateCached
  }
  const key = deriveNotificationAesKeyBuffer(secret)
  const created: CachedAesKey = { key, keyDigest: key.toString('hex') }
  setTimedCacheValue(isolateAesKeyCache, secret, created, DERIVED_KEY_CACHE_TTL_MS)
  cache.aesKeys.set(secret, created)
  return created
}

function getHmacKey(env: NotificationEnv, cache: SendCredentialCache): Buffer {
  const secret = getNotificationHashSecret(env)
  const batchCached = cache.hmacKeys.get(secret)
  if (batchCached)
    return batchCached
  const isolateCached = getTimedCacheValue(isolateHmacKeyCache, secret)
  if (isolateCached) {
    cache.hmacKeys.set(secret, isolateCached)
    return isolateCached
  }
  const key = deriveNotificationHmacKeyBuffer(secret)
  setTimedCacheValue(isolateHmacKeyCache, secret, key, DERIVED_KEY_CACHE_TTL_MS)
  cache.hmacKeys.set(secret, key)
  return key
}

function decryptToken(env: NotificationEnv, encryptedToken: string, cache: SendCredentialCache): string {
  const secret = readEnv(env, 'NOTIFICATIONS_TOKEN_SECRET') || readEnv(env, 'API_SECRET')
  if (!secret)
    throw new Error('Missing notification token secret')
  const { key } = getAesKey(secret, cache)
  try {
    return decryptNotificationCiphertextSync(key, encryptedToken)
  }
  catch {
    throw new Error('Invalid notification token ciphertext')
  }
}

function getString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function getBoolean(value: unknown): boolean {
  return value === true || value === 'true'
}

function providerCredentialCacheKey(
  env: NotificationEnv,
  providerConfig: NativeNotificationProviderConfig,
  cache?: SendCredentialCache,
): string {
  if (providerConfig.secretCiphertext)
    return `ciphertext:${providerConfig.secretCiphertext}`
  const secretRef = providerConfig.secretRef ?? ''
  if (!secretRef)
    return 'ref:'
  const batchKey = `ref:${secretRef}`
  const cached = cache?.providerCredentialKeys.get(batchKey)
  if (cached)
    return cached
  const raw = readEnv(env, secretRef)
  const resolved = raw ? `ref:${secretRef}:${sha256HexSync(raw)}` : batchKey
  cache?.providerCredentialKeys.set(batchKey, resolved)
  return resolved
}

function resolveProviderSecretValue(
  env: NotificationEnv,
  providerConfig: NativeNotificationProviderConfig,
  cache: SendCredentialCache,
): unknown {
  if (providerConfig.secretCiphertext) {
    const secretKey = readEnv(env, 'NOTIFICATIONS_TOKEN_SECRET') || readEnv(env, 'API_SECRET')
    if (!secretKey)
      throw new Error('Missing notification token secret')
    const secretCiphertext = providerConfig.secretCiphertext
    const { key: aesKey, keyDigest } = getAesKey(secretKey, cache)
    const cacheKey = `${keyDigest}:ciphertext:${secretCiphertext}`
    if (cache.providerSecrets.has(cacheKey))
      return cache.providerSecrets.get(cacheKey)
    const isolateCached = getTimedCacheValue(isolateProviderSecretCache, cacheKey)
    if (isolateCached !== undefined) {
      cache.providerSecrets.set(cacheKey, isolateCached)
      return isolateCached
    }
    const plaintext = decryptNotificationCiphertextSync(aesKey, secretCiphertext)
    let parsed: unknown
    try {
      parsed = JSON.parse(plaintext)
    }
    catch {
      parsed = plaintext
    }
    setTimedCacheValue(isolateProviderSecretCache, cacheKey, parsed, PROVIDER_SECRET_CACHE_TTL_MS)
    cache.providerSecrets.set(cacheKey, parsed)
    return parsed
  }
  if (!providerConfig.secretRef)
    return null
  const secretRef = providerConfig.secretRef
  const batchKey = `ref:${secretRef}`
  if (cache.providerSecrets.has(batchKey))
    return cache.providerSecrets.get(batchKey)
  const raw = readEnv(env, secretRef)
  if (!raw)
    return null
  const isolateKey = providerCredentialCacheKey(env, providerConfig, cache)
  const isolateCached = getTimedCacheValue(isolateProviderSecretCache, isolateKey)
  if (isolateCached !== undefined) {
    cache.providerSecrets.set(batchKey, isolateCached)
    return isolateCached
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch {
    parsed = raw
  }
  setTimedCacheValue(isolateProviderSecretCache, isolateKey, parsed, PROVIDER_SECRET_CACHE_TTL_MS)
  cache.providerSecrets.set(batchKey, parsed)
  return parsed
}

function createSendCredentialCache(): SendCredentialCache {
  return {
    aesKeys: new Map(),
    hmacKeys: new Map(),
    providerCredentialKeys: new Map(),
    providerSecrets: new Map(),
    fcmAccessTokens: new Map(),
    fcmTokenRetries: new Map(),
    fcmAuthRefreshes: new Map(),
    apnsJwtTokens: new Map(),
    apnsAuthRefreshes: new Map(),
  }
}

function getProviderConfig(message: NativeNotificationQueueMessage, provider: NativeNotificationProvider): NativeNotificationProviderConfig | null {
  return message.providerConfigs?.find(config => config.provider === provider && config.status === 'configured') ?? null
}

function safeDatasetName(name: string, fallback: string): string {
  return /^\w+$/.test(name) ? name : fallback
}

function getRegistryDataset(env: NotificationEnv): string {
  return safeDatasetName(readEnv(env, 'NOTIFICATION_REGISTRY_DATASET') || DEFAULT_NOTIFICATION_REGISTRY_DATASET, DEFAULT_NOTIFICATION_REGISTRY_DATASET)
}

function convertAnalyticsRows<T>(apiResponse: AnalyticsApiResponse): T[] {
  const meta = apiResponse.meta ?? []
  return apiResponse.data.map((row) => {
    const convertedRow: Record<string, unknown> = {}
    for (const column of meta) {
      const value = row[column.name]
      if (column.type === 'UInt64' && typeof value === 'string')
        convertedRow[column.name] = Number(value)
      else
        convertedRow[column.name] = value
    }
    return { ...row, ...convertedRow } as T
  })
}

async function runAnalyticsQuery<T>(env: NotificationEnv, query: string): Promise<T[]> {
  const token = readEnv(env, 'CF_ANALYTICS_TOKEN')
  const accountId = readEnv(env, 'CF_ACCOUNT_ANALYTICS_ID')
  if (!token || !accountId)
    return []

  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'text/plain; charset=utf-8',
      'Accept-Encoding': 'gzip, zlib, deflate, zstd, br',
      'User-Agent': 'Capgo/1.0',
    },
    body: query,
  })
  if (!response.ok)
    throw new Error('Unable to read notification registry')
  return convertAnalyticsRows<T>(await response.json() as AnalyticsApiResponse)
}

function chunkDeviceRows(devices: NativeNotificationRegistryRow[], size: number) {
  const chunks: NativeNotificationRegistryRow[][] = []
  for (let index = 0; index < devices.length; index += size)
    chunks.push(devices.slice(index, index + size))
  return chunks
}

function normalizeMessageLimit(limit: unknown): number | undefined {
  if (typeof limit !== 'number' || !Number.isFinite(limit))
    return undefined
  const normalized = Math.trunc(limit)
  return normalized > 0 ? normalized : undefined
}

async function resolveMessageDevicesPage(
  env: NotificationEnv,
  message: NativeNotificationQueueMessage,
  batchSize: number,
  limiter?: ConcurrencyLimiter,
): Promise<ResolvedDevicePage> {
  if (Array.isArray(message.devices)) {
    return {
      devices: message.devices.slice(0, batchSize),
      remainingDevices: message.devices.slice(batchSize),
    }
  }

  const target = message.target
  if (!target)
    return { devices: [], remainingDevices: [] }

  const remainingLimit = normalizeMessageLimit(message.limit)
  const queryLimit = remainingLimit
    ? Math.min(batchSize + 1, remainingLimit)
    : batchSize + 1

  const query = buildNotificationRegistryLookupQuery({
    dataset: getRegistryDataset(env),
    appId: message.appId,
    buckets: message.buckets?.length ? message.buckets : getAllNotificationBuckets(),
    recipientKey: target.recipientKey,
    deviceKey: target.deviceKey,
    deviceKeyAfter: message.registryCursorDeviceKey,
    tag: target.tag,
    limit: queryLimit,
    orderByDeviceKey: true,
  })
  const rows = limiter
    ? await limiter.run(() => runAnalyticsQuery<NativeNotificationRegistryRow>(env, query))
    : await runAnalyticsQuery<NativeNotificationRegistryRow>(env, query)
  const devices = rows.slice(0, batchSize)
  const nextCursor = devices.at(-1)?.device_key
  const nextLimit = remainingLimit ? remainingLimit - devices.length : undefined
  const hasMore = rows.length > batchSize && Boolean(nextCursor) && (nextLimit === undefined || nextLimit > 0)
  return {
    devices,
    remainingDevices: [],
    continuationMessage: hasMore
      ? {
          ...message,
          devices: undefined,
          registryCursorDeviceKey: nextCursor,
          limit: nextLimit,
        }
      : undefined,
  }
}

function normalizeData(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return {}
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, dataValue]) => [key, typeof dataValue === 'string' ? dataValue : JSON.stringify(dataValue)]))
}

function getNotificationHashSecret(env: NotificationEnv): string {
  const secret = readEnv(env, 'NOTIFICATIONS_HMAC_SECRET') || readEnv(env, 'API_SECRET')
  if (!secret)
    throw new Error('Missing notification HMAC secret')
  return secret
}

function withDeliveryMetadata(
  env: NotificationEnv,
  message: NativeNotificationQueueMessage,
  device: NativeNotificationRegistryRow,
  notificationId: string,
  cache: SendCredentialCache,
): NativeNotificationQueueMessage {
  const campaignId = message.campaignId
  const hmacKey = getHmacKey(env, cache)
  const proofBase = {
    appId: message.appId,
    recipientKey: device.recipient_key,
    deviceKey: device.device_key,
    campaignId,
    notificationId,
  }
  return {
    ...message,
    payload: {
      ...message.payload,
      data: {
        ...(message.payload.data && typeof message.payload.data === 'object' && !Array.isArray(message.payload.data) ? message.payload.data : {}),
        capgoCampaignId: campaignId,
        capgoNotificationId: notificationId,
        capgoRecipientKey: device.recipient_key,
        capgoDeviceKey: device.device_key,
        capgoReceivedEventProof: createNotificationDeliveryEventProofSync(hmacKey, { ...proofBase, event: 'received' }),
        capgoOpenedEventProof: createNotificationDeliveryEventProofSync(hmacKey, { ...proofBase, event: 'opened' }),
        capgoBackgroundStartedEventProof: createNotificationDeliveryEventProofSync(hmacKey, { ...proofBase, event: 'background_started' }),
        capgoBackgroundFinishedEventProof: createNotificationDeliveryEventProofSync(hmacKey, { ...proofBase, event: 'background_finished' }),
        ...(Number.isFinite(message.badge) ? { capgoBadge: String(Math.max(0, Math.trunc(message.badge ?? 0))) } : {}),
        ...(Number.isFinite(message.badgeRevision) ? { capgoBadgeRevision: String(Math.max(0, Math.trunc(message.badgeRevision ?? 0))) } : {}),
      },
    },
  }
}

function buildCollapseId(message: NativeNotificationQueueMessage): string {
  const collapseId = getString(message.payload.collapseId)
  return (collapseId || message.campaignId).slice(0, 64)
}

async function signRsaJwt(header: Record<string, unknown>, claims: Record<string, unknown>, privateKeyPem: string): Promise<string> {
  const unsigned = `${jsonBase64Url(header)}.${jsonBase64Url(claims)}`
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(privateKeyPem),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, textEncoder.encode(unsigned))
  return `${unsigned}.${toBase64Url(new Uint8Array(signature))}`
}

async function signEcJwt(header: Record<string, unknown>, claims: Record<string, unknown>, privateKeyPem: string): Promise<string> {
  const unsigned = `${jsonBase64Url(header)}.${jsonBase64Url(claims)}`
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(privateKeyPem),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, textEncoder.encode(unsigned))
  return `${unsigned}.${toBase64Url(new Uint8Array(signature))}`
}

function computeFcmTokenTtlMs(expiresInSeconds: unknown): number {
  if (typeof expiresInSeconds === 'number' && Number.isFinite(expiresInSeconds) && expiresInSeconds > 0) {
    const safeSeconds = expiresInSeconds - FCM_ACCESS_TOKEN_SAFETY_MARGIN_SECONDS
    if (safeSeconds <= 0)
      return 0
    return Math.min(FCM_ACCESS_TOKEN_MAX_TTL_MS, Math.trunc(safeSeconds * 1000))
  }
  return FCM_ACCESS_TOKEN_MAX_TTL_MS
}

async function loadFcmAccessToken(
  env: NotificationEnv,
  providerConfig: NativeNotificationProviderConfig,
  cache: SendCredentialCache,
): Promise<{ accessToken: string, ttlMs: number, cacheable: boolean, refreshable: boolean }> {
  const secretValue = resolveProviderSecretValue(env, providerConfig, cache)
  const secretObject = secretValue && typeof secretValue === 'object' ? secretValue as Record<string, unknown> : {}
  const directAccessToken = getString(secretObject.access_token)
  if (directAccessToken)
    return { accessToken: directAccessToken, ttlMs: 0, cacheable: false, refreshable: false }
  const privateKey = getString(secretObject.private_key) || getString(secretValue)
  const clientEmail = getString(secretObject.client_email) || getString(providerConfig.config.serviceAccountEmail)
  if (!privateKey || !clientEmail)
    throw new Error('Missing Android push service account secret')

  const now = Math.floor(Date.now() / 1000)
  const assertion = await signRsaJwt({ alg: 'RS256', typ: 'JWT' }, {
    iss: clientEmail,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }, privateKey)

  const form = new URLSearchParams()
  form.set('grant_type', 'urn:ietf:params:oauth:grant-type:jwt-bearer')
  form.set('assertion', assertion)
  let response: Response
  try {
    response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    })
  }
  catch {
    throw new FcmTokenExchangeError('Unable to get Android push access token', true)
  }
  const json = await response.json().catch(() => ({})) as { access_token?: string, expires_in?: number, error?: string }
  if (!response.ok || !json.access_token) {
    const transient = response.status === 408 || response.status === 429 || response.status >= 500
    throw new FcmTokenExchangeError('Unable to get Android push access token', transient)
  }
  return {
    accessToken: json.access_token,
    ttlMs: computeFcmTokenTtlMs(json.expires_in),
    cacheable: true,
    refreshable: true,
  }
}

function getFcmTokenCacheKey(
  env: NotificationEnv,
  providerConfig: NativeNotificationProviderConfig,
  cache: SendCredentialCache,
): string {
  return `fcm:${providerCredentialCacheKey(env, providerConfig, cache)}:${getString(providerConfig.config.serviceAccountEmail)}`
}

async function getFcmAccessToken(
  env: NotificationEnv,
  providerConfig: NativeNotificationProviderConfig,
  cache: SendCredentialCache,
  cacheKey: string,
): Promise<FcmAccessTokenResult> {
  const refreshState = cache.fcmAuthRefreshes.get(cacheKey)
  if (refreshState?.refreshedValue)
    return refreshState.refreshedValue
  if (refreshState?.promise)
    return refreshState.promise

  const existing = cache.fcmAccessTokens.get(cacheKey)
  if (existing)
    return existing.promise

  const isolateToken = getTimedCacheValue(isolateFcmTokenCache, cacheKey)
  if (isolateToken)
    return { token: isolateToken, refreshable: true, generation: 0 }

  const entry: CachedFcmTokenEntry = {
    promise: null as unknown as Promise<FcmAccessTokenResult>,
  }
  const tracked = loadFcmAccessToken(env, providerConfig, cache).then(({ accessToken, ttlMs, cacheable, refreshable }) => {
    entry.resolvedToken = accessToken
    if (cacheable && ttlMs > 0)
      setTimedCacheValue(isolateFcmTokenCache, cacheKey, accessToken, ttlMs)
    return { token: accessToken, refreshable, generation: 0 }
  }).catch((error) => {
    const isTransient = error instanceof FcmTokenExchangeError && error.transient
    const retries = cache.fcmTokenRetries.get(cacheKey) ?? 0
    if (isTransient && retries < MAX_FCM_TOKEN_TRANSIENT_RETRIES && cache.fcmAccessTokens.get(cacheKey) === entry) {
      cache.fcmTokenRetries.set(cacheKey, retries + 1)
      cache.fcmAccessTokens.delete(cacheKey)
    }
    throw error
  })
  entry.promise = tracked
  cache.fcmAccessTokens.set(cacheKey, entry)
  return tracked
}

function evictFcmAccessToken(cache: SendCredentialCache, cacheKey: string, failedToken: string): void {
  if (isolateFcmTokenCache.get(cacheKey)?.value === failedToken)
    isolateFcmTokenCache.delete(cacheKey)
  if (cache.fcmAccessTokens.get(cacheKey)?.resolvedToken === failedToken)
    cache.fcmAccessTokens.delete(cacheKey)
}

async function refreshFcmAccessTokenOnce(
  env: NotificationEnv,
  providerConfig: NativeNotificationProviderConfig,
  cache: SendCredentialCache,
  cacheKey: string,
  failedToken: string,
  failedGeneration: number,
): Promise<FcmAccessTokenResult | null> {
  const existing = cache.fcmAuthRefreshes.get(cacheKey)
  if (existing) {
    if (existing.terminalOutcome || failedGeneration >= existing.generation)
      return null
    if (existing.refreshedValue)
      return existing.refreshedValue
    if (existing.promise) {
      const refreshed = await existing.promise
      if (existing.terminalOutcome || failedGeneration >= refreshed.generation)
        return null
      return refreshed
    }
    return null
  }

  if (failedGeneration > 0)
    return null

  evictFcmAccessToken(cache, cacheKey, failedToken)
  const nextGeneration = failedGeneration + 1
  const state: CredentialAuthRefreshState<FcmAccessTokenResult> = { generation: nextGeneration }
  const promise = loadFcmAccessToken(env, providerConfig, cache).then(({ accessToken, ttlMs, cacheable, refreshable }) => {
    const result: FcmAccessTokenResult = { token: accessToken, refreshable, generation: nextGeneration }
    state.refreshedValue = result
    if (cacheable && ttlMs > 0)
      setTimedCacheValue(isolateFcmTokenCache, cacheKey, accessToken, ttlMs)
    return result
  })
  promise.catch(() => undefined)
  state.promise = promise
  cache.fcmAuthRefreshes.set(cacheKey, state)
  const refreshed = await promise
  if (state.terminalOutcome)
    return null
  return refreshed
}

function isFcmInvalidAuthTokenError(responseStatus: number, json: FcmSendError): boolean {
  return responseStatus === 401 || json.error?.status === 'UNAUTHENTICATED'
}

function buildFcmBody(token: string, message: NativeNotificationQueueMessage) {
  const data = normalizeData(message.payload.data)
  if (message.kind === 'update_check') {
    data.capgoAction = 'update_check'
    data.capgoUpdateInstallMode = getString(message.payload.installMode) || 'next'
    const channel = getString(message.payload.channel)
    if (channel)
      data.capgoUpdateChannel = channel
  }
  const title = getString(message.payload.title)
  const body = getString(message.payload.body)
  const background = getBoolean(message.payload.background) || getBoolean(message.payload.silent) || message.payload.kind === 'background' || message.kind === 'update_check'
  const fcmMessage: Record<string, unknown> = {
    token,
    data: {
      ...data,
      capgoCampaignId: message.campaignId,
    },
  }

  if (title || body) {
    fcmMessage.notification = {
      title,
      body,
    }
  }

  if (message.kind === 'badge') {
    fcmMessage.apns = {
      headers: { 'apns-push-type': 'alert' },
      payload: { aps: { badge: message.badge ?? 0 } },
    }
    fcmMessage.android = {
      notification: { notification_count: message.badge ?? 0 },
    }
  }
  else if (background) {
    fcmMessage.apns = {
      headers: {
        'apns-push-type': 'background',
        'apns-priority': '5',
        'apns-collapse-id': buildCollapseId(message),
      },
      payload: { aps: { 'content-available': 1 } },
    }
    fcmMessage.android = {
      priority: 'high',
      collapse_key: buildCollapseId(message),
    }
  }

  return { message: fcmMessage }
}

interface FcmErrorDetail {
  '@type'?: string
  'errorCode'?: string
  'fieldViolations'?: Array<{ field?: string }>
}

interface FcmSendError {
  name?: string
  error?: {
    status?: string
    message?: string
    details?: FcmErrorDetail[]
  }
}

function isFcmTokenFieldViolation(detail: FcmErrorDetail): boolean {
  return Array.isArray(detail.fieldViolations) && detail.fieldViolations.some((violation) => {
    const field = violation.field ?? ''
    return field === 'message.token' || field.endsWith('.token')
  })
}

function isInvalidFcmToken(json: FcmSendError): boolean {
  const status = json.error?.status ?? ''
  if (status === 'UNREGISTERED')
    return true
  if (status !== 'INVALID_ARGUMENT')
    return false
  return (json.error?.details ?? []).some(detail =>
    detail.errorCode === 'UNREGISTERED' || isFcmTokenFieldViolation(detail),
  )
}

function buildFcmErrorOutcome(responseStatus: number, json: FcmSendError): SendOutcome {
  const status = json.error?.status ?? ''
  const invalidToken = isInvalidFcmToken(json)
  return {
    ok: false,
    transient: responseStatus === 429 || responseStatus >= 500,
    invalidToken,
    error: invalidToken ? 'Invalid Android push token' : status || 'Android push rejected notification',
  }
}

async function sendFcm(env: NotificationEnv, providerConfig: NativeNotificationProviderConfig, token: string, message: NativeNotificationQueueMessage, cache: SendCredentialCache): Promise<SendOutcome> {
  const secretValue = resolveProviderSecretValue(env, providerConfig, cache)
  const secretObject = secretValue && typeof secretValue === 'object' ? secretValue as Record<string, unknown> : {}
  const projectId = getString(providerConfig.config.projectId) || getString(secretObject.project_id)
  if (!projectId)
    return { ok: false, transient: false, error: 'Missing Android push project id' }

  const fcmCacheKey = getFcmTokenCacheKey(env, providerConfig, cache)
  const terminalOutcome = cache.fcmAuthRefreshes.get(fcmCacheKey)?.terminalOutcome
  if (terminalOutcome)
    return { ...terminalOutcome }

  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`
  const body = JSON.stringify(buildFcmBody(token, message))
  const postFcm = async (accessToken: string) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body,
    })
    const json = await response.json().catch(() => ({})) as FcmSendError
    return { response, json }
  }

  const initialCredential = await getFcmAccessToken(env, providerConfig, cache, fcmCacheKey)
  let accessToken = initialCredential.token
  let tokenGeneration = initialCredential.generation
  let { response, json } = await postFcm(accessToken)

  if (!response.ok && isFcmInvalidAuthTokenError(response.status, json) && initialCredential.refreshable) {
    if (tokenGeneration === 0) {
      const refreshed = await refreshFcmAccessTokenOnce(env, providerConfig, cache, fcmCacheKey, accessToken, tokenGeneration)
      if (refreshed) {
        accessToken = refreshed.token
        tokenGeneration = refreshed.generation
        ;({ response, json } = await postFcm(accessToken))
      }
    }
    if (!response.ok && isFcmInvalidAuthTokenError(response.status, json)) {
      const refreshState = cache.fcmAuthRefreshes.get(fcmCacheKey)
      if (tokenGeneration > 0) {
        evictFcmAccessToken(cache, fcmCacheKey, accessToken)
        const outcome = buildFcmErrorOutcome(response.status, json)
        if (refreshState && !refreshState.terminalOutcome)
          refreshState.terminalOutcome = { ...outcome }
        return outcome
      }
      if (refreshState?.terminalOutcome)
        return { ...refreshState.terminalOutcome }
      return buildFcmErrorOutcome(response.status, json)
    }
  }

  if (response.ok)
    return { ok: true, transient: false, notificationId: json.name }

  return buildFcmErrorOutcome(response.status, json)
}

function getApnsJwtCacheKey(
  env: NotificationEnv,
  providerConfig: NativeNotificationProviderConfig,
  cache: SendCredentialCache,
): { cacheKey: string, teamId: string, keyId: string } {
  const teamId = getString(providerConfig.config.teamId)
  const keyId = getString(providerConfig.config.keyId)
  if (!teamId || !keyId)
    throw new Error('Missing iOS push team id or key id')
  return {
    cacheKey: `apns:${providerCredentialCacheKey(env, providerConfig, cache)}:${teamId}:${keyId}`,
    teamId,
    keyId,
  }
}

function signApnsJwt(teamId: string, keyId: string, privateKey: string): Promise<string> {
  return signEcJwt(
    { alg: 'ES256', kid: keyId },
    { iss: teamId, iat: Math.floor(Date.now() / 1000) },
    privateKey,
  )
}

async function buildApnsJwt(
  cache: SendCredentialCache,
  cacheKey: string,
  teamId: string,
  keyId: string,
  privateKey: string,
): Promise<ApnsJwtResult> {
  const refreshState = cache.apnsAuthRefreshes.get(cacheKey)
  if (refreshState?.refreshedValue)
    return refreshState.refreshedValue
  if (refreshState?.promise)
    return refreshState.promise

  const existing = cache.apnsJwtTokens.get(cacheKey)
  if (existing)
    return existing.promise

  const isolateJwt = getTimedCacheValue(isolateApnsJwtCache, cacheKey)
  if (isolateJwt)
    return { jwt: isolateJwt, generation: 0 }

  const entry: CachedApnsJwtEntry = {
    promise: null as unknown as Promise<ApnsJwtResult>,
  }
  const tracked = signApnsJwt(teamId, keyId, privateKey).then((jwt) => {
    entry.resolvedJwt = jwt
    setTimedCacheValue(isolateApnsJwtCache, cacheKey, jwt, APNS_JWT_TTL_MS)
    return { jwt, generation: 0 }
  })
  entry.promise = tracked
  cache.apnsJwtTokens.set(cacheKey, entry)
  return tracked
}

function evictApnsJwt(cache: SendCredentialCache, cacheKey: string, failedJwt: string): void {
  if (isolateApnsJwtCache.get(cacheKey)?.value === failedJwt)
    isolateApnsJwtCache.delete(cacheKey)
  if (cache.apnsJwtTokens.get(cacheKey)?.resolvedJwt === failedJwt)
    cache.apnsJwtTokens.delete(cacheKey)
}

async function refreshApnsJwtOnce(
  cache: SendCredentialCache,
  cacheKey: string,
  teamId: string,
  keyId: string,
  privateKey: string,
  failedJwt: string,
  failedGeneration: number,
): Promise<ApnsJwtResult | null> {
  const existing = cache.apnsAuthRefreshes.get(cacheKey)
  if (existing) {
    if (existing.terminalOutcome || failedGeneration >= existing.generation)
      return null
    if (existing.refreshedValue)
      return existing.refreshedValue
    if (existing.promise) {
      const refreshed = await existing.promise
      if (existing.terminalOutcome || failedGeneration >= refreshed.generation)
        return null
      return refreshed
    }
    return null
  }

  if (failedGeneration > 0)
    return null

  evictApnsJwt(cache, cacheKey, failedJwt)
  const nextGeneration = failedGeneration + 1
  const state: CredentialAuthRefreshState<ApnsJwtResult> = { generation: nextGeneration }
  const promise = signApnsJwt(teamId, keyId, privateKey).then((jwt) => {
    const result: ApnsJwtResult = { jwt, generation: nextGeneration }
    state.refreshedValue = result
    setTimedCacheValue(isolateApnsJwtCache, cacheKey, jwt, APNS_JWT_TTL_MS)
    return result
  })
  promise.catch(() => undefined)
  state.promise = promise
  cache.apnsAuthRefreshes.set(cacheKey, state)
  const refreshed = await promise
  if (state.terminalOutcome)
    return null
  return refreshed
}

function buildApnsErrorOutcome(responseStatus: number, reason: string): SendOutcome {
  return {
    ok: false,
    transient: responseStatus === 429 || responseStatus >= 500,
    invalidToken: responseStatus === 410 || reason === 'Unregistered' || reason === 'BadDeviceToken',
    error: reason,
  }
}

function isApnsProviderTokenError(reason: string): boolean {
  return reason === 'ExpiredProviderToken' || reason === 'InvalidProviderToken'
}

function buildApnsPayload(message: NativeNotificationQueueMessage) {
  const data = normalizeData(message.payload.data)
  if (message.kind === 'update_check') {
    data.capgoAction = 'update_check'
    data.capgoUpdateInstallMode = getString(message.payload.installMode) || 'next'
    const channel = getString(message.payload.channel)
    if (channel)
      data.capgoUpdateChannel = channel
  }
  const title = getString(message.payload.title)
  const body = getString(message.payload.body)
  const background = getBoolean(message.payload.background) || getBoolean(message.payload.silent) || message.payload.kind === 'background' || message.kind === 'update_check'
  const aps: Record<string, unknown> = {}

  if (message.kind === 'badge') {
    aps.badge = message.badge ?? 0
  }
  else if (background) {
    aps['content-available'] = 1
  }
  else {
    aps.alert = { title, body }
    aps.sound = getString(message.payload.sound) || 'default'
  }

  return {
    ...data,
    capgoCampaignId: message.campaignId,
    aps,
  }
}

async function sendApns(env: NotificationEnv, providerConfig: NativeNotificationProviderConfig, token: string, message: NativeNotificationQueueMessage, cache: SendCredentialCache): Promise<SendOutcome> {
  const secretValue = resolveProviderSecretValue(env, providerConfig, cache)
  const secretObject = secretValue && typeof secretValue === 'object' ? secretValue as Record<string, unknown> : {}
  const privateKey = getString(secretObject.private_key) || getString(secretValue)
  const bundleId = getString(providerConfig.config.bundleId)
  if (!privateKey || !bundleId)
    return { ok: false, transient: false, error: 'Missing iOS push key or bundle id' }

  const background = getBoolean(message.payload.background) || getBoolean(message.payload.silent) || message.payload.kind === 'background' || message.kind === 'update_check'
  const host = getBoolean(providerConfig.config.sandbox) || providerConfig.config.environment === 'sandbox'
    ? 'https://api.sandbox.push.apple.com'
    : 'https://api.push.apple.com'
  const endpoint = `${host}/3/device/${encodeURIComponent(token)}`
  const body = JSON.stringify(buildApnsPayload(message))
  const postApns = async (jwt: string) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': `bearer ${jwt}`,
        'Content-Type': 'application/json',
        'apns-topic': bundleId,
        'apns-push-type': background ? 'background' : 'alert',
        'apns-priority': background ? '5' : '10',
        'apns-collapse-id': buildCollapseId(message),
      },
      body,
    })
    if (response.ok)
      return { response, reason: '' }
    const json = await response.json().catch(() => ({})) as { reason?: string }
    return { response, reason: json.reason ?? 'iOS push rejected notification' }
  }

  const { cacheKey, teamId, keyId } = getApnsJwtCacheKey(env, providerConfig, cache)
  const terminalOutcome = cache.apnsAuthRefreshes.get(cacheKey)?.terminalOutcome
  if (terminalOutcome)
    return { ...terminalOutcome }

  const initialCredential = await buildApnsJwt(cache, cacheKey, teamId, keyId, privateKey)
  let jwt = initialCredential.jwt
  let tokenGeneration = initialCredential.generation
  let { response, reason } = await postApns(jwt)

  if (!response.ok && isApnsProviderTokenError(reason)) {
    if (tokenGeneration === 0) {
      const refreshed = await refreshApnsJwtOnce(cache, cacheKey, teamId, keyId, privateKey, jwt, tokenGeneration)
      if (refreshed) {
        jwt = refreshed.jwt
        tokenGeneration = refreshed.generation
        ;({ response, reason } = await postApns(jwt))
      }
    }
    if (!response.ok && isApnsProviderTokenError(reason)) {
      const refreshState = cache.apnsAuthRefreshes.get(cacheKey)
      if (tokenGeneration > 0) {
        evictApnsJwt(cache, cacheKey, jwt)
        const outcome = buildApnsErrorOutcome(response.status, reason)
        if (refreshState && !refreshState.terminalOutcome)
          refreshState.terminalOutcome = { ...outcome }
        return outcome
      }
      if (refreshState?.terminalOutcome)
        return { ...refreshState.terminalOutcome }
      return buildApnsErrorOutcome(response.status, reason)
    }
  }

  if (response.ok)
    return { ok: true, transient: false, notificationId: response.headers.get('apns-id') ?? undefined }

  return buildApnsErrorOutcome(response.status, reason)
}

function writeNotificationEvent(env: NotificationEnv, input: {
  appId: string
  campaignId: string
  event: string
  notificationId?: string
  device: NativeNotificationRegistryRow
  error?: string
  badge?: number
  badgeRevision?: number
  eventId?: string
}) {
  const binding = env.NOTIFICATION_EVENTS as { writeDataPoint?: (point: { blobs: string[], doubles: number[], indexes: string[] }) => void } | undefined
  if (!binding?.writeDataPoint)
    return
  const wrote = writeAnalyticsDataPoint(binding as AnalyticsEngineDatasetLike, {
    blobs: [
      input.event,
      input.campaignId,
      input.notificationId ?? '',
      input.device.device_key,
      input.device.recipient_key,
      input.device.provider,
      input.error ?? '',
      input.device.platform,
      input.eventId ?? `${input.event}:${input.appId}:${input.campaignId}:${input.notificationId ?? ''}:${input.device.device_key}`,
      new Date().toISOString(),
    ],
    doubles: [
      Math.max(0, Math.trunc(input.badge ?? 0)),
      Math.max(0, Math.trunc(input.badgeRevision ?? 0)),
    ],
    indexes: [getNotificationEventIndex(input.appId, input.campaignId)],
  }, { source: 'NOTIFICATION_EVENTS_sender' })
  if (!wrote)
    throw new Error('notification_event_write_failed')
}

function writeBadgeDesiredState(env: NotificationEnv, message: NativeNotificationQueueMessage, device: NativeNotificationRegistryRow, notificationId: string) {
  if (message.kind !== 'badge')
    return
  const badgeRevision = Math.max(0, Math.trunc(message.badgeRevision ?? Date.now()))
  writeNotificationEvent(env, {
    appId: message.appId,
    campaignId: message.campaignId,
    event: 'badge_set',
    notificationId,
    device,
    badge: message.badge,
    badgeRevision,
    eventId: `badge-set:${message.appId}:${message.campaignId}:${device.device_key}:${badgeRevision}`,
  })
}

function tombstoneDevice(env: NotificationEnv, appId: string, device: NativeNotificationRegistryRow) {
  const binding = env.NOTIFICATION_REGISTRY as { writeDataPoint?: (point: { blobs: string[], doubles: number[], indexes: string[] }) => void } | undefined
  if (!binding?.writeDataPoint)
    return
  const bucket = getNotificationBucket(device.recipient_key)
  const wrote = writeAnalyticsDataPoint(binding as AnalyticsEngineDatasetLike, {
    blobs: [
      device.device_key,
      device.recipient_key,
      '',
      device.token_hash ?? '',
      device.provider,
      device.platform,
      device.locale ?? '',
      device.timezone ?? '',
      device.app_version ?? '',
      device.plugin_version ?? '',
      device.tags ?? '',
      device.attributes ?? '',
    ],
    doubles: [0, Math.max(0, Math.trunc(device.badge ?? 0)), Number(device.permission ?? 0), 0],
    indexes: [getNotificationIndex(appId, bucket)],
  }, { source: 'NOTIFICATION_REGISTRY_sender_tombstone' })
  if (!wrote)
    throw new Error('notification_registry_tombstone_failed')
}

async function sendToDevice(env: NotificationEnv, message: NativeNotificationQueueMessage, device: NativeNotificationRegistryRow, notificationId: string, cache: SendCredentialCache): Promise<SendOutcome> {
  const providerConfig = getProviderConfig(message, device.provider)
  if (!providerConfig)
    return { ok: false, transient: false, error: `Missing configured provider for ${device.provider}` }
  const deliveryMessage = withDeliveryMetadata(env, message, device, notificationId, cache)
  const token = decryptToken(env, device.encrypted_token, cache)
  if (device.provider === 'fcm')
    return sendFcm(env, providerConfig, token, deliveryMessage, cache)
  if (device.provider === 'apns')
    return sendApns(env, providerConfig, token, deliveryMessage, cache)
  return { ok: false, transient: false, error: `Unsupported provider ${device.provider}` }
}

function retryAttempt(message: NativeNotificationQueueMessage): number {
  const attempt = Number(message.attempt ?? 0)
  return Number.isFinite(attempt) ? Math.max(0, Math.trunc(attempt)) : 0
}

function canRetry(message: NativeNotificationQueueMessage): boolean {
  return retryAttempt(message) < MAX_NOTIFICATION_RETRY_ATTEMPTS
}

function retryDelaySeconds(env: NotificationEnv, message: NativeNotificationQueueMessage): number {
  const baseDelay = readEnvInt(env, 'NOTIFICATION_RETRY_DELAY_SECONDS', DEFAULT_NOTIFICATION_RETRY_DELAY_SECONDS, 900)
  return Math.min(baseDelay * 2 ** retryAttempt(message), 900)
}

function shouldRetryThrownError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return ![
    'Invalid notification token ciphertext',
    'Missing notification token secret',
    'Missing Android push service account secret',
    'Missing iOS push team id or key id',
  ].some(permanentError => message.includes(permanentError))
}

function writeSuccessfulSend(env: NotificationEnv, message: NativeNotificationQueueMessage, device: NativeNotificationRegistryRow, outcome: SendOutcome) {
  writeNotificationEvent(env, { appId: message.appId, campaignId: message.campaignId, event: 'sent', notificationId: outcome.notificationId, device, badge: message.badge, badgeRevision: message.badgeRevision })
  writeNotificationEvent(env, { appId: message.appId, campaignId: message.campaignId, event: 'provider_accepted', notificationId: outcome.notificationId, device, badge: message.badge, badgeRevision: message.badgeRevision })
}

function writeFailedSend(env: NotificationEnv, message: NativeNotificationQueueMessage, device: NativeNotificationRegistryRow, error?: string, notificationId?: string) {
  writeNotificationEvent(env, { appId: message.appId, campaignId: message.campaignId, event: 'failed', notificationId, device, error, badge: message.badge, badgeRevision: message.badgeRevision })
}

function shouldRetryOutcome(env: NotificationEnv, message: NativeNotificationQueueMessage, device: NativeNotificationRegistryRow, outcome: SendOutcome, shouldRetry: boolean): boolean {
  if (outcome.ok) {
    writeSuccessfulSend(env, message, device, outcome)
    return false
  }

  writeFailedSend(env, message, device, outcome.error, outcome.notificationId)
  if (outcome.invalidToken)
    tombstoneDevice(env, message.appId, device)
  return shouldRetry && outcome.transient
}

async function sendNativeNotificationDevices(
  message: NativeNotificationQueueMessage,
  env: NotificationEnv,
  devices: NativeNotificationRegistryRow[],
  options?: {
    credentialCache?: SendCredentialCache
    limiter?: ConcurrencyLimiter
  },
): Promise<{ retryDevices: NativeNotificationRegistryRow[] }> {
  if (!devices.length)
    return { retryDevices: [] }

  const retryFlags = new Array<boolean>(devices.length).fill(false)
  const shouldRetry = canRetry(message)
  const shouldWriteQueuedEvents = !message.skipQueuedEvents
  const credentialCache = options?.credentialCache ?? createSendCredentialCache()
  const concurrency = resolveSendConcurrency(env)
  const limiter = options?.limiter

  const sendSingleDevice = async (device: NativeNotificationRegistryRow, index: number) => {
    const notificationId = crypto.randomUUID()
    if (shouldWriteQueuedEvents)
      writeNotificationEvent(env, { appId: message.appId, campaignId: message.campaignId, event: 'queued', notificationId, device, badge: message.badge, badgeRevision: message.badgeRevision })
    writeBadgeDesiredState(env, message, device, notificationId)
    try {
      const outcome = await sendToDevice(env, message, device, notificationId, credentialCache)
      outcome.notificationId = notificationId
      if (shouldRetryOutcome(env, message, device, outcome, shouldRetry))
        retryFlags[index] = true
    }
    catch (error) {
      writeFailedSend(env, message, device, error instanceof Error ? error.message : 'notification send failed', notificationId)
      if (shouldRetry && shouldRetryThrownError(error))
        retryFlags[index] = true
    }
  }

  await runWithConcurrency(devices, concurrency, async (device, index) => {
    if (limiter)
      await limiter.run(() => sendSingleDevice(device, index))
    else
      await sendSingleDevice(device, index)
  })

  return { retryDevices: devices.filter((_, index) => retryFlags[index]) }
}

export async function processNativeNotificationQueueMessage(message: NativeNotificationQueueMessage, env: NotificationEnv): Promise<NativeNotificationProcessResult> {
  const batchSize = resolveSendBatchSize(env, message)
  const { devices, remainingDevices, continuationMessage } = await resolveMessageDevicesPage(env, message, batchSize)
  const { retryDevices } = await sendNativeNotificationDevices(message, env, devices)
  return { retryDevices, remainingDevices, continuationMessage }
}

async function enqueueContinuationWork(queue: NotificationQueueBinding, env: NotificationEnv, message: NativeNotificationQueueMessage, remainingDevices: NativeNotificationRegistryRow[], continuationMessage?: NativeNotificationQueueMessage) {
  if (typeof queue.send !== 'function' && typeof queue.sendBatch !== 'function')
    throw new Error('Notification continuation queue is not configured')
  if (continuationMessage) {
    if (typeof queue.send === 'function')
      await queue.send(continuationMessage)
    else
      await queue.sendBatch!([{ body: continuationMessage }])
    return
  }
  const messages = chunkDeviceRows(remainingDevices, resolveSendBatchSize(env, message)).map(devices => ({
    ...message,
    devices,
  }))
  await enqueueNativeNotificationMessages(queue, messages)
}

export async function processNativeNotificationQueueBatch(batch: MessageBatch<NativeNotificationQueueMessage>, env: NotificationEnv) {
  const credentialCache = createSendCredentialCache()
  const limiter = createConcurrencyLimiter(resolveSendConcurrency(env))

  await Promise.all(batch.messages.map(async (queueMessage) => {
    try {
      const batchSize = resolveSendBatchSize(env, queueMessage.body)
      const { devices, remainingDevices, continuationMessage } = await resolveMessageDevicesPage(env, queueMessage.body, batchSize, limiter)
      const queue = env.NOTIFICATION_QUEUE as NotificationQueueBinding | undefined
      const { retryDevices } = await sendNativeNotificationDevices(queueMessage.body, env, devices, { credentialCache, limiter })

      if (continuationMessage || remainingDevices.length) {
        // Queue continuation after this page is attempted so a crash/retry cannot re-enqueue downstream pages and duplicate pushes.
        await enqueueContinuationWork(queue ?? {}, env, queueMessage.body, remainingDevices, continuationMessage)
      }

      if (retryDevices.length) {
        if (!queue || (typeof queue.send !== 'function' && typeof queue.sendBatch !== 'function'))
          throw new Error('Notification retry queue is not configured')
        const retryMessage: NativeNotificationQueueMessage = {
          ...queueMessage.body,
          attempt: retryAttempt(queueMessage.body) + 1,
          devices: retryDevices,
          skipQueuedEvents: true,
        }
        const delaySeconds = retryDelaySeconds(env, queueMessage.body)
        if (typeof queue.send === 'function')
          await queue.send(retryMessage, { delaySeconds })
        else
          await queue.sendBatch!([{ body: retryMessage, delaySeconds }])
      }
      queueMessage.ack()
    }
    catch {
      queueMessage.retry({ delaySeconds: retryDelaySeconds(env, queueMessage.body) })
    }
  }))
}
