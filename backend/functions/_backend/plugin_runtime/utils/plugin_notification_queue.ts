import type { Context } from 'hono'
import type { EmailPreferenceKey, NotificationAudience } from './org_email_notifications.ts'
import { CacheHelper } from './cache.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { isAnswerOnly } from './supabase_write_guard.ts'

export const PLUGIN_NOTIFICATION_QUEUE_PREFIX = 'plugin:notif:v1:'
export const PLUGIN_NOTIFICATION_THROTTLE_PREFIX = 'plugin:notif:throttle:v1:'
const PLUGIN_NOTIFICATION_QUEUE_TTL_SECONDS = 7 * 24 * 60 * 60
const PLUGIN_NOTIFICATION_QUEUE_MIN_TTL_SECONDS = 60
const PLUGIN_NOTIFICATION_QUEUE_CACHE_PATH = '/.plugin-notification-queue'
const PLUGIN_NOTIFICATION_QUEUE_CACHE_TTL_SECONDS = 3600
/**
 * Short in-isolate LRU in front of Cache API + SHA-256 hashing.
 * Stays well inside PLUGIN_NOTIFICATION_QUEUE_CACHE_TTL_SECONDS (1h) so
 * repeat blocked-device notifications avoid tens of millions of monthly
 * Cache API lookups and WebCrypto digests per isolate.
 */
const PLUGIN_NOTIFICATION_MEMORY_TTL_MS = 10 * 60 * 1000
const PLUGIN_NOTIFICATION_MEMORY_MAX_ENTRIES = 4096
const queuedNotificationMemory = new Map<string, number>()

function buildMemoryQueueKey(item: Pick<PluginNotificationQueueInput, 'type' | 'orgId' | 'eventName' | 'uniqId'>) {
  return `${item.type}\0${item.orgId}\0${item.eventName}\0${item.uniqId}`
}

function isQueuedInMemory(memoryKey: string, nowMs = Date.now()): boolean {
  const expiresAt = queuedNotificationMemory.get(memoryKey)
  if (expiresAt === undefined)
    return false
  if (nowMs >= expiresAt) {
    queuedNotificationMemory.delete(memoryKey)
    return false
  }
  queuedNotificationMemory.delete(memoryKey)
  queuedNotificationMemory.set(memoryKey, expiresAt)
  return true
}

function rememberQueuedInMemory(memoryKey: string, nowMs = Date.now()) {
  queuedNotificationMemory.delete(memoryKey)
  queuedNotificationMemory.set(memoryKey, nowMs + PLUGIN_NOTIFICATION_MEMORY_TTL_MS)
  if (queuedNotificationMemory.size > PLUGIN_NOTIFICATION_MEMORY_MAX_ENTRIES) {
    const oldest = queuedNotificationMemory.keys().next().value
    if (oldest !== undefined)
      queuedNotificationMemory.delete(oldest)
  }
}

/** Clear in-isolate notification queue dedup cache (unit tests only). */
export function resetPluginNotificationQueueMemoryForTests() {
  queuedNotificationMemory.clear()
}
export interface PluginOrgNotificationQueueItem {
  type: 'org'
  eventName: string
  eventData: Record<string, unknown>
  orgId: string
  uniqId: string
  cron: string
  managementEmail: string
  enqueuedAt: string
}

export interface PluginOrgMembersNotificationQueueItem {
  type: 'org_members'
  eventName: string
  preferenceKey: EmailPreferenceKey
  eventData: Record<string, unknown>
  orgId: string
  uniqId: string
  cron: string
  audience: NotificationAudience
  enqueuedAt: string
}

export type PluginOrgNotificationQueueInput = Omit<PluginOrgNotificationQueueItem, 'enqueuedAt'>
export type PluginOrgMembersNotificationQueueInput = Omit<PluginOrgMembersNotificationQueueItem, 'enqueuedAt'>
export type PluginNotificationQueueItem = PluginOrgNotificationQueueItem | PluginOrgMembersNotificationQueueItem
export type PluginNotificationQueueInput = PluginOrgNotificationQueueInput | PluginOrgMembersNotificationQueueInput

function getStore(c: Context) {
  return c.env?.PLUGIN_NOTIFICATION_QUEUE ?? null
}

async function sha256Hex(value: string) {
  const encoded = new TextEncoder().encode(value)
  const digest = await crypto.subtle.digest('SHA-256', encoded)
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
}

async function buildQueueKey(item: Pick<PluginNotificationQueueInput, 'type' | 'orgId' | 'eventName' | 'uniqId'>) {
  const uniqHash = await sha256Hex(item.uniqId)
  return `${PLUGIN_NOTIFICATION_QUEUE_PREFIX}${item.type}:${encodeURIComponent(item.orgId)}:${encodeURIComponent(item.eventName)}:${uniqHash}`
}

export function buildPluginNotificationThrottleKey(queueKey: string) {
  const suffix = queueKey.startsWith(PLUGIN_NOTIFICATION_QUEUE_PREFIX)
    ? queueKey.slice(PLUGIN_NOTIFICATION_QUEUE_PREFIX.length)
    : encodeURIComponent(queueKey)
  return `${PLUGIN_NOTIFICATION_THROTTLE_PREFIX}${suffix}`
}

