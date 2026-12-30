<script setup lang="ts">
import type { TableColumn } from '~/components/comp_def'
import type { Database } from '~/types/database.types'
import { useDark, useNow } from '@vueuse/core'
import { computed, defineAsyncComponent, h, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import ApiKeyHiddenScopeNotice from '~/components/ApiKeyHiddenScopeNotice.vue'
import FormField from '~/components/forms/FormField.vue'
import RoleCapabilitiesHint from '~/components/forms/RoleCapabilitiesHint.vue'
import { VueDatePicker } from '~/components/lazyDatePicker'
import { useAnchorPopover } from '~/composables/useAnchorPopover'
import { datePickerIcons } from '~/constants/datePickerIcons'
import IconApps from '~/icons/apps.svg?component'
import IconArrowRight from '~/icons/arrow-right.svg?component'
import IconBuilding from '~/icons/building.svg?component'
import IconCalendar from '~/icons/calendar.svg?component'
import IconCheck from '~/icons/check.svg?component'
import IconClipboard from '~/icons/clipboard.svg?component'
import IconCopy from '~/icons/copy.svg?component'
import IconLockClosed from '~/icons/lock.svg?component'
import IconPencil from '~/icons/pencil.svg?component'
import IconArrowPath from '~/icons/refresh.svg?component'
import IconShield from '~/icons/shield-check.svg?component'
import IconCommandLine from '~/icons/terminal.svg?component'
import IconTrash from '~/icons/trash.svg?component'
import IconXMark from '~/icons/x.svg?component'
import {
  clearApiKeyScopeFilters,
  confirmApiKeyDeletion,
  confirmApiKeyRegeneration,
  filterApiKeyListRows,
  isApiKeyExpired,
  sortApiKeyRows,
} from '~/services/apikeys'
import { invokeCapgoApi } from '~/services/capgoApi'
import { shouldShowCliLoginGuidance } from '~/services/cliLogin'
import { useConsole } from '~/services/console'
import { buildChinaConsoleCliApiHostArg } from '~/services/consoleApiHost'
import { formatLocalDate } from '~/services/date'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { checkPermissionsBatch } from '~/services/permissions'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { getRbacRoleI18nKey, useOrganizationStore } from '~/stores/organization'
import { addDays } from '~/utils/dateMath'
import { rules, validateField } from '~/utils/formValidation'
import { buildLoginCliCommand } from '~/utils/onboardingSetupMode'

const ChannelPermissionOverridesPanel = defineAsyncComponent(() => import('~/components/permissions/ChannelPermissionOverridesPanel.vue'))

interface Role {
  id: string
  name: string
  scope_type: string
  description: string | null
  priority_rank: number
}

interface RoleBindingRow {
  id: string
  principal_type: 'apikey'
  principal_id: string
  scope_type: string
  org_id: string | null
  app_id: string | null
  role_name: string
}

interface ScopeBadgeItem {
  id: string
  label: string
  filterId?: string | null
  type?: 'org' | 'app'
}

interface ScopePickerState {
  title: string
  items: ScopeBadgeItem[]
  width: number
}

interface ApiKeyBindingInput {
  role_name: string
  scope_type: 'org' | 'app'
  org_id: string
  app_id?: string
}

interface AvailableApp {
  id: string
  app_id: string
  name: string | null
  owner_org: string
}

interface ApiKeyAppAccessOption {
  appUuid: string
  publicAppId: string
  appName: string
  orgId: string
  orgName: string
  roleName: string
}

type ApiKeyRow = Database['public']['Tables']['apikeys']['Row'] & {
  global_permissions?: string[]
  is_hashed_key?: boolean
}

const { t } = useI18n()
const isDark = useDark()
const dialogStore = useDialogV2Store()
const displayStore = useDisplayStore()
const main = useMainStore()
const currentPage = ref(1)
const isLoading = ref(false)
const scopeFilters = ref<Record<string, boolean>>({})
const hasUserChangedScopeFilters = ref(false)
const hasInitialScopeFilterInUrl = new URLSearchParams(window.location.search).has('filter')
const defaultScopeFilterKey = ref<string | null>(null)
const scopePicker = ref<ScopePickerState | null>(null)
const scopePickerPanel = shallowRef<HTMLElement | null>(null)
const scopePickerTrigger = shallowRef<HTMLButtonElement | null>(null)
// Shared anchored-panel behavior: placement between the native bars and keyboard,
// outside click, Escape, and repositioning on scroll, resize and keyboard changes.
const {
  isOpen: scopePickerOpen,
  popoverStyle: scopePickerStyle,
  openPanel: openScopePanel,
  closePanel: closeScopePanel,
  updatePopoverPosition: placeScopePicker,
} = useAnchorPopover({ triggerRef: scopePickerTrigger, popoverRef: scopePickerPanel, defaultWidth: 340 })
const scopePickerQuery = ref('')
const capgo = useConsole()
const keys = ref<ApiKeyRow[]>([])
const hasLoadedKeys = ref(false)
const now = useNow({ interval: 60_000 })
const localCommand = buildChinaConsoleCliApiHostArg()
const cliLoginCommand = computed(() => buildLoginCliCommand(localCommand))
const cliLoginGuidanceDescriptionKey = computed(() => (
  localCommand ? 'cli-login-guidance-description-china-api' : 'cli-login-guidance-description'
))
const showCliLoginGuidance = computed(() =>
  hasLoadedKeys.value && shouldShowCliLoginGuidance(keys.value, now.value),
)
const organizationStore = useOrganizationStore()
const currentOrganizationId = computed(() => organizationStore.currentOrganization?.gid ?? null)
const columns: Ref<TableColumn[]> = ref<TableColumn[]>([])

// RBAC data
const roles = ref<Role[]>([])
const allBindings = ref<RoleBindingRow[]>([])

// State for API key dialog
const newApiKeyName = ref('')
const newApiKeyNameErrors = computed(() => {
  const errors = validateField(newApiKeyName.value, [rules.required(t('name'))])
  // Names are 1 to 32 characters, with the page's custom length message.
  if (newApiKeyName.value.length > 32)
    errors.push(t('name-length-error'))
  return errors
})
const editingApiKey = ref<ApiKeyRow | null>(null)

// State for expiration date
const setExpirationCheckbox = ref(false)
const expirationDate = ref<Date | null>(null)

// RBAC creation state
const selectedOrgRole = ref('org_member')
const allowOrgCreation = ref(false)
const hideOrgCreationPermission = isNativeAppStoreContext()
const appOnlyScope = ref(false)
const selectedOrgsForCreation = ref<string[]>([])
const selectedOrgRolesById = ref<Record<string, string>>({})
const isHydratingApiKeyEdit = ref(false)
const manageableOrgIds = ref(new Set<string>())
// App admins can issue keys limited to their own apps (app.manage_apikeys) in
// orgs where they cannot manage org-wide keys.
const appKeyManageableAppIds = ref(new Set<string>())
const appKeyManageableOrgIds = ref(new Set<string>())
const pendingAppBindings = ref<Record<string, string>>({})
const orgSearch = ref('')
const appSearch = ref('')
const selectedApiKeyForChannelPermissions = ref<ApiKeyRow | null>(null)
const channelPermissionAppOptions = ref<ApiKeyAppAccessOption[]>([])
const selectedChannelPermissionAppUuid = ref('')
const channelPermissionAppsLoading = ref(false)

// Available apps for selection (populated when showing app dialog)
const availableApps = ref<AvailableApp[]>([])
const availableAppsById = computed(() => {
  const byId = new Map<string, AvailableApp>()
  for (const app of availableApps.value) {
    // Keep the first match if an app appears more than once.
    if (!byId.has(app.id))
      byId.set(app.id, app)
  }
  return byId
})

// Computed properties for expiration date limits
const minExpirationDate = computed(() => {
  return addDays(new Date(), 1)
})

// Cache for organization and app names
const orgCache = ref(new Map<string, string>())
const appCache = ref(new Map<string, string>())
const organizationNameById = computed(() => new Map(organizationStore.organizations.map(org => [org.gid, org.name])))

// Function to truncate strings (show first 3 and last 3 characters)
function hideString(str: string | null) {
  if (!str)
    return ''
  const first = str.slice(0, 3)
  const last = str.slice(-3)
  return `${first}...${last}`
}

// Check if a key is a hashed (secure) key
function isHashedKey(key: ApiKeyRow) {
  if (typeof key.is_hashed_key === 'boolean')
    return key.is_hashed_key
  return key.key === null && key.key_hash !== null
}

function getRoleDisplayName(roleName: string): string {
  const normalized = roleName.replace(/^invite_/, '')
  const i18nKey = getRbacRoleI18nKey(normalized)
  return i18nKey ? t(i18nKey) : normalized.replaceAll('_', ' ')
}

const systemApiKeyOrgReaderRole = 'apikey_org_reader'

const bindingsByPrincipal = computed(() => {
  const groups = new Map<string, RoleBindingRow[]>()
  for (const binding of allBindings.value) {
    const group = groups.get(binding.principal_id)
    if (group)
      group.push(binding)
    else
      groups.set(binding.principal_id, [binding])
  }
  return groups
})

function getBindingsForKey(key: Database['public']['Tables']['apikeys']['Row']): RoleBindingRow[] {
  return bindingsByPrincipal.value.get(key.rbac_id) ?? []
}

// Older app-only keys can retain apikey_org_reader for compatibility; show
// their actual app role instead.
function getHighestRole(key: Database['public']['Tables']['apikeys']['Row']): string | null {
  const bindings = getBindingsForKey(key)
  const directOrgBindings = bindings.filter(binding =>
    binding.scope_type === 'org' && binding.role_name !== systemApiKeyOrgReaderRole,
  )
  const candidateBindings = directOrgBindings.length > 0
    ? directOrgBindings
    : bindings.filter(binding => binding.scope_type === 'app')

  let highest: RoleBindingRow | null = null
  let highestRank = -1
  for (const binding of candidateBindings) {
    const role = roles.value.find(r => r.name === binding.role_name)
    const rank = role?.priority_rank ?? 0
    if (rank > highestRank) {
      highestRank = rank
      highest = binding
    }
  }
  return highest?.role_name ?? null
}

function getRbacAppBindingIds(key: Database['public']['Tables']['apikeys']['Row']): string[] {
  return getBindingsForKey(key)
    .filter(b => b.scope_type === 'app' && !!b.app_id)
    .map(b => b.app_id!)
}

function getDisplayOrgIds(key: Database['public']['Tables']['apikeys']['Row']): string[] {
  const orgIds = new Set<string>()
  getBindingsForKey(key).forEach((binding) => {
    if (binding.scope_type === 'org' && binding.org_id && binding.role_name !== systemApiKeyOrgReaderRole)
      orgIds.add(binding.org_id)
  })
  return Array.from(orgIds)
}

// App bindings retain their validated owning organization while remaining
// restricted to the selected app rather than receiving an organization role.
function getFilterOrgIds(key: Database['public']['Tables']['apikeys']['Row']): string[] {
  const orgIds = new Set(getDisplayOrgIds(key))
  getBindingsForKey(key).forEach((binding) => {
    if (binding.scope_type === 'app' && binding.org_id)
      orgIds.add(binding.org_id)
  })
  return Array.from(orgIds)
}

function coversAllOrganizations(orgIds: string[]): boolean {
  const allOrgIds = organizationStore.organizations.map(org => org.gid)
  return allOrgIds.length > 0 && allOrgIds.every(orgId => orgIds.includes(orgId))
}

function getDisplayAppIds(key: Database['public']['Tables']['apikeys']['Row']): string[] {
  return getRbacAppBindingIds(key)
}

function getDisplayOrgItems(key: Database['public']['Tables']['apikeys']['Row']): ScopeBadgeItem[] {
  const orgIds = getDisplayOrgIds(key)
  if (coversAllOrganizations(orgIds)) {
    return [{ id: 'all', label: t('key-all'), filterId: null, type: 'org' }]
  }
  return orgIds.map(orgId => ({
    id: orgId,
    label: orgCache.value.get(orgId) || t('unknown'),
    filterId: orgId,
    type: 'org',
  }))
}

function getDisplayOrgNames(key: Database['public']['Tables']['apikeys']['Row']): string[] {
  return getDisplayOrgItems(key).map(item => item.label)
}

function getDisplayAppItems(key: Database['public']['Tables']['apikeys']['Row']): ScopeBadgeItem[] {
  return getDisplayAppIds(key).map(appId => ({
    id: appId,
    label: appCache.value.get(appId) || t('unknown'),
    filterId: appId,
    type: 'app',
  }))
}

function getDisplayAppNames(key: Database['public']['Tables']['apikeys']['Row']): string[] {
  return getDisplayAppItems(key).map(item => item.label)
}

function formatDisplayApps(key: Database['public']['Tables']['apikeys']['Row']) {
  return getDisplayAppNames(key).join(', ')
}

function formatDisplayOrganizations(key: Database['public']['Tables']['apikeys']['Row']) {
  return getDisplayOrgNames(key).join(', ')
}

function capitalizeLabel(label: string) {
  return label.charAt(0).toUpperCase() + label.slice(1)
}

function makeScopeFilterKey(type: 'org' | 'app', id: string) {
  return `${type}:${id}`
}

function parseScopeFilterKey(key: string) {
  const [type, id] = key.split(':')
  if ((type !== 'org' && type !== 'app') || !id)
    return null
  return { type, id } as const
}

function clearScopeFilters(markUserChange = true) {
  if (markUserChange)
    hasUserChangedScopeFilters.value = true

  scopeFilters.value = clearApiKeyScopeFilters(scopeFilters.value)
  currentPage.value = 1
}

function setSingleScopeFilter(type: 'org' | 'app', id: string | null, markUserChange = true) {
  if (markUserChange)
    hasUserChangedScopeFilters.value = true

  if (id === null) {
    clearScopeFilters(markUserChange)
    return
  }

  const selectedKey = makeScopeFilterKey(type, id)
  const filterKeys = Array.from(new Set([...Object.keys(scopeFilters.value), selectedKey]))
  scopeFilters.value = Object.fromEntries(
    filterKeys.map(key => [key, key === selectedKey]),
  )
  currentPage.value = 1
}

function updateScopeFilters(filters: Record<string, boolean>) {
  hasUserChangedScopeFilters.value = true
  scopeFilters.value = filters
  currentPage.value = 1
}

function isFilterableScopeItem(item: ScopeBadgeItem): item is ScopeBadgeItem & { type: 'org' | 'app', filterId: string | null } {
  return !!item.type && Object.hasOwn(item, 'filterId')
}

function isScopeItemActive(item: ScopeBadgeItem) {
  if (!isFilterableScopeItem(item))
    return false
  if (item.filterId === null)
    return !Object.values(scopeFilters.value).some(Boolean)
  return !!scopeFilters.value[makeScopeFilterKey(item.type, item.filterId)]
}

function closeScopePicker() {
  closeScopePanel()
  scopePicker.value = null
  scopePickerQuery.value = ''
}

function selectScopeItem(item: ScopeBadgeItem) {
  if (!isFilterableScopeItem(item))
    return

  setSingleScopeFilter(item.type, item.filterId)
  closeScopePicker()
}

function openScopePicker(event: MouseEvent, label: string, items: ScopeBadgeItem[]) {
  scopePickerTrigger.value = event.currentTarget as HTMLButtonElement
  scopePicker.value = {
    title: `${capitalizeLabel(label)} (${items.length})`,
    items,
    width: Math.min(340, window.innerWidth - 32),
  }
  scopePickerQuery.value = ''
  void openScopePanel()
}

// Outside click or Escape closed the panel: drop the picker state too.
watch(scopePickerOpen, (open) => {
  if (!open) {
    scopePicker.value = null
    scopePickerQuery.value = ''
  }
})

const filteredScopePickerItems = computed(() => {
  if (!scopePicker.value)
    return []

  const query = scopePickerQuery.value.trim().toLowerCase()
  if (!query)
    return scopePicker.value.items

  return scopePicker.value.items.filter(item => item.label.toLowerCase().includes(query))
})

// A search changes the list height: re-place once it renders.
watch(filteredScopePickerItems, () => {
  if (scopePicker.value)
    void nextTick(placeScopePicker)
})

function renderScopeBadges(items: ScopeBadgeItem[], visibleCount: number, overflowLabel: string) {
  const cleanItems = items.filter(item => item.label)
  if (cleanItems.length === 0) {
    return h('span', {
      class: 'text-slate-400 dark:text-slate-500',
    }, '-')
  }

  const visibleItems = cleanItems.slice(0, visibleCount)
  const hiddenItems = cleanItems.slice(visibleCount)
  const fullLabel = cleanItems.map(item => item.label).join(', ')

  return h('div', {
    'class': 'flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden',
    'title': fullLabel,
    'aria-label': fullLabel,
  }, [
    ...visibleItems.map((item) => {
      const isFilterable = isFilterableScopeItem(item)
      const isActive = isScopeItemActive(item)
      const chipClass = [
        'min-w-0 max-w-[9rem] truncate rounded-md border px-2 py-0.5 text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-cyan-400 focus:ring-offset-1 dark:focus:ring-offset-slate-800',
        isActive
          ? 'border-cyan-300 bg-cyan-50 text-cyan-700 dark:border-cyan-500/40 dark:bg-cyan-500/15 dark:text-cyan-200'
          : 'border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-600 dark:bg-slate-700/60 dark:text-slate-200',
        isFilterable ? 'cursor-pointer hover:border-cyan-300 hover:text-cyan-700 dark:hover:border-cyan-500/40 dark:hover:text-cyan-200' : '',
      ].join(' ')

      if (!isFilterable) {
        return h('span', {
          class: chipClass,
          title: item.label,
        }, item.label)
      }

      return h('button', {
        type: 'button',
        class: chipClass,
        title: item.label,
        onClick: (event: MouseEvent) => {
          event.stopPropagation()
          selectScopeItem(item)
        },
      }, item.label)
    }),
    hiddenItems.length > 0
      ? h('button', {
          'type': 'button',
          'class': 'shrink-0 rounded-md border border-cyan-200 bg-cyan-50 px-2 py-0.5 text-xs font-semibold text-cyan-700 dark:border-cyan-500/30 dark:bg-cyan-500/10 dark:text-cyan-200',
          'title': hiddenItems.map(item => item.label).join(', '),
          'aria-label': `${hiddenItems.length} ${overflowLabel}`,
          'aria-haspopup': 'dialog',
          'onClick': (event: MouseEvent) => {
            event.stopPropagation()
            openScopePicker(event, overflowLabel, cleanItems)
          },
        }, `+${hiddenItems.length}`)
      : null,
  ])
}

function cacheAppNames(apps: { id: string | null, app_id: string, name: string | null }[]) {
  apps.forEach((app) => {
    const displayName = app.name || app.app_id
    appCache.value.set(app.app_id, displayName)
    if (!app.id)
      return
    appCache.value.set(app.id, displayName)
  })
}

function getOrgNameById(orgId: string) {
  return orgCache.value.get(orgId) || organizationNameById.value.get(orgId) || orgId
}

// Computed property to get unique organization IDs from all API keys
const uniqueOrgIds = computed(() => {
  if (!keys.value)
    return new Set<string>()

  const orgIds = new Set<string>()
  if (currentOrganizationId.value)
    orgIds.add(currentOrganizationId.value)

  allBindings.value.forEach((binding) => {
    if (binding.scope_type === 'org' && binding.org_id && binding.role_name !== systemApiKeyOrgReaderRole)
      orgIds.add(binding.org_id)

    if (binding.scope_type === 'app' && binding.org_id)
      orgIds.add(binding.org_id)
  })

  return orgIds
})

// Computed property to get unique app IDs from all API keys
const uniqueAppIds = computed(() => {
  if (!keys.value)
    return new Set<string>()

  const appIds = new Set<string>()
  allBindings.value.forEach((binding) => {
    if (binding.scope_type === 'app' && binding.app_id)
      appIds.add(binding.app_id)
  })

  return appIds
})

const orgFilterOptions = computed(() => Array.from(uniqueOrgIds.value)
  .map(orgId => ({
    id: orgId,
    name: orgCache.value.get(orgId) || getOrgNameById(orgId),
  }))
  .sort((a, b) => a.name.localeCompare(b.name)))

const appFilterOptions = computed(() => Array.from(uniqueAppIds.value)
  .map(appId => ({
    id: appId,
    name: appCache.value.get(appId) || t('unknown'),
  }))
  .sort((a, b) => a.name.localeCompare(b.name)))

const scopeFilterLabels = computed(() => ({
  ...Object.fromEntries(orgFilterOptions.value.map(org => [
    makeScopeFilterKey('org', org.id),
    `${capitalizeLabel(t('organizations'))}: ${org.name}`,
  ])),
  ...Object.fromEntries(appFilterOptions.value.map(app => [
    makeScopeFilterKey('app', app.id),
    `${capitalizeLabel(t('apps'))}: ${app.name}`,
  ])),
}))

function syncScopeFilters() {
  const labels = scopeFilterLabels.value
  const nextFilters = Object.fromEntries(
    Object.keys(labels).map(key => [key, scopeFilters.value[key] ?? false]),
  )

  if (JSON.stringify(nextFilters) !== JSON.stringify(scopeFilters.value))
    scopeFilters.value = nextFilters
}

function applyCurrentOrganizationDefaultFilter() {
  if (hasInitialScopeFilterInUrl || hasUserChangedScopeFilters.value)
    return

  const orgId = currentOrganizationId.value
  if (!orgId)
    return

  const filterKey = makeScopeFilterKey('org', orgId)
  if (!(filterKey in scopeFilterLabels.value))
    return

  const activeFilterKeys = Object.entries(scopeFilters.value)
    .filter(([, enabled]) => enabled)
    .map(([key]) => key)
  if (
    activeFilterKeys.length > 0
    && (activeFilterKeys.length > 1 || activeFilterKeys[0] !== defaultScopeFilterKey.value)
  ) {
    return
  }

  setSingleScopeFilter('org', orgId, false)
  defaultScopeFilterKey.value = filterKey
}

function selectedScopeFilterIds(type: 'org' | 'app') {
  return Object.entries(scopeFilters.value)
    .filter(([, enabled]) => enabled)
    .map(([key]) => parseScopeFilterKey(key))
    .filter((parsed): parsed is { type: 'org' | 'app', id: string } => parsed?.type === type)
    .map(parsed => parsed.id)
}

// Function to fetch organization and app names in parallel
async function fetchOrgAndAppNames() {
  if (!keys.value)
    return

  // Collect unique organization and app IDs that aren't already cached
  const uncachedOrgIds = Array.from(uniqueOrgIds.value).filter(id => !orgCache.value.has(id))
  const uncachedAppIds = Array.from(uniqueAppIds.value).filter(id => !appCache.value.has(id))

  // Organization names: the organization store already has every org the user
  // belongs to; one query covers the rest instead of one query per org.
  const knownOrgs = organizationStore.getAllOrgs()
  const missingOrgIds: string[] = []
  for (const orgId of uncachedOrgIds) {
    const knownName = knownOrgs.get(orgId)?.name
    if (knownName)
      orgCache.value.set(orgId, knownName)
    else
      missingOrgIds.push(orgId)
  }
  if (missingOrgIds.length > 0) {
    try {
      const { data, error } = await capgo
        .from('orgs')
        .select('id, name')
        .in('id', missingOrgIds)

      if (error)
        throw error
      for (const org of data ?? [])
        orgCache.value.set(org.id, org.name)
    }
    catch (err) {
      console.error('Error fetching org names:', err)
    }
  }

  if (uncachedAppIds.length > 0) {
    try {
      const { data, error } = await capgo
        .from('apps')
        .select('id, app_id, name')
        .in('id', uncachedAppIds)

      if (error)
        throw error
      cacheAppNames(data || [])
    }
    catch (err) {
      console.error('Error fetching app names by RBAC app ids:', err)
    }
  }
}

const searchQuery = ref('')

const apiKeyFilterResult = computed(() => filterApiKeyListRows(keys.value ?? [], {
  searchQuery: searchQuery.value,
  orgFilterIds: selectedScopeFilterIds('org'),
  appFilterIds: selectedScopeFilterIds('app'),
  getOrgIds: getFilterOrgIds,
  getAppIds: getDisplayAppIds,
  getSearchableValues: key => [
    key.name,
    key.key,
    getRoleDisplayName(getHighestRole(key) || ''),
    formatDisplayOrganizations(key),
    formatDisplayApps(key),
  ],
}))

const hiddenByScopeCount = computed(() => apiKeyFilterResult.value.hiddenByScopeCount)

const filteredAndSortedKeys = computed(() => {
  const result = apiKeyFilterResult.value.rows
  return columns.value.length ? sortApiKeyRows(result, columns.value) : result
})

// Org role options for creation modal
const unsupportedApiKeyOrgRoles = new Set(['org_billing_admin'])
const orgRoles = computed(() => roles.value.filter(r => r.scope_type === 'org' && !unsupportedApiKeyOrgRoles.has(r.name)))
const appRoles = computed(() => roles.value.filter(r => r.scope_type === 'app'))

const legacyOrgRoleAliases: Record<string, string> = {
  owner: 'org_super_admin',
  super_admin: 'org_super_admin',
  admin: 'org_admin',
  write: 'org_member',
  upload: 'org_member',
  read: 'org_member',
}

function normalizeOrgRoleName(roleName: string) {
  const normalized = roleName.replace(/^invite_/, '')
  return legacyOrgRoleAliases[normalized] ?? normalized
}

function getRolePriority(roleName?: string | null) {
  if (!roleName)
    return 0
  return roles.value.find(r => r.name === normalizeOrgRoleName(roleName))?.priority_rank ?? 0
}

const callerOrgPriorityByOrgId = computed(() => new Map(
  organizationStore.organizations.map(org => [org.gid, getRolePriority(org.role)]),
))

const selectedOrgMinimumPriority = computed(() => {
  const selectedManageableOrgIds = selectedOrgsForCreation.value.filter(orgId => manageableOrgIds.value.has(orgId))
  if (selectedManageableOrgIds.length === 0)
    return 0
  return Math.min(...selectedManageableOrgIds.map(orgId => callerOrgPriorityByOrgId.value.get(orgId) ?? 0))
})

const orgRoleOptions = computed(() =>
  orgRoles.value
    .filter(r => r.name !== 'org_super_admin' && r.priority_rank <= selectedOrgMinimumPriority.value)
    .map(r => ({ id: r.id, name: r.name, description: getRoleDisplayName(r.name) })),
)

// Selected orgs where the caller only manages keys for some apps: the key must
// be app-scoped and cannot carry roles reserved to role managers.
const requiresAppOnlyScope = computed(() => selectedOrgsForCreation.value.some(orgId => !manageableOrgIds.value.has(orgId)))
const apiKeyScopeOptions = computed(() => [
  {
    value: false,
    icon: IconBuilding,
    label: t('api-key-scope-organization'),
    description: t('api-key-scope-organization-description'),
    disabled: requiresAppOnlyScope.value,
  },
  {
    value: true,
    icon: IconApps,
    label: t('api-key-scope-apps'),
    description: t('api-key-scope-apps-description'),
    disabled: false,
  },
])
const APP_ROLES_RESERVED_TO_ROLE_MANAGERS = new Set(['app_admin', 'app_preview'])

// Also re-applied when the modal resets appOnlyScope on open.
watch([requiresAppOnlyScope, appOnlyScope], ([required, appOnly]) => {
  if (required && !appOnly)
    appOnlyScope.value = true
}, { immediate: true })

const appRoleOptions = computed(() =>
  appRoles.value.map(r => ({ id: r.id, name: r.name, description: getRoleDisplayName(r.name) })),
)

// Per app: roles reserved to role managers are only offered for apps of orgs
// where the caller manages roles, not for apps they only administer.
function appRoleOptionsFor(appId: string) {
  const app = availableAppsById.value.get(appId)
  if (!app || manageableOrgIds.value.has(app.owner_org))
    return appRoleOptions.value
  return appRoleOptions.value.filter(role => !APP_ROLES_RESERVED_TO_ROLE_MANAGERS.has(role.name))
}

const rolesWithInheritedAppAccess = new Set(['org_admin', 'org_super_admin'])
const rolesWithOrgCreateAccess = new Set(['org_admin', 'org_super_admin'])
const apiKeyOrgCreatePermission = 'org.create'
const isEditingApiKey = computed(() => editingApiKey.value !== null)
// PUT /apikey needs org.update_user_roles to change bindings: app admins can
// only rename a key or change its expiration.
const bindingsLocked = computed(() => isEditingApiKey.value && requiresAppOnlyScope.value)
const showAppAccessInModal = computed(() =>
  appOnlyScope.value || (!!selectedOrgRole.value && !rolesWithInheritedAppAccess.has(selectedOrgRole.value)),
)

// Filtered apps based on selected orgs for creation
const filteredAppsForSelectedOrgs = computed(() => {
  if (!availableApps.value || selectedOrgsForCreation.value.length === 0)
    return []
  return availableApps.value.filter(app =>
    selectedOrgsForCreation.value.includes(app.owner_org)
    && (manageableOrgIds.value.has(app.owner_org) || appKeyManageableAppIds.value.has(app.id)),
  )
})

const filteredAppIds = computed(() => new Set(filteredAppsForSelectedOrgs.value.map(app => app.id)))

// Prune app bindings when orgs change
function pruneAppBindings() {
  const updated = { ...pendingAppBindings.value }
  for (const appId of Object.keys(updated)) {
    if (!filteredAppIds.value.has(appId))
      delete updated[appId]
  }
  pendingAppBindings.value = updated
}

function ensureSelectedOrgRoleAllowed() {
  if (orgRoleOptions.value.some(role => role.name === selectedOrgRole.value))
    return

  selectedOrgRole.value = orgRoleOptions.value.find(role => role.name === 'org_member')?.name ?? orgRoleOptions.value[0]?.name ?? ''
}

function syncSelectedOrgRolesById(defaultRole = selectedOrgRole.value, forceRole = false) {
  const selectedOrgIds = new Set(selectedOrgsForCreation.value)
  const nextRoles: Record<string, string> = {}

  for (const orgId of selectedOrgIds) {
    nextRoles[orgId] = forceRole
      ? defaultRole
      : selectedOrgRolesById.value[orgId] || defaultRole
  }

  selectedOrgRolesById.value = nextRoles
}

function getOrgRoleForBinding(orgId: string) {
  if (!isEditingApiKey.value)
    return selectedOrgRole.value

  return selectedOrgRolesById.value[orgId] || selectedOrgRole.value
}

const canEnableOrgCreation = computed(() =>
  !appOnlyScope.value
  && !hideOrgCreationPermission
  && selectedOrgsForCreation.value.some(orgId => rolesWithOrgCreateAccess.has(getOrgRoleForBinding(orgId))),
)
const selectedAppIds = computed(() => Object.keys(pendingAppBindings.value))

function getInitials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join('').toUpperCase()
}

