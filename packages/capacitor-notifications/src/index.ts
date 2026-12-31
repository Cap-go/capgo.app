import { Capacitor, registerPlugin } from '@capacitor/core'
import type { PluginListenerHandle } from '@capacitor/core'
import type {
  CapgoBackgroundNotificationEvent,
  CapgoBackgroundNotificationResult,
  CapgoNotificationEvent,
  CapgoNotificationInstallMode,
  CapgoNotificationOpenedEvent,
  CapgoNotificationPermission,
  CapgoNotificationPlatform,
  CapgoNotificationRegisterOptions,
  CapgoNotificationRegistration,
  CapgoNotificationSyncResult,
  CapgoNotificationToken,
  CapgoNotificationsNativePlugin,
  CapgoNotificationsPlugin,
  CapgoPushNotificationSchema,
  CapgoUpdateCheckResult,
  CapgoUpdaterIntegrationOptions,
} from './definitions'
import { PLUGIN_VERSION } from './version'

export * from './definitions'

const NativeCapgoNotifications = registerPlugin<CapgoNotificationsNativePlugin>('CapgoNotifications')
const DEFAULT_SERVER_URL = 'https://api.capgo.app'
const MAX_EVENT_QUEUE_SIZE = 512
const MAX_EVENT_FLUSH_ATTEMPTS = 5
const EVENT_QUEUE_FLUSH_LIMIT = 50
const EVENT_RETRY_DELAY_MS = 30_000
const REGISTRATION_REQUEST_TIMEOUT_MS = 15_000
const NATIVE_UPDATE_CHECK_KEY = 'capgoNativeUpdateCheck'

interface UpdaterTriggerResult {
  status?: string
  version?: string
  bundleId?: string
  id?: string
  queued?: boolean
  error?: string
  message?: string
}

interface UpdaterPlugin {
  triggerUpdateCheck?: (options?: { channel?: string, installMode?: CapgoNotificationInstallMode }) => Promise<UpdaterTriggerResult>
  getLatest: (options?: { channel?: string }) => Promise<{ version: string, url?: string, checksum?: string, sessionKey?: string, manifest?: unknown[], error?: string, message?: string }>
  download: (options: { url: string, version: string, checksum?: string, sessionKey?: string, manifest?: unknown[] }) => Promise<{ id: string, version: string }>
  next: (options: { id: string }) => Promise<unknown>
  set: (options: { id: string }) => Promise<unknown>
}

interface StoredNotificationRegistration extends CapgoNotificationRegistration {
  appId: string
  externalId: string
  identityProof?: string
}

interface StoredBadgeState {
  appId: string
  badge: number
  badgeRevision: number
}

type QueuedNotificationEventName = 'received' | 'opened' | 'background_started' | 'background_finished' | 'badge_applied'
type DeliveryTrackedEventName = Exclude<QueuedNotificationEventName, 'badge_applied'>

interface QueuedNotificationEvent extends CapgoNotificationEvent {
  event: QueuedNotificationEventName
  eventId: string
  occurredAt: string
  attempts: number
  retryAfter?: number
  probeFailed?: boolean
  pendingOrigin?: string
  needsDeviceId?: boolean
}

interface NotificationTarget {
  appId: string
  serverUrl: string
  storageId: string
  // Credentials can recover even while the event queue is still unreadable.
  cacheId: string
  badgeReadFailed?: boolean
  scoped: string
  hasPending?: boolean
}

interface ProvisionalQueue {
  events: QueuedNotificationEvent[]
  resolved?: NotificationTarget
}

type EventIdentity = Pick<StoredNotificationRegistration, 'externalId' | 'recipientKey' | 'deviceKey'>
type RegistrationPredecessor = EventIdentity & Pick<StoredNotificationRegistration, 'eventProof'>

interface UnreadQueue {
  events: Map<string, QueuedNotificationEvent>
  claim?: { origin: string, registration?: EventIdentity }
  replacements?: Map<string, QueuedNotificationEvent | null>
}

interface ReplayOptions {
  startup?: boolean
  probe?: 'before' | 'after'
  startedAt?: number
  retryId?: string
}

interface ListenerState {
  notificationReceived: Set<(notification: CapgoPushNotificationSchema) => void>
  notificationOpened: Set<(event: CapgoNotificationOpenedEvent) => void>
  backgroundNotification: Set<(event: CapgoBackgroundNotificationEvent) => void>
  registrationChanged: Set<(token: CapgoNotificationToken) => void>
}

type BadgeAcknowledgement = () => Promise<string | undefined> | undefined
type BadgeReports = Set<() => void>

interface UnregisteredBadge {
  badge: number
  badgeRevision: number
  report?: BadgeAcknowledgement
}

interface PendingBadge {
  target?: NotificationTarget
  push?: CapgoNotificationEvent
  applied: UnregisteredBadge
  firstRegistration?: boolean
  manualVersion?: number
  rollback?: { value?: UnregisteredBadge, staged: boolean, pending?: PendingBadge }
  outcome?: 'saved' | 'failed'
  recipientVersion: number
}

interface RuntimeState {
  config?: NotificationTarget
  registrationVersion: number
  savedRegistrationVersion: number
  registrationSyncPending: boolean
  pendingRegistrations: Map<BadgeReports, number>
  tokenClaims: number
  registrationWrites: Map<Promise<unknown>, { scoped: string, externalId: string, identityProof: string, pushToken: string, target: NotificationTarget }>
  predecessors: Map<string, RegistrationPredecessor>
  deactivations: Map<string, Promise<void>>
  releasedWrites: WeakSet<Promise<unknown>>
  unsavedRegistrations: Map<string, StoredNotificationRegistration | null>
  recipientVersion: number
  targets: Map<string, NotificationTarget>
  legacyOrigins: Map<string, string>
  provisionalQueues: Map<string, ProvisionalQueue>
  pendingBackups: Map<string, Set<string>>
  unreadQueues: Map<string, UnreadQueue>
  unsavedQueues: Map<string, QueuedNotificationEvent[]>
  externalId?: string
  identityProof?: string
  tags: string[]
  attributes: Record<string, unknown>
  consent: boolean
  badge: number
  badgeRevision: number
  badgeWriteVersion: number
  manualBadgeVersion: number
  failedManualBadges: Map<number, number>
  pendingBadge?: PendingBadge
  unregisteredBadge?: UnregisteredBadge
  token?: CapgoNotificationToken
  installId?: string
  bridgeListenersReady: boolean
  bridgeListenersPromise?: Promise<void>
  eventFlushes: Map<string, {
    target: NotificationTarget
    events: QueuedNotificationEvent[]
    batch: Map<string, QueuedNotificationEvent>
    promise: Promise<string | undefined>
  }>
  lastRegistration?: StoredNotificationRegistration
  handledUpdateNotifications: Set<string>
  updateNotificationChecks: Map<string, Promise<void>>
  listeners: ListenerState
  pendingOpened?: CapgoNotificationOpenedEvent
  updater: Required<Pick<CapgoUpdaterIntegrationOptions, 'enabled'>> & {
    installMode: CapgoNotificationInstallMode
    channel?: string
  }
}

const state: RuntimeState = {
  registrationVersion: 0,
  savedRegistrationVersion: 0,
  registrationSyncPending: false,
  pendingRegistrations: new Map(),
  tokenClaims: 0,
  registrationWrites: new Map(),
  predecessors: new Map(),
  deactivations: new Map(),
  releasedWrites: new WeakSet(),
  unsavedRegistrations: new Map(),
  recipientVersion: 0,
  tags: [],
  attributes: {},
  consent: true,
  badge: 0,
  badgeRevision: 0,
  badgeWriteVersion: 0,
  manualBadgeVersion: 0,
  failedManualBadges: new Map(),
  bridgeListenersReady: false,
  eventFlushes: new Map(),
  targets: new Map(),
  legacyOrigins: new Map(),
  provisionalQueues: new Map(),
  pendingBackups: new Map(),
  unreadQueues: new Map(),
  unsavedQueues: new Map(),
  updateNotificationChecks: new Map(),
  handledUpdateNotifications: new Set(),
  listeners: {
    notificationReceived: new Set(),
    notificationOpened: new Set(),
    backgroundNotification: new Set(),
    registrationChanged: new Set(),
  },
  updater: {
    enabled: true,
    installMode: 'next',
  },
}

let fallbackEventCounter = 0

function assertNativePlatform(): CapgoNotificationPlatform {
  const platform = Capacitor.getPlatform()
  if (platform === 'ios' || platform === 'android')
    return platform
  throw new Error('Capgo notifications are only available on iOS and Android')
}

function registrationServer(appId: string, serverUrl?: string) {
  // A new app inherits the configured server. Returning apps retain the
  // origin they selected, even if a different app was configured since.
  return serverUrl || state.targets.get(appId)?.serverUrl || state.config?.serverUrl || DEFAULT_SERVER_URL
}

function legacyOrigin(appId: string, origin: string) {
  // The original v1 keys have no server. Bind them to the first origin that
  // uses them and keep alternate servers in their own storage namespace.
  const key = `capgo.notifications.origin.v1.${appId}`
  let owner = state.legacyOrigins.get(appId)
  try {
    const storage = getLocalStorage()
    const saved = storage?.getItem(key)
    owner = saved || owner || origin
    state.legacyOrigins.set(appId, owner)
    if (!saved)
      storage?.setItem(key, owner)
  }
  catch {
    // A readable v1 queue keeps its owner in memory while writes are blocked.
  }
  return owner
}

function notificationTarget(appId: string, serverUrl: string) {
  const origin = new URL(serverUrl).origin
  const owner = legacyOrigin(appId, origin)
  const scoped = `${appId}:${origin}`
  if (!owner && !state.provisionalQueues.has(scoped))
    state.provisionalQueues.set(scoped, { events: [] })

  const provisional = state.provisionalQueues.get(scoped)
  const destination = owner === origin ? appId : scoped
  const stored = provisional && owner ? readStoredEvents(destination) : undefined
  const storageId = provisional && !stored ? scoped : destination
  // Only an uninterrupted selection shares in-flight work. Switching away
  // and back must still invalidate responses from the previous selection.
  const current = state.config
  const target = current?.appId === appId && new URL(current.serverUrl).origin === origin
    && (current.storageId === storageId || provisional)
    ? current
    : { appId, serverUrl, storageId, cacheId: scoped, scoped }
  target.storageId = storageId
  if (owner)
    target.cacheId = recoverOriginCache(target, destination)
  if (provisional && stored)
    recoverEventQueue(target, scoped, provisional, stored)
  return target
}

