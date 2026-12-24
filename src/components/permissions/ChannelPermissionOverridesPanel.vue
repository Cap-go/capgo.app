<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import EmptyState from '~/components/EmptyState.vue'
import RefreshButton from '~/components/RefreshButton.vue'
import { useConsole } from '~/services/console'
import { getRbacRoleI18nKey } from '~/stores/organization'

type PrincipalType = 'user' | 'group' | 'apikey'
type ChannelPermissionKey = 'channel.read' | 'channel.read_history' | 'channel.promote_bundle'
type ChannelPermissionOverrideChoice = 'default' | 'allow' | 'deny'

interface ChannelSummary {
  id: number
  name: string
}

interface ChannelPermissionOverrideSummary {
  channel_id: number
  permission_key: ChannelPermissionKey
  is_allowed: boolean
}

const props = withDefaults(defineProps<{
  appId: string
  principalType: PrincipalType
  principalId: string
  principalName: string
  roleName: string
  channelRoleNameById?: Record<number, string>
  editable?: boolean
}>(), {
  channelRoleNameById: () => ({}),
  editable: true,
})

const { t } = useI18n()
const capgo = useConsole()
const channelOverrides = ref<Record<string, boolean>>({})
const channelOverridesLoading = ref(false)
const channelOverridesError = ref(false)
const channelOverridesSearch = ref('')
const channelOverridesSaving = ref<Record<string, boolean>>({})
const loadRequestId = ref(0)
const channels = ref<ChannelSummary[]>([])

const channelPermissionOptions = computed(() => [
  { key: 'channel.read' as ChannelPermissionKey, label: t('channel-permission-read') },
  { key: 'channel.read_history' as ChannelPermissionKey, label: t('channel-permission-history') },
  { key: 'channel.promote_bundle' as ChannelPermissionKey, label: t('channel-permission-associate') },
])

const roleDefaultChannelPermissions: Record<string, Record<ChannelPermissionKey, boolean>> = {
  org_super_admin: {
    'channel.read': true,
    'channel.read_history': true,
    'channel.promote_bundle': true,
  },
  org_admin: {
    'channel.read': true,
    'channel.read_history': true,
    'channel.promote_bundle': true,
  },
  app_admin: {
    'channel.read': true,
    'channel.read_history': true,
    'channel.promote_bundle': true,
  },
  app_preview: {
    'channel.read': false,
    'channel.read_history': false,
    'channel.promote_bundle': false,
  },
  channel_preview: {
    'channel.read': true,
    'channel.read_history': false,
    'channel.promote_bundle': true,
  },
  app_developer: {
    'channel.read': true,
    'channel.read_history': true,
    'channel.promote_bundle': true,
  },
  app_uploader: {
    'channel.read': false,
    'channel.read_history': false,
    'channel.promote_bundle': false,
  },
  app_reader: {
    'channel.read': false,
    'channel.read_history': false,
    'channel.promote_bundle': false,
  },
  channel_admin: {
    'channel.read': true,
    'channel.read_history': true,
    'channel.promote_bundle': true,
  },
  channel_reader: {
    'channel.read': true,
    'channel.read_history': true,
    'channel.promote_bundle': false,
  },
}

const filteredChannels = computed(() => {
  if (!channelOverridesSearch.value)
    return channels.value
  const searchLower = channelOverridesSearch.value.toLowerCase()
  return channels.value.filter(channel => channel.name.toLowerCase().includes(searchLower))
})

function getRoleDisplayName(roleName: string): string {
  const i18nKey = getRbacRoleI18nKey(roleName)
  return i18nKey ? t(i18nKey) : roleName.replaceAll('_', ' ')
}

function getOverrideKey(channelId: number, permission: ChannelPermissionKey) {
  return `${channelId}:${permission}`
}

function hasOverride(channelId: number, permission: ChannelPermissionKey) {
  const key = getOverrideKey(channelId, permission)
  return Object.hasOwn(channelOverrides.value, key)
}