function matchesSearch(query: string, ...values: Array<string | null | undefined>) {
  const needle = query.trim().toLowerCase()
  return !needle || values.some(value => value?.toLowerCase().includes(needle))
}

// Selectable organizations first; the ones the user cannot manage stay listed, greyed out.
const visibleOrgsForCreation = computed(() =>
  organizationStore.organizations
    .filter(org => matchesSearch(orgSearch.value, org.name))
    .sort((a, b) => Number(canSelectOrgForKey(b.gid)) - Number(canSelectOrgForKey(a.gid))),
)

// Apps of the selected organizations, plus already-bound apps outside them (edit mode).
const appsForAccessList = computed(() => {
  const apps = filteredAppsForSelectedOrgs.value
  const extraApps: AvailableApp[] = []
  for (const appId of selectedAppIds.value) {
    if (filteredAppIds.value.has(appId))
      continue
    const app = availableAppsById.value.get(appId)
    if (app)
      extraApps.push(app)
  }
  return extraApps.length ? [...apps, ...extraApps] : apps
})

const visibleAppsForAccessList = computed(() =>
  appsForAccessList.value.filter(app => matchesSearch(appSearch.value, app.name, app.app_id, getOrgNameById(app.owner_org))),
)
const selectedChannelPermissionApp = computed(() =>
  channelPermissionAppOptions.value.find(app => app.appUuid === selectedChannelPermissionAppUuid.value),
)

