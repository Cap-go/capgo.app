<script setup lang="ts">
import type { Ref } from 'vue'
import type { Tab, TableColumn } from '~/components/comp_def'
import type { SsoManagedAccess } from '~/services/ssoManaged'
import { computedAsync, until } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, h, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import DataTable from '~/components/DataTable.vue'
import EmptyState from '~/components/EmptyState.vue'
import RoleCapabilitiesHint from '~/components/forms/RoleCapabilitiesHint.vue'
import SearchInput from '~/components/forms/SearchInput.vue'
import PageHeader from '~/components/PageHeader.vue'
import GroupFields from '~/components/TableSearchContainer'
import IconArrowLeft from '~/icons/arrow-left.svg?component'
import IconLock from '~/icons/lock.svg?component'
import IconPlus from '~/icons/plus.svg?component'
import IconTrash from '~/icons/trash.svg?component'
import IconUsers from '~/icons/users.svg?component'
import { getCapgoApiErrorName, invokeCapgoApi } from '~/services/capgoApi'
import { useConsole } from '~/services/console'
import { assertRoleBindingWritten, groupAppBindingsReplaced, hasConcurrentGroupBindingDrift, hasSuspendedEdit, isSameAppGrant, RoleBindingConflictError, shouldMarkGroupBindingsStale, suspendedAppEditLost, syncGroupAppBindingChanges } from '~/services/groupAppBindingSync'
import { checkPermissions } from '~/services/permissions'
import { fetchSsoManagedAccess } from '~/services/ssoManaged'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { getRbacRoleI18nKey, useOrganizationStore } from '~/stores/organization'

interface Group {
  id: string
  org_id: string
  name: string
  description: string | null
  created_at: string
}

interface Role {
  id: string
  name: string
  scope_type: string
  description: string | null
  priority_rank: number
}

interface RoleBinding {
  id: string
  principal_type: string
  principal_id: string
  role_id: string
  role_name: string
  stale: boolean
  suspendedRole?: string | null
  scope_type: string
  app_id: string | null
}

interface OrgApp {
  id: string
  app_id: string
  name: string | null
}

interface OrgMember {
  user_id: string
  email: string
  is_invite?: boolean
  is_tmp?: boolean
}

interface GroupMember {
  user_id: string
  email: string
}

interface RoleOption {
  id: string
  name: string
  description: string
}

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const capgo = useConsole()
const main = useMainStore()
const organizationStore = useOrganizationStore()
const { currentOrganization } = storeToRefs(organizationStore)
const displayStore = useDisplayStore()
const dialogStore = useDialogV2Store()

const groupId = computed(() => (route.params as { id: string }).id)
const isCreateMode = computed(() => groupId.value === 'new')

const canShow = computed(() =>
  !!currentOrganization.value?.gid,
)

const isPermissionLoading = ref(false)
const canManage = computedAsync(async () => {
  if (!currentOrganization.value?.gid)
    return false
  return await checkPermissions('org.update_user_roles', { orgId: currentOrganization.value.gid })
}, false, { evaluating: isPermissionLoading })

const isLoading = ref(false)
// Save and member changes keep separate busy flags, so one finishing never
// re-enables the other's controls while it is still running.
const isSaving = ref(false)
const isUpdatingMembers = ref(false)
// Set when bindings changed under a save and could not be reloaded: Save then
// only reloads them, so a retry never diffs against a stale form.
const bindingsStale = ref(false)
const staleLookupFailed = ref(false)
// The lookup failed and some app role could not be verified: the app editor stays closed.
const appBindingsUnresolved = ref(false)
// The operator changed the app selections, which a reload must not drop.
const unsavedAppEdits = ref(false)
const showAppDropdown = ref(false)
let loadGeneration = 0

interface SaveTarget {
  id: string
  org_id: string
}

const group = ref<Group | null>(null)
const editName = ref('')
const editDescription = ref('')
// GroupFields renders both inputs separately. Only a change in validity needs to update the page.
const canSave = computed(() => !isSaving.value && !!editName.value.trim())

const roles = ref<Role[]>([])
const roleBindings = ref<RoleBinding[]>([])
const apps = ref<OrgApp[]>([])
const orgMembers = ref<OrgMember[]>([])
const groupMembers = ref<GroupMember[]>([])
const membersUnavailable = ref(false)
const retryingMembers = ref(false)

const selectedOrgRole = ref('')
const selectedMemberIds = ref<string[]>([])
const modalMemberSearch = ref('')

// Pending app bindings: appId → roleName (tracks unsaved changes)
const pendingAppBindings = ref<Record<string, string>>({})

const activeSection = ref('access')

// Member DataTable state
const memberSearch = ref('')
const memberCurrentPage = ref(1)
const memberColumns: Ref<TableColumn[]> = ref<TableColumn[]>([])

const sectionTabs = computed<Tab[]>(() => {
  const tabs: Tab[] = [
    { label: 'app-access-control', key: 'access', icon: IconLock },
  ]
  if (!isCreateMode.value)
    tabs.push({ label: 'members', key: 'members', icon: IconUsers })
  return tabs
})

const orgRoles = computed(() => roles.value.filter((role: Role) => role.scope_type === 'org'))
const appRoles = computed(() => roles.value.filter((role: Role) => role.scope_type === 'app'))

const appById = computed(() => new Map(apps.value.map((app: OrgApp) => [app.id, app])))

const groupBindings = computed(() =>
  roleBindings.value.filter((b: RoleBinding) => b.principal_type === 'group' && b.principal_id === (group.value?.id ?? groupId.value)),
)

const groupOrgBinding = computed(() =>
  groupBindings.value.find((b: RoleBinding) => b.scope_type === 'org'),
)

const staleBindings = computed(() => groupBindings.value.filter(binding => binding.stale))
const staleSearch = ref('')
const filteredStaleBindings = computed(() => {
  const search = staleSearch.value.trim().toLowerCase()
  return staleBindings.value.filter(binding =>
    !search || [getRoleDisplayName(binding.role_name), binding.scope_type, binding.id].some(value => value.toLowerCase().includes(search)),
  )
})
const staleColumns = computed<TableColumn<RoleBinding>[]>(() => [
  {
    key: 'role_name',
    label: t('role'),
    head: true,
    mobile: true,
    renderFunction: binding => [
      h('div', `${getRoleDisplayName(binding.role_name)} · ${binding.scope_type}`),
      h('div', { class: 'break-all whitespace-normal font-mono text-xs text-slate-500' }, binding.id),
    ],
  },
  {
    key: 'actions',
    label: t('actions'),
    mobile: true,
    actions: [{
      icon: IconTrash,
      title: t('remove'),
      testId: binding => `remove-stale-${binding.id}`,
      disabled: () => isSaving.value,
      onClick: removeStaleBinding,
    }],
  },
])