function getOverrideValue(channelId: number, permission: ChannelPermissionKey) {
  const key = getOverrideKey(channelId, permission)
  if (!hasOverride(channelId, permission))
    return undefined
  return channelOverrides.value[key]
}

function getRoleDefaultPermission(roleName: string, permission: ChannelPermissionKey) {
  return roleDefaultChannelPermissions[roleName]?.[permission] ?? false
}

function getDefaultPermission(channelId: number, permission: ChannelPermissionKey) {
  const inheritedAllowed = getRoleDefaultPermission(props.roleName, permission)
  const channelRoleName = props.channelRoleNameById[channelId]
  if (!channelRoleName)
    return inheritedAllowed
  return inheritedAllowed || getRoleDefaultPermission(channelRoleName, permission)
}

function getSelectValue(channelId: number, permission: ChannelPermissionKey): ChannelPermissionOverrideChoice {
  const override = getOverrideValue(channelId, permission)
  if (override === undefined)
    return 'default'
  return override ? 'allow' : 'deny'
}

function getDefaultLabel(channelId: number, permission: ChannelPermissionKey) {
  return getDefaultPermission(channelId, permission)
    ? t('channel-permissions-default-allow')
    : t('channel-permissions-default-deny')
}

function isSavingOverride(channelId: number, permission: ChannelPermissionKey) {
  const key = getOverrideKey(channelId, permission)
  return !!channelOverridesSaving.value[key]
}

async function loadChannelPermissions() {
  const currentRequestId = ++loadRequestId.value
  channelOverridesError.value = false

  if (!props.appId || !props.principalId) {
    channels.value = []
    channelOverrides.value = {}
    channelOverridesSaving.value = {}
    channelOverridesLoading.value = false
    return
  }

  channelOverridesLoading.value = true
  try {
    const { data: channelData, error: channelError } = await capgo
      .from('channels')
      .select('id, name')
      .eq('app_id', props.appId)
      .order('name', { ascending: true })

    if (currentRequestId !== loadRequestId.value)
      return

    if (channelError)
      throw channelError

    channels.value = (channelData as ChannelSummary[]) || []

    if (channels.value.length === 0) {
      channelOverrides.value = {}
      return
    }

    const channelIds = channels.value.map(channel => channel.id)
    const { data: overrides, error: overridesError } = await capgo
      .from('channel_permission_overrides')
      .select('channel_id, permission_key, is_allowed')
      .eq('principal_type', props.principalType)
      .eq('principal_id', props.principalId)
      .in('channel_id', channelIds)

    if (currentRequestId !== loadRequestId.value)
      return

    if (overridesError)
      throw overridesError

    const nextOverrides: Record<string, boolean> = {}
    for (const override of (overrides || []) as ChannelPermissionOverrideSummary[]) {
      const key = getOverrideKey(override.channel_id, override.permission_key)
      nextOverrides[key] = override.is_allowed
    }
    channelOverrides.value = nextOverrides
  }
  catch (error) {
    if (currentRequestId !== loadRequestId.value)
      return
    console.error('Error loading channel permissions:', error)
    channelOverridesError.value = true
    toast.error(t('error-loading-channel-permissions'))
  }
  finally {
    if (currentRequestId === loadRequestId.value)
      channelOverridesLoading.value = false
  }
}

function resolveNextOverride(value: ChannelPermissionOverrideChoice, defaultAllowed: boolean): boolean | null {
  if (value === 'default')
    return null
  const isAllowed = value === 'allow'
  return isAllowed === defaultAllowed ? null : isAllowed
}

function applyOverrideKey(key: string, nextValue: boolean | null) {
  if (nextValue === null) {
    const updated = { ...channelOverrides.value }
    delete updated[key]
    channelOverrides.value = updated
    return
  }
  channelOverrides.value = { ...channelOverrides.value, [key]: nextValue }
}