columns.value = [
  {
    key: 'name',
    label: t('name'),
    head: true,
    mobile: true,
    sortable: true,
  },
  {
    key: 'key',
    label: t('api-key'),
    head: true,
    class: 'w-28 max-w-[7rem]',
    renderFunction: (row: Database['public']['Tables']['apikeys']['Row']) => {
      if (isHashedKey(row)) {
        return h('span', {
          'class': 'inline-flex items-center justify-center rounded-md bg-emerald-50 p-1.5 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400',
          'role': 'img',
          'title': t('secure-key-hidden'),
          'aria-label': t('secure-key-hidden'),
        }, [
          h(IconLockClosed, {
            'class': 'h-4 w-4 shrink-0',
            'aria-hidden': 'true',
          }),
        ])
      }
      return hideString(row.key)
    },
  },
  {
    key: 'role',
    label: t('role'),
    displayFunction: (row: Database['public']['Tables']['apikeys']['Row']) => {
      const highest = getHighestRole(row)
      if (!highest)
        return '-'
      return getRoleDisplayName(highest)
    },
  },
  {
    key: 'org_scope',
    label: t('organizations'),
    class: 'w-[16rem] max-w-[16rem]',
    renderFunction: (row: Database['public']['Tables']['apikeys']['Row']) => {
      return renderScopeBadges(getDisplayOrgItems(row), 2, t('organizations'))
    },
  },
  {
    key: 'app_scope',
    label: t('apps'),
    class: 'w-[22rem] max-w-[22rem]',
    renderFunction: (row: Database['public']['Tables']['apikeys']['Row']) => {
      return renderScopeBadges(getDisplayAppItems(row), 3, t('apps'))
    },
  },
  {
    key: 'created_at',
    label: t('created'),
    sortable: true,
    displayFunction: (row: Database['public']['Tables']['apikeys']['Row']) => {
      return formatLocalDate(row.created_at)
    },
  },
  {
    key: 'expires_at',
    label: t('expires'),
    sortable: true,
    displayFunction: (row: Database['public']['Tables']['apikeys']['Row']) => {
      if (!row.expires_at)
        return t('never')

      const expired = isApiKeyExpired(row.expires_at)
      const dateStr = formatLocalDate(row.expires_at)
      return expired ? `${dateStr} (${t('expired')})` : dateStr
    },
  },
  {
    key: 'actions',
    label: t('actions'),
    mobile: true,
    actions: [
      {
        icon: IconClipboard,
        title: t('copy'),
        onClick: (key: Database['public']['Tables']['apikeys']['Row']) => copyKey(key),
      },
      {
        icon: IconShield,
        title: t('channel-permissions-title'),
        visible: (key: Database['public']['Tables']['apikeys']['Row']) => hasChannelPermissionApps(key),
        onClick: (key: Database['public']['Tables']['apikeys']['Row']) => openApiKeyChannelPermissions(key),
        testId: (key: Database['public']['Tables']['apikeys']['Row']) => `manage-key-channel-permissions-${key.id}`,
      },
      {
        icon: IconPencil,
        title: t('edit'),
        onClick: (key: Database['public']['Tables']['apikeys']['Row']) => editApiKey(key),
        testId: (key: Database['public']['Tables']['apikeys']['Row']) => `edit-key-${key.id}`,
      },
      {
        icon: IconArrowPath,
        title: t('button-regenerate'),
        onClick: (key: Database['public']['Tables']['apikeys']['Row']) => regenrateKey(key),
      },
      {
        icon: IconTrash,
        title: t('delete'),
        onClick: (key: Database['public']['Tables']['apikeys']['Row']) => deleteKey(key),
        testId: (key: Database['public']['Tables']['apikeys']['Row']) => `delete-key-${key.id}`,
      },
    ],
  },
]