const groupAppBindings = computed(() =>
  groupBindings.value.filter((b: RoleBinding) => b.scope_type === 'app' && !!b.app_id && !b.stale),
)

const ssoManaged = ref<SsoManagedAccess>(new Map())

// The SSO role mapping owns the membership of SSO members in the groups it maps.
function isSsoManagedMember(userId: string) {
  return !!group.value && !!ssoManaged.value.get(userId)?.groupIds.has(group.value.id)
}

const availableMembersToAdd = computed(() => {
  const alreadyInGroup = new Set(groupMembers.value.map((m: GroupMember) => m.user_id))
  return orgMembers.value.filter((m: OrgMember) => !alreadyInGroup.has(m.user_id) && !isSsoManagedMember(m.user_id))
})

const orgRoleOptions = computed<RoleOption[]>(() =>
  orgRoles.value
    .filter((role: Role) => role.name !== 'org_super_admin')
    .map((role: Role) => ({
      id: role.id,
      name: role.name,
      description: getRoleDisplayName(role.name),
    })),
)

const appRoleOptions = computed<RoleOption[]>(() =>
  appRoles.value.map((role: Role) => ({
    id: role.id,
    name: role.name,
    description: getRoleDisplayName(role.name),
  })),
)

const rolesWithInheritedAppAccess = new Set(['org_admin', 'org_super_admin'])
const showAppAccessForm = computed(() => !!selectedOrgRole.value && !rolesWithInheritedAppAccess.has(selectedOrgRole.value))

const selectedAppIds = computed(() => Object.keys(pendingAppBindings.value))

const filteredAvailableMembers = computed(() => {
  if (!modalMemberSearch.value)
    return availableMembersToAdd.value
  const q = modalMemberSearch.value.toLowerCase()
  return availableMembersToAdd.value.filter((m: OrgMember) => m.email.toLowerCase().includes(q))
})

const filteredGroupMembers = computed(() => {
  if (!memberSearch.value)
    return groupMembers.value
  const q = memberSearch.value.toLowerCase()
  return groupMembers.value.filter((m: GroupMember) => m.email.toLowerCase().includes(q))
})

const memberDynamicColumns = computed<TableColumn[]>(() => [
  { key: 'email', label: t('email'), head: true, mobile: true, sortable: true },
  {
    key: 'actions',
    label: t('actions'),
    mobile: true,
    actions: [
      {
        icon: IconTrash,
        title: (member: GroupMember) => isSsoManagedMember(member.user_id) ? t('sso-managed-role') : t('remove'),
        disabled: (member: GroupMember) => isSsoManagedMember(member.user_id),
        onClick: (member: GroupMember) => removeMemberFromGroup(member.user_id),
      },
    ],
  },
])

watch(memberDynamicColumns, (cols: TableColumn[]) => {
  memberColumns.value = cols
}, { immediate: true })

const GROUP_MEMBER_PERMISSION_MESSAGES = new Set([
  'This group has a role binding whose scope no longer exists in this organization. Remove the role on the group page before adding members.',
  'Cannot assign a role whose permissions exceed your own',
])
const UUID_REGEX = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i

watch(groupId, async (id: string) => {
  staleSearch.value = ''
  staleLookupFailed.value = false
  appBindingsUnresolved.value = false
  unsavedAppEdits.value = false
  if (!id)
    return
  if (id === 'new') {
    const generation = ++loadGeneration
    group.value = null
    editName.value = ''
    editDescription.value = ''
    selectedOrgRole.value = ''
    pendingAppBindings.value = {}
    roleBindings.value = []
    orgMembers.value = []
    groupMembers.value = []
    ssoManaged.value = new Map()
    displayStore.NavTitle = t('create-group')
    isLoading.value = true
    try {
      if (!currentOrganization.value)
        await organizationStore.dedupFetchOrganizations()
      if (generation !== loadGeneration)
        return
      const orgId = currentOrganization.value?.gid
      await Promise.all([
        fetchRoles(generation),
        fetchApps(orgId, generation),
      ])
    }
    catch (error) {
      if (generation !== loadGeneration)
        return
      console.error('Error loading group creation data:', error)
      toast.error(t('error-loading-group-data'))
    }
    finally {
      if (generation === loadGeneration)
        isLoading.value = false
    }
  }
  else if (UUID_REGEX.test(id)) {
    await loadAll(id)
  }
  else {
    loadGeneration += 1
    isLoading.value = false
    group.value = null
    editName.value = ''
    editDescription.value = ''
    selectedOrgRole.value = ''
    pendingAppBindings.value = {}
    displayStore.NavTitle = t('groups')
    toast.error(t('invalid-group-id'))
  }
}, { immediate: true })

async function loadAll(targetGroupId = groupId.value) {
  retryingMembers.value = false
  membersUnavailable.value = false
  const generation = ++loadGeneration
  isLoading.value = true
  try {
    if (!currentOrganization.value)
      await organizationStore.dedupFetchOrganizations()
    if (generation !== loadGeneration)
      return

    const loadedGroup = await fetchGroup(targetGroupId, generation)
    if (generation !== loadGeneration)
      return

    const orgId = loadedGroup?.org_id ?? currentOrganization.value?.gid
    const [memberIds] = await Promise.all([
      // A membership failure must not unlock the editor before the new roles arrive.
      fetchGroupMemberIds(loadedGroup?.id).catch((error) => {
        if (generation === loadGeneration) {
          console.error('Error loading group members:', error)
          toast.error(t('error-loading-group-data'))
        }
        return null
      }),
      fetchRoles(generation),
      fetchRoleBindings(orgId, targetGroupId, generation),
      fetchApps(orgId, generation),
      fetchOrgMembers(orgId, generation),
      orgId
        ? fetchSsoManagedAccess(orgId).then((managed) => {
            if (generation === loadGeneration)
              ssoManaged.value = managed
          })
        : Promise.resolve().then(() => {
            if (generation === loadGeneration)
              ssoManaged.value = new Map()
          }),
    ])
    if (generation !== loadGeneration)
      return

    membersUnavailable.value = memberIds === null
    if (memberIds)
      applyGroupMembers(memberIds)
    else
      groupMembers.value = []
  }
  catch (error) {
    if (generation !== loadGeneration)
      return
    // Never expose partial role selections or the previous group after a failed switch.
    group.value = null
    console.error('Error loading group data:', error)
    toast.error(t('error-loading-group-data'))
  }
  finally {
    if (generation === loadGeneration)
      isLoading.value = false
  }
}