// Membership survives same-account key rotation, but not a change of
// selection, even if the original account or server is restored.
function beginRegistrationChange(externalId?: string) {
  if (externalId === undefined || (state.externalId !== undefined && state.externalId !== externalId)) {
    state.recipientVersion++
    state.pendingRegistrations.clear()
    state.unregisteredBadge = undefined
    state.registrationSyncPending = false
  }
  state.externalId = externalId
  state.registrationVersion++
}

function rememberRegistration(registration: StoredNotificationRegistration) {
  const current = state.lastRegistration
  // Selecting a different external ID already invalidated earlier work. Its
  // first successful registration can replace a cached user's keys.
  if (current?.externalId === registration.externalId
    && (current.recipientKey !== registration.recipientKey || current.deviceKey !== registration.deviceKey))
    state.recipientVersion++
  state.lastRegistration = registration
}

function mismatchedDeviceOrRecipient(event: CapgoNotificationEvent, registration: EventIdentity) {
  return (event.recipientKey && event.recipientKey !== registration.recipientKey)
    || (event.deviceKey && event.deviceKey !== registration.deviceKey)
}

function bindPendingBadge(target: NotificationTarget, externalId?: string) {
  const pending = state.pendingBadge
  if (!pending)
    return
  // Keep native reads from racing the first write, even if the cached
  // registration or revision shows that this target cannot accept it.
  pending.target = target
  const registration = readStoredRegistration(target)
  const saved = readStoredBadgeState(target)
  if ((registration && externalId && registration.externalId !== externalId)
    || (pending.push && registration && mismatchedDeviceOrRecipient(pending.push, registration))
    || (pending.push && saved && saved.badgeRevision > state.badgeRevision)) {
    // A push belongs to its recipient. A manual write can go to the
    // selected account, but must not replace the cached user's badge.
    if (pending.push)
      state.recipientVersion++
    else {
      state.unregisteredBadge = pending.applied
      pending.firstRegistration = true
    }
    state.badge = saved?.badge ?? 0
    state.badgeRevision = saved?.badgeRevision ?? 0
  }
}

function selectTarget(appId: string, serverUrl: string, externalId?: string) {
  const target = notificationTarget(appId, serverUrl)
  if (state.config && state.config !== target) {
    beginRegistrationChange()
    state.lastRegistration = undefined
    state.identityProof = undefined
    state.tags = []
    state.attributes = {}
    state.badge = 0
    state.badgeRevision = 0
  }
  if (!state.config)
    bindPendingBadge(target, externalId)
  state.config = target
  state.targets.set(appId, target)
  claimPendingEvents(target)
  return target
}

function registrationStorageKey(storageId: string) {
  return `capgo.notifications.registration.v1.${storageId}`
}

function badgeStorageKey(storageId: string) {
  return `capgo.notifications.badge.v1.${storageId}`
}

function eventQueueStorageKey(appId: string) {
  return `capgo.notifications.events.v1.${appId}`
}

function getLocalStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined
  }
  catch {
    return undefined
  }
}

function getSessionStorage(): Storage | undefined {
  try {
    return globalThis.sessionStorage ?? undefined
  }
  catch {
    return undefined
  }
}

function queueBackupKey(key: string) {
  return `capgo.notifications.events.backup.v1.${key}`
}

function parseQueuedEvents(raw: string | null | undefined) {
  try {
    const parsed = JSON.parse(raw || '[]') as Partial<QueuedNotificationEvent>[]
    if (!Array.isArray(parsed))
      return []
    return parsed
      .filter((event): event is QueuedNotificationEvent => Boolean(event?.event && event.eventId && event.occurredAt))
      .slice(-MAX_EVENT_QUEUE_SIZE)
      .map(event => ({
        ...event,
        attempts: Math.max(0, Math.trunc(event.attempts ?? 0)),
      }))
  }
  catch {
    // A readable but corrupt payload can be replaced by the next enqueue.
    return []
  }
}

function readQueueBackup(key: string) {
  for (const storage of [getLocalStorage(), getSessionStorage()]) {
    try {
      const raw = storage?.getItem(queueBackupKey(key))
      if (!raw)
        continue
      const parsed = JSON.parse(raw) as { complete?: boolean, events?: unknown } | unknown[]
      if (Array.isArray(parsed))
        return { complete: true, events: parseQueuedEvents(raw) }
      if (parsed && Array.isArray(parsed.events))
        return { complete: parsed.complete !== false, events: parseQueuedEvents(JSON.stringify(parsed.events)) }
    }
    catch {
      // Try the other store. A JavaScript restart can still recover the copy.
    }
  }
}

function writeQueueBackup(key: string, queue: QueuedNotificationEvent[], complete = true) {
  const payload = JSON.stringify({ complete, events: queue.slice(-MAX_EVENT_QUEUE_SIZE) })
  for (const storage of [getLocalStorage(), getSessionStorage()]) {
    try {
      if (!storage)
        continue
      storage.setItem(queueBackupKey(key), payload)
      return true
    }
    catch {
      // Keep trying the remaining store before falling back to memory.
    }
  }
  return false
}

function clearQueueBackup(key: string) {
  for (const storage of [getLocalStorage(), getSessionStorage()]) {
    try {
      storage?.removeItem(queueBackupKey(key))
    }
    catch {
      // A leftover backup is merged on the next successful read.
    }
  }
}

function mergeUnreadBackup(saved: QueuedNotificationEvent[], unread: QueuedNotificationEvent[]) {
  const events = new Map(saved.map(event => [queueIdentity(event), event]))
  for (const event of unread) {
    const id = queueIdentity(event)
    if (events.has(id))
      continue
    if (events.size < MAX_EVENT_QUEUE_SIZE)
      events.set(id, event)
  }
  return [...events.values()]
}

function latestQueuedEvents(saved: QueuedNotificationEvent[], backup?: { complete: boolean, events: QueuedNotificationEvent[] }) {
  if (!backup)
    return saved
  // A complete backup is the last full queue that the primary key rejected.
  // An unread backup only holds IDs that arrived while the saved queue was hidden.
  return backup.complete ? backup.events : mergeUnreadBackup(saved, backup.events)
}

// Only the confirmed owner can move its scoped cache into the legacy keys.
// A restart may leave only the scoped copy. If migration fails, keep using
// that copy until the next selection instead of falling back to an old user.
function recoverOriginCache(target: NotificationTarget, destination: string) {
  const { cacheId, appId, scoped } = target
  const saved = state.unsavedRegistrations.get(scoped)
  const storage = getLocalStorage()
  if (!storage || (cacheId === destination && saved === undefined))
    return cacheId
  try {
    const registration = saved === undefined ? storage.getItem(registrationStorageKey(cacheId)) : JSON.stringify(saved)
    if (registration === null)
      return destination
    const badge = target === state.config && state.pendingBadge?.target !== target
      ? JSON.stringify({ appId, badge: state.badge, badgeRevision: state.badgeRevision })
      : storage.getItem(badgeStorageKey(cacheId))
    if (badge)
      storage.setItem(badgeStorageKey(destination), badge)
    if (registration === 'null')
      storage.removeItem(registrationStorageKey(destination))
    else
      storage.setItem(registrationStorageKey(destination), registration)
    if (cacheId !== destination) {
      storage.removeItem(badgeStorageKey(cacheId))
      storage.removeItem(registrationStorageKey(cacheId))
    }
    state.unsavedRegistrations.delete(scoped)
    return destination
  }
  catch {
    return cacheId
  }
}

function readStoredRegistration({ appId, cacheId, scoped }: NotificationTarget): StoredNotificationRegistration | undefined {
  const saved = state.unsavedRegistrations.get(scoped)
  if (saved !== undefined)
    return saved ?? undefined
  const storage = getLocalStorage()
  if (!storage)
    return undefined
  try {
    const parsed = JSON.parse(storage.getItem(registrationStorageKey(cacheId)) || 'null') as Partial<StoredNotificationRegistration> | null
    if (parsed?.appId !== appId || !parsed.externalId || !parsed.recipientKey || !parsed.deviceKey || !parsed.eventProof)
      return undefined
    return parsed as StoredNotificationRegistration
  }
  catch {
    return undefined
  }
}

function writeStoredRegistration({ appId, cacheId, serverUrl, scoped }: NotificationTarget, registration: StoredNotificationRegistration | null) {
  // Reads and queue writes can recover before credential writes. Keep even a
  // logout authoritative until the selected origin's cache accepts it.
  state.unsavedRegistrations.set(scoped, registration)
  const storage = getLocalStorage()
  if (!storage)
    return
  try {
    // A provisional logout must also invalidate any hidden legacy user
    // once the marker confirms that this origin owns those credentials.
    if (registration || !state.legacyOrigins.has(appId)) {
      storage.setItem(registrationStorageKey(cacheId), JSON.stringify(registration))
    }
    else {
      // A failed migration can leave both copies. Clear the hidden one first.
      if (cacheId !== appId && state.legacyOrigins.get(appId) === new URL(serverUrl).origin)
        storage.removeItem(registrationStorageKey(appId))
      storage.removeItem(registrationStorageKey(cacheId))
    }
    state.unsavedRegistrations.delete(scoped)
  }
  catch {
    // Best effort cache for cold-start notification event tracking.
  }
}

function readBadgeCache(storage: Storage, id: string) {
  try {
    return storage.getItem(badgeStorageKey(id))
  }
  catch {
    // Distinguish an unreadable revision from an absent key.
    return undefined
  }
}

function readStoredBadgeState(target: NotificationTarget): StoredBadgeState | undefined {
  const storage = getLocalStorage()
  if (!storage)
    return undefined
  const { appId, cacheId, scoped } = target
  // Only the confirmed owner can inherit a provisional clear. Badge
  // storage failures must never change where we look up credentials.
  const destination = readBadgeCache(storage, cacheId)
  const raw = cacheId === appId ? readBadgeCache(storage, scoped) : null
  target.badgeReadFailed = raw === undefined || (raw !== null && destination === undefined)
  let current = parseStoredBadgeState(appId, destination ?? null)
  if (raw == null)
    return current

  const badge = parseStoredBadgeState(appId, raw)
  if (destination === undefined)
    return badge
  try {
    if (badge && badge.badgeRevision > (current?.badgeRevision ?? 0)) {
      current = badge
      storage.setItem(badgeStorageKey(cacheId), raw)
    }
    storage.removeItem(badgeStorageKey(scoped))
  }
  catch {
    // Keep using the newer revision. The next read retries the migration.
  }
  return current
}