async function refreshData() {
  try {
    currentPage.value = 1
    keys.value.length = 0
    await getKeys()
  }
  catch (error) {
    console.error(error)
  }
}

async function getKeys(retry = true): Promise<void> {
  isLoading.value = true
  const { data, error } = await invokeCapgoApi<ApiKeyRow[]>('apikey', {
    method: 'GET',
  })
  if (error) {
    console.error('Error fetching API keys:', error)
  }
  if (data) {
    keys.value = [...data].sort((a, b) =>
      new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime(),
    )
    if (data.length > 0) {
      await Promise.all([fetchAllBindings(), fetchRoles()])
      await fetchOrgAndAppNames()
    }
    else {
      allBindings.value = []
    }
  }
  else if (retry && main.user?.id) {
    return getKeys(false)
  }

  isLoading.value = false
  hasLoadedKeys.value = data !== null
}

async function copyCliLoginCommand() {
  try {
    await navigator.clipboard.writeText(cliLoginCommand.value)
    toast.success(t('cli-login-guidance-command-copied'))
  }
  catch (error) {
    console.error('Failed to copy CLI login command:', error)
    toast.error(t('cannot-copy-key'))
  }
}

async function fetchRoles() {
  const { data, error } = await capgo
    .from('roles')
    .select('id, name, scope_type, description, priority_rank')
    .eq('is_assignable', true)
    .in('scope_type', ['org', 'app'])
    .order('priority_rank', { ascending: false })
  if (error) {
    console.error('Error fetching roles:', error)
    return
  }
  roles.value = (data || []) as Role[]
}

async function fetchAllBindings() {
  if (!keys.value || keys.value.length === 0) {
    allBindings.value = []
    return
  }

  const rbacIds = keys.value.map(k => k.rbac_id).filter(Boolean)
  if (rbacIds.length === 0) {
    allBindings.value = []
    return
  }

  const { data, error } = await capgo
    .from('role_bindings')
    .select('id, principal_type, principal_id, scope_type, org_id, app_id, role_id, roles(name), apps(id, app_id, name)')
    .eq('principal_type', 'apikey')
    .in('principal_id', rbacIds)

  if (error) {
    console.error('Error fetching role bindings:', error)
    allBindings.value = []
    return
  }

  // Populate labels before the list renders. Missing embeds still use the
  // batched lookup in fetchOrgAndAppNames.
  const rows = data ?? []
  cacheAppNames(rows.flatMap(row => row.apps ? [row.apps] : []))
  allBindings.value = rows.map(row => ({
    id: row.id,
    principal_type: 'apikey',
    principal_id: row.principal_id,
    scope_type: row.scope_type,
    org_id: row.org_id,
    app_id: row.app_id,
    role_name: row.roles?.name || '',
  }))
}

async function loadAllApps() {
  try {
    const orgIds = organizationStore.organizations.map(org => org.gid)
    if (orgIds.length === 0) {
      availableApps.value = []
      return
    }
    const { data: apps, error } = await capgo
      .from('apps')
      .select('id, app_id, name, owner_org')
      .in('owner_org', orgIds)
      .order('name', { ascending: true })
    if (error) {
      console.error('Cannot load apps:', error)
      return
    }
    availableApps.value = (apps || []).filter((app): app is AvailableApp =>
      !!app.id && !!app.app_id,
    )
    cacheAppNames(availableApps.value)
  }
  catch (err) {
    console.error('Error loading apps:', err)
  }
}

function canSelectOrgForKey(orgId: string) {
  return manageableOrgIds.value.has(orgId) || appKeyManageableOrgIds.value.has(orgId)
}

// Must run once apps and org-level rights are loaded.
async function loadAppKeyManageableApps() {
  const candidates = availableApps.value.filter(app => !manageableOrgIds.value.has(app.owner_org))
  const allowed = await checkPermissionsBatch(candidates.map(app => ({
    permissions: 'app.manage_apikeys' as const,
    scope: { orgId: app.owner_org, appId: app.app_id },
  })))
  const apps = candidates.filter((_app, idx) => allowed[idx])
  appKeyManageableAppIds.value = new Set(apps.map(app => app.id))
  appKeyManageableOrgIds.value = new Set(apps.map(app => app.owner_org))
}

async function loadManageableOrganizations() {
  const organizations = organizationStore.organizations
  const canManage = await checkPermissionsBatch(organizations.map(org => ({
    permissions: 'org.update_user_roles' as const,
    scope: { orgId: org.gid },
  })))
  manageableOrgIds.value = new Set(organizations.filter((_org, idx) => canManage[idx]).map(org => org.gid))
}

function validateApiKeyScope() {
  if (appOnlyScope.value) {
    if (selectedAppIds.value.length === 0) {
      toast.error(t('select-at-least-one-app'))
      return false
    }
  }
  else {
    if (selectedOrgsForCreation.value.length === 0) {
      toast.error(t('alert-no-org-selected'))
      return false
    }

    if (!selectedOrgRole.value) {
      toast.error(t('select-at-least-one-role'))
      return false
    }
  }

  if (hasIncompleteAppBindings()) {
    toast.error(t('select-role-for-each-app'))
    return false
  }

  return true
}

async function createApiKey() {
  if (!validateApiKeyScope())
    return false

  // Get expiration date if set
  let expiresAt: string | null = null
  if (setExpirationCheckbox.value && expirationDate.value) {
    expiresAt = new Date(expirationDate.value).toISOString()
  }

  try {
    const { data: claimsData } = await capgo.auth.getClaims()
    const userId = claimsData?.claims?.sub

    if (!userId) {
      console.log('Not logged in, cannot create API key')
      toast.error('Not logged in')
      return false
    }

    const bindings = buildApiKeyBindingsFromForm()

    const { data, error } = await invokeCapgoApi('apikey', {
      method: 'POST',
      body: {
        name: newApiKeyName.value.trim(),
        expires_at: expiresAt,
        hashed: true,
        bindings,
        global_permissions: buildApiKeyGlobalPermissionsFromForm(),
      },
    })

    if (error || !data) {
      console.error('Error creating API key:', error)
      toast.error(await getUserFacingErrorMessage(error, t('failed-to-create-api-key')))
      return false
    }

    const createdKey = data
    const plainKeyForDisplay = typeof data.key === 'string' ? data.key : null
    // Keys are always hashed: never keep the plain value in the list
    createdKey.key = null as any
    keys.value?.unshift(createdKey)
    await fetchAllBindings()
    await fetchOrgAndAppNames()

    // Show the key one time in a modal
    if (plainKeyForDisplay) {
      await showOneTimeKeyModal(plainKeyForDisplay)
    }

    toast.success(t('add-api-key'))
    return true
  }
  catch (error) {
    console.error('Error creating API key:', error)
    toast.error(await getUserFacingErrorMessage(error, t('failed-to-create-api-key')))
    return false
  }
}

// The plain key exists only in this ref while the one-time dialog is open.
const revealedApiKey = ref('')
const revealedApiKeyCopied = ref(false)

async function copyRevealedApiKey() {
  const key = revealedApiKey.value
  try {
    await navigator.clipboard.writeText(key)
    // Only mark the key that was written: another reveal may have replaced it meanwhile.
    if (revealedApiKey.value !== key)
      return
    revealedApiKeyCopied.value = true
    toast.success(t('key-copied'))
  }
  catch {
    toast.error(t('cannot-copy'))
  }
}

// The copy box is rendered by this page. If a create or rotate request
// finishes after the user left the page, show the key in the global dialog text instead.
let pageMounted = true
onBeforeUnmount(() => {
  pageMounted = false
})