async function fetchGroup(targetGroupId = groupId.value, generation?: number): Promise<Group | null> {
  const { data, error } = await capgo
    .from('groups')
    .select('id, org_id, name, description, created_at')
    .eq('id', targetGroupId)
    .single()

  if (error)
    throw error

  if (generation !== undefined && generation !== loadGeneration)
    return null

  const loadedGroup = data as Group
  group.value = loadedGroup
  editName.value = loadedGroup.name
  editDescription.value = loadedGroup.description ?? ''
  displayStore.NavTitle = loadedGroup.name
  displayStore.setGroupName(loadedGroup.id, loadedGroup.name)
  return loadedGroup
}

async function fetchRoles(generation?: number) {
  const { data, error } = await capgo
    .from('roles')
    .select('id, name, scope_type, description, priority_rank')
    .eq('is_assignable', true)
    .in('scope_type', ['org', 'app'])
    .order('priority_rank', { ascending: false })

  if (error)
    throw error

  if (generation !== undefined && generation !== loadGeneration)
    return

  roles.value = (data || []) as Role[]
}

async function staleBindingIds(id: string) {
  const { data, error } = await invokeCapgoApi<string[]>(`private/groups/${id}/stale-bindings`, { method: 'GET' })
  if (error)
    throw error
  return new Set(data)
}

// Suspends the pending role of an app binding that became stale, and restores it
// when the binding is live again, so Save never takes it for a removal.
function setBindingStale(binding: RoleBinding, stale: boolean) {
  const wasStale = binding.stale
  binding.stale = stale
  if (binding.scope_type !== 'app' || !binding.app_id || wasStale === stale)
    return

  if (stale) {
    // null records an explicit removal. Initially stale roles have no pending edit.
    binding.suspendedRole = pendingAppBindings.value[binding.app_id] ?? null
    delete pendingAppBindings.value[binding.app_id]
  }
  else {
    if (binding.suspendedRole !== null)
      pendingAppBindings.value[binding.app_id] ??= binding.suspendedRole ?? binding.role_name
    if (hasSuspendedEdit(binding))
      unsavedAppEdits.value = true
  }
}

let staleRefreshSequence = 0
async function refreshStaleBindings() {
  const sequence = ++staleRefreshSequence
  const bindings = roleBindings.value
  try {
    const stale = await staleBindingIds(groupId.value)
    // A running save works from a snapshot: an edit restored under it would be
    // dropped by its reload. That reload replaces these bindings and this result.
    await until(isSaving).toBe(false)
    if (sequence === staleRefreshSequence && bindings === roleBindings.value) {
      for (const binding of bindings)
        setBindingStale(binding, stale.has(binding.id))
    }
  }
  catch (error) {
    if (sequence !== staleRefreshSequence || bindings !== roleBindings.value)
      return
    console.error('Error refreshing stale group bindings:', error)
    toast.error(t('group-bindings-refresh-failed'))
  }
}

async function removeStaleBinding(binding: RoleBinding) {
  if (isSaving.value)
    return
  const generation = loadGeneration
  dialogStore.openDialog({
    title: t('remove-role'),
    description: t('remove-stale-group-role', { role: getRoleDisplayName(binding.role_name), id: binding.id }),
    buttons: [
      { text: t('button-cancel'), role: 'cancel' },
      { text: t('remove'), role: 'danger' },
    ],
  })
  const canceled = await dialogStore.onDialogDismiss()
  if (canceled || dialogStore.lastButtonRole !== 'danger' || generation !== loadGeneration || isSaving.value)
    return

  isSaving.value = true
  try {
    const stale = await staleBindingIds(binding.principal_id)
    if (generation !== loadGeneration)
      return
    if (!stale.has(binding.id)) {
      await reloadAfterRefusedRemoval(binding)
      return
    }
    // A server without this path refuses the request instead of deleting a live grant.
    const { error } = await invokeCapgoApi(`private/role_bindings/${binding.id}/stale`, { method: 'DELETE' })
    if (error)
      throw error
    if (generation === loadGeneration) {
      roleBindings.value = roleBindings.value.filter(row => row.id !== binding.id)
      // A refresh can have restored the selection meanwhile: Save would insert the role again.
      if (binding.scope_type === 'app' && binding.app_id)
        delete pendingAppBindings.value[binding.app_id]
      toast.success(t('role-removed'))
    }
  }
  catch (error) {
    // The scope can come back, or the binding expire, between the recheck and the delete.
    const notStale = await getCapgoApiErrorName(error) === 'role_binding_not_stale'
    if (generation !== loadGeneration)
      return
    if (notStale)
      await reloadAfterRefusedRemoval(binding)
    else
      toast.error(t('error-removing-role'))
  }
  finally {
    isSaving.value = false
  }
}

async function reloadAfterRefusedRemoval(binding: RoleBinding) {
  if (!group.value)
    return
  const target: SaveTarget = { id: group.value.id, org_id: group.value.org_id }
  const generation = loadGeneration
  const refreshed = await reloadBindings(target, async () => {
    // The app can have come back to this organization since the page loaded.
    if (binding.scope_type === 'app')
      await fetchApps(target.org_id, generation)
  })
  if (refreshed && generation === loadGeneration)
    toast.warning(t('group-bindings-changed-refreshed'))
}

// Without the stale lookup, an app role is still known to be live when this
// organization owns its app.
async function ownsEveryApp(orgId: string, appIds: string[]) {
  if (!appIds.length)
    return true
  const { data, error } = await capgo
    .from('apps')
    .select('id')
    .eq('owner_org', orgId)
    .in('id', appIds)
  if (error) {
    console.error('Error checking group app ownership:', error)
    return false
  }
  const owned = new Set((data ?? []).map(app => app.id))
  return appIds.every(id => owned.has(id))
}

async function fetchRoleBindings(explicitOrgId?: string, targetGroupId = group.value?.id ?? groupId.value, generation?: number, keepPending = false) {
  const orgId = explicitOrgId ?? group.value?.org_id ?? currentOrganization.value?.gid
  if (!orgId || !targetGroupId)
    return

  const { data, error } = await capgo
    .from('role_bindings')
    .select('id, principal_type, principal_id, scope_type, app_id, role_id, roles(name)')
    .eq('org_id', orgId)
    .eq('principal_type', 'group')
    .eq('principal_id', targetGroupId)

  if (error)
    throw error

  let stale = new Set<string>()
  let lookupFailed = false
  let unresolved = false
  if (data?.some(row => row.scope_type !== 'org')) {
    try {
      stale = await staleBindingIds(targetGroupId)
    }
    catch (error) {
      lookupFailed = true
      console.error('Error loading stale group bindings:', error)
      const appIds = data.flatMap(row => row.scope_type === 'app' && row.app_id ? [row.app_id] : [])
      unresolved = !(await ownsEveryApp(orgId, appIds))
      if (generation === undefined || generation === loadGeneration)
        toast.error(t('error-fetching-role-bindings'))
    }
  }
  if (generation !== undefined && generation !== loadGeneration)
    return

  staleLookupFailed.value = lookupFailed
  appBindingsUnresolved.value = unresolved
  roleBindings.value = ((data || []) as any[]).map(row => ({
    id: row.id,
    stale: stale.has(row.id),
    principal_type: row.principal_type,
    principal_id: row.principal_id,
    scope_type: row.scope_type,
    app_id: row.app_id,
    role_id: row.role_id,
    role_name: row.roles?.name || '',
  }))

  // A reconcile after a failed save keeps what the operator has selected.
  if (!keepPending)
    resetRoleForm()
}