function parseStoredBadgeState(appId: string, raw: string | null): StoredBadgeState | undefined {
  try {
    const parsed = JSON.parse(raw || 'null') as Partial<StoredBadgeState> | null
    if (parsed?.appId !== appId || !Number.isFinite(parsed.badge) || !Number.isFinite(parsed.badgeRevision))
      return undefined
    return {
      appId,
      badge: Math.max(0, Math.trunc(parsed.badge ?? 0)),
      badgeRevision: Math.max(0, Math.trunc(parsed.badgeRevision ?? 0)),
    }
  }
  catch {
    return undefined
  }
}

function writeStoredBadgeState({ appId, cacheId, badgeReadFailed }: NotificationTarget) {
  if (badgeReadFailed)
    return
  const storage = getLocalStorage()
  if (!storage)
    return
  try {
    storage.setItem(badgeStorageKey(cacheId), JSON.stringify({
      appId,
      badge: state.badge,
      badgeRevision: state.badgeRevision,
    }))
  }
  catch {
    // Local cache only; the next register/sync still reports the native badge.
  }
}

function hydrateStoredRegistration(target = state.config): StoredNotificationRegistration | undefined {
  if (!target)
    return state.lastRegistration
  if (target !== state.config)
    return readStoredRegistration(target)
  if (state.lastRegistration?.appId === target.appId)
    return state.lastRegistration
  const storedRegistration = readStoredRegistration(target)
  if (storedRegistration) {
    rememberRegistration(storedRegistration)
    state.externalId = state.externalId || storedRegistration.externalId
    if (storedRegistration.identityProof)
      state.identityProof = state.identityProof || storedRegistration.identityProof
  }
  return storedRegistration
}

function hydrateStoredBadgeState(target: NotificationTarget) {
  if (state.pendingBadge?.target === target)
    return
  const storedBadge = readStoredBadgeState(target)
  if (!storedBadge || storedBadge.badgeRevision < state.badgeRevision)
    return
  state.badge = storedBadge.badge
  state.badgeRevision = storedBadge.badgeRevision
}

function unreadQueue(key: string) {
  let queue = state.unreadQueues.get(key)
  if (!queue) {
    queue = { events: new Map() }
    state.unreadQueues.set(key, queue)
  }
  return queue
}

function queueIdentity(event: Pick<QueuedNotificationEvent, 'eventId' | 'pendingOrigin' | 'needsDeviceId'>) {
  return JSON.stringify([event.pendingOrigin, Boolean(event.needsDeviceId), event.eventId])
}

// New IDs wait for the saved retry budget to become readable. Never evict
// saved IDs to make room for the buffered ones. Admit them as replay drains.
function recoverUnreadQueue(key: string, saved: QueuedNotificationEvent[], unread: UnreadQueue) {
  state.unreadQueues.delete(key)
  if (unread.claim)
    assignPendingOrigin([...saved, ...unread.events.values()], unread.claim.origin, unread.claim.registration)
  const events = new Map<string, QueuedNotificationEvent>()
  for (const event of saved) {
    const id = queueIdentity(event)
    const replacement = unread.replacements?.get(id)
    if (replacement !== null)
      events.set(id, replacement ?? event)
  }
  for (const event of unread.events.values()) {
    const id = queueIdentity(event)
    if (events.has(id))
      continue
    if (events.size < MAX_EVENT_QUEUE_SIZE)
      events.set(id, event)
    else
      unreadQueue(key).events.set(id, event)
  }
  const merged = [...events.values()]
  writeQueuedEvents(key, merged)
  return merged
}

function readQueuedEvents(key: string): QueuedNotificationEvent[] | undefined {
  const provisional = state.provisionalQueues.get(key)
  if (provisional) {
    if (!provisional.events.length) {
      const backup = readQueueBackup(key)
      if (backup?.events.length)
        provisional.events = backup.events
    }
    return provisional.events.slice()
  }
  const unsaved = state.unsavedQueues.get(key)
  const events = unsaved?.slice() ?? readStoredEvents(key)
  if (!events)
    return undefined
  const unread = state.unreadQueues.get(key)
  if (unread)
    return recoverUnreadQueue(key, events, unread)
  if (unsaved)
    writeQueuedEvents(key, events)
  return events
}

function readStoredEvents(appId: string) {
  let raw: string | null | undefined
  try {
    raw = globalThis.localStorage?.getItem(eventQueueStorageKey(appId))
  }
  catch {
    // The saved queue may still be intact. Wait for a successful read.
    return undefined
  }
  return latestQueuedEvents(parseQueuedEvents(raw), readQueueBackup(appId))
}

function persistQueue(key: string, queue: QueuedNotificationEvent[]) {
  try {
    const storage = getLocalStorage()
    if (storage) {
      storage.setItem(eventQueueStorageKey(key), JSON.stringify(queue))
      return true
    }
  }
  catch {
    // Preserve acknowledgements and retry counts until local storage recovers.
  }
  return false
}

function writeQueuedEvents(key: string, events: QueuedNotificationEvent[]) {
  const queue = events.slice(-MAX_EVENT_QUEUE_SIZE)
  const provisional = state.provisionalQueues.get(key)
  if (provisional) {
    provisional.events = queue
    writeQueueBackup(key, queue)
    return false
  }
  const stored = persistQueue(key, queue)
  if (stored) {
    state.unsavedQueues.delete(key)
    clearQueueBackup(key)
    if (readQueueBackup(key))
      writeQueueBackup(key, queue, true)
  }
  else {
    state.unsavedQueues.set(key, queue)
    writeQueueBackup(key, queue)
  }
  return stored
}

async function getInstallId() {
  if (state.installId)
    return state.installId
  const result = await NativeCapgoNotifications.getNativeInstallId()
  state.installId = result.nativeInstallId
  return result.nativeInstallId
}

async function getPermissionState(): Promise<CapgoNotificationPermission> {
  const permissions = await NativeCapgoNotifications.checkPermissions()
  if (permissions.receive === 'granted')
    return 'granted'
  if (permissions.receive === 'denied')
    return 'denied'
  if (permissions.receive === 'prompt')
    return 'prompt'
  return 'unknown'
}

function toError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error))
}

async function removeListenerHandles(handles: Array<PluginListenerHandle | undefined>) {
  await Promise.allSettled(handles.map(handle => handle?.remove()).filter((promise): promise is Promise<void> => Boolean(promise)))
}

async function requestToken(): Promise<CapgoNotificationToken> {
  const permission = await NativeCapgoNotifications.requestPermissions()
  if (permission.receive !== 'granted')
    throw new Error('Push notification permission was not granted')

  return new Promise<CapgoNotificationToken>((resolve, reject) => {
    let resolved = false
    let registrationHandle: PluginListenerHandle | undefined
    let errorHandle: PluginListenerHandle | undefined

    const cleanup = () => removeListenerHandles([registrationHandle, errorHandle])
    const succeed = async (token: CapgoNotificationToken) => {
      await cleanup()
      resolve(token)
    }
    const rejectWithCleanup = async (error: unknown) => {
      await cleanup()
      reject(toError(error))
    }
    const complete = (token: CapgoNotificationToken) => {
      if (resolved)
        return
      resolved = true
      state.token = token
      void succeed(token)
    }
    const fail = (error: unknown) => {
      if (resolved)
        return
      resolved = true
      void rejectWithCleanup(error)
    }

    void (async () => {
      try {
        registrationHandle = await NativeCapgoNotifications.addListener('registration', complete)
        errorHandle = await NativeCapgoNotifications.addListener('registrationError', (error) => {
          fail(new Error(error.error))
        })
        await NativeCapgoNotifications.registerPush()
      }
      catch (error) {
        fail(error)
      }
    })()
  })
}

function normalizeUpdaterResult(result: UpdaterTriggerResult): CapgoUpdateCheckResult {
  if (result.status === 'disabled' || result.status === 'unavailable' || result.status === 'no_update' || result.status === 'installed' || result.status === 'failed') {
    return {
      status: result.status,
      version: result.version,
      bundleId: result.bundleId || result.id,
      error: result.error || result.message,
    }
  }
  if (result.status === 'queued' || result.status === 'already_running') {
    return { status: result.status, version: result.version }
  }
  if (result.status === 'preview_session')
    return { status: 'disabled', error: 'A preview session is active' }
  return {
    status: result.queued ? 'queued' : 'failed',
    version: result.version,
    bundleId: result.bundleId || result.id,
    error: result.error || result.message || 'Update check failed',
  }
}

function notificationData(notification?: CapgoPushNotificationSchema): Record<string, unknown> {
  const data = notification?.data
  return data && typeof data === 'object' ? data : {}
}

function getStringData(data: Record<string, unknown>, ...keys: string[]) {
  for (const key of keys) {
    const value = data[key]
    if (typeof value === 'string' && value)
      return value
  }
  return ''
}

function eventProofFromNotificationData(data: Record<string, unknown>, event?: DeliveryTrackedEventName) {
  if (event === 'received')
    return getStringData(data, 'capgoReceivedEventProof', 'capgo_received_event_proof') || undefined
  if (event === 'opened')
    return getStringData(data, 'capgoOpenedEventProof', 'capgo_opened_event_proof') || undefined
  if (event === 'background_started')
    return getStringData(data, 'capgoBackgroundStartedEventProof', 'capgo_background_started_event_proof') || undefined
  if (event === 'background_finished')
    return getStringData(data, 'capgoBackgroundFinishedEventProof', 'capgo_background_finished_event_proof') || undefined
  return getStringData(data, 'capgoEventProof', 'capgo_event_proof') || undefined
}

function eventFromNotification(notification?: CapgoPushNotificationSchema, event?: DeliveryTrackedEventName): CapgoNotificationEvent {
  const data = notificationData(notification)
  return {
    campaignId: getStringData(data, 'capgoCampaignId', 'capgo_campaign_id') || undefined,
    notificationId: getStringData(data, 'capgoNotificationId', 'capgo_notification_id') || notification?.id,
    recipientKey: getStringData(data, 'capgoRecipientKey', 'capgo_recipient_key') || undefined,
    deviceKey: getStringData(data, 'capgoDeviceKey', 'capgo_device_key') || undefined,
    eventProof: eventProofFromNotificationData(data, event),
  }
}

function updateNotificationKey(notification?: CapgoPushNotificationSchema) {
  const data = notificationData(notification)
  const campaignId = getStringData(data, 'capgoCampaignId', 'capgo_campaign_id')
  const notificationId = getStringData(data, 'capgoNotificationId', 'capgo_notification_id') || notification?.id || ''
  if (!campaignId && !notificationId)
    return ''
  return `${campaignId}:${notificationId}`
}

function isUpdateCheckNotification(notification?: CapgoPushNotificationSchema) {
  const data = notificationData(notification)
  const action = getStringData(data, 'capgoAction', 'capgo_action', 'action')
  return action === 'update_check' || action === 'capgo_update_check'
}