async function showOneTimeKeyModal(plainKey: string) {
  if (!pageMounted) {
    dialogStore.openDialog({
      title: t('secure-key-created'),
      description: `${t('secure-key-warning')}\n\n${t('your-api-key')}: ${plainKey}`,
      size: 'lg',
      preventAccidentalClose: true,
      buttons: [{ text: t('done'), role: 'primary' }],
    })
    await dialogStore.onDialogDismiss()
    return
  }
  revealedApiKey.value = plainKey
  revealedApiKeyCopied.value = false
  dialogStore.openDialog({
    id: 'api-key-secret',
    title: t('secure-key-created'),
    description: t('secure-key-warning'),
    size: 'lg',
    preventAccidentalClose: true,
    buttons: [{ text: t('done'), role: 'primary' }],
  })
  await dialogStore.onDialogDismiss()
  revealedApiKey.value = ''
}

function buildApiKeyBindingsFromForm(): ApiKeyBindingInput[] {
  const bindings: ApiKeyBindingInput[] = []

  if (!appOnlyScope.value) {
    for (const orgId of selectedOrgsForCreation.value) {
      bindings.push({
        role_name: getOrgRoleForBinding(orgId),
        scope_type: 'org',
        org_id: orgId,
      })
    }
  }

  for (const [appId, roleName] of Object.entries(pendingAppBindings.value)) {
    if (!roleName)
      continue
    const app = availableAppsById.value.get(appId)
    if (!app)
      continue
    bindings.push({
      role_name: roleName,
      scope_type: 'app',
      org_id: app.owner_org,
      app_id: appId,
    })
  }

  return bindings
}

function buildApiKeyGlobalPermissionsFromForm(currentKey?: ApiKeyRow | null) {
  if (!appOnlyScope.value && allowOrgCreation.value && canEnableOrgCreation.value)
    return [apiKeyOrgCreatePermission]

  if (!appOnlyScope.value && hideOrgCreationPermission && currentKey && hasOrgCreatePermission(currentKey))
    return [apiKeyOrgCreatePermission]

  return []
}

function hasOrgCreatePermission(key: ApiKeyRow) {
  return key.global_permissions?.includes(apiKeyOrgCreatePermission) === true
}

async function addNewApiKey() {
  // Clear state
  editingApiKey.value = null
  newApiKeyName.value = ''
  allowOrgCreation.value = false
  appOnlyScope.value = false
  setExpirationCheckbox.value = false
  expirationDate.value = null
  selectedOrgRole.value = 'org_member'
  selectedOrgRolesById.value = {}
  pendingAppBindings.value = {}
  orgSearch.value = ''
  appSearch.value = ''

  await Promise.all([loadAllApps(), fetchRoles(), loadManageableOrganizations()])
  await loadAppKeyManageableApps()

  // Select all organizations that can receive RBAC bindings from this caller;
  // app admins without org-wide rights start from the orgs of their apps.
  const orgIds = organizationStore.organizations.map(org => org.gid)
  selectedOrgsForCreation.value = orgIds.some(orgId => manageableOrgIds.value.has(orgId))
    ? orgIds.filter(orgId => manageableOrgIds.value.has(orgId))
    : orgIds.filter(orgId => appKeyManageableOrgIds.value.has(orgId))
  ensureSelectedOrgRoleAllowed()

  // Show creation modal
  await showAddNewKeyModal()
}

async function editApiKey(key: Database['public']['Tables']['apikeys']['Row']) {
  isHydratingApiKeyEdit.value = true

  try {
    editingApiKey.value = key
    newApiKeyName.value = key.name || ''
    allowOrgCreation.value = hasOrgCreatePermission(key as ApiKeyRow)
    appOnlyScope.value = false
    setExpirationCheckbox.value = !!key.expires_at
    expirationDate.value = key.expires_at ? new Date(key.expires_at) : null
    selectedOrgRolesById.value = {}
    pendingAppBindings.value = {}
    orgSearch.value = ''
    appSearch.value = ''

    await Promise.all([loadAllApps(), fetchRoles(), loadManageableOrganizations(), fetchAllBindings()])
    await loadAppKeyManageableApps()

    const keyBindings = getBindingsForKey(key)
    const editableOrgBindings = keyBindings
      .filter(binding => binding.scope_type === 'org' && !!binding.org_id && binding.role_name !== systemApiKeyOrgReaderRole)
    const appBindings = keyBindings
      .filter(binding => binding.scope_type === 'app' && !!binding.app_id && !!binding.role_name)
    appOnlyScope.value = editableOrgBindings.length === 0 && appBindings.length > 0
    if (appOnlyScope.value)
      allowOrgCreation.value = false

    const appBindingOrgIds = appBindings
      .map(binding => availableAppsById.value.get(binding.app_id!)?.owner_org)
      .filter((orgId): orgId is string => !!orgId)

    selectedOrgsForCreation.value = Array.from(new Set([
      ...editableOrgBindings.map(binding => binding.org_id!),
      ...appBindingOrgIds,
    ]))

    selectedOrgRolesById.value = Object.fromEntries(
      editableOrgBindings
        .filter(binding => !!binding.org_id && !!binding.role_name)
        .map(binding => [binding.org_id!, binding.role_name]),
    )

    const firstOrgRole = Object.values(selectedOrgRolesById.value)[0]
    selectedOrgRole.value = firstOrgRole && orgRoleOptions.value.some(role => role.name === firstOrgRole)
      ? firstOrgRole
      : orgRoleOptions.value.find(role => role.name === 'org_member')?.name ?? orgRoleOptions.value[0]?.name ?? ''
    syncSelectedOrgRolesById(selectedOrgRole.value)

    pendingAppBindings.value = Object.fromEntries(
      appBindings.map(binding => [binding.app_id!, binding.role_name]),
    )

    await nextTick()
  }
  finally {
    isHydratingApiKeyEdit.value = false
  }

  await showEditKeyModal()
}

async function updateApiKey() {
  const key = editingApiKey.value
  if (!key)
    return false

  if (!bindingsLocked.value && !validateApiKeyScope())
    return false

  const currentName = key.name || ''
  const trimmedName = newApiKeyName.value.trim()
  const nameChanged = trimmedName !== currentName

  if (nameChanged) {
    if (!trimmedName) {
      toast.error(t('name-required'))
      return false
    }

    if (trimmedName.length > 32) {
      toast.error(t('new-name-to-long'))
      return false
    }
  }

  let expiresAt: string | null = null
  if (setExpirationCheckbox.value && expirationDate.value)
    expiresAt = new Date(expirationDate.value).toISOString()

  const { data, error } = await invokeCapgoApi('apikey', {
    method: 'PUT',
    body: {
      id: key.id,
      ...(nameChanged ? { name: trimmedName } : {}),
      expires_at: expiresAt,
      ...(bindingsLocked.value
        ? {}
        : {
            bindings: buildApiKeyBindingsFromForm(),
            global_permissions: buildApiKeyGlobalPermissionsFromForm(key),
          }),
    },
  })

  if (error || !data) {
    console.error('Error updating API key:', error)
    toast.error(await getUserFacingErrorMessage(error, t('error-updating-api-key')))
    return false
  }

  if (isHashedKey(key))
    data.key = null as any

  keys.value = keys.value.map((existingKey) => {
    if (existingKey.id === key.id)
      return data
    return existingKey
  })

  await fetchAllBindings()
  await fetchOrgAndAppNames()
  toast.success(t('api-key-updated'))
  return true
}

async function regenrateKey(apikey: Database['public']['Tables']['apikeys']['Row']) {
  if (!await confirmApiKeyRegeneration(dialogStore, t))
    return

  const { data: claimsData } = await capgo.auth.getClaims()
  const userId = claimsData?.claims?.sub

  if (!userId) {
    console.log('Not logged in, cannot regenerate API key')
    toast.error(t('failed-to-regenerate-api-key'))
    return
  }

  const wasHashed = isHashedKey(apikey)

  const { data, error } = await invokeCapgoApi('apikey', {
    method: 'PUT',
    body: {
      id: apikey.id,
      regenerate: true,
    },
  })

  if (error || !data) {
    console.error('Error regenerating API key:', error)
    toast.error(t('failed-to-regenerate-api-key'))
    return
  }

  const plainKeyForDisplay = typeof data.key === 'string' ? data.key : undefined

  if (wasHashed)
    data.key = null as any

  const idx = keys.value.findIndex(k => k.id === apikey.id)
  if (idx !== -1)
    keys.value[idx] = data

  if (plainKeyForDisplay)
    await showOneTimeKeyModal(plainKeyForDisplay)

  toast.success(t('generated-new-apikey'))
}

async function deleteKey(key: Database['public']['Tables']['apikeys']['Row']) {
  if (!await confirmApiKeyDeletion(dialogStore, t))
    return

  const { data: deleted, error } = await capgo
    .from('apikeys')
    .delete()
    .eq('id', key.id)
    .select('id')

  // No error but no deleted row means nothing was removed (for example no access):
  // never report success for zero rows.
  if (error || !deleted?.length) {
    console.error('Cannot delete API key', error)
    toast.error(t('cannot-delete-apikey'))
    return
  }

  toast.success(t('removed-apikey'))
  keys.value = keys.value?.filter(filterKey => filterKey.id !== key.id)
}

async function showAddNewKeyModal() {
  dialogStore.openDialog({
    title: t('alert-add-new-key'),
    description: t('alert-generate-new-key'),
    size: '3xl',
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('create'),
        role: 'primary',
        handler: () => {
          return createApiKey()
        },
      },
    ],
  })
  return dialogStore.onDialogDismiss()
}

async function showEditKeyModal() {
  dialogStore.openDialog({
    title: t('edit-api-key'),
    description: t('type-new-name'),
    size: '3xl',
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('save'),
        role: 'primary',
        handler: () => {
          return updateApiKey()
        },
      },
    ],
  })
  return dialogStore.onDialogDismiss()
}

function toggleOrgSelection(orgId: string) {
  if (!canSelectOrgForKey(orgId))
    return

  if (selectedOrgsForCreation.value.includes(orgId)) {
    selectedOrgsForCreation.value = selectedOrgsForCreation.value.filter(id => id !== orgId)
    return
  }

  selectedOrgsForCreation.value = [...selectedOrgsForCreation.value, orgId]
}

function toggleApp(appId: string) {
  if (appId in pendingAppBindings.value) {
    const updated = { ...pendingAppBindings.value }
    delete updated[appId]
    pendingAppBindings.value = updated
  }
  else {
    pendingAppBindings.value = { ...pendingAppBindings.value, [appId]: '' }
  }
}

function onAppRoleChange(appId: string, event: Event) {
  pendingAppBindings.value = { ...pendingAppBindings.value, [appId]: (event.target as HTMLSelectElement).value }
}

function hasIncompleteAppBindings() {
  return Object.values(pendingAppBindings.value).some(roleName => !roleName)
}

function getApiKeyAdminOrgIds(key: Database['public']['Tables']['apikeys']['Row']) {
  return getBindingsForKey(key)
    .filter(binding => binding.scope_type === 'org' && !!binding.org_id && rolesWithInheritedAppAccess.has(binding.role_name))
    .map(binding => binding.org_id!)
}