function resetRoleForm() {
  selectedOrgRole.value = groupOrgBinding.value?.role_name ?? ''
  bindingsStale.value = false
  resetPendingAppBindings()
}

// Reset pending app bindings to match current DB state
function resetPendingAppBindings() {
  unsavedAppEdits.value = false
  const map: Record<string, string> = {}
  if (appBindingsUnresolved.value) {
    pendingAppBindings.value = {}
    return
  }
  groupAppBindings.value.forEach((b: RoleBinding) => {
    if (b.app_id)
      map[b.app_id] = b.role_name
  })
  pendingAppBindings.value = map
}

async function fetchApps(explicitOrgId?: string, generation?: number) {
  const orgId = explicitOrgId ?? group.value?.org_id ?? currentOrganization.value?.gid
  if (!orgId)
    return

  const { data, error } = await capgo
    .from('apps')
    .select('id, app_id, name')
    .eq('owner_org', orgId)
    .order('name', { ascending: true })

  if (error)
    throw error

  if (generation !== undefined && generation !== loadGeneration)
    return

  apps.value = (data || []).filter((app): app is OrgApp => !!app.id)
}

async function fetchOrgMembers(explicitOrgId?: string, generation?: number) {
  const orgId = explicitOrgId ?? group.value?.org_id ?? currentOrganization.value?.gid
  if (!orgId)
    return

  const { data, error } = await capgo
    .rpc('get_org_members_rbac', { p_org_id: orgId })

  if (error)
    throw error

  if (generation !== undefined && generation !== loadGeneration)
    return

  orgMembers.value = ((data || []) as OrgMember[]).filter((m: OrgMember) => !m.is_tmp)
}

async function fetchGroupMemberIds(targetGroupId?: string) {
  if (!targetGroupId)
    return []

  const { data, error } = await capgo
    .from('group_members')
    .select('user_id')
    .eq('group_id', targetGroupId)

  if (error)
    throw error

  return data || []
}

async function fetchGroupMembers() {
  const generation = loadGeneration
  const memberIds = await fetchGroupMemberIds(group.value?.id)
  if (generation === loadGeneration)
    applyGroupMembers(memberIds)
}

async function retryGroupMembers() {
  if (retryingMembers.value)
    return
  const generation = loadGeneration
  retryingMembers.value = true
  try {
    await fetchGroupMembers()
    if (generation === loadGeneration)
      membersUnavailable.value = false
  }
  catch {
    if (generation === loadGeneration)
      toast.error(t('error-loading-group-data'))
  }
  finally {
    if (generation === loadGeneration)
      retryingMembers.value = false
  }
}

function applyGroupMembers(memberIds: { user_id: string }[]) {
  // users table RLS only allows selecting your own row, so we resolve
  // emails from the already-loaded orgMembers list instead of joining
  const emailMap = new Map(orgMembers.value.map((m: OrgMember) => [m.user_id, m.email]))
  groupMembers.value = memberIds.map(row => ({
    user_id: row.user_id,
    email: emailMap.get(row.user_id) || row.user_id,
  }))
}

function getRoleDisplayName(roleName: string): string {
  const i18nKey = getRbacRoleI18nKey(roleName)
  return i18nKey ? t(i18nKey) : roleName.replaceAll('_', ' ')
}

function getAppName(appId: string) {
  const app = appById.value.get(appId)
  return app ? (app.name || app.app_id) : appId
}

function getRoleIdByName(roleName: string) {
  return roles.value.find((r: Role) => r.name === roleName)?.id
}

function toggleApp(appId: string) {
  unsavedAppEdits.value = true
  if (appId in pendingAppBindings.value) {
    const updated = { ...pendingAppBindings.value }
    delete updated[appId]
    pendingAppBindings.value = updated
  }
  else {
    pendingAppBindings.value = { ...pendingAppBindings.value, [appId]: '' }
  }
}

function setAppRole(appId: string, roleName: string) {
  unsavedAppEdits.value = true
  pendingAppBindings.value = { ...pendingAppBindings.value, [appId]: roleName }
}

function onAppRoleChange(appId: string, event: Event) {
  setAppRole(appId, (event.target as HTMLSelectElement).value)
}

async function createGroup() {
  if (isSaving.value)
    return
  if (!editName.value.trim()) {
    toast.error(t('please-enter-group-name'))
    return
  }

  const orgId = currentOrganization.value?.gid
  if (!orgId)
    return

  // Everything below is pinned to the group created by this call.
  const existingOrgBinding = groupOrgBinding.value
  const existingAppBindings = groupAppBindings.value
  const orgRoleName = selectedOrgRole.value
  const pendingApps = { ...pendingAppBindings.value }

  isSaving.value = true
  try {
    const { data, error } = await capgo
      .from('groups')
      .insert({
        org_id: orgId,
        name: editName.value.trim(),
        description: editDescription.value.trim() || null,
        created_by: main.user?.id || null,
      })
      .select('id, org_id, name, description, created_at')
      .single()

    if (error)
      throw error

    group.value = data as Group
    const target: SaveTarget = { id: data.id, org_id: data.org_id }

    try {
      await saveGroupOrgRole(target, existingOrgBinding, orgRoleName)
    }
    catch (roleError) {
      console.error('Error saving group org role:', roleError)
      toast.warning(t('error-saving-group-role'))
    }

    try {
      await syncAppBindings(target, existingOrgBinding, orgRoleName, existingAppBindings, pendingApps)
    }
    catch (bindingError) {
      console.error('Error syncing app bindings:', bindingError)
      toast.warning(t('error-syncing-app-bindings'))
    }
  }
  catch (error) {
    console.error('Error creating group:', error)
    toast.error(t('error-creating-group'))
    return
  }
  finally {
    isSaving.value = false
  }

  toast.success(t('group-created'))
  try {
    await fetchOrgMembers()
    openAddMembersModal()
    await dialogStore.onDialogDismiss()
  }
  catch (memberError) {
    console.error('Error opening add-members modal:', memberError)
  }
  await router.replace('/settings/organization/groups')
}