/**
 * Native code triggers the updater itself when an update_check push arrives and
 * records the outcome in the payload, so JavaScript must not download it again.
 */
function nativeUpdateCheckStatus(notification?: CapgoPushNotificationSchema) {
  const status = getStringData(notificationData(notification), NATIVE_UPDATE_CHECK_KEY)
  return status && status !== 'unsupported' ? status : ''
}

function notifyListeners<T>(listeners: Set<(event: T) => void>, event: T) {
  for (const listener of listeners) {
    try {
      listener(event)
    }
    catch (error) {
      setTimeout(() => {
        throw error
      }, 0)
    }
  }
}

function createListenerHandle(remove: () => void): PluginListenerHandle {
  return {
    remove: async () => remove(),
  }
}

function updateOptionsFromNotification(notification?: CapgoPushNotificationSchema): CapgoUpdaterIntegrationOptions {
  const data = notificationData(notification)
  const requestedInstallMode = getStringData(data, 'capgoUpdateInstallMode', 'capgo_update_install_mode')
  const channel = getStringData(data, 'capgoUpdateChannel', 'capgo_update_channel')
  let installMode: CapgoUpdaterIntegrationOptions['installMode']
  if (requestedInstallMode === 'set' || requestedInstallMode === 'next')
    installMode = requestedInstallMode

  return {
    enabled: true,
    installMode,
    channel: channel || undefined,
  }
}

class CapgoNotificationRequestError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'CapgoNotificationRequestError'
    this.status = status
  }
}

class EventTransportError extends Error {}

async function postJson(serverUrl: string, route: string, body: Record<string, unknown>) {
  const url = new URL(route, serverUrl)
  const timeout = route === '/notifications/register' ? REGISTRATION_REQUEST_TIMEOUT_MS : 0
  const controller = timeout ? new AbortController() : undefined
  const timer = timeout ? setTimeout(() => controller!.abort(), timeout) : undefined
  try {
    const response = await fetch(url.href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller?.signal,
    }).catch((error) => {
      if (route === '/notifications/events')
        throw new EventTransportError('Event request failed', { cause: error })
      throw error
    })
    if (!response.ok) {
      const error = await response.text().catch(() => '')
      throw new CapgoNotificationRequestError(response.status, error || 'Capgo notification request failed')
    }
    return response.json() as Promise<Record<string, unknown>>
  }
  finally {
    if (timer)
      clearTimeout(timer)
  }
}

async function hydrateNativeBadge(target: NotificationTarget) {
  if (state.unregisteredBadge || state.pendingBadge?.target === target)
    return
  // A local write can keep the same revision when the clock hasn't advanced.
  const { badgeRevision, badgeWriteVersion, recipientVersion } = state
  const nativeBadge = await NativeCapgoNotifications.getBadge().catch(() => undefined)
  if (state.config !== target || recipientVersion !== state.recipientVersion || badgeRevision !== state.badgeRevision || badgeWriteVersion !== state.badgeWriteVersion)
    return
  if (!nativeBadge || !Number.isFinite(nativeBadge.count))
    return
  state.badge = Math.max(0, Math.trunc(nativeBadge.count))
  writeStoredBadgeState(target)
}

async function registerToken(options: CapgoNotificationRegisterOptions, token?: CapgoNotificationToken) {
  // Configuring a server or restoring cached credentials does not claim
  // the shared native token. Starting a new registration does.
  state.tokenClaims++
  // A later attempt only supersedes these credentials once it succeeds.
  const version = state.registrationVersion
  const reports: BadgeReports = new Set()
  state.pendingRegistrations.set(reports, version)
  try {
    if (!token) {
      await ensureBridgeListeners()
      token = state.token || await requestToken()
      if (!state.pendingRegistrations.has(reports) || state.externalId !== options.externalId)
        throw new Error('Notification configuration changed during registration')
    }
    return await sendRegistration(options, token, reports, version)
  }
  finally {
    // A failed newer request can unblock a saved success. Preserve its error
    // without waiting for the follow-up sync.
    if (state.pendingRegistrations.delete(reports))
      void syncSavedRegistration()
  }
}

// Save credentials immediately, but apply only the winning revision and
// run one startup sync when no newer attempt is outstanding.
function syncSavedRegistration() {
  const { config, lastRegistration } = state
  if (!state.registrationSyncPending || !config || !lastRegistration)
    return
  for (const version of state.pendingRegistrations.values()) {
    if (version > state.savedRegistrationVersion)
      return
  }
  state.registrationSyncPending = false
  state.identityProof = lastRegistration.identityProof
  if (typeof lastRegistration.badgeRevision === 'number')
    state.badgeRevision = Math.max(state.badgeRevision, Math.trunc(lastRegistration.badgeRevision))
  writeStoredBadgeState(config)
  return syncBadgeWithServer(true).catch(() => undefined)
}

// Recipient lookups can still find the old row until the switch retires it.
// Only wait for dispatched writes and previously reserved logouts. Never
// include a waiting registration, its badge sync, or another server.
function priorWrites(scoped: string, concurrentAccount?: string) {
  const pending: Promise<unknown>[] = []
  for (const [write, owner] of state.registrationWrites) {
    if (owner.scoped === scoped && owner.externalId !== concurrentAccount && !state.releasedWrites.has(write))
      pending.push(write)
  }
  const logout = state.deactivations.get(scoped)
  if (logout && !state.releasedWrites.has(logout))
    pending.push(logout)
  return pending
}

async function settlePriorWrites(pending: Promise<unknown>[]) {
  if (!pending.length)
    return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const settled = await Promise.race([
      Promise.allSettled(pending).then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), REGISTRATION_REQUEST_TIMEOUT_MS)
      }),
    ])
    if (!settled) {
      for (const write of pending)
        state.releasedWrites.add(write)
    }
  }
  finally {
    if (timer)
      clearTimeout(timer)
  }
}

function registrationStillCurrent(target: NotificationTarget, externalId: string) {
  return state.config?.scoped === target.scoped && state.externalId === externalId && Boolean(state.identityProof)
}

async function retireSupersededRegistration(target: NotificationTarget, externalId: string, identityProof: string, pushToken: string) {
  if (!identityProof || !pushToken || registrationStillCurrent(target, externalId))
    return
  await deactivate(target, externalId, identityProof, pushToken).catch(() => undefined)
}

function previousIdentity(externalId: string, previous?: RegistrationPredecessor) {
  if (!previous || previous.externalId === externalId)
    return {}
  return {
    previousRecipientKey: previous.recipientKey,
    previousDeviceKey: previous.deviceKey,
    previousEventProof: previous.eventProof,
  }
}

async function postRegistration(target: NotificationTarget, externalId: string, reports: BadgeReports, body: Record<string, unknown>) {
  await settlePriorWrites(priorWrites(target.scoped, externalId))
  if (!state.pendingRegistrations.has(reports))
    throw new Error('Notification configuration changed during registration')

  // A superseded request may have succeeded during native preflight or
  // the wait above. Its keys can retire the old row, never restore a session.
  const previous = state.predecessors.get(target.scoped) ?? state.lastRegistration
  const write = postJson(target.serverUrl, '/notifications/register', {
    ...body,
    ...previousIdentity(externalId, previous),
  })
  const identityProof = String(body.identityProof || '')
  const pushToken = String(body.pushToken || '')
  state.registrationWrites.set(write, { scoped: target.scoped, externalId, identityProof, pushToken, target })
  try {
    const response = await write
    const { recipientKey, deviceKey, eventProof } = response
    if (typeof recipientKey === 'string' && typeof deviceKey === 'string' && typeof eventProof === 'string')
      state.predecessors.set(target.scoped, { externalId, recipientKey, deviceKey, eventProof })
    if (state.releasedWrites.has(write))
      await retireSupersededRegistration(target, externalId, identityProof, pushToken)
    return response
  }
  finally {
    state.registrationWrites.delete(write)
  }
}

async function deactivate(target: NotificationTarget, externalId: string, identityProof: string, pushToken: string, previousPermission?: CapgoNotificationPermission) {
  const { scoped } = target
  const { badge, badgeRevision } = state
  const pending = priorWrites(scoped)
  const logout = settlePriorWrites(pending).then(async () => {
    await postJson(target.serverUrl, '/notifications/register', {
      appId: target.appId,
      externalId,
      nativeInstallId: await getInstallId(),
      pushToken,
      platform: assertNativePlatform(),
      identityProof,
      permission: await getPermissionState().catch(() => previousPermission),
      badge,
      badgeRevision,
      pluginVersion: PLUGIN_VERSION,
      active: false,
      consent: false,
      ...previousIdentity(externalId, state.predecessors.get(scoped)),
    })
    state.predecessors.delete(scoped)
  })
  state.deactivations.set(scoped, logout)
  try {
    await logout
  }
  finally {
    if (state.deactivations.get(scoped) === logout)
      state.deactivations.delete(scoped)
  }
}

// A token refresh can already be writing the selected account while the
// last saved registration still belongs to another. Keep proofs paired.
async function deactivateRegistrations(target: NotificationTarget, saved?: StoredNotificationRegistration) {
  const { externalId, identityProof, token } = state
  const pushToken = token?.value || saved?.token
  if (!pushToken)
    return
  const requests: Promise<void>[] = []
  if (saved && saved.externalId !== externalId) {
    if (saved.identityProof)
      requests.push(deactivate(target, saved.externalId, saved.identityProof, saved.token || pushToken, saved.permission))
    if (externalId && identityProof && Array.from(state.registrationWrites.values()).some(owner => owner.scoped === target.scoped && owner.externalId === externalId))
      requests.push(deactivate(target, externalId, identityProof, pushToken))
  }
  else if (externalId) {
    const proof = saved?.identityProof || identityProof
    if (proof)
      requests.push(deactivate(target, externalId, proof, pushToken, saved?.permission))
  }
  const results = await Promise.allSettled(requests)
  for (const result of results) {
    if (result.status === 'rejected')
      throw result.reason
  }
}