export async function suppressPluginNotificationQueue(store: KVNamespace, queueKey: string, ttlSeconds: number) {
  const boundedTtlSeconds = Math.max(PLUGIN_NOTIFICATION_QUEUE_MIN_TTL_SECONDS, Math.min(ttlSeconds, PLUGIN_NOTIFICATION_QUEUE_TTL_SECONDS))
  await store.put(buildPluginNotificationThrottleKey(queueKey), new Date().toISOString(), { expirationTtl: boundedTtlSeconds })
}

async function getQueueCache(c: Context, key: string) {
  const helper = new CacheHelper(c)
  const request = helper.buildRequest(PLUGIN_NOTIFICATION_QUEUE_CACHE_PATH, { key })
  const cached = await helper.matchJson<{ queued: boolean }>(request)
  return {
    hit: cached?.queued === true,
    markQueued: () => helper.putJson(request, { queued: true }, PLUGIN_NOTIFICATION_QUEUE_CACHE_TTL_SECONDS),
  }
}

export async function isPluginOrgMembersNotificationQueuedOrThrottled(
  c: Context,
  item: Pick<PluginOrgMembersNotificationQueueInput, 'orgId' | 'eventName' | 'uniqId'>,
): Promise<boolean> {
  const store = getStore(c)
  if (!store)
    return false

  const keyInput = { type: 'org_members' as const, orgId: item.orgId, eventName: item.eventName, uniqId: item.uniqId }
  const memoryKey = buildMemoryQueueKey(keyInput)
  if (isQueuedInMemory(memoryKey))
    return true

  const key = await buildQueueKey(keyInput)
  const queueCache = await getQueueCache(c, key)
  if (queueCache.hit) {
    rememberQueuedInMemory(memoryKey)
    return true
  }

  try {
    const throttled = await store.get(buildPluginNotificationThrottleKey(key))
    if (throttled) {
      await queueCache.markQueued()
      rememberQueuedInMemory(memoryKey)
      return true
    }

    const existing = await store.get(key)
    if (existing) {
      await queueCache.markQueued()
      rememberQueuedInMemory(memoryKey)
      return true
    }

    return false
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification KV dedup check failed', key, type: 'org_members', eventName: item.eventName, orgId: item.orgId, error: serializeError(error) })
    return false
  }
}

async function enqueuePluginNotification(c: Context, item: PluginNotificationQueueInput): Promise<boolean> {
  if (isAnswerOnly(c))
    return false
  const store = getStore(c)
  if (!store) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification KV queue missing', type: item.type, eventName: item.eventName, orgId: item.orgId })
    return false
  }

  const memoryKey = buildMemoryQueueKey(item)
  if (isQueuedInMemory(memoryKey))
    return true

  const key = await buildQueueKey(item)
  const queueCache = await getQueueCache(c, key)
  if (queueCache.hit) {
    rememberQueuedInMemory(memoryKey)
    cloudlog({ requestId: c.get('requestId'), message: 'Plugin notification queue cache hit', key, type: item.type, eventName: item.eventName, orgId: item.orgId })
    return true
  }

  try {
    const throttled = await store.get(buildPluginNotificationThrottleKey(key))
    if (throttled) {
      await queueCache.markQueued()
      rememberQueuedInMemory(memoryKey)
      cloudlog({ requestId: c.get('requestId'), message: 'Plugin notification queue throttle hit', key, type: item.type, eventName: item.eventName, orgId: item.orgId })
      return true
    }

    const existing = await store.get(key)
    if (existing) {
      await queueCache.markQueued()
      rememberQueuedInMemory(memoryKey)
      cloudlog({ requestId: c.get('requestId'), message: 'Plugin notification already queued', key, type: item.type, eventName: item.eventName, orgId: item.orgId })
      return true
    }

    const payload = {
      ...item,
      enqueuedAt: new Date().toISOString(),
    }
    await store.put(key, JSON.stringify(payload), { expirationTtl: PLUGIN_NOTIFICATION_QUEUE_TTL_SECONDS })
    await queueCache.markQueued()
    rememberQueuedInMemory(memoryKey)
    cloudlog({ requestId: c.get('requestId'), message: 'Plugin notification queued', key, type: item.type, eventName: item.eventName, orgId: item.orgId })
    return true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification KV queue failed', key, type: item.type, eventName: item.eventName, orgId: item.orgId, error: serializeError(error) })
    return false
  }
}

export function queuePluginOrgNotification(
  c: Context,
  eventName: string,
  eventData: Record<string, unknown>,
  orgId: string,
  uniqId: string,
  cron: string,
  managementEmail: string,
) {
  return enqueuePluginNotification(c, {
    type: 'org',
    eventName,
    eventData,
    orgId,
    uniqId,
    cron,
    managementEmail,
  })
}

type PluginOrgMembersNotificationQueueOptions = Omit<PluginOrgMembersNotificationQueueInput, 'type'>

export function queuePluginOrgMembersNotification(
  c: Context,
  options: PluginOrgMembersNotificationQueueOptions,
) {
  return enqueuePluginNotification(c, {
    type: 'org_members',
    ...options,
  })
}

export function parsePluginNotificationQueueItem(c: Context, key: string, raw: string): PluginNotificationQueueItem | null {
  try {
    const item = JSON.parse(raw) as PluginNotificationQueueItem
    if (item.type === 'org' && item.eventName && item.orgId && item.uniqId && item.cron && item.managementEmail)
      return item
    if (item.type === 'org_members' && item.eventName && item.preferenceKey && item.orgId && item.uniqId && item.cron && item.audience)
      return item
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Invalid plugin notification queue item', key, error: serializeError(error) })
  }
  return null
}