async function saveGroup() {
  if (isSaving.value)
    return
  if (!group.value || !editName.value.trim()) {
    toast.error(t('please-enter-group-name'))
    return
  }

  // Everything below is pinned to the group being saved, not to whichever
  // group the page shows when a request finishes.
  const target: SaveTarget = { id: group.value.id, org_id: group.value.org_id }
  const name = editName.value.trim()
  const description = editDescription.value.trim() || null
  const existingOrgBinding = groupOrgBinding.value
  const existingAppBindings = groupAppBindings.value
  const orgRoleName = selectedOrgRole.value
  const pendingApps = { ...pendingAppBindings.value }

  // Save never writes a suspended edit, even when its app is live again by the end.
  const suspendedEditsSkipped = groupAppRows().some(binding => binding.stale && hasSuspendedEdit(binding))

  const canSyncApps = !appBindingsUnresolved.value
  if (bindingsStale.value) {
    isSaving.value = true
    try {
      await refreshAfterConflict(target)
    }
    finally {
      isSaving.value = false
    }
    return
  }

  isSaving.value = true
  try {
    // Save group info
    const { error: groupError } = await capgo
      .from('groups')
      .update({ name, description })
      .eq('id', target.id)

    if (groupError)
      throw groupError

    // Save org role
    await saveGroupOrgRole(target, existingOrgBinding, orgRoleName)

    // An empty selection during a failed lookup must never revoke app roles.
    const appEditsSkipped = !canSyncApps && unsavedAppEdits.value
    if (canSyncApps)
      await syncAppBindings(target, existingOrgBinding, orgRoleName, existingAppBindings, pendingApps)
    else
      await refreshAfterSave(target, () => appEditsSkipped ? reloadKeepingEdits(target, orgRoleName) : reloadAfterSave(target))

    if (group.value?.id === target.id) {
      group.value.name = name
      group.value.description = description
      displayStore.NavTitle = name
    }
    displayStore.setGroupName(target.id, name)
    if (appEditsSkipped || suspendedEditsSkipped)
      toast.error(t('group-app-roles-not-saved'))
    else
      toast.success(t('group-updated'))
  }
  catch (error) {
    console.error('Error saving group:', error)
    if (error instanceof RoleBindingConflictError) {
      await refreshAfterConflict(target)
    }
    else {
      toast.error(t('error-updating-group'))
    }
  }
  finally {
    isSaving.value = false
  }
}

// Another operator changed these bindings. The form is reset to what the server
// holds now, so a retry never treats their new grants as removals. If that
// reload fails, Save stays a reload until one succeeds.
async function refreshAfterConflict(target: SaveTarget) {
  // A reload of another group (or a newer load of this one) owns the page now:
  // this save's outcome must not mark it stale or toast on it.
  const generation = loadGeneration
  const stillCurrent = () => group.value?.id === target.id && groupId.value === target.id && generation === loadGeneration
  try {
    await reconcileRoleBindings(target, false)
    if (stillCurrent())
      toast.error(t('group-bindings-changed-refreshed'))
  }
  catch (reconcileError) {
    console.error('Error refreshing role bindings:', reconcileError)
    if (!stillCurrent())
      return
    bindingsStale.value = true
    toast.error(t('group-bindings-refresh-failed'))
  }
}

function requireCurrentUserId() {
  if (!main.user?.id)
    throw new Error('No user')

  return main.user.id
}

function requireRoleId(roleName: string) {
  const roleId = getRoleIdByName(roleName)
  if (!roleId)
    throw new Error('Role not found')

  return roleId
}

// Both writes only match the binding as it was loaded, so a concurrent change
// by another operator surfaces as a conflict instead of being overwritten.
async function deleteRoleBinding(binding: RoleBinding) {
  const { data, error } = await capgo
    .from('role_bindings')
    .delete()
    .eq('id', binding.id)
    .eq('role_id', binding.role_id)
    .select('id')
  if (error)
    throw error
  assertRoleBindingWritten(data)
}

async function updateRoleBinding(binding: RoleBinding, roleId: string) {
  const { data, error } = await capgo
    .from('role_bindings')
    .update({ role_id: roleId })
    .eq('id', binding.id)
    .eq('role_id', binding.role_id)
    .select('id')
  if (error)
    throw error
  assertRoleBindingWritten(data)
}

async function insertGroupRoleBinding(target: SaveTarget, roleId: string, scopeType: 'org' | 'app', appId: string | null) {
  const { error } = await capgo.from('role_bindings').insert({
    principal_type: 'group',
    principal_id: target.id,
    role_id: roleId,
    scope_type: scopeType,
    org_id: target.org_id,
    app_id: appId,
    channel_id: null,
    granted_by: requireCurrentUserId(),
    reason: null,
    is_direct: true,
  })
  if (error)
    throw error
}

async function saveGroupOrgRole(target: SaveTarget, existing: RoleBinding | undefined, targetRoleName: string) {
  if (!targetRoleName) {
    if (existing)
      await deleteRoleBinding(existing)
    return
  }

  if (existing?.role_name === targetRoleName)
    return

  const roleId = requireRoleId(targetRoleName)
  if (existing) {
    await updateRoleBinding(existing, roleId)
    return
  }

  await insertGroupRoleBinding(target, roleId, 'org', null)
}

async function upsertGroupAppBinding(target: SaveTarget, existingBinding: RoleBinding | undefined, appId: string, roleName: string) {
  const roleId = getRoleIdByName(roleName)
  if (!roleId)
    return

  if (!existingBinding) {
    await insertGroupRoleBinding(target, roleId, 'app', appId)
    return
  }

  if (existingBinding.role_name !== roleName)
    await updateRoleBinding(existingBinding, roleId)
}

async function syncAppBindings(
  target: SaveTarget,
  snapshotOrgBinding: RoleBinding | undefined,
  orgRoleAtSave: string,
  existing: readonly RoleBinding[],
  pending: Readonly<Record<string, string>>,
) {
  const snapshotOrgRole = snapshotOrgBinding?.role_name ?? ''
  const snapshotStaleApps = groupAppRows().filter(binding => binding.stale)
  try {
    // Grants first, removals last, so a refused grant revokes nothing.
    await syncGroupAppBindingChanges(existing, pending, {
      upsert: (appId, roleName, binding) => upsertGroupAppBinding(target, binding, appId, roleName),
      remove: deleteRoleBinding,
    })
  }
  catch (error) {
    // A conflict is reloaded by saveGroup, which resets the form to the server.
    if (error instanceof RoleBindingConflictError)
      throw error
    // Grants that already succeeded must be in the cache, or the next Save would
    // insert them again. The operator's pending selections stay as they are.
    const generation = loadGeneration
    const stillCurrent = () => group.value?.id === target.id && groupId.value === target.id && generation === loadGeneration
    let reloadAfterFailure = true
    const previous = groupAppRows()
    await reconcileRoleBindings(target, true).catch((reconcileError) => {
      reloadAfterFailure = false
      console.error('Error refreshing role bindings:', reconcileError)
    })
    if (stillCurrent()) {
      unsavedAppEdits.value = true
      if (reloadAfterFailure)
        carryStaleState(previous)
      else
        bindingsStale.value = true
    }
    if (
      group.value?.id === target.id
      && (hasConcurrentGroupBindingDrift({
        snapshotOrgRole,
        selectedOrgRole: orgRoleAtSave,
        refreshedOrgRole: groupOrgBinding.value?.role_name ?? '',
        snapshotApps: existing,
        snapshotStaleApps,
        // Stale rows count too: a pending selection must not move to a new stale grant.
        refreshedApps: groupAppRows(),
        pending,
      }) || suspendedAppEditLost(previous, groupAppRows()))
    ) {
      await refreshAfterConflict(target)
    }
    throw error
  }
  await refreshAfterSave(target, () => reloadAfterSave(target))
}