async function sendRegistration(options: CapgoNotificationRegisterOptions, token: CapgoNotificationToken, reports: BadgeReports, version: number): Promise<CapgoNotificationRegistration> {
  const target = state.config
  if (!target?.appId)
    throw new Error('Capgo notification appId is required')
  const { appId } = target
  const platform = assertNativePlatform()
  const identityProof = options.identityProof || state.identityProof
  if (!identityProof)
    throw new Error('Capgo notification identityProof is required')
  hydrateStoredBadgeState(target)
  const previousRegistration = hydrateStoredRegistration(target)
  const previousBadge = { badge: state.badge, badgeRevision: state.badgeRevision }
  const tags = options.tags ?? state.tags
  const attributes = options.attributes ?? state.attributes
  const consent = options.consent ?? state.consent
  const appInfo = await NativeCapgoNotifications.getAppInfo().catch(() => ({ version: options.appVersion || '' }))
  const nativeInstallId = await getInstallId()
  const permission = await getPermissionState()
  if (state.config === target)
    await hydrateNativeBadge(target)
  const manual = state.config === target && state.externalId === options.externalId ? state.unregisteredBadge : undefined
  const { badge, badgeRevision } = manual ?? (state.config === target ? state : previousBadge)
  const response = await postRegistration(target, options.externalId, reports, {
    appId,
    externalId: options.externalId,
    nativeInstallId,
    pushToken: token.value,
    platform,
    locale: navigator.language || '',
    timezone: new Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    appVersion: options.appVersion || appInfo.version || '',
    pluginVersion: PLUGIN_VERSION,
    identityProof,
    tags,
    attributes,
    permission,
    badge,
    badgeRevision,
    active: true,
    consent,
    previousPermission: previousRegistration?.permission,
  })

  const registration: CapgoNotificationRegistration = {
    recipientKey: String(response.recipientKey),
    deviceKey: String(response.deviceKey),
    bucket: String(response.bucket),
    token: token.value,
    platform,
    permission,
    eventProof: String(response.eventProof),
    badgeRevision: typeof response.badgeRevision === 'number' ? response.badgeRevision : badgeRevision,
  }
  if (!state.pendingRegistrations.delete(reports) || version < state.savedRegistrationVersion)
    return registration
  state.savedRegistrationVersion = version
  state.registrationSyncPending = true
  const stored = { ...registration, appId, externalId: options.externalId, identityProof }
  // Storage may have recovered while the registration request was pending.
  claimPendingEvents(target)
  rememberRegistration(stored)
  writeStoredRegistration(target, stored)
  // The pending request map excludes earlier selections. Adopt the latest
  // manual write, even if it replaced the one sent with this request.
  const current = state.unregisteredBadge
  if (current) {
    state.unregisteredBadge = undefined
    state.badge = current.badge
    state.badgeRevision = current.badgeRevision
    void current.report?.()
  }
  // Release reports as soon as credentials are saved, before a slow sync.
  for (const report of reports)
    report()
  reports.clear()
  await syncSavedRegistration()
  return registration
}

function getNumberData(data: Record<string, unknown>, ...keys: string[]) {
  for (const key of keys) {
    const value = data[key]
    if (typeof value === 'number' && Number.isFinite(value))
      return value
    if (typeof value === 'string' && value.trim()) {
      const parsed = Number(value)
      if (Number.isFinite(parsed))
        return parsed
    }
  }
  return undefined
}

function badgeFromNotification(notification?: CapgoPushNotificationSchema): { badge?: number, badgeRevision?: number } {
  const data = notificationData(notification)
  const badge = getNumberData(data, 'capgoBadge', 'capgo_badge') ?? notification?.badge
  const badgeRevision = getNumberData(data, 'capgoBadgeRevision', 'capgo_badge_revision')
  return {
    badge: Number.isFinite(badge) ? Math.max(0, Math.trunc(badge ?? 0)) : undefined,
    badgeRevision: Number.isFinite(badgeRevision) ? Math.max(0, Math.trunc(badgeRevision ?? 0)) : undefined,
  }
}

function createEventSuffix() {
  if (typeof globalThis.crypto?.randomUUID === 'function')
    return globalThis.crypto.randomUUID()

  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    globalThis.crypto.getRandomValues(bytes)
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  }

  fallbackEventCounter += 1
  return `${Date.now()}:${fallbackEventCounter}`
}

function createEventId(event: QueuedNotificationEventName, input: CapgoNotificationEvent, appId: string, deviceKey: string) {
  if (input.eventId)
    return input.eventId
  if (input.campaignId && input.notificationId)
    return `notification:${event}:${appId}:${input.campaignId}:${input.notificationId}:${deviceKey}`
  if (event === 'badge_applied' && Number.isFinite(input.badgeRevision))
    return `badge:${event}:${appId}:${deviceKey}:${Math.trunc(input.badgeRevision ?? 0)}:${Math.trunc(input.badge ?? 0)}`
  return `manual:${event}:${appId}:${deviceKey}:${Date.now()}:${createEventSuffix()}`
}

// Until the origin marker is readable, neither persisted queue is safe to
// overwrite. Move the in-memory events and any active delivery together.
function recoverEventQueue(target: NotificationTarget, scoped: string, provisional: ProvisionalQueue, stored: QueuedNotificationEvent[]) {
  state.provisionalQueues.delete(scoped)
  provisional.resolved = target
  if (!provisional.events.length)
    return
  const { storageId } = target
  const events = new Map(stored.map(event => [event.eventId, event]))
  for (const event of provisional.events) {
    const existing = events.get(event.eventId)
    if (existing) {
      // These attempts happened independently while the saved queue was hidden.
      event.attempts = Math.min(MAX_EVENT_FLUSH_ATTEMPTS, existing.attempts + event.attempts)
      event.retryAfter = Math.max(existing.retryAfter ?? 0, event.retryAfter ?? 0)
      event.probeFailed ||= existing.probeFailed
    }
    events.set(event.eventId, event)
  }
  const active = state.eventFlushes.get(scoped)
  const merged = [...events.values()]
  if (merged.length > MAX_EVENT_QUEUE_SIZE) {
    // Finish in-flight IDs in the main queue. Bind the excess just like
    // early events once replay frees slots, even across a restart.
    if (active)
      merged.sort((a, b) => Number(active.batch.has(b.eventId)) - Number(active.batch.has(a.eventId)))
    const key = `pending:${target.appId}`
    const pending = readQueuedEvents(key)
    const pendingOrigin = new URL(target.serverUrl).origin
    const excess = merged.splice(MAX_EVENT_QUEUE_SIZE).map(event => ({ ...event, pendingOrigin }))
    if (pending)
      writeQueuedEvents(key, [...pending, ...excess])
    else
      bufferEvents(key, excess)
  }
  writeQueuedEvents(storageId, merged)
  if (active) {
    state.eventFlushes.delete(scoped)
    active.target = target
    active.events = merged
    for (const event of active.batch.values())
      event.attempts = events.get(event.eventId)?.attempts ?? event.attempts
    state.eventFlushes.set(storageId, active)
  }
}

function assignPendingOrigin(pending: QueuedNotificationEvent[], origin: string, cached?: EventIdentity) {
  for (const event of pending) {
    event.pendingOrigin ||= origin
    if (event.pendingOrigin === origin && cached)
      fillEventIdentity(event, cached)
  }
}

function claimPendingEvents(target: NotificationTarget) {
  const key = `pending:${target.appId}`
  const pending = readQueuedEvents(key)
  if (pending?.length === 0)
    return

  // Keep the first origin and compatible cached identity even if a different
  // account or server is selected before the pending queue becomes readable.
  const origin = new URL(target.serverUrl).origin
  const cached = state.lastRegistration ?? readStoredRegistration(target)
  if (!pending) {
    unreadQueue(key).claim ??= {
      origin,
      registration: cached && { externalId: cached.externalId, recipientKey: cached.recipientKey, deviceKey: cached.deviceKey },
    }
    target.hasPending = true
    return
  }
  assignPendingOrigin(pending, origin, cached)
  target.hasPending = pending.some(event => event.pendingOrigin === origin)
  if (target.hasPending)
    writeQueuedEvents(key, pending)
}

function bindPendingEvents(target: NotificationTarget, queue: QueuedNotificationEvent[]) {
  const key = `pending:${target.appId}`
  const origin = new URL(target.serverUrl).origin
  const events = new Map(queue.map(event => [event.eventId, event]))
  const waiting: QueuedNotificationEvent[] = []
  const bound = new Set<string>()
  const pending = readQueuedEvents(key)
  if (!pending)
    return state.pendingBackups.get(target.scoped)
  for (const event of pending) {
    if (event.pendingOrigin !== origin || !resolveEventIdentity(event, target)) {
      waiting.push(event)
      continue
    }
    if (event.needsDeviceId && event.deviceKey) {
      event.eventId = createEventId(event.event, { ...event, eventId: undefined }, target.appId, event.deviceKey)
      delete event.needsDeviceId
    }
    const existing = events.get(event.eventId)
    if (!existing && events.size >= MAX_EVENT_QUEUE_SIZE) {
      waiting.push(event)
      continue
    }
    if (!existing || event.attempts > existing.attempts)
      events.set(event.eventId, { ...event, pendingOrigin: undefined })
    bound.add(event.eventId)
  }
  if (bound.size) {
    queue.splice(0, queue.length, ...events.values())
    return saveReplayQueue(target, queue, bound, waiting)
  }
}

function saveReplayQueue(target: NotificationTarget, events: QueuedNotificationEvent[], bound?: Set<string>, waiting?: QueuedNotificationEvent[]) {
  const stored = writeQueuedEvents(target.storageId, events)
  if (!bound)
    return

  // Another origin may have drained its own entries while the request ran.
  const key = `pending:${target.appId}`
  const origin = new URL(target.serverUrl).origin
  const pending = waiting ?? readQueuedEvents(key)?.filter(event =>
    event.pendingOrigin !== origin || event.needsDeviceId || !bound.has(event.eventId),
  )
  const retries = stored ? [] : events.filter(event => bound.has(event.eventId)).map(event => ({ ...event, pendingOrigin: origin }))
  // If quota forces a backup in the pending queue, remember which IDs
  // need acknowledgements even if that queue becomes unreadable later.
  if (retries.length)
    state.pendingBackups.set(target.scoped, new Set(retries.map(event => event.eventId)))
  else
    state.pendingBackups.delete(target.scoped)
  if (!pending) {
    const unread = unreadQueue(key)
    unread.replacements ??= new Map()
    for (const eventId of bound)
      unread.replacements.set(queueIdentity({ eventId, pendingOrigin: origin }), null)
    for (const event of retries)
      unread.replacements.set(queueIdentity(event), event)
    target.hasPending = true
    return
  }
  pending.push(...retries)
  target.hasPending = pending.some(event => event.pendingOrigin === origin)
  const backedUp = writeQueuedEvents(key, pending)
  if (!stored && backedUp && !waiting && !state.provisionalQueues.has(target.storageId)) {
    // A smaller write can still acknowledge events in the original queue.
    persistQueue(target.storageId, events.filter(event => !bound.has(event.eventId)).slice(-MAX_EVENT_QUEUE_SIZE))
  }
  return stored ? undefined : bound
}