function hasChannelPermissionApps(key: Database['public']['Tables']['apikeys']['Row']) {
  if (!key.rbac_id)
    return false

  const bindings = getBindingsForKey(key)
  return bindings.some(binding => binding.scope_type === 'app' && !!binding.app_id)
    || bindings.some(binding => binding.scope_type === 'org' && !!binding.org_id && rolesWithInheritedAppAccess.has(binding.role_name))
}

async function loadApiKeyChannelPermissionApps(key: Database['public']['Tables']['apikeys']['Row']) {
  channelPermissionAppsLoading.value = true
  channelPermissionAppOptions.value = []
  selectedChannelPermissionAppUuid.value = ''

  try {
    const bindings = getBindingsForKey(key)
    const directAppRoleById = new Map<string, string>()
    for (const binding of bindings) {
      if (binding.scope_type === 'app' && binding.app_id && binding.role_name)
        directAppRoleById.set(binding.app_id, binding.role_name)
    }

    const adminOrgIds = Array.from(new Set(getApiKeyAdminOrgIds(key)))
    const appRows: { id: string, app_id: string, name: string | null, owner_org: string }[] = []

    const directAppIds = Array.from(directAppRoleById.keys())
    if (directAppIds.length > 0) {
      const { data, error } = await capgo
        .from('apps')
        .select('id, app_id, name, owner_org')
        .in('id', directAppIds)

      if (error)
        throw error
      appRows.push(...((data || []) as { id: string, app_id: string, name: string | null, owner_org: string }[]))
    }

    if (adminOrgIds.length > 0) {
      const { data, error } = await capgo
        .from('apps')
        .select('id, app_id, name, owner_org')
        .in('owner_org', adminOrgIds)

      if (error)
        throw error
      appRows.push(...((data || []) as { id: string, app_id: string, name: string | null, owner_org: string }[]))
    }

    const uniqueAppsById = new Map<string, { id: string, app_id: string, name: string | null, owner_org: string }>()
    for (const app of appRows) {
      if (app.id)
        uniqueAppsById.set(app.id, app)
    }

    const options = Array.from(uniqueAppsById.values()).map((app): ApiKeyAppAccessOption => {
      const displayName = app.name || app.app_id
      return {
        appUuid: app.id,
        publicAppId: app.app_id,
        appName: displayName,
        orgId: app.owner_org,
        orgName: getOrgNameById(app.owner_org),
        roleName: directAppRoleById.get(app.id) ?? 'app_admin',
      }
    }).sort((a, b) => a.appName.localeCompare(b.appName))

    cacheAppNames(Array.from(uniqueAppsById.values()))
    channelPermissionAppOptions.value = options
    selectedChannelPermissionAppUuid.value = options[0]?.appUuid ?? ''
  }
  catch (error) {
    console.error('Error loading API key channel permission apps:', error)
    toast.error(t('error-loading-channel-permissions'))
  }
  finally {
    channelPermissionAppsLoading.value = false
  }
}

async function openApiKeyChannelPermissions(key: Database['public']['Tables']['apikeys']['Row']) {
  if (!key.rbac_id)
    return

  selectedApiKeyForChannelPermissions.value = key
  channelPermissionAppOptions.value = []
  selectedChannelPermissionAppUuid.value = ''

  dialogStore.openDialog({
    id: 'apikey-channel-permissions',
    title: t('channel-permissions-title'),
    description: t('channel-permissions-description'),
    size: 'xl',
    buttons: [
      {
        text: t('close'),
        role: 'cancel',
      },
    ],
  })

  await loadApiKeyChannelPermissionApps(key)
}

async function getUserFacingErrorMessage(error: unknown, fallbackMessage: string) {
  if (error && typeof error === 'object' && 'context' in error && error.context instanceof Response) {
    try {
      const payload = await error.context.clone().json() as { message?: string, error?: string, error_description?: string }
      if (typeof payload.message === 'string' && payload.message)
        return payload.message
      if (typeof payload.error_description === 'string' && payload.error_description)
        return payload.error_description
      if (typeof payload.error === 'string' && payload.error)
        return payload.error
    }
    catch {
    }
  }

  if (error instanceof Error && error.message)
    return error.message

  return fallbackMessage
}

async function copyKey(apikey: ApiKeyRow) {
  // Cannot copy hashed keys - they are never stored in plain text
  if (isHashedKey(apikey)) {
    toast.error(t('cannot-copy-secure-key'))
    return
  }

  // List endpoint omits the raw key; load it on demand for plain keys only.
  let key = apikey.key
  if (!key) {
    const { data, error } = await capgo
      .from('apikeys')
      .select('key')
      .eq('id', apikey.id)
      .single()

    if (error || !data?.key) {
      toast.error(t('cannot-copy-key'))
      return
    }
    key = data.key
  }

  try {
    await navigator.clipboard.writeText(key)
    toast.success(t('key-copied'))
  }
  catch (err) {
    console.error('Failed to copy: ', err)
    dialogStore.openDialog({
      title: t('cannot-copy-key'),
      description: key,
      buttons: [
        {
          text: t('ok'),
          role: 'primary',
        },
      ],
    })
    await dialogStore.onDialogDismiss()
  }
}

// Watch for org selection changes to prune app bindings
watch([scopeFilterLabels, currentOrganizationId], () => {
  syncScopeFilters()
  applyCurrentOrganizationDefaultFilter()
}, { immediate: true })

watch(selectedOrgsForCreation, () => {
  syncSelectedOrgRolesById()
  pruneAppBindings()
  ensureSelectedOrgRoleAllowed()
}, { deep: true })

watch(orgRoleOptions, () => {
  ensureSelectedOrgRoleAllowed()
})

watch(appOnlyScope, (isAppOnly) => {
  if (isAppOnly)
    allowOrgCreation.value = false
})

watch(canEnableOrgCreation, (canEnable) => {
  if (!canEnable)
    allowOrgCreation.value = false
})

// Watch for org role changes - clear app bindings if role grants inherited access
watch(selectedOrgRole, (newRole) => {
  if (isHydratingApiKeyEdit.value)
    return

  if (isEditingApiKey.value)
    syncSelectedOrgRolesById(newRole, true)

  if (!appOnlyScope.value && rolesWithInheritedAppAccess.has(newRole))
    pendingAppBindings.value = {}
})

displayStore.NavTitle = t('api-keys')
displayStore.defaultBack = '/apps'
getKeys()
</script>