async function refreshAfterSave(target: SaveTarget, refresh: () => Promise<unknown>) {
  const generation = loadGeneration
  try {
    await refresh()
  }
  catch (reconcileError) {
    console.error('Error refreshing role bindings after save:', reconcileError)
    if (shouldMarkGroupBindingsStale({
      targetGroupId: target.id,
      viewedGroupId: group.value?.id,
      routeGroupId: groupId.value,
      refreshGeneration: generation,
      loadGeneration,
    })) {
      bindingsStale.value = true
    }
    throw reconcileError
  }
}

async function reconcileRoleBindings(target: SaveTarget, keepPending: boolean) {
  if (group.value?.id !== target.id || groupId.value !== target.id)
    return
  // The load that is current now: a reload of the same group still gets the
  // refresh, and a load started after this request drops it.
  await fetchRoleBindings(target.org_id, target.id, loadGeneration, keepPending)
}

function groupAppRows() {
  return groupBindings.value.filter(binding => binding.scope_type === 'app')
}

// After a reload that kept the pending selections: suspends the edits of bindings
// that became stale, and keeps or restores the ones suspended before.
function carryStaleState(previous: readonly RoleBinding[]) {
  for (const binding of groupAppRows()) {
    const known = previous.find(row => isSameAppGrant(row, binding))
    if (!known && !(binding.app_id && binding.app_id in pendingAppBindings.value))
      continue
    const stale = binding.stale
    binding.stale = known?.stale ?? false
    binding.suspendedRole = known?.suspendedRole
    // An unresolved lookup says nothing new about this binding.
    if (!appBindingsUnresolved.value)
      setBindingStale(binding, stale)
  }
}

// After a reload that reset the form: a suspended edit was never written, so it
// stays suspended, or becomes pending again when its binding is live.
function keepSuspendedEdits(previous: readonly RoleBinding[]) {
  for (const binding of groupAppRows()) {
    const known = previous.find(row => row.stale && row.suspendedRole !== undefined && isSameAppGrant(row, binding))
    if (!known || !binding.app_id)
      continue
    const stale = binding.stale
    binding.stale = true
    binding.suspendedRole = known.suspendedRole
    if (appBindingsUnresolved.value || stale)
      continue
    // The reset selected the server role; the suspended edit replaces it.
    delete pendingAppBindings.value[binding.app_id]
    setBindingStale(binding, false)
  }
}

async function reloadAfterSave(target: SaveTarget) {
  const generation = loadGeneration
  const previous = groupAppRows()
  await reconcileRoleBindings(target, false)
  if (group.value?.id === target.id && groupId.value === target.id && generation === loadGeneration)
    keepSuspendedEdits(previous)
}

// Reloads the bindings under unsaved edits. Edits never stay on top of another
// operator's change: the form is then reset to what the server holds now, and
// the result is false. Pass the organization binding ID when an organization role
// edit may be pending: a replacement with the same role is another grant.
async function reloadKeepingEdits(target: SaveTarget, expectedOrgRole: string, expectedOrgBindingId?: string) {
  const generation = loadGeneration
  // While app roles are unresolved the empty selection is a placeholder, not an edit.
  const keepApps = !appBindingsUnresolved.value || unsavedAppEdits.value
  const previous = groupAppRows()
  await reconcileRoleBindings(target, true)
  if (group.value?.id !== target.id || groupId.value !== target.id || generation !== loadGeneration)
    return false

  if (
    (groupOrgBinding.value?.role_name ?? '') !== expectedOrgRole
    || (expectedOrgBindingId && groupOrgBinding.value?.id !== expectedOrgBindingId)
    || suspendedAppEditLost(previous, groupAppRows())
    || (keepApps && groupAppBindingsReplaced(previous, groupAppRows(), pendingAppBindings.value))
  ) {
    resetRoleForm()
    toast.error(t('group-bindings-changed-refreshed'))
    return false
  }

  if (!keepApps) {
    resetPendingAppBindings()
    keepSuspendedEdits(previous)
    return true
  }
  carryStaleState(previous)
  return true
}

// Returns whether the bindings were reloaded with the operator's edits in place.
// Every other outcome has already been reported.
async function reloadBindings(target: SaveTarget, before?: () => Promise<void>) {
  const generation = loadGeneration
  try {
    await before?.()
    // Bindings known to be outdated cannot be compared with the server.
    if (!bindingsStale.value)
      return await reloadKeepingEdits(target, groupOrgBinding.value?.role_name ?? '', groupOrgBinding.value?.id)
    await refreshAfterConflict(target)
  }
  catch (error) {
    console.error('Error reloading role bindings:', error)
    if (generation === loadGeneration)
      toast.error(t('error-fetching-role-bindings'))
  }
  return false
}

async function retryRoleBindings() {
  if (isSaving.value || !group.value)
    return
  const target: SaveTarget = { id: group.value.id, org_id: group.value.org_id }
  isSaving.value = true
  await reloadBindings(target)
  isSaving.value = false
}

function openAddMembersModal() {
  selectedMemberIds.value = []
  modalMemberSearch.value = ''
  dialogStore.openDialog({
    id: 'add-group-members',
    title: t('add-members'),
    description: '',
    size: 'xl',
    buttons: [
      { text: t('button-cancel'), role: 'cancel' },
      {
        text: t('add-members'),
        role: 'primary',
        preventClose: true,
        handler: addSelectedMembersToGroup,
      },
    ],
  })
}