function bufferEvents(key: string, additions: QueuedNotificationEvent[]) {
  const { events } = unreadQueue(key)
  for (const event of additions) {
    events.set(queueIdentity(event), event)
    if (events.size > MAX_EVENT_QUEUE_SIZE)
      events.delete(events.keys().next().value!)
  }
  const existing = readQueueBackup(key)
  if (existing?.complete)
    writeQueueBackup(key, mergeUnreadBackup(existing.events, [...events.values()]), true)
  else
    writeQueueBackup(key, [...events.values()], false)
}

function queueEvent(storageId: string, event: QueuedNotificationEvent) {
  const active = state.eventFlushes.get(storageId)
  const events = active?.events.slice() ?? readQueuedEvents(storageId)
  if (!events) {
    bufferEvents(storageId, [event])
    return
  }
  const existingIndex = events.findIndex(item => item.eventId === event.eventId && Boolean(item.needsDeviceId) === Boolean(event.needsDeviceId))
  if (existingIndex >= 0)
    events[existingIndex] = { ...events[existingIndex], ...event, attempts: events[existingIndex].attempts }
  else
    events.push(event)
  writeQueuedEvents(storageId, events)

  // A Map iterator sees new entries, but never visits a replaced ID twice.
  if (active) {
    active.events = events
    if (active.batch.has(event.eventId) || (active.batch.size < EVENT_QUEUE_FLUSH_LIMIT && existingIndex < 0))
      active.batch.set(event.eventId, existingIndex >= 0 ? events[existingIndex] : event)
  }
}

type EventFallback = Pick<RuntimeState, 'externalId' | 'badge' | 'badgeRevision'>
type EventResult = { attempts: number, retryAfter: number, probeFailed: boolean } | 'remove'

function eventFallback(target: NotificationTarget): EventFallback {
  if (state.config === target)
    return { externalId: state.externalId, badge: state.badge, badgeRevision: state.badgeRevision }
  const badge = readStoredBadgeState(target)
  return { externalId: readStoredRegistration(target)?.externalId, badge: badge?.badge ?? 0, badgeRevision: badge?.badgeRevision ?? 0 }
}

async function postQueuedEvent(event: QueuedNotificationEvent, target: NotificationTarget, fallback: EventFallback) {
  await postJson(target.serverUrl, '/notifications/events', {
    appId: target.appId,
    event: event.event,
    eventId: event.eventId,
    occurredAt: event.occurredAt,
    nativeInstallId: event.nativeInstallId || await getInstallId(),
    externalId: event.externalId || fallback.externalId,
    recipientKey: event.recipientKey,
    deviceKey: event.deviceKey,
    eventProof: event.eventProof,
    platform: event.platform || assertNativePlatform(),
    campaignId: event.campaignId,
    notificationId: event.notificationId,
    badge: event.badge ?? fallback.badge,
    badgeRevision: event.badgeRevision ?? fallback.badgeRevision,
    error: event.error,
  })
}

function shouldRetryEvent(error: unknown, attempts: number) {
  if (error instanceof CapgoNotificationRequestError && error.status >= 400 && error.status < 500)
    return false
  return attempts < MAX_EVENT_FLUSH_ATTEMPTS
}

async function deliverBatch(batch: Map<string, QueuedNotificationEvent>, target: NotificationTarget, fallback: EventFallback, options: ReplayOptions) {
  const results = new Map<string, EventResult>()
  for (const event of batch.values()) {
    results.set(event.eventId, 'remove')
    if (event.attempts >= MAX_EVENT_FLUSH_ATTEMPTS)
      continue
    try {
      await postQueuedEvent(event, target, fallback)
    }
    catch (error) {
      if (shouldRetryEvent(error, event.attempts + 1))
        results.set(event.eventId, {
          attempts: event.attempts + 1,
          retryAfter: Date.now() + EVENT_RETRY_DELAY_MS,
          probeFailed: options.probe === 'after',
        })
      if (options.startup && error instanceof EventTransportError)
        return { results, interruptedId: event.eventId }
    }
  }
  return { results, interruptedId: undefined }
}

function remainingEvents(events: QueuedNotificationEvent[], results: Map<string, EventResult>, interruptedId?: string) {
  const pending: QueuedNotificationEvent[] = []
  let retry: QueuedNotificationEvent | undefined
  for (const event of events) {
    const result = results.get(event.eventId)
    if (result === 'remove')
      continue
    if (result)
      Object.assign(event, result)
    if (event.eventId === interruptedId)
      retry = event
    else
      pending.push(event)
  }
  // A single bad request must not block every subsequent startup.
  if (retry)
    pending.push(retry)
  return pending
}

function resolveEventIdentity(event: QueuedNotificationEvent, target: NotificationTarget) {
  if (event.attempts >= MAX_EVENT_FLUSH_ATTEMPTS || (event.recipientKey && event.deviceKey))
    return true
  const registration = hydrateStoredRegistration(target)
  return registration ? fillEventIdentity(event, registration) : false
}

function fillEventIdentity(event: QueuedNotificationEvent, registration: EventIdentity) {
  if ((event.externalId && event.externalId !== registration.externalId) || mismatchedDeviceOrRecipient(event, registration))
    return false
  event.recipientKey ||= registration.recipientKey
  event.deviceKey ||= registration.deviceKey
  event.externalId ||= registration.externalId
  return true
}

function canReplay(event: QueuedNotificationEvent, options: ReplayOptions, now: number) {
  if (options.probe === 'before' && event.attempts > 0)
    return false
  // Compare clock rollback with the live clock, but keep the operation's
  // original cutoff so a slow pass cannot make its own failures eligible.
  if (!event.retryAfter || event.retryAfter <= (options.startedAt ?? now) || event.retryAfter > now + EVENT_RETRY_DELAY_MS)
    return true
  if (event.probeFailed || options.probe !== 'after')
    return false
  return !options.startup || (event.eventId === options.retryId && event.attempts === 1)
}

async function flushEventQueue(target: NotificationTarget, options: ReplayOptions = {}): Promise<string | undefined> {
  const { storageId } = target
  const active = state.eventFlushes.get(storageId)
  if (active)
    return active.promise

  const events = readQueuedEvents(storageId)
  if (!events)
    return
  const bound = target.hasPending ? bindPendingEvents(target, events) : undefined
  const now = Date.now()
  const batch = new Map<string, QueuedNotificationEvent>()
  for (const event of events) {
    if (!canReplay(event, options, now) || !resolveEventIdentity(event, target))
      continue
    batch.set(event.eventId, event)
    if (batch.size === EVENT_QUEUE_FLUSH_LIMIT)
      break
  }
  if (!batch.size)
    return

  const fallback = eventFallback(target)
  const promise = Promise.resolve().then(async (): Promise<string | undefined> => {
    try {
      const { results, interruptedId } = await deliverBatch(batch, target, fallback, options)
      // queueEvent replaces flush.events on each enqueue, including same-ID updates.
      saveReplayQueue(flush.target, remainingEvents(flush.events, results, interruptedId), bound)
      return interruptedId
    }
    finally {
      state.eventFlushes.delete(flush.target.storageId)
    }
  })
  const flush = { target, events, batch, promise }
  state.eventFlushes.set(storageId, flush)
  return promise
}

async function trackEvent(event: QueuedNotificationEventName, input?: CapgoNotificationEvent, options: ReplayOptions = {}) {
  const appId = input?.appId || state.config?.appId || state.lastRegistration?.appId
  if (!appId)
    return
  const target = state.targets.get(appId)
  if (!target) {
    if (input?.eventProof && input.campaignId && input.notificationId) {
      queueEvent(`pending:${appId}`, {
        ...input,
        appId,
        event,
        eventId: createEventId(event, input, appId, input.deviceKey || ''),
        needsDeviceId: !input.eventId && !input.deviceKey,
        occurredAt: input.occurredAt || new Date().toISOString(),
        attempts: 0,
      })
    }
    return
  }
  const registration = hydrateStoredRegistration(target)
  const recipientKey = input?.recipientKey || registration?.recipientKey
  const deviceKey = input?.deviceKey || registration?.deviceKey
  const eventProof = input?.eventProof || (event === 'badge_applied' ? registration?.eventProof : undefined)
  if ((!recipientKey || !deviceKey || !eventProof || !input?.campaignId || !input.notificationId) && event !== 'badge_applied')
    return
  if (!recipientKey || !deviceKey || !eventProof)
    return
  const platform = assertNativePlatform()
  const provisional = state.provisionalQueues.get(target.storageId)
  const badgeState = state.config === target ? state : readStoredBadgeState(target)
  const queuedEvent: QueuedNotificationEvent = {
    appId,
    event,
    eventId: createEventId(event, input ?? {}, appId, deviceKey),
    occurredAt: input?.occurredAt || new Date().toISOString(),
    attempts: 0,
    externalId: input?.externalId || registration?.externalId || (target === state.config ? state.externalId : undefined),
    recipientKey,
    deviceKey,
    eventProof,
    platform: input?.platform || platform,
    campaignId: input?.campaignId,
    notificationId: input?.notificationId,
    badge: input?.badge ?? badgeState?.badge,
    badgeRevision: input?.badgeRevision ?? badgeState?.badgeRevision,
    nativeInstallId: input?.nativeInstallId || await getInstallId(),
    error: input?.error,
  }
  // The marker can recover while fetching the native install ID.
  const destination = provisional?.resolved ?? target
  queueEvent(destination.storageId, queuedEvent)
  return flushEventQueue(destination, options)
}

// Sync and push work belongs to the registration it started with. A manual
// write can itself complete registration for the selected external ID.
function registrationGuard(registeredUser?: string) {
  const { config, recipientVersion } = state
  return () => (!config || state.config === config) && state.recipientVersion === recipientVersion
    && (registeredUser === undefined || state.lastRegistration?.externalId === registeredUser)
}

// Only requests already in progress can recover this write. The first
// successful save claims the report, including when several refreshes overlap.
function deferBadgeReport(acknowledge: BadgeAcknowledgement) {
  function report() {
    for (const pending of state.pendingRegistrations.keys())
      pending.delete(report)
    void acknowledge()
  }
  for (const pending of state.pendingRegistrations.keys())
    pending.add(report)
}