<template>
  <div>
    <div class="h-full pb-4 overflow-hidden">
      <div class="w-full h-full px-0 pt-2 mx-auto mb-8 overflow-y-auto sm:px-6 lg:px-8 max-w-9xl max-h-fit">
        <div class="flex flex-col">
          <SectionIntro section="apikeys" />
          <section
            v-if="showCliLoginGuidance"
            data-test="cli-login-guidance"
            class="relative mb-4 overflow-hidden rounded-xl border border-primary-500/20 bg-white px-5 py-5 shadow-sm md:px-6 dark:border-primary-500/40 dark:bg-slate-800/60"
          >
            <div class="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
              <div class="flex min-w-0 gap-4">
                <div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary-500/10 text-primary-500 ring-1 ring-primary-500/15 dark:bg-primary-500/25 dark:text-slate-300 dark:ring-primary-500/30">
                  <IconCommandLine class="h-6 w-6" aria-hidden="true" />
                </div>
                <div class="min-w-0">
                  <div class="mb-1.5 flex flex-wrap items-center gap-2">
                    <h2 class="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
                      {{ t('cli-login-guidance-title') }}
                    </h2>
                  </div>
                  <p
                    class="max-w-2xl text-sm leading-6 text-slate-600 dark:text-slate-300"
                    data-test="cli-login-guidance-description"
                  >
                    {{ t(cliLoginGuidanceDescriptionKey) }}
                  </p>
                  <RouterLink to="/mcp" data-test="cli-login-guidance-mcp-link" class="mt-2 inline-block text-sm font-medium text-primary-500 hover:underline dark:text-primary-400">
                    {{ t('cli-login-guidance-mcp-link') }} <IconArrowRight class="inline size-4" />
                  </RouterLink>
                </div>
              </div>

              <button
                type="button"
                class="d-btn flex w-full shrink-0 items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-left transition-colors hover:border-primary-500/40 hover:bg-primary-500/5 focus:ring-2 focus:ring-primary-500/30 focus:ring-offset-2 focus:outline-none lg:w-auto lg:min-w-96 dark:border-slate-600 dark:bg-slate-900 dark:hover:border-primary-500/50 dark:hover:bg-primary-500/10"
                data-test="cli-login-guidance-copy"
                :aria-label="t('copy-command')"
                @click="copyCliLoginCommand"
              >
                <code class="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{{ cliLoginCommand }}</code>
                <span class="flex shrink-0 items-center gap-2 text-xs font-semibold text-primary-500 dark:text-slate-300">
                  <IconClipboard class="h-4 w-4" aria-hidden="true" />
                  {{ t('copy') }}
                </span>
              </button>
            </div>
          </section>

          <div
            class="flex flex-col overflow-hidden overflow-y-auto bg-white md:rounded-xl md:border md:shadow-sm border-slate-200 dark:border-white/10 dark:bg-slate-800/60"
          >
            <DataTable
              v-model:current-page="currentPage"
              add-button-test-id="create-key"
              show-add
              :auto-reload="false"
              :columns="columns"
              :element-list="filteredAndSortedKeys"
              :filter-labels="scopeFilterLabels"
              :filters="scopeFilters"
              filter-text="scope"
              :is-loading="isLoading"
              :total="filteredAndSortedKeys.length"
              :search-placeholder="t('search-api-keys')"
              :search="searchQuery"
              @add="addNewApiKey"
              @update:filters="updateScopeFilters"
              @update:search="searchQuery = $event"
              @reload="getKeys()"
              @reset="refreshData()"
            >
              <template #table-notice>
                <ApiKeyHiddenScopeNotice
                  :hidden-count="hiddenByScopeCount"
                  :is-loading="isLoading"
                  @remove-filter="clearScopeFilters()"
                />
              </template>
            </DataTable>
          </div>
          <p class="px-4 mt-4 text-sm text-slate-500 sm:px-0 dark:text-slate-400">
            {{ t('api-keys-are-used-for-cli-and-public-api') }}:
            <a
              class="inline-flex items-center gap-1 font-medium text-blue-700 rounded-sm hover:underline dark:text-azure-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500"
              href="https://capgo.app/docs/cli/reference/key/"
              target="_blank"
              rel="noopener noreferrer"
              :aria-label="`${t('cli-doc')} (opens in new tab)`"
            >{{ t('cli-doc') }}</a>
            <span class="mx-1" aria-hidden="true">·</span>
            <a
              class="inline-flex items-center gap-1 font-medium text-blue-700 rounded-sm hover:underline dark:text-azure-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500"
              href="https://capgo.app/docs/public-api/api-keys/"
              target="_blank"
              rel="noopener noreferrer"
              :aria-label="`${t('api-doc')} (opens in new tab)`"
            >{{ t('api-doc') }}</a>
          </p>
        </div>
      </div>

      <Teleport to="body">
        <div
          v-if="scopePicker && scopePickerOpen"
          class="fixed inset-0 z-40"
          @click="closeScopePicker"
        />
        <div
          v-if="scopePicker && scopePickerOpen"
          ref="scopePickerPanel"
          class="fixed z-50 flex flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-800"
          :style="{ ...scopePickerStyle, width: `${scopePicker.width}px` }"
          role="dialog"
          :aria-label="scopePicker.title"
        >
          <div class="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-3 py-2 dark:border-slate-700">
            <h2 class="min-w-0 truncate text-sm font-semibold text-slate-800 dark:text-slate-100">
              {{ scopePicker.title }}
            </h2>
            <button
              type="button"
              class="flex size-8 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus:ring-2 focus:ring-cyan-500 focus:outline-none dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-white"
              :aria-label="t('close')"
              @click="closeScopePicker"
            >
              <IconXMark class="size-4" />
            </button>
          </div>
          <div v-if="scopePicker.items.length > 8" class="shrink-0 border-b border-slate-200 p-2 dark:border-slate-700">
            <label for="scope-picker-search" class="sr-only">{{ t('search-scope-items') }}</label>
            <input
              id="scope-picker-search"
              v-model="scopePickerQuery"
              type="search"
              class="min-h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-800 focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/30 focus:outline-none dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              :placeholder="t('search-scope-items')"
              :aria-label="t('search-scope-items')"
            >
          </div>
          <ul class="max-h-80 min-h-0 overflow-y-auto p-2">
            <li v-for="item in filteredScopePickerItems" :key="`${item.type ?? 'item'}-${item.id}`">
              <button
                type="button"
                class="flex min-h-11 w-full items-center rounded-md px-3 py-2 text-left text-sm text-slate-700 transition-colors hover:bg-cyan-50 hover:text-cyan-700 focus:ring-2 focus:ring-cyan-500 focus:outline-none dark:text-slate-200 dark:hover:bg-cyan-500/10 dark:hover:text-cyan-200"
                :class="isScopeItemActive(item) ? 'bg-cyan-50 text-cyan-700 dark:bg-cyan-500/10 dark:text-cyan-200' : ''"
                @click="selectScopeItem(item)"
              >
                <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
              </button>
            </li>
          </ul>
          <div
            v-if="filteredScopePickerItems.length === 0"
            class="px-4 py-6 text-center text-sm text-slate-500 dark:text-slate-400"
          >
            {{ t('no_elements_found') }}
          </div>
        </div>
      </Teleport>

      <!-- Teleport Content for Add/Edit Key Modal -->
      <Teleport v-if="dialogStore.showDialog && (dialogStore.dialogOptions?.title === t('alert-add-new-key') || dialogStore.dialogOptions?.title === t('edit-api-key'))" defer to="#dialog-v2-content">
        <div class="space-y-6">
          <!-- API Key Name -->
          <!-- The dialog autofocuses this field. Showing "required" on blur would push the -->
          <!-- form down between mousedown and mouseup and swallow the first click below it. -->
          <div>
            <FormField
              v-model="newApiKeyName"
              type="text"
              data-test="create-key-name"
              :label="t('name')"
              :placeholder="t('type-new-name')"
              :errors="newApiKeyNameErrors"
              validation-visibility="dirty"
            />
          </div>

          <p v-if="bindingsLocked" data-test="edit-key-bindings-locked" class="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-300">
            {{ t('api-key-bindings-locked') }}
          </p>
          <!-- Native fieldset: disables every scope/access control at once -->
          <fieldset :disabled="bindingsLocked" class="min-w-0 space-y-6">
            <!-- Organizations Selection (all checked by default) -->
            <div>
              <h3 class="mb-2 text-sm font-semibold uppercase text-slate-500">
                {{ t(appOnlyScope ? 'api-key-selected-apps-only-org-filter' : 'organizations') }}
              </h3>
              <p v-if="appOnlyScope" class="mb-2 text-sm text-slate-500">
                {{ t('api-key-selected-apps-only-org-filter-description') }}
              </p>
              <div class="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
                <div class="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-white/[0.03]">
                  <input
                    v-model="orgSearch"
                    type="search"
                    :placeholder="t('search-organizations')"
                    :aria-label="t('search-organizations')"
                    class="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-600 dark:bg-slate-800"
                  >
                  <span data-test="create-key-org-count" class="shrink-0 text-xs font-medium text-slate-500 dark:text-slate-400">
                    {{ selectedOrgsForCreation.length }} {{ t('selected') }}
                  </span>
                </div>
                <div class="max-h-60 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-700/60">
                  <label
                    v-for="org in visibleOrgsForCreation"
                    :key="org.gid"
                    class="relative flex items-center gap-3 px-3 py-2.5 transition-colors"
                    :class="!canSelectOrgForKey(org.gid)
                      ? 'cursor-not-allowed opacity-60'
                      : selectedOrgsForCreation.includes(org.gid)
                        ? 'cursor-pointer bg-azure-50 dark:bg-azure-500/10'
                        : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-white/5'"
                  >
                    <input
                      type="checkbox"
                      data-test="create-key-org-checkbox"
                      :data-org-id="org.gid"
                      class="peer absolute inset-0 size-full cursor-[inherit] opacity-0"
                      :checked="selectedOrgsForCreation.includes(org.gid)"
                      :disabled="!canSelectOrgForKey(org.gid)"
                      @change="toggleOrgSelection(org.gid)"
                    >
                    <span
                      class="flex size-5 shrink-0 peer-focus-visible:ring-2 peer-focus-visible:ring-azure-500 peer-focus-visible:ring-offset-2 dark:peer-focus-visible:ring-offset-slate-800 items-center justify-center rounded-md border transition-colors"
                      :class="selectedOrgsForCreation.includes(org.gid) ? 'border-azure-500 bg-azure-500 text-white' : 'border-slate-300 bg-white dark:border-slate-600 dark:bg-transparent'"
                      aria-hidden="true"
                    >
                      <IconCheck v-if="selectedOrgsForCreation.includes(org.gid)" class="size-3.5" />
                    </span>
                    <span class="flex size-7 shrink-0 items-center justify-center rounded-md bg-slate-200 text-xs font-semibold text-slate-600 dark:bg-slate-700 dark:text-slate-200" aria-hidden="true">
                      {{ getInitials(org.name) }}
                    </span>
                    <span class="flex-1 truncate text-sm font-medium text-slate-800 dark:text-white">{{ org.name }}</span>
                    <span v-if="!canSelectOrgForKey(org.gid)" class="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500 dark:bg-white/5 dark:text-slate-400">
                      {{ t('cannot-manage-org-api-keys') }}
                    </span>
                  </label>
                </div>
              </div>
            </div>

            <!-- Access scope: whole organization or selected apps only -->
            <div>
              <h3 class="mb-2 text-sm font-semibold uppercase text-slate-500">
                {{ t('api-key-access-scope') }}
              </h3>
              <div role="radiogroup" :aria-label="t('api-key-access-scope')" class="grid gap-3 sm:grid-cols-2">
                <label
                  v-for="option in apiKeyScopeOptions"
                  :key="option.value ? 'apps' : 'org'"
                  class="relative flex gap-3 rounded-lg border p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-azure-500"
                  :class="[
                    appOnlyScope === option.value
                      ? 'border-azure-500 bg-azure-50 ring-1 ring-azure-500/40 dark:bg-azure-500/10'
                      : 'border-slate-200 bg-white hover:border-azure-300 dark:border-slate-700 dark:bg-transparent dark:hover:border-azure-500/50',
                    option.disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer',
                  ]"
                >
                  <input
                    v-model="appOnlyScope"
                    type="radio"
                    name="create-key-scope"
                    class="absolute inset-0 size-full cursor-[inherit] opacity-0"
                    :value="option.value"
                    :disabled="option.disabled"
                    :data-test="option.value ? 'create-key-app-only-scope' : 'create-key-org-scope'"
                  >
                  <component :is="option.icon" class="mt-0.5 size-5 shrink-0" :class="appOnlyScope === option.value ? 'text-azure-500' : 'text-slate-400'" aria-hidden="true" />
                  <span class="min-w-0">
                    <span class="block text-sm font-medium text-slate-800 dark:text-white">{{ option.label }}</span>
                    <span class="mt-1 block text-sm text-slate-500 dark:text-slate-400">{{ option.description }}</span>
                  </span>
                  <IconCheck v-if="appOnlyScope === option.value" class="absolute right-3 top-3 size-4 text-azure-500" aria-hidden="true" />
                </label>
              </div>
            </div>

            <!-- Organization Role -->
            <div v-if="!appOnlyScope">
              <h3 class="mb-2 text-sm font-semibold uppercase text-slate-500">
                {{ t('role') }}
              </h3>
              <p class="mb-3 text-sm text-slate-500">
                {{ t('select-user-role') }}
              </p>
              <div role="radiogroup" :aria-label="t('role')" class="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 dark:divide-slate-700/60 dark:border-slate-700">
                <div
                  v-for="role in orgRoleOptions"
                  :key="role.id"
                  class="flex items-center gap-3 px-3 py-2.5 transition-colors"
                  :class="selectedOrgRole === role.name ? 'bg-azure-50 dark:bg-azure-500/10' : 'hover:bg-slate-50 dark:hover:bg-white/5'"
                >
                  <label class="relative flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                    <input
                      v-model="selectedOrgRole"
                      type="radio"
                      :data-test="`create-key-org-role-${role.name}`"
                      class="peer absolute inset-0 size-full cursor-pointer opacity-0"
                      name="create-org-role"
                      :value="role.name"
                    >
                    <span
                      class="flex size-5 shrink-0 peer-focus-visible:ring-2 peer-focus-visible:ring-azure-500 peer-focus-visible:ring-offset-2 dark:peer-focus-visible:ring-offset-slate-800 items-center justify-center rounded-full border-2 transition-colors"
                      :class="selectedOrgRole === role.name ? 'border-azure-500' : 'border-slate-300 dark:border-slate-600'"
                      aria-hidden="true"
                    >
                      <span v-if="selectedOrgRole === role.name" class="size-2.5 rounded-full bg-azure-500" />
                    </span>
                    <span class="text-sm font-medium text-slate-800 dark:text-white">{{ role.description }}</span>
                  </label>
                  <RoleCapabilitiesHint :role-name="role.name" />
                </div>
              </div>
            </div>

            <!-- Global organization permissions -->
            <div v-if="!appOnlyScope && !hideOrgCreationPermission" class="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-white/[0.03]">
              <label class="relative flex items-start gap-3" :class="canEnableOrgCreation ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'">
                <input
                  v-model="allowOrgCreation"
                  type="checkbox"
                  data-test="create-key-org-create-permission"
                  class="peer absolute inset-0 size-full cursor-[inherit] opacity-0"
                  :disabled="!canEnableOrgCreation"
                >
                <span
                  class="flex size-5 shrink-0 peer-focus-visible:ring-2 peer-focus-visible:ring-azure-500 peer-focus-visible:ring-offset-2 dark:peer-focus-visible:ring-offset-slate-800 items-center justify-center rounded-md border transition-colors mt-0.5"
                  :class="allowOrgCreation ? 'border-azure-500 bg-azure-500 text-white' : 'border-slate-300 bg-white dark:border-slate-600 dark:bg-transparent'"
                  aria-hidden="true"
                >
                  <IconCheck v-if="allowOrgCreation" class="size-3.5" />
                </span>
                <span>
                  <span class="block text-sm font-medium text-slate-800 dark:text-white">
                    {{ t('allow-api-key-create-organizations') }}
                  </span>
                  <span class="mt-1 block text-sm text-slate-500 dark:text-slate-400">
                    {{ t(canEnableOrgCreation ? 'allow-api-key-create-organizations-description' : 'allow-api-key-create-organizations-requires-admin') }}
                  </span>
                </span>
              </label>
            </div>

            <!-- App Access Control -->
            <div v-if="showAppAccessInModal">
              <h3 class="mb-2 text-sm font-semibold uppercase text-slate-500">
                {{ t('app-access-control') }}
              </h3>
              <p class="mb-3 text-sm text-slate-500">
                {{ t(appOnlyScope ? 'api-key-selected-apps-only-app-access' : 'app-access-member-only') }}
              </p>

              <div v-if="appsForAccessList.length === 0" class="rounded-lg border border-dashed border-slate-300 py-6 text-center text-sm text-slate-500 dark:border-slate-600">
                {{ t('no-apps') }}
              </div>
              <div v-else class="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
                <div class="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-white/[0.03]">
                  <input
                    v-model="appSearch"
                    type="search"
                    :placeholder="t('search-apps')"
                    :aria-label="t('search-apps')"
                    class="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-600 dark:bg-slate-800"
                  >
                  <span class="shrink-0 text-xs font-medium text-slate-500 dark:text-slate-400">
                    {{ selectedAppIds.length }} {{ t('selected') }}
                  </span>
                </div>
                <div class="max-h-72 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-700/60">
                  <div
                    v-for="app in visibleAppsForAccessList"
                    :key="app.id"
                    :data-test="app.id in pendingAppBindings ? 'create-key-selected-app' : 'create-key-app-row'"
                    class="flex items-center gap-3 px-3 py-2.5 transition-colors"
                    :class="app.id in pendingAppBindings ? 'bg-azure-50 dark:bg-azure-500/10' : 'hover:bg-slate-50 dark:hover:bg-white/5'"
                  >
                    <label class="relative flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                      <input
                        type="checkbox"
                        data-test="create-key-app-checkbox"
                        :data-app-id="app.id"
                        class="peer absolute inset-0 size-full cursor-pointer opacity-0"
                        :checked="app.id in pendingAppBindings"
                        @change="toggleApp(app.id)"
                      >
                      <span
                        class="flex size-5 shrink-0 peer-focus-visible:ring-2 peer-focus-visible:ring-azure-500 peer-focus-visible:ring-offset-2 dark:peer-focus-visible:ring-offset-slate-800 items-center justify-center rounded-md border transition-colors"
                        :class="app.id in pendingAppBindings ? 'border-azure-500 bg-azure-500 text-white' : 'border-slate-300 bg-white dark:border-slate-600 dark:bg-transparent'"
                        aria-hidden="true"
                      >
                        <IconCheck v-if="app.id in pendingAppBindings" class="size-3.5" />
                      </span>
                      <span class="flex size-7 shrink-0 items-center justify-center rounded-md bg-slate-200 text-xs font-semibold text-slate-600 dark:bg-slate-700 dark:text-slate-200" aria-hidden="true">
                        {{ getInitials(app.name || app.app_id) }}
                      </span>
                      <span class="min-w-0">
                        <span class="block truncate text-sm font-medium text-slate-800 dark:text-white">{{ app.name || app.app_id }}</span>
                        <span class="block truncate text-xs text-slate-500">{{ app.app_id }} · {{ getOrgNameById(app.owner_org) }}</span>
                      </span>
                    </label>
                    <template v-if="app.id in pendingAppBindings">
                      <select
                        :id="`create-key-app-role-${app.id}`"
                        data-test="create-key-app-role-select"
                        :aria-label="t('select-role')"
                        class="d-select d-select-sm d-select-bordered w-40 shrink-0"
                        :class="{ 'd-select-error': !pendingAppBindings[app.id] }"
                        :value="pendingAppBindings[app.id] || ''"
                        @change="onAppRoleChange(app.id, $event)"
                      >
                        <option value="" disabled>
                          {{ t('select-role') }}
                        </option>
                        <option
                          v-for="role in appRoleOptionsFor(app.id)"
                          :key="role.id"
                          :value="role.name"
                        >
                          {{ role.description }}
                        </option>
                      </select>
                      <RoleCapabilitiesHint
                        v-if="pendingAppBindings[app.id]"
                        :role-name="pendingAppBindings[app.id]"
                      />
                    </template>
                  </div>
                </div>
              </div>
            </div>
          </fieldset>

          <!-- Set Expiration Date -->
          <label class="relative flex w-fit cursor-pointer items-center gap-3">
            <input
              id="set-expiration"
              v-model="setExpirationCheckbox"
              type="checkbox"
              class="peer absolute inset-0 size-full cursor-pointer opacity-0"
            >
            <span
              class="flex size-5 shrink-0 peer-focus-visible:ring-2 peer-focus-visible:ring-azure-500 peer-focus-visible:ring-offset-2 dark:peer-focus-visible:ring-offset-slate-800 items-center justify-center rounded-md border transition-colors"
              :class="setExpirationCheckbox ? 'border-azure-500 bg-azure-500 text-white' : 'border-slate-300 bg-white dark:border-slate-600 dark:bg-transparent'"
              aria-hidden="true"
            >
              <IconCheck v-if="setExpirationCheckbox" class="size-3.5" />
            </span>
            <span class="text-sm text-slate-800 dark:text-white">{{ t('set-expiration-date') }}</span>
          </label>
          <div v-if="setExpirationCheckbox" class="pl-8">
            <label class="block mb-2 text-sm font-medium text-gray-700 dark:text-gray-200">
              {{ t('expiration-date') }}
            </label>
            <VueDatePicker
              v-model="expirationDate"
              :min-date="minExpirationDate"
              :enable-time-picker="false"
              :time-picker-inline="false"
              :time-picker="false"
              :time-config="{ enableTimePicker: false }"
              :dark="isDark"
              teleport="body"
              :auto-apply="true"
              hide-input-icon
              :action-row="{ showCancel: false, showSelect: false, showNow: false, showPreview: false }"
              :placeholder="t('select-expiration-date')"
              :ui="{ menu: 'apikey-datepicker-menu' }"
            >
              <template #trigger>
                <button
                  type="button"
                  class="flex items-center w-full gap-2 px-3 py-2 text-sm text-left transition-colors bg-white border border-gray-300 rounded-md dark:text-white dark:bg-gray-800 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700 focus:ring-2 focus:ring-primary-500 focus:outline-none"
                >
                  <IconCalendar class="w-4 h-4 text-gray-500 dark:text-gray-400" />
                  <span :class="expirationDate ? 'text-gray-900 dark:text-white' : 'text-gray-500 dark:text-gray-400'">
                    {{ expirationDate ? formatLocalDate(expirationDate) : t('select-expiration-date') }}
                  </span>
                </button>
              </template>
              <template v-for="(icon, slot) in datePickerIcons" #[slot] :key="slot">
                <component :is="icon" class="size-4" />
              </template>
            </VueDatePicker>
          </div>
        </div>
      </Teleport>

      <!-- One-time API key reveal: the whole box copies the key -->
      <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === 'api-key-secret'" defer to="#dialog-v2-content">
        <button
          type="button"
          data-test="api-key-secret-copy"
          class="group w-full cursor-pointer rounded-xl border-2 p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500"
          :class="revealedApiKeyCopied
            ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-500/10'
            : 'border-dashed border-azure-300 bg-azure-50 hover:border-solid hover:border-azure-500 hover:bg-azure-100 dark:border-azure-500/40 dark:bg-azure-500/10 dark:hover:border-azure-400 dark:hover:bg-azure-500/20'"
          :aria-label="t('copy-api-key')"
          @click="copyRevealedApiKey"
        >
          <span class="flex items-center justify-between gap-3">
            <span class="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{{ t('your-api-key') }}</span>
            <span
              class="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors"
              :class="revealedApiKeyCopied
                ? 'bg-emerald-500 text-white'
                : 'bg-white text-azure-600 shadow-sm group-hover:bg-azure-500 group-hover:text-white dark:bg-slate-800 dark:text-azure-300'"
            >
              <IconCheck v-if="revealedApiKeyCopied" class="size-3.5" aria-hidden="true" />
              <IconCopy v-else class="size-3.5" aria-hidden="true" />
              {{ revealedApiKeyCopied ? t('copied') : t('click-to-copy') }}
            </span>
          </span>
          <!-- Buttons are unselectable app-wide; keep the key selectable in case clipboard access is denied. -->
          <code class="mt-3 block select-all break-all font-mono text-base text-slate-900 [-webkit-touch-callout:default] dark:text-white">{{ revealedApiKey }}</code>
        </button>
      </Teleport>

      <!-- Teleport Content for API Key Channel Permissions -->
      <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === 'apikey-channel-permissions'" defer to="#dialog-v2-content">
        <div class="space-y-4">
          <div v-if="channelPermissionAppsLoading" class="py-6 text-sm text-gray-500">
            {{ t('loading') }}...
          </div>
          <div v-else-if="channelPermissionAppOptions.length === 0" class="py-6 text-sm text-gray-500">
            {{ t('app-access-none') }}
          </div>
          <template v-else-if="selectedApiKeyForChannelPermissions?.rbac_id && selectedChannelPermissionApp">
            <div>
              <label for="apikey-channel-permissions-app-select" class="block mb-2 text-sm font-medium text-gray-700 dark:text-gray-200">
                {{ t('app') }}
              </label>
              <select
                id="apikey-channel-permissions-app-select"
                v-model="selectedChannelPermissionAppUuid"
                :aria-label="t('app')"
                class="w-full d-select d-select-bordered"
                data-test="apikey-channel-permissions-app-select"
              >
                <option
                  v-for="app in channelPermissionAppOptions"
                  :key="app.appUuid"
                  :value="app.appUuid"
                >
                  {{ app.appName }} · {{ getRoleDisplayName(app.roleName) }} · {{ app.orgName }}
                </option>
              </select>
            </div>

            <ChannelPermissionOverridesPanel
              :app-id="selectedChannelPermissionApp.publicAppId"
              principal-type="apikey"
              :principal-id="selectedApiKeyForChannelPermissions.rbac_id"
              :principal-name="selectedApiKeyForChannelPermissions.name || hideString(selectedApiKeyForChannelPermissions.key)"
              :role-name="selectedChannelPermissionApp.roleName"
            />
          </template>
        </div>
      </Teleport>
    </div>
  </div>
</template>

<route lang="yaml">
path: /apikeys
</route>