async function isOverrideConfirmedAbsent(
  appId: string,
  principalType: PrincipalType,
  principalId: string,
  channelId: number,
  permission: ChannelPermissionKey,
) {
  const { data: stored, error } = await capgo
    .from('channel_permission_overrides')
    .select('id')
    .eq('principal_type', principalType)
    .eq('principal_id', principalId)
    .eq('channel_id', channelId)
    .eq('permission_key', permission)
  if (error)
    throw error
  if (stored?.length)
    return false

  // RLS also hides stored overrides from a caller without app.update_user_roles,
  // so an empty read proves nothing unless the caller still has it. Check after
  // the read, and not through checkPermissions(), whose cache may be stale.
  const { data: canRead, error: permissionError } = await capgo.rpc('rbac_check_permission', {
    p_permission_key: 'app.update_user_roles',
    p_app_id: appId,
  })
  if (permissionError)
    throw permissionError
  return canRead === true
}

async function persistChannelPermissionOverride(
  appId: string,
  principalType: PrincipalType,
  principalId: string,
  channelId: number,
  permission: ChannelPermissionKey,
  nextOverride: boolean | null,
  hadPrevious: boolean,
) {
  if (nextOverride === null) {
    const { data: deleted, error } = await capgo
      .from('channel_permission_overrides')
      .delete()
      .eq('principal_type', principalType)
      .eq('principal_id', principalId)
      .eq('channel_id', channelId)
      .eq('permission_key', permission)
      .select('id')
    if (error)
      throw error
    // RLS skips a row the caller may no longer change (for example after an app
    // transfer) without an error: do not show a saved override as removed.
    // Another admin may also have removed it already, which is not a failure.
    if (hadPrevious && !deleted?.length && !await isOverrideConfirmedAbsent(appId, principalType, principalId, channelId, permission))
      throw new Error('Channel permission override was not removed')
    return
  }

  const { error } = await capgo
    .from('channel_permission_overrides')
    .upsert({
      principal_type: principalType,
      principal_id: principalId,
      channel_id: channelId,
      permission_key: permission,
      is_allowed: nextOverride,
    }, { onConflict: 'principal_type,principal_id,channel_id,permission_key' })
  if (error)
    throw error
}

async function updateChannelPermission(channelId: number, permission: ChannelPermissionKey, value: ChannelPermissionOverrideChoice) {
  if (!props.editable || !props.principalId)
    return

  const key = getOverrideKey(channelId, permission)
  if (channelOverridesSaving.value[key])
    return

  const targetLoadSeq = loadRequestId.value
  const targetAppId = props.appId
  const targetPrincipalType = props.principalType
  const targetPrincipalId = props.principalId
  const hadPrevious = Object.hasOwn(channelOverrides.value, key)
  const previousValue = hadPrevious ? channelOverrides.value[key] : null
  const nextOverride = resolveNextOverride(value, getDefaultPermission(channelId, permission))

  channelOverridesSaving.value = { ...channelOverridesSaving.value, [key]: true }
  applyOverrideKey(key, nextOverride)

  try {
    await persistChannelPermissionOverride(targetAppId, targetPrincipalType, targetPrincipalId, channelId, permission, nextOverride, hadPrevious)
  }
  catch (error) {
    console.error('Error saving channel permission override:', error)
    if (targetLoadSeq === loadRequestId.value)
      applyOverrideKey(key, previousValue)
    toast.error(t('error-saving-channel-permissions'))
  }
  finally {
    if (targetLoadSeq === loadRequestId.value) {
      const updatedSaving = { ...channelOverridesSaving.value }
      delete updatedSaving[key]
      channelOverridesSaving.value = updatedSaving
    }
  }
}

watch(
  () => [props.appId, props.principalType, props.principalId] as const,
  () => {
    channelOverridesSearch.value = ''
    channelOverrides.value = {}
    channelOverridesSaving.value = {}
    channelOverridesError.value = false
    channels.value = []
    void loadChannelPermissions()
  },
  { immediate: true },
)
</script>