async function writeManualBadge(count: number | 'clear') {
  const previous = hydrateStoredRegistration()
  const isCurrent = registrationGuard()
  const { applied, firstRegistration, version } = await applyBadge(count)
  const { externalId, token } = state
  if (!isCurrent() || !externalId)
    return

  function acknowledge() {
    // Even an earlier success is saved until a newer request succeeds.
    const registration = hydrateStoredRegistration()
    if (!isCurrent() || !registration?.recipientKey || !registration.deviceKey || !registration.eventProof || registration.externalId !== externalId)
      return
    const { recipientKey, deviceKey, eventProof } = registration
    return trackEvent('badge_applied', { externalId, recipientKey, deviceKey, eventProof, ...applied }).catch(() => undefined)
  }

  // The initial registration already carries this write. Either completion
  // order must report it only once, and only with the new credentials.
  if (firstRegistration) {
    if (state.unregisteredBadge === applied)
      applied.report = acknowledge
    else if (state.badgeWriteVersion === version)
      await acknowledge()
    return
  }

  try {
    if (token)
      await registerToken({ externalId, identityProof: state.identityProof || '', tags: state.tags, attributes: state.attributes, consent: state.consent }, token)
  }
  catch (error) {
    // Reject promptly. Only a registration that succeeded during this write
    // can supply credentials, never the pre-existing cache or a later retry.
    if (state.lastRegistration !== previous)
      void acknowledge()
    else if (isCurrent())
      deferBadgeReport(acknowledge)
    throw error
  }
  await acknowledge()
}

// A sync sent during a pending write belongs to that write. If it fails,
// earlier syncs can still apply and responses for the rejected value cannot.
function currentManualBadgeVersion() {
  const pending = state.pendingBadge
  if (pending?.manualVersion && pending.recipientVersion === state.recipientVersion)
    return pending.manualVersion
  return state.manualBadgeVersion
}

// A sync that starts while a write is pending captures that write's version.
// If the write later fails, the captured version no longer matches, but the
// server response is still valid for the restored native count.
function canApplyManualBadgeSync(captured: number, response: Record<string, unknown>) {
  if (captured === currentManualBadgeVersion())
    return true
  const pending = state.pendingBadge
  if (pending?.manualVersion && pending.recipientVersion === state.recipientVersion)
    return false
  const failedBadge = state.failedManualBadges.get(captured)
  if (failedBadge === undefined || captured <= state.manualBadgeVersion)
    return false
  const badge = typeof response.badge === 'number' ? Math.max(0, Math.trunc(response.badge)) : undefined
  // The in-flight request already reported the rejected count. Ignore an echo
  // of that value, but still apply a different newer server badge.
  return badge !== failedBadge
}

function badgeBeforeWrite(staged: boolean) {
  const prior = state.pendingBadge
  const value = staged ? state.unregisteredBadge : { badge: state.badge, badgeRevision: state.badgeRevision }
  // A staged write can also start before the first account is selected.
  const sameBadge = staged ? prior?.applied === value : prior?.rollback?.staged === false
  const pending = sameBadge && prior?.recipientVersion === state.recipientVersion ? prior : undefined
  return { value, staged, pending }
}

function commitBadge(pending: PendingBadge) {
  pending.outcome = 'saved'
  if (pending.manualVersion)
    state.manualBadgeVersion = Math.max(state.manualBadgeVersion, pending.manualVersion)
  if (state.config && state.pendingBadge === pending && !pending.firstRegistration && !pending.rollback?.staged)
    writeStoredBadgeState(state.config)
}

async function restoreRejectedBadge(pending: PendingBadge) {
  pending.outcome = 'failed'
  if (state.pendingBadge !== pending || !pending.target)
    return
  // Overlapping writes can reject in either order. Skip failed values and
  // let an earlier native write that is still running finish normally.
  let previousBadge = pending.rollback
  while (previousBadge?.pending?.outcome === 'failed')
    previousBadge = previousBadge.pending.rollback
  const prior = previousBadge?.pending
  if (state.unregisteredBadge === pending.applied) {
    state.unregisteredBadge = previousBadge?.value
    state.pendingBadge = prior?.outcome ? undefined : prior
  }
  else if (!previousBadge?.value || pending.rollback?.staged) {
    // Selection or registration adopted the count before the write rejected.
    state.pendingBadge = undefined
    await hydrateNativeBadge(pending.target)
  }
  else if (state.badgeRevision === pending.applied.badgeRevision) {
    state.badge = previousBadge.value.badge
    state.badgeRevision = previousBadge.value.badgeRevision
    if (prior && !prior.outcome)
      state.pendingBadge = prior
    else
      writeStoredBadgeState(pending.target)
  }
}

async function applyBadge(count: number | 'clear', badgeRevision?: number, push?: CapgoNotificationEvent) {
  const isCurrent = registrationGuard()
  const applied: UnregisteredBadge = {
    badge: count === 'clear' ? 0 : Math.max(0, Math.trunc(count)),
    badgeRevision: Math.max(state.unregisteredBadge?.badgeRevision ?? state.badgeRevision, Math.trunc(badgeRevision ?? Date.now())),
  }
  // Keep the cached registration's count separate until the selected account
  // has credentials of its own. A newer manual write supersedes the last.
  const separate = badgeRevision === undefined && state.lastRegistration && state.lastRegistration.externalId !== state.externalId
  const rollback = state.config && badgeRevision === undefined ? badgeBeforeWrite(Boolean(separate)) : undefined
  if (separate)
    state.unregisteredBadge = applied
  else {
    state.badge = applied.badge
    state.badgeRevision = applied.badgeRevision
  }
  state.badgeWriteVersion++
  const version = state.badgeWriteVersion
  const pending: PendingBadge = {
    target: state.config,
    recipientVersion: state.recipientVersion,
    manualVersion: badgeRevision === undefined ? version : undefined,
    push,
    applied,
    rollback,
  }
  state.pendingBadge = pending
  try {
    if (count === 'clear')
      await NativeCapgoNotifications.clearBadge()
    else
      await NativeCapgoNotifications.setBadge({ count: applied.badge })
    if (isCurrent())
      commitBadge(pending)
    return { applied, firstRegistration: pending.firstRegistration, version }
  }
  catch (error) {
    if (pending.manualVersion) {
      state.failedManualBadges.set(pending.manualVersion, pending.applied.badge)
      if (isCurrent())
        await restoreRejectedBadge(pending)
    }
    throw error
  }
  finally {
    if (state.pendingBadge === pending)
      state.pendingBadge = undefined
  }
}

async function applyBadgeFromNotification(notification?: CapgoPushNotificationSchema) {
  const { badge, badgeRevision } = badgeFromNotification(notification)
  if (!Number.isFinite(badge) || !Number.isFinite(badgeRevision))
    return
  if (state.unregisteredBadge || (badgeRevision ?? 0) < state.badgeRevision)
    return
  const isCurrent = registrationGuard(state.lastRegistration?.externalId)
  const event = eventFromNotification(notification)
  await applyBadge(badge ?? 0, badgeRevision, event)
  if (!isCurrent())
    return
  const registration = hydrateStoredRegistration()
  if (registration && mismatchedDeviceOrRecipient(event, registration))
    return
  await trackEvent('badge_applied', {
    ...event,
    badge,
    badgeRevision,
    eventProof: registration?.eventProof || event.eventProof,
  }).catch(() => undefined)
}

function pendingCount(key: string) {
  return (readQueuedEvents(key)?.length ?? 0) + (state.unreadQueues.get(key)?.events.size ?? 0)
}

async function syncBadgeWithServer(startup = false): Promise<CapgoNotificationSyncResult> {
  const target = state.config
  if (!target)
    return { pendingEvents: 0 }

  const { appId, serverUrl } = target
  const pending = () => ({ pendingEvents: pendingCount(target.storageId) })
  const replay: ReplayOptions = { startup, startedAt: Date.now() }
  // The badge request doubles as a connectivity probe. Only this startup skips
  // its second pass after a dropped request. A successful sync resumes delivery.
  if (startup)
    replay.retryId = await flushEventQueue(target, replay)
  if (state.config !== target)
    return pending()
  if (!hydrateStoredRegistration(target))
    return { pendingEvents: 0 }

  const isCurrent = registrationGuard(state.lastRegistration?.externalId)
  if (target.badgeReadFailed)
    hydrateStoredBadgeState(target)
  await hydrateNativeBadge(target)
  if (!isCurrent())
    return pending()
  if (!replay.retryId)
    replay.retryId = await flushEventQueue(target, { ...replay, probe: startup ? undefined : 'before' })

  const nativeInstallId = await getInstallId()
  const registration = state.lastRegistration
  if (!isCurrent() || !registration)
    return pending()
  const manualBadgeVersion = currentManualBadgeVersion()
  const response = await postJson(serverUrl, '/notifications/sync', {
    appId,
    nativeInstallId,
    recipientKey: registration.recipientKey,
    deviceKey: registration.deviceKey,
    eventProof: registration.eventProof,
    platform: registration.platform,
    badge: state.badge,
    badgeRevision: state.badgeRevision,
  })

  if (!isCurrent())
    return pending()
  // Keep the replay probe even if we cannot compare badge revisions yet.
  const canApply = !target.badgeReadFailed && canApplyManualBadgeSync(manualBadgeVersion, response)
  return applySyncResponse(target, canApply ? response : {}, { ...replay, probe: 'after' })
}

async function applySyncResponse(target: NotificationTarget, response: Record<string, unknown>, replay: ReplayOptions): Promise<CapgoNotificationSyncResult> {
  const { appId } = target
  const badge = typeof response.badge === 'number' ? Math.max(0, Math.trunc(response.badge)) : undefined
  const badgeRevision = typeof response.badgeRevision === 'number' ? Math.max(0, Math.trunc(response.badgeRevision)) : undefined
  let appliedBadge = false
  let dropped: string | undefined
  if (!state.unregisteredBadge && Number.isFinite(badge) && Number.isFinite(badgeRevision) && (badgeRevision ?? 0) > state.badgeRevision) {
    const isCurrent = registrationGuard(state.lastRegistration?.externalId)
    await applyBadge(badge ?? 0, badgeRevision ?? 0)
    if (!isCurrent())
      return { pendingEvents: pendingCount(target.storageId) }
    // A refresh during sync can rotate the event proof for this same device.
    dropped = await trackEvent('badge_applied', { appId, badge, badgeRevision }, replay).catch(() => undefined)
    appliedBadge = true
  }
  if (!dropped && state.config === target)
    await flushEventQueue(target, replay)
  return {
    badge: badge ?? state.badge,
    badgeRevision: appliedBadge ? badgeRevision : state.badgeRevision,
    appliedBadge,
    pendingEvents: pendingCount(target.storageId),
  }
}