async function addSelectedMembersToGroup() {
  if (isUpdatingMembers.value)
    return false
  if (selectedMemberIds.value.length === 0) {
    toast.error(t('please-select-member'))
    return false
  }

  isUpdatingMembers.value = true
  try {
    const rows = selectedMemberIds.value.map((userId: string) => ({
      group_id: group.value!.id,
      user_id: userId,
      added_by: main.user?.id || null,
    }))

    const { error } = await capgo
      .from('group_members')
      .upsert(rows, { onConflict: 'group_id,user_id', ignoreDuplicates: true })

    if (error?.code === '42501' && GROUP_MEMBER_PERMISSION_MESSAGES.has(error.message)) {
      toast.error(error.message)
      return false
    }
    if (error)
      throw error

    selectedMemberIds.value = []
    await fetchGroupMembers()
    toast.success(t('member-added'))
    dialogStore.closeDialog()
    return true
  }
  catch (error) {
    console.error('Error adding members:', error)
    toast.error(t('error-adding-member'))
    return false
  }
  finally {
    isUpdatingMembers.value = false
  }
}

async function removeMemberFromGroup(userId: string) {
  if (isUpdatingMembers.value)
    return
  isUpdatingMembers.value = true
  try {
    const { error } = await capgo
      .from('group_members')
      .delete()
      .eq('group_id', group.value!.id)
      .eq('user_id', userId)

    if (error)
      throw error

    await fetchGroupMembers()
    toast.success(t('member-deleted'))
  }
  catch (error) {
    console.error('Error removing member:', error)
    toast.error(t('cannot-delete-member'))
  }
  finally {
    isUpdatingMembers.value = false
  }
}
</script>

