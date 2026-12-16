import { onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { parsePositiveIntParam } from '~/services/appResourceFetch'
import { useConsole } from '~/services/console'
import { useAppAlertsStore } from '~/stores/appAlerts'
import { useAppDetailStore } from '~/stores/appDetail'
import { useDisplayStore } from '~/stores/display'

// Columns every channel page reads (information, devices, statistics, history).
const CHANNEL_PAGE_COLUMNS = `
    id,
    name,
    public,
    owner_org,
    version:app_versions!channels_version_fkey(
      id,
      name,
      app_id,
      created_at,
      min_update_version,
      storage_provider,
      link,
      comment
    ),
    rollout_version,
    rollout_percentage_bps,
    rollout_enabled,
    rollout_id,
    rollout_paused_at,
    rollout_pause_reason,
    rollout_cache_ttl_seconds,
    paused_at,
    review_hold_versions,
    auto_pause_enabled,
    auto_pause_window_minutes,
    auto_pause_failure_rate_bps,
    auto_pause_confidence,
    auto_pause_min_attempts,
    auto_pause_min_failures,
    auto_pause_action,
    auto_pause_cooldown_minutes,
    auto_pause_last_triggered_at,
    rollout_version_info:app_versions!channels_rollout_version_fkey(
      id,
      name
    ),
    created_at,
    app_id,
    bundle_alert_enabled,
    allow_emulator,
    allow_device,
    allow_dev,
    allow_prod,
    allow_device_self_set,
    disable_auto_update_under_native,
    disable_auto_update,
    update_package,
    ios,
    android,
    electron,
    updated_at
`

async function readChannelRow(channelId: number) {
  const { data, error } = await useConsole()
    .from('channels')
    .select(CHANNEL_PAGE_COLUMNS)
    .eq('id', channelId)
    .single()
  if (error) {
    console.error('no channel', error)
    return null
  }
  return data
}

/**
 * The channel row a channel page shows (information, devices, statistics,
 * history).
 *
 * A row cached in the app detail store renders at once and is then refreshed in
 * the background, because the bundle may have changed since (bundle page, CLI,
 * API or a teammate). Each read gets a generation and only the newest read of a
 * still mounted page applies, so an older background read never overwrites a
 * newer forced read, nor another channel's page after navigation.
 */
export function useChannelRecord<T extends { id: number, name?: string | null }>(options: {
  /** Turns a cached or freshly read row into the page value. */
  normalize?: (row: any) => T
} = {}) {
  const { t } = useI18n()
  const appAlertsStore = useAppAlertsStore()
  const appDetailStore = useAppDetailStore()
  const displayStore = useDisplayStore()
  const channel = ref<T>()
  const normalize = options.normalize ?? ((row: any) => row as T)
  let activeChannelId = 0
  let readGeneration = 0
  let navigationGeneration = 0
  let unmounted = false
  onBeforeUnmount(() => {
    unmounted = true
    activeChannelId = 0
    readGeneration++
    navigationGeneration++
  })

  function show(value: T) {
    channel.value = value as any
    if (value.name)
      displayStore.setChannelName(String(value.id), value.name)
    displayStore.NavTitle = value.name ?? t('channel')
  }

  async function load(channelId: number, force = false): Promise<void> {
    // A refresh started after an edit can land once the page is gone: it must
    // not start a read that would then be the newest one and apply.
    if (unmounted)
      return
    if (!Number.isSafeInteger(channelId) || channelId <= 0) {
      activeChannelId = 0
      readGeneration++
      channel.value = undefined
      return
    }
    activeChannelId = channelId
    const generation = ++readGeneration
    if (!force && appDetailStore.currentChannelId === channelId && appDetailStore.currentChannel) {
      show(normalize(appDetailStore.currentChannel))
      void load(channelId, true)
      return
    }
    try {
      const row = await readChannelRow(channelId)
      if (generation !== readGeneration)
        return
      if (!row) {
        // Never leave another channel's row under this channel's URL (writes use
        // the route id). A failed refresh of the shown channel keeps its row.
        if (channel.value?.id !== channelId)
          channel.value = undefined
        return
      }
      const value = normalize(row)
      appDetailStore.setChannel(channelId, value as any)
      show(value)
    }
    catch (error) {
      console.error(error)
    }
  }

  /**
   * Starts a page load for the current route. The returned check turns false
   * once a newer navigation started or the page unmounted: test it after every
   * await before touching shared state (title, back link).
   */
  function beginNavigation() {
    const generation = ++navigationGeneration
    return () => generation === navigationGeneration
  }

  /** False once the page unmounted: for work that is not a navigation (a refresh after an edit). */
  function isMounted() {
    return !unmounted
  }

  watch(() => appAlertsStore.deployedVersion, () => {
    if (unmounted || activeChannelId <= 0)
      return
    const deployedAppId = appAlertsStore.lastDeployedAppId
    const loadedAppId = (channel.value as { app_id?: string | null } | undefined)?.app_id
    if (deployedAppId && loadedAppId && deployedAppId !== loadedAppId)
      return
    void load(activeChannelId, true)
  })

  return { channel, load, beginNavigation, isMounted }
}

/**
 * Shared loader for channel sub-pages (statistics, history) that read the same
 * route params, guard against stale navigations, and clear `loading` in `finally`.
 */
export function useChannelSubpage<T extends { id: number, name?: string | null }>(
  route: { path: string, params: Record<string, unknown> },
  subPath: string,
) {
  const { t } = useI18n()
  const displayStore = useDisplayStore()
  const packageId = ref('')
  const id = ref(0)
  const loading = ref(true)
  const { channel, load, beginNavigation } = useChannelRecord<T>()

  watch(() => route.path, async () => {
    if (!route.path.includes('/channel/') || !route.path.includes(subPath))
      return
    const isCurrent = beginNavigation()
    loading.value = true
    const rawApp = route.params.app
    const nextAppId = typeof rawApp === 'string'
      ? rawApp
      : Array.isArray(rawApp) && typeof rawApp[0] === 'string'
        ? rawApp[0]
        : ''
    const nextChannelId = parsePositiveIntParam(route.params.channel)
    packageId.value = nextAppId
    id.value = nextChannelId
    try {
      await load(nextChannelId)
      if (!isCurrent())
        return
      if (!channel.value?.name)
        displayStore.NavTitle = t('channel')
      displayStore.defaultBack = `/app/${encodeURIComponent(nextAppId)}/channels`
    }
    finally {
      if (isCurrent())
        loading.value = false
    }
  }, { immediate: true })

  return { packageId, id, loading, channel }
}