async function maybeRunUpdateCheck(notification?: CapgoPushNotificationSchema) {
  if (!isUpdateCheckNotification(notification))
    return
  const nativeStatus = nativeUpdateCheckStatus(notification)
  if (!nativeStatus && !state.updater.enabled)
    return
  const key = updateNotificationKey(notification)
  if (key) {
    const runningCheck = state.updateNotificationChecks.get(key)
    if (runningCheck)
      return runningCheck
    if (state.handledUpdateNotifications.has(key))
      return
    state.handledUpdateNotifications.add(key)
    if (state.handledUpdateNotifications.size > 128) {
      const oldest = state.handledUpdateNotifications.values().next().value
      if (oldest)
        state.handledUpdateNotifications.delete(oldest)
    }
  }
  const updateCheck = (async () => {
    const startedEvent = eventFromNotification(notification, 'background_started')
    await trackEvent('background_started', startedEvent)
    if (nativeStatus) {
      await trackEvent('background_finished', {
        ...eventFromNotification(notification, 'background_finished'),
        error: nativeStatus === 'failed' ? 'Native update check failed' : undefined,
      })
      return
    }
    const result = await CapgoNotifications.runUpdateCheck(updateOptionsFromNotification(notification))
    await trackEvent('background_finished', {
      ...eventFromNotification(notification, 'background_finished'),
      error: result.error,
    })
    if (result.status === 'failed')
      throw new Error(result.error || 'Update check failed')
  })()

  if (key) {
    state.updateNotificationChecks.set(key, updateCheck)
    void updateCheck.finally(() => state.updateNotificationChecks.delete(key)).catch(() => undefined)
  }

  return updateCheck
}

async function addBridgeHandle(handles: PluginListenerHandle[], listenerHandle: Promise<PluginListenerHandle>) {
  const handle = await listenerHandle
  handles.push(handle)
}

async function ensureBridgeListeners() {
  if (state.bridgeListenersReady)
    return
  if (state.bridgeListenersPromise)
    return state.bridgeListenersPromise

  state.bridgeListenersPromise = (async () => {
    const handles: PluginListenerHandle[] = []
    try {
      await addBridgeHandle(handles, NativeCapgoNotifications.addListener('registration', (token) => {
        state.token = token
        if (state.externalId && state.identityProof) {
          void registerToken({
            appId: state.config?.appId,
            serverUrl: state.config?.serverUrl,
            externalId: state.externalId,
            identityProof: state.identityProof || '',
            tags: state.tags,
            attributes: state.attributes,
            consent: state.consent,
          }, token).catch(() => undefined)
        }
        notifyListeners(state.listeners.registrationChanged, token)
      }))
      await addBridgeHandle(handles, NativeCapgoNotifications.addListener('notificationReceived', (notification) => {
        void Promise.allSettled([
          applyBadgeFromNotification(notification),
          trackEvent('received', eventFromNotification(notification, 'received')),
          maybeRunUpdateCheck(notification),
        ])
        notifyListeners(state.listeners.notificationReceived, notification)
      }))
      await addBridgeHandle(handles, NativeCapgoNotifications.addListener('notificationOpened', (event) => {
        void Promise.allSettled([
          applyBadgeFromNotification(event.notification),
          trackEvent('opened', eventFromNotification(event.notification, 'opened')),
        ])
        if (state.listeners.notificationOpened.size === 0)
          state.pendingOpened = event
        else
          notifyListeners(state.listeners.notificationOpened, event)
      }))
      await addBridgeHandle(handles, NativeCapgoNotifications.addListener('backgroundNotification', (notification) => {
        const isUpdateCheck = isUpdateCheckNotification(notification)
        const hasBackgroundListeners = state.listeners.backgroundNotification.size > 0
        const backgroundWork = Promise.allSettled([
          applyBadgeFromNotification(notification),
          isUpdateCheck ? maybeRunUpdateCheck(notification) : trackEvent('background_started', eventFromNotification(notification, 'background_started')),
        ])
        let finished = false
        const finish = async (result: CapgoBackgroundNotificationResult = 'newData') => {
          if (finished)
            return
          finished = true
          let completionResult = result
          try {
            const workResults = await backgroundWork
            if (completionResult === 'newData' && workResults.some(workResult => workResult.status === 'rejected'))
              completionResult = 'failed'
            if (!isUpdateCheck)
              await trackEvent('background_finished', eventFromNotification(notification, 'background_finished'))
          }
          catch {
            if (completionResult === 'newData')
              completionResult = 'failed'
          }
          finally {
            if (notification.backgroundTaskId) {
              await NativeCapgoNotifications.completeBackgroundNotification({
                backgroundTaskId: notification.backgroundTaskId,
                result: completionResult,
              }).catch(() => undefined)
            }
          }
        }
        notifyListeners(state.listeners.backgroundNotification, { notification, finish })
        if (!hasBackgroundListeners)
          void finish()
      }))
      state.bridgeListenersReady = true
    }
    catch (error) {
      await Promise.allSettled(handles.map(handle => handle.remove()))
      throw error
    }
    finally {
      state.bridgeListenersPromise = undefined
    }
  })()

  return state.bridgeListenersPromise
}

async function getUpdater(): Promise<UpdaterPlugin | null> {
  if (!Capacitor.isPluginAvailable('CapacitorUpdater'))
    return null
  return registerPlugin<UpdaterPlugin>('CapacitorUpdater')
}

export const CapgoNotifications: CapgoNotificationsPlugin = {
  async configure(config) {
    const target = selectTarget(config.appId, config.serverUrl || DEFAULT_SERVER_URL)
    state.updater.enabled = config.autoUpdater !== false
    state.updater.installMode = config.updateInstallMode || 'next'
    state.updater.channel = config.updateChannel
    hydrateStoredRegistration(target)
    hydrateStoredBadgeState(target)
    await hydrateNativeBadge(target)
    await ensureBridgeListeners()
    if (Capacitor.getPlatform() === 'android')
      await NativeCapgoNotifications.createDefaultChannel().catch(() => undefined)
    if (target === state.config)
      await syncBadgeWithServer(true).catch(() => undefined)
  },

  async register(options) {
    const appId = options.appId || state.config?.appId || ''
    selectTarget(appId, registrationServer(appId, options.serverUrl), options.externalId)
    beginRegistrationChange(options.externalId)
    state.identityProof = options.identityProof
    state.tags = options.tags ?? state.tags
    state.attributes = options.attributes ?? state.attributes
    state.consent = options.consent ?? state.consent
    return registerToken(options)
  },

  async unregister(options: { dropToken?: boolean } = {}) {
    const target = state.config
    const registration = hydrateStoredRegistration()
    // Reserve the write order synchronously, then invalidate pre-send
    // registrations and clear identity before the first await.
    const logout = target?.appId ? deactivateRegistrations(target, registration) : undefined
    beginRegistrationChange()
    state.identityProof = undefined
    state.lastRegistration = undefined
    state.token = undefined
    if (target)
      writeStoredRegistration(target, null)
    const claims = state.tokenClaims
    try {
      await logout
    }
    finally {
      if (options.dropToken && claims === state.tokenClaims)
        await NativeCapgoNotifications.unregisterPush().catch(() => undefined)
    }
  },

  async setExternalId(externalId, identityProof) {
    if (externalId !== state.externalId && !identityProof)
      throw new Error('Capgo notification identityProof is required when externalId changes')
    beginRegistrationChange(externalId)
    state.identityProof = identityProof ?? state.identityProof
    if (state.token)
      await registerToken({ externalId, identityProof: state.identityProof || '', tags: state.tags, attributes: state.attributes, consent: state.consent }, state.token)
  },

  async setTags(tags) {
    state.tags = tags
    if (state.token && state.externalId)
      await registerToken({ externalId: state.externalId, identityProof: state.identityProof || '', tags, attributes: state.attributes, consent: state.consent }, state.token)
  },

  setBadge(count) {
    return writeManualBadge(count)
  },

  clearBadge() {
    return writeManualBadge('clear')
  },

  async incrementBadge(by = 1) {
    const current = await NativeCapgoNotifications.getBadge().catch(() => ({ count: state.badge }))
    await this.setBadge(Math.max(0, Math.trunc(current.count + by)))
  },

  async sync() {
    return syncBadgeWithServer()
  },

  async enableUpdaterIntegration(options) {
    state.updater.enabled = options?.enabled ?? true
    state.updater.installMode = options?.installMode || state.updater.installMode
    state.updater.channel = options?.channel ?? state.updater.channel
  },

  async runUpdateCheck(options): Promise<CapgoUpdateCheckResult> {
    const enabled = options?.enabled ?? state.updater.enabled
    if (!enabled)
      return { status: 'disabled' }
    const updater = await getUpdater()
    if (!updater)
      return { status: 'unavailable', error: 'CapacitorUpdater plugin is not installed' }
    try {
      const installMode = options?.installMode || state.updater.installMode
      const channel = options?.channel || state.updater.channel
      if (updater.triggerUpdateCheck) {
        return normalizeUpdaterResult(await updater.triggerUpdateCheck({
          channel,
          installMode,
        }))
      }
      const latest = await updater.getLatest({ channel })
      if (!latest.url)
        return { status: 'no_update', version: latest.version, error: latest.message || latest.error }
      const bundle = await updater.download({
        url: latest.url,
        version: latest.version,
        checksum: latest.checksum,
        sessionKey: latest.sessionKey,
        manifest: latest.manifest,
      })
      if (installMode === 'set')
        await updater.set({ id: bundle.id })
      else
        await updater.next({ id: bundle.id })
      return { status: 'installed', version: latest.version, bundleId: bundle.id }
    }
    catch (error) {
      const message = error instanceof Error ? error.message : 'Update check failed'
      if (message === 'No new version available' || message.includes('no_new_version_available'))
        return { status: 'no_update', error: message }
      return { status: 'failed', error: message }
    }
  },

  async trackReceived(event) {
    await trackEvent('received', event)
  },

  async trackOpened(event) {
    await trackEvent('opened', event)
  },

  async addListener(eventName, listenerFunc) {
    await ensureBridgeListeners()
    if (eventName === 'notificationReceived') {
      const listener = listenerFunc as (notification: CapgoPushNotificationSchema) => void
      state.listeners.notificationReceived.add(listener)
      return createListenerHandle(() => state.listeners.notificationReceived.delete(listener))
    }

    if (eventName === 'notificationOpened') {
      const listener = listenerFunc as (event: CapgoNotificationOpenedEvent) => void
      state.listeners.notificationOpened.add(listener)
      if (state.pendingOpened) {
        const pending = state.pendingOpened
        state.pendingOpened = undefined
        notifyListeners(new Set([listener]), pending)
      }
      return createListenerHandle(() => state.listeners.notificationOpened.delete(listener))
    }

    if (eventName === 'backgroundNotification') {
      const listener = listenerFunc as (event: CapgoBackgroundNotificationEvent) => void
      state.listeners.backgroundNotification.add(listener)
      return createListenerHandle(() => state.listeners.backgroundNotification.delete(listener))
    }

    const listener = listenerFunc as (token: CapgoNotificationToken) => void
    state.listeners.registrationChanged.add(listener)
    return createListenerHandle(() => state.listeners.registrationChanged.delete(listener))
  },
}