<template>
  <div>
    <div v-if="isPermissionLoading" class="flex items-center justify-center py-12">
      <Spinner inline class="size-8" />
    </div>

    <div
      v-else-if="!canShow || !canManage"
      class="flex flex-col px-4 py-4 sm:px-0 md:py-0"
    >
      <PageHeader
        :title="t('groups')"
        :description="t('groups-unavailable')"
      />
    </div>

    <div v-else>
      <div class="flex flex-col px-4 py-4 sm:px-0 md:py-0">
        <!-- Back link -->
        <div class="mb-6">
          <RouterLink
            to="/settings/organization/groups"
            class="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
          >
            <IconArrowLeft class="size-4" />
            <span>{{ t('groups') }}</span>
          </RouterLink>
        </div>

        <div v-if="isLoading" class="flex items-center justify-center py-12">
          <Spinner inline class="size-8" />
        </div>

        <!-- Create / Edit mode -->
        <template v-else-if="isCreateMode || group">
          <PageHeader
            class="mb-6"
            :title="isCreateMode ? t('create-group') : group!.name"
          />

          <EmptyState v-if="staleLookupFailed" compact role="alert" :title="t('error-fetching-role-bindings')" data-test="group-bindings-error">
            <template #action>
              <button type="button" class="d-btn d-btn-sm d-btn-outline" :disabled="isSaving" @click="retryRoleBindings">
                {{ t('retry') }}
              </button>
            </template>
          </EmptyState>
          <section v-else-if="staleBindings.length" class="mb-8 rounded-md border border-amber-400 p-4">
            <h2 class="font-semibold">
              {{ t('stale-group-roles') }}
            </h2>
            <p class="mb-2 text-sm">
              {{ t('stale-group-roles-help') }}
            </p>
            <DataTable
              v-model:search="staleSearch"
              :sync-url="false"
              :columns="staleColumns"
              :element-list="filteredStaleBindings"
              :total="filteredStaleBindings.length"
              :current-page="1"
              :auto-reload="false"
              :mobile-fixed-pagination="false"
              :is-loading="isSaving"
              @reset="refreshStaleBindings"
            />
          </section>

          <!-- Group information -->
          <section class="mb-8">
            <h2 class="mb-4 text-sm font-semibold uppercase text-slate-500">
              {{ t('group-information') }}
            </h2>
            <GroupFields class="space-y-4 max-w-lg">
              <div>
                <label for="group-edit-name" class="block mb-1 text-sm font-medium dark:text-white text-slate-800">
                  {{ t('name') }} *
                </label>
                <input
                  id="group-edit-name"
                  v-model="editName"
                  type="text"
                  class="w-full d-input d-input-bordered"
                  :placeholder="t('group-name')"
                  :aria-label="t('name')"
                  :disabled="isSaving"
                >
              </div>
              <div>
                <label for="group-edit-description" class="block mb-1 text-sm font-medium dark:text-white text-slate-800">
                  {{ t('description') }}
                </label>
                <input
                  id="group-edit-description"
                  v-model="editDescription"
                  type="text"
                  class="w-full d-input d-input-bordered"
                  :placeholder="t('description')"
                  :aria-label="t('description')"
                  :disabled="isSaving"
                >
              </div>
            </GroupFields>
          </section>

          <!-- Organization role -->
          <section class="mb-8">
            <h2 class="mb-4 text-sm font-semibold uppercase text-slate-500">
              {{ t('organization') }}
            </h2>
            <p class="mb-3 text-sm text-slate-500">
              {{ t('select-user-role') }}
            </p>
            <div class="space-y-2">
              <label class="flex items-center gap-3 cursor-pointer rounded-md border border-slate-200 p-3 dark:border-slate-700">
                <input
                  v-model="selectedOrgRole"
                  type="radio"
                  class="d-radio d-radio-primary d-radio-sm"
                  name="org-role"
                  value=""
                  :disabled="isSaving"
                >
                <span class="text-sm text-slate-600 dark:text-slate-400">{{ t('none') }}</span>
              </label>
              <div
                v-for="role in orgRoleOptions"
                :key="role.id"
                class="flex items-center gap-2"
              >
                <label
                  class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md border p-3 transition-colors"
                  :class="selectedOrgRole === role.name
                    ? 'border-primary bg-primary/5 ring-1 ring-primary/30 dark:bg-primary/10'
                    : 'border-slate-200 bg-white hover:border-primary/60 dark:border-slate-700 dark:bg-transparent'"
                >
                  <input
                    v-model="selectedOrgRole"
                    type="radio"
                    class="d-radio d-radio-primary d-radio-sm"
                    name="org-role"
                    :value="role.name"
                    :disabled="isSaving"
                  >
                  <span class="text-sm font-medium dark:text-white text-slate-800">{{ role.description }}</span>
                </label>
                <RoleCapabilitiesHint :role-name="role.name" />
              </div>
            </div>
          </section>

          <!-- Pill sub-tabs -->
          <div class="flex border-b border-slate-200 dark:border-slate-700 -mx-8 px-8 mt-2">
            <button
              v-for="tab in sectionTabs"
              :key="tab.key"
              type="button"
              class="flex items-center gap-2 px-4 py-3 text-sm font-medium border-b-2 -mb-px transition-colors"
              :class="activeSection === tab.key
                ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'"
              @click="activeSection = tab.key"
            >
              <component :is="tab.icon" class="w-4 h-4" />
              {{ t(tab.label) }}
            </button>
          </div>

          <!-- App access tab -->
          <div v-if="activeSection === 'access' && !appBindingsUnresolved" class="pt-6 pb-2">
            <div v-if="!showAppAccessForm" class="py-8 text-center text-sm text-slate-500">
              {{ t('app-access-member-only') }}
            </div>

            <template v-else>
              <div class="flex justify-end mb-4">
                <div class="relative">
                  <button
                    type="button"
                    class="d-btn d-btn-sm d-btn-outline gap-2"
                    :disabled="isSaving"
                    @click="showAppDropdown = !showAppDropdown"
                  >
                    <IconPlus class="w-4 h-4" />
                    {{ t('add-app') }}
                  </button>

                  <div v-if="showAppDropdown" class="fixed inset-0 z-10" @click="showAppDropdown = false" />
                  <div
                    v-if="showAppDropdown"
                    class="absolute right-0 top-full mt-1 z-20 bg-white dark:bg-gray-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-lg min-w-[240px] max-h-60 overflow-y-auto"
                  >
                    <div v-if="apps.length === 0" class="px-4 py-3 text-sm text-slate-500">
                      {{ t('no-apps') }}
                    </div>
                    <label
                      v-for="app in apps"
                      :key="app.id"
                      class="flex items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
                    >
                      <input
                        type="checkbox"
                        class="d-checkbox d-checkbox-sm d-checkbox-primary"
                        :checked="app.id in pendingAppBindings"
                        :disabled="isSaving"
                        @change="toggleApp(app.id)"
                      >
                      <div>
                        <div class="text-sm font-medium dark:text-white text-slate-800">
                          {{ app.name || app.app_id }}
                        </div>
                        <div v-if="app.name" class="text-xs text-slate-500">
                          {{ app.app_id }}
                        </div>
                      </div>
                    </label>
                  </div>
                </div>
              </div>

              <div v-if="selectedAppIds.length === 0" class="py-8 text-center text-sm text-slate-500">
                {{ t('app-access-none') }}
              </div>
              <div v-else class="border rounded-lg border-slate-200 dark:border-slate-700 overflow-hidden">
                <div
                  v-for="appId in selectedAppIds"
                  :key="appId"
                  class="flex items-center gap-3 px-4 py-2.5 border-b last:border-0 border-slate-100 dark:border-slate-700 hover:bg-slate-50/50 dark:hover:bg-slate-700/20 transition-colors"
                >
                  <span class="flex-1 text-sm font-medium dark:text-white text-slate-800 truncate">
                    {{ getAppName(appId) }}
                  </span>
                  <label :for="`group-app-role-${appId}`" class="sr-only">
                    {{ getAppName(appId) }} {{ t('select-role') }}
                  </label>
                  <select
                    :id="`group-app-role-${appId}`"
                    class="d-select d-select-sm d-select-bordered"
                    :value="pendingAppBindings[appId] || ''"
                    :aria-label="t('select-role')"
                    :disabled="isSaving"
                    @change="onAppRoleChange(appId, $event)"
                  >
                    <option value="">
                      {{ t('select-role') }}
                    </option>
                    <option
                      v-for="role in appRoleOptions"
                      :key="role.id"
                      :value="role.name"
                    >
                      {{ role.description }}
                    </option>
                  </select>
                  <RoleCapabilitiesHint
                    v-if="pendingAppBindings[appId]"
                    :role-name="pendingAppBindings[appId]"
                  />
                  <button
                    type="button"
                    class="d-btn d-btn-xs d-btn-ghost text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-900/20 shrink-0"
                    :disabled="isSaving"
                    @click="toggleApp(appId)"
                  >
                    <IconTrash class="w-4 h-4" />
                  </button>
                </div>
              </div>
            </template>
          </div>

          <!-- Members tab -->
          <div v-if="activeSection === 'members'">
            <EmptyState v-if="membersUnavailable" compact role="alert" :title="t('error-loading-group-data')" data-test="group-members-error">
              <template #action>
                <button type="button" class="d-btn d-btn-sm d-btn-outline" :disabled="retryingMembers" @click="retryGroupMembers">
                  {{ t('retry') }}
                </button>
              </template>
            </EmptyState>
            <DataTable
              v-else
              v-model:columns="memberColumns"
              v-model:current-page="memberCurrentPage"
              v-model:search="memberSearch"
              :show-add="true"
              :total="filteredGroupMembers.length"
              :element-list="filteredGroupMembers"
              :search-placeholder="t('search-members')"
              :is-loading="isLoading"
              :auto-reload="false"
              @reload="retryGroupMembers"
              @add="openAddMembersModal"
            />
          </div>

          <!-- Global Save / Create button -->
          <div class="flex justify-end mt-8 pt-4 border-t border-slate-200 dark:border-slate-700">
            <button
              type="button"
              class="d-btn d-btn-primary"
              :disabled="!canSave"
              @click="isCreateMode ? createGroup() : saveGroup()"
            >
              <Spinner v-if="isSaving" inline class="size-4" />
              {{ isCreateMode ? t('create') : t('save') }}
            </button>
          </div>
        </template>

        <div v-else class="py-12 text-center text-slate-500">
          {{ t('group-not-found') }}
        </div>
      </div>
    </div>
  </div>

  <Teleport
    v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === 'add-group-members'"
    defer
    to="#dialog-v2-content"
  >
    <div class="w-full space-y-3">
      <SearchInput
        v-model="modalMemberSearch"
        :placeholder="t('search-members')"
        class="d-input-sm"
      />
      <div v-if="availableMembersToAdd.length === 0" class="py-4 text-sm text-center text-slate-500">
        {{ t('no-members-to-add') }}
      </div>
      <template v-else>
        <div class="border rounded-lg border-slate-200 dark:border-slate-700 overflow-hidden max-h-80 overflow-y-auto">
          <div v-if="filteredAvailableMembers.length === 0" class="px-4 py-6 text-sm text-center text-slate-500">
            {{ t('no-results') }}
          </div>
          <label
            v-for="member in filteredAvailableMembers"
            :key="member.user_id"
            class="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors border-b border-slate-100 dark:border-slate-700 last:border-0"
          >
            <input
              v-model="selectedMemberIds"
              type="checkbox"
              class="d-checkbox d-checkbox-sm d-checkbox-primary"
              :value="member.user_id"
            >
            <span class="text-sm dark:text-white text-slate-800">{{ member.email }}</span>
          </label>
        </div>
        <p v-if="selectedMemberIds.length > 0" class="text-xs text-slate-500">
          {{ selectedMemberIds.length }} {{ t('selected') }}
        </p>
      </template>
    </div>
  </Teleport>
</template>

<route lang="yaml">
meta:
  layout: settings
</route>