<template>
  <div class="space-y-4" data-test="channel-permissions-panel">
    <div class="space-y-1">
      <div class="text-xs font-semibold tracking-wide text-gray-400 uppercase">
        {{ t('channel-permissions-principal') }}
      </div>
      <div class="text-base text-gray-900 dark:text-gray-100">
        {{ principalName || '-' }}
      </div>
      <div class="text-xs text-gray-500">
        {{ t('channel-permissions-role') }}: {{ getRoleDisplayName(roleName) }}
      </div>
    </div>

    <div>
      <label for="channel-overrides-search" class="sr-only">{{ t('search-channels') }}</label>
      <input
        id="channel-overrides-search"
        v-model="channelOverridesSearch"
        type="text"
        class="w-full d-input d-input-bordered"
        :placeholder="t('search-channels')"
        :aria-label="t('search-channels')"
        data-test="channel-permissions-search"
      >
    </div>

    <div v-if="channelOverridesLoading" class="py-6 text-sm text-gray-500">
      {{ t('loading') }}...
    </div>

    <EmptyState
      v-else-if="channelOverridesError"
      compact
      :title="t('error-loading-channel-permissions')"
      data-test="channel-permissions-error"
    >
      <template #action>
        <RefreshButton
          size="sm"
          :loading="channelOverridesLoading"
          :label="t('retry')"
          data-test="channel-permissions-retry"
          @click="loadChannelPermissions"
        />
      </template>
    </EmptyState>

    <div v-else-if="filteredChannels.length === 0" class="py-6 text-sm text-gray-500" data-test="channel-permissions-empty">
      {{ channels.length > 0 ? t('no-results') : t('channel-permissions-empty') }}
    </div>

    <div v-else class="overflow-x-auto border border-slate-200 dark:border-slate-700 rounded-lg">
      <table class="min-w-full text-sm">
        <thead class="text-[11px] font-semibold tracking-wider uppercase border-y border-slate-200 text-slate-500 bg-slate-50 dark:border-white/10 dark:text-slate-400 dark:bg-white/[0.03]">
          <tr>
            <th class="px-3 py-2 text-left font-semibold text-gray-700 dark:text-gray-200">
              {{ t('channels') }}
            </th>
            <th
              v-for="perm in channelPermissionOptions"
              :key="perm.key"
              class="px-3 py-2 text-left font-semibold text-gray-700 dark:text-gray-200"
            >
              {{ perm.label }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="channel in filteredChannels"
            :key="channel.id"
            class="border-t border-slate-200 dark:border-slate-700"
            data-test="channel-permissions-row"
            :data-channel-id="channel.id"
          >
            <td class="px-3 py-2 text-gray-900 dark:text-gray-100">
              {{ channel.name }}
            </td>
            <td
              v-for="perm in channelPermissionOptions"
              :key="perm.key"
              class="px-3 py-2"
            >
              <select
                :id="`channel-perm-${channel.id}-${perm.key}`"
                class="w-full d-select d-select-sm d-select-bordered"
                :value="getSelectValue(channel.id, perm.key)"
                :aria-label="`${channel.name} ${perm.label}`"
                :disabled="!editable || isSavingOverride(channel.id, perm.key)"
                data-test="channel-permission-select"
                :data-channel-id="channel.id"
                :data-permission-key="perm.key"
                @change="updateChannelPermission(channel.id, perm.key, ($event.target as HTMLSelectElement).value as ChannelPermissionOverrideChoice)"
              >
                <option value="default">
                  {{ getDefaultLabel(channel.id, perm.key) }}
                </option>
                <option value="allow">
                  {{ t('channel-permissions-allow') }}
                </option>
                <option value="deny">
                  {{ t('channel-permissions-deny') }}
                </option>
              </select>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
