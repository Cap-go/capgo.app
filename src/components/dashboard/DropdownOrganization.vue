<script setup lang="ts">
import type { Organization } from '~/stores/organization'
import { storeToRefs } from 'pinia'
import { onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import IconCheck from '~icons/lucide/check'
import IconChevronDown from '~icons/lucide/chevron-down'
import IconPlus from '~icons/lucide/plus'
import IconSearch from '~icons/lucide/search'
import IconSettings from '~icons/lucide/settings'
import IconX from '~icons/lucide/x'
import { useAnchorPlacement } from '~/composables/useAnchorPopover'
import { useConsole } from '~/services/console'
import { getCachedImageSrc, preloadImage } from '~/services/imageCache'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { resolveImagePath } from '~/services/storage'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'
import { isPendingOrganizationInvite, useOrganizationStore } from '~/stores/organization'

type OrganizationInvitationTarget = Pick<Organization, 'gid' | 'name' | 'role' | 'is_invite'>

const props = withDefaults(defineProps<{
  isLast?: boolean
}>(), {
  isLast: false,
})

const triggerButton = useTemplateRef<HTMLButtonElement>('triggerButton')
const searchInput = useTemplateRef<HTMLInputElement>('searchInput')
const menuPanel = useTemplateRef<HTMLDivElement>('menuPanel')

const router = useRouter()
const route = useRoute()
const organizationStore = useOrganizationStore()
const { currentOrganization } = storeToRefs(organizationStore)
const dialogStore = useDialogV2Store()
const { t } = useI18n()
const capgo = useConsole()
const main = useMainStore()
const menuOpen = ref(false)
const organizationSearch = ref('')
const hasVisibleOrganizations = computed(() => organizationStore.organizations.length > 0)
const currentLabel = computed(() => currentOrganization.value?.name ?? t('select-organization'))
const invitationCount = computed(() => organizationStore.organizations.filter(org => isPendingOrganizationInvite(org)).length)
const triggerAriaLabel = computed(() => {
  const baseLabel = t('breadcrumb-switch-label', { label: currentLabel.value })
  if (invitationCount.value <= 0)
    return baseLabel
  return `${baseLabel}, ${t('org-switcher-pending-invites', invitationCount.value)}`
})
const canCreateOrganizationInContext = !isNativeAppStoreContext()
const showOrganizationSearch = computed(() => organizationStore.organizations.length > 5)
const normalizedOrganizationSearch = computed(() => organizationSearch.value.trim().toLowerCase())
const filteredOrganizations = computed(() => {
  const query = normalizedOrganizationSearch.value
  if (!query)
    return organizationStore.organizations
  return organizationStore.organizations.filter(org => org.name.toLowerCase().includes(query))
})
const ORGANIZATION_LOGO_REFRESH_INTERVAL_MS = 10 * 60 * 1000
const isRefreshingBrokenLogos = ref(false)
const lastOrganizationLogoRefreshAt = ref(0)
const refreshedBrokenLogoKeys = new Set<string>()
let organizationLogoRefreshInterval: number | null = null
let isOrganizationDropdownMounted = false
const handledInviteOrgId = ref<string | null>(null)

function refreshOnFocus() {
  void refreshOrganizationLogosIfNeeded()
}

function refreshOnVisibilityChange() {
  if (document.visibilityState === 'visible')
    void refreshOrganizationLogosIfNeeded()
}

onClickOutside(menuPanel, (event) => {
  const target = event.target as Node | null
  if (target && triggerButton.value?.contains(target))
    return
  closeDropdown({ restoreFocus: false })
})

const { style: menuStyle, update: placeMenu } = useAnchorPlacement({
  anchor: () => triggerButton.value,
  panelRef: menuPanel,
  active: () => menuOpen.value,
  defaultWidth: 248,
  margin: 12,
  maxHeight: () => 400,
})

function preloadOrganizationLogos() {
  let preloaded = 0
  for (const org of organizationStore.organizations) {
    if (!org.logo)
      continue
    preloadImage(org.logo)
    if (++preloaded >= 20)
      break
  }
}

async function toggleMenu() {
  if (menuOpen.value) {
    closeDropdown({ restoreFocus: false })
    return
  }
  organizationSearch.value = ''
  menuOpen.value = true
  placeMenu()
  await nextTick()
  if (!menuOpen.value)
    return
  placeMenu()
  const isCoarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true
  if (showOrganizationSearch.value && !isCoarse)
    searchInput.value?.focus()
  else
    menuPanel.value?.querySelector<HTMLButtonElement>('button[aria-current="true"]')?.focus()
}

function onMenuKeydown(event: KeyboardEvent) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
    return
  const buttons = Array.from(menuPanel.value?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? [])
  if (buttons.length === 0)
    return
  event.preventDefault()
  const activeElement = document.activeElement as HTMLElement | null
  const currentIndex = buttons.indexOf(activeElement as HTMLButtonElement)
  const delta = event.key === 'ArrowDown' ? 1 : -1
  const nextIndex = currentIndex === -1
    ? (delta > 0 ? 0 : buttons.length - 1)
    : (currentIndex + delta + buttons.length) % buttons.length
  buttons[nextIndex]?.focus()
}

onMounted(async () => {
  isOrganizationDropdownMounted = true
  // The auth guard loaded the organizations just before the shell mounted. Forcing a second
  // fetch replaced currentOrganization and made every page reload its data at startup.
  await organizationStore.dedupFetchOrganizations()
  if (!isOrganizationDropdownMounted)
    return

  await openInvitationFromRouteIfNeeded()

  lastOrganizationLogoRefreshAt.value = Date.now()

  window.addEventListener('focus', refreshOnFocus)
  document.addEventListener('visibilitychange', refreshOnVisibilityChange)

  organizationLogoRefreshInterval = window.setInterval(() => {
    void refreshOrganizationLogosIfNeeded()
  }, ORGANIZATION_LOGO_REFRESH_INTERVAL_MS)
})

onUnmounted(() => {
  isOrganizationDropdownMounted = false
  window.removeEventListener('focus', refreshOnFocus)
  document.removeEventListener('visibilitychange', refreshOnVisibilityChange)
  if (organizationLogoRefreshInterval !== null)
    window.clearInterval(organizationLogoRefreshInterval)
  organizationLogoRefreshInterval = null
})

async function handleOrganizationInvitation(org: OrganizationInvitationTarget) {
  const newName = t('alert-accept-invitation').replace('%ORG%', org.name)
  let invitationHandled = false
  dialogStore.openDialog({
    title: t('alert-confirm-invite'),
    description: `${newName}`,
    buttons: [
      {
        text: t('button-join'),
        role: 'primary',
        id: 'confirm-button',
        handler: async () => {
          const { data, error } = await capgo.rpc('accept_invitation_to_org', {
            org_id: org.gid,
          })

          if (!data || error) {
            console.log('Error accept: ', error)
            return
          }

          if (data === 'OK') {
            invitationHandled = true
            organizationStore.setCurrentOrganization(org.gid)
            await organizationStore.fetchOrganizations()
            toast.success(t('invite-accepted'))
          }
          else if (data === 'NO_INVITE') {
            toast.error(t('alert-no-invite'))
          }
          else if (data === 'INVALID_ROLE') {
            toast.error(t('alert-not-invited'))
          }
          else {
            toast.error(t('alert-unknown-error'))
          }
        },
      },
      {
        text: t('button-deny-invite'),
        id: 'deny-button',
        handler: async () => {
          const userId = main.user?.id
          if (userId === undefined)
            return

          const { error } = await capgo
            .from('org_users')
            .delete()
            .eq('org_id', org.gid)
            .eq('user_id', userId)

          if (error) {
            console.log('Error delete: ', error)
            return
          }

          invitationHandled = true
          await organizationStore.fetchOrganizations()
          toast.success(t('alert-denied-invite'))
        },
      },
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
    ],
  })

  await dialogStore.onDialogDismiss()
  if (invitationHandled)
    await clearInviteOrgQuery()
}

async function clearInviteOrgQuery() {
  if (!('invite_org' in route.query))
    return

  const nextQuery = { ...route.query }
  delete nextQuery.invite_org
  await router.replace({ query: nextQuery })
  handledInviteOrgId.value = null
}

async function openInvitationFromRouteIfNeeded() {
  const inviteOrgId = typeof route.query.invite_org === 'string' ? route.query.invite_org : ''
  if (!inviteOrgId || inviteOrgId === handledInviteOrgId.value)
    return

  const inviteOrg = organizationStore.organizations.find(org => org.gid === inviteOrgId)
  if (!inviteOrg)
    return

  handledInviteOrgId.value = inviteOrgId
  if (isInvitation(inviteOrg))
    await handleOrganizationInvitation(inviteOrg)
}

function closeDropdown(options?: { restoreFocus?: boolean }) {
  const wasOpen = menuOpen.value
  organizationSearch.value = ''
  menuOpen.value = false
  if (wasOpen && options?.restoreFocus !== false)
    triggerButton.value?.focus()
}

onKeyStroke('Escape', (event) => {
  if (!menuOpen.value)
    return
  event.preventDefault()
  closeDropdown({ restoreFocus: true })
})

function getLogoRefreshKey(org?: Organization | null) {
  if (!org)
    return ''
  const storagePath = resolveImagePath(org.logo_storage_path).normalized
  if (storagePath)
    return storagePath
  const gid = org.gid?.trim()
  if (gid)
    return gid
  const logo = resolveImagePath(org.logo).normalized
  if (logo)
    return logo
  return ''
}

async function refreshBrokenOrganizationLogo(org?: Organization | null) {
  const failedLogo = org?.logo?.trim()
  const refreshKey = getLogoRefreshKey(org)
  if (!failedLogo || !refreshKey || refreshedBrokenLogoKeys.has(refreshKey) || isRefreshingBrokenLogos.value)
    return

  refreshedBrokenLogoKeys.add(refreshKey)
  await refreshOrganizationLogosIfNeeded(true)
}

async function refreshOrganizationLogosIfNeeded(force = false) {
  if (isRefreshingBrokenLogos.value)
    return

  if (!force && Date.now() - lastOrganizationLogoRefreshAt.value < ORGANIZATION_LOGO_REFRESH_INTERVAL_MS)
    return

  isRefreshingBrokenLogos.value = true
  try {
    await organizationStore.refreshOrganizationLogos()
    lastOrganizationLogoRefreshAt.value = Date.now()
  }
  catch (error) {
    console.error('Failed to refresh organization logos', error)
  }
  finally {
    isRefreshingBrokenLogos.value = false
  }
}

function onOrganizationClick(org: Organization) {
  closeDropdown()

  // Check if the user is invited to the organization
  if (isPendingOrganizationInvite(org)) {
    void handleOrganizationInvitation(org)
    return
  }

  const switchedOrg = !isSelected(org)
  organizationStore.setCurrentOrganization(org.gid)
  // Switching org from an app route leaves the old org's app and lands on the new org's apps list.
  if (switchedOrg && router.currentRoute.value.path.startsWith('/app/'))
    void router.push('/apps')
}

async function createNewOrg() {
  if (!canCreateOrganizationInContext)
    return

  closeDropdown()
  // Same first-run flow as a user without an organization: goal, app,
  // organization, then Getting started for the new app.
  await router.push({ path: '/onboarding/app', query: { new_org: '1' } })
}

async function openOrganizationSettings(org: Organization, e: MouseEvent) {
  e.preventDefault()
  e.stopPropagation()

  if (isPendingOrganizationInvite(org))
    return

  if (!isSelected(org))
    organizationStore.setCurrentOrganization(org.gid)

  closeDropdown()
  await router.push('/settings/organization')
}

function isSelected(org: Organization) {
  return !!(currentOrganization.value && org.gid === currentOrganization.value.gid)
}

function isInvitation(org: Organization) {
  return isPendingOrganizationInvite(org)
}

function acronym(name: string) {
  const trimmed = name.trim()
  if (!trimmed)
    return '?'
  const parts = trimmed.split(/\s+/)
  const first = parts[0]?.[0] ?? ''
  const second = parts.length > 1 ? (parts[1]?.[0] ?? '') : (parts[0]?.[1] ?? '')
  return (first + second).toUpperCase()
}

watch(
  () => route.query.invite_org,
  (inviteOrg) => {
    if (typeof inviteOrg !== 'string' || !inviteOrg)
      handledInviteOrgId.value = null
    void openInvitationFromRouteIfNeeded()
  },
  { immediate: true },
)

watch(
  () => organizationStore.organizations.map(org => `${org.gid}:${org.role}:${org.is_invite}`),
  () => {
    void openInvitationFromRouteIfNeeded()
  },
)
</script>

<template>
  <button
    v-if="hasVisibleOrganizations"
    ref="triggerButton"
    type="button"
    data-test="org-switcher"
    class="d-btn d-btn-ghost d-btn-sm h-8 min-h-8 max-w-[9.5rem] gap-1.5 rounded-md border-none px-1.5 font-normal shadow-none transition-colors hover:bg-slate-200/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:max-w-[14rem] sm:px-2 dark:hover:bg-slate-800"
    :class="props.isLast
      ? 'font-medium text-slate-900 dark:text-white'
      : 'text-slate-700 hover:text-slate-900 dark:text-slate-200 dark:hover:text-white'"
    :aria-label="triggerAriaLabel"
    :aria-expanded="menuOpen"
    aria-haspopup="menu"
    @click="toggleMenu"
    @pointerenter="preloadOrganizationLogos"
  >
    <img
      v-if="currentOrganization?.logo"
      :src="getCachedImageSrc(currentOrganization.logo)"
      :alt="`${currentOrganization.name} logo`"
      class="size-4 shrink-0 rounded-[4px] object-cover ring-1 ring-slate-200 dark:ring-white/10"
      @error="refreshBrokenOrganizationLogo(currentOrganization)"
    >
    <span
      v-else-if="currentOrganization?.logo_is_loading"
      class="flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-slate-200 dark:bg-slate-700"
      aria-hidden="true"
    >
      <span class="size-2.5 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />
    </span>
    <span
      v-else
      class="flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-slate-200 text-[9px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200"
      aria-hidden="true"
    >
      {{ acronym(currentLabel) }}
    </span>
    <span class="truncate">{{ currentLabel }}</span>
    <span
      v-if="invitationCount > 0"
      class="size-1.5 shrink-0 rounded-full bg-amber-500"
      aria-hidden="true"
    />
    <IconChevronDown
      class="h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform duration-150 dark:text-slate-500"
      :class="{ 'rotate-180': menuOpen }"
      aria-hidden="true"
    />
  </button>

  <Teleport to="body">
    <div
      v-if="hasVisibleOrganizations && menuOpen"
      ref="menuPanel"
      role="menu"
      data-test="org-switcher-menu"
      :style="menuStyle"
      class="fixed z-70 flex w-[min(calc(100vw-24px),18rem)] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg sm:w-auto sm:min-w-[14rem] sm:max-w-[18rem] dark:border-slate-700 dark:bg-slate-800"
      @keydown="onMenuKeydown"
    >
      <div v-if="showOrganizationSearch" class="shrink-0 border-b border-slate-200 p-2 dark:border-slate-700" data-org-switcher-search>
        <label class="relative flex items-center">
          <IconSearch class="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
          <input
            ref="searchInput"
            v-model="organizationSearch"
            type="text"
            data-test="org-switcher-search"
            class="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-7 text-xs text-slate-900 placeholder-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:placeholder-slate-500 dark:focus:bg-slate-900"
            :placeholder="t('search-organizations')"
            :aria-label="t('search-organizations')"
          >
          <button
            v-if="organizationSearch"
            type="button"
            class="d-btn d-btn-ghost d-btn-xs absolute right-1 h-5 w-5 min-h-0 border-none p-0 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            :aria-label="t('clear-filters')"
            @click="organizationSearch = ''"
          >
            <IconX class="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </label>
      </div>

      <div class="flex-1 overflow-y-auto p-1.5">
        <div class="flex items-center justify-between px-2.5 pb-1 pt-0.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
          <span>{{ t('organizations') }}</span>
          <span class="tabular-nums">{{ organizationStore.organizations.length }}</span>
        </div>
        <p
          v-if="filteredOrganizations.length === 0"
          class="px-2.5 py-2 text-xs text-slate-500 dark:text-slate-400"
        >
          {{ t('no-matching-results') }}
        </p>
        <ul class="space-y-0.5">
          <li v-for="org in filteredOrganizations" :key="org.gid">
            <div
              class="group/row flex items-center gap-0.5 rounded-lg transition-colors"
              :class="isSelected(org)
                ? 'bg-slate-100 dark:bg-slate-700/80'
                : 'hover:bg-slate-100/80 dark:hover:bg-slate-700/50'"
            >
              <button
                type="button"
                role="menuitem"
                :aria-current="isSelected(org) ? 'true' : undefined"
                class="d-btn d-btn-ghost d-btn-sm flex h-auto min-h-10 flex-1 min-w-0 items-center justify-between gap-2 rounded-lg border-none bg-transparent px-2.5 py-2 text-left text-sm font-normal shadow-none transition-colors hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:min-h-8 sm:py-1.5"
                :class="isSelected(org)
                  ? 'font-medium text-slate-900 dark:text-white'
                  : 'text-slate-700 group-hover/row:text-slate-900 dark:text-slate-200 dark:group-hover/row:text-white'"
                @click="onOrganizationClick(org)"
              >
                <span class="flex min-w-0 items-center gap-2">
                  <img
                    v-if="org.logo"
                    :src="getCachedImageSrc(org.logo)"
                    :alt="`${org.name} logo`"
                    loading="lazy"
                    class="size-5 shrink-0 rounded-md object-cover ring-1 ring-slate-200 dark:ring-white/10"
                    @error="refreshBrokenOrganizationLogo(org)"
                  >
                  <span
                    v-else-if="org.logo_is_loading"
                    class="flex size-5 shrink-0 items-center justify-center rounded-md bg-slate-200 dark:bg-slate-700"
                    aria-hidden="true"
                  >
                    <span class="size-2.5 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />
                  </span>
                  <span
                    v-else
                    class="flex size-5 shrink-0 items-center justify-center rounded-md bg-slate-200 text-[10px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200"
                    aria-hidden="true"
                  >
                    {{ acronym(org.name) }}
                  </span>
                  <span class="truncate">{{ org.name }}</span>
                  <span
                    v-if="isInvitation(org)"
                    class="shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-200"
                  >
                    {{ t('invitation') }}
                  </span>
                </span>
                <IconCheck
                  v-if="isSelected(org)"
                  class="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400"
                  aria-hidden="true"
                />
              </button>
              <button
                v-if="!isInvitation(org)"
                type="button"
                class="d-btn d-btn-ghost d-btn-xs mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border-none p-0 text-slate-400 shadow-none transition-colors hover:bg-slate-200/80 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-slate-400 dark:hover:bg-slate-600/80 dark:hover:text-white"
                :aria-label="`${org.name} ${t('settings')}`"
                :title="t('settings')"
                @click="openOrganizationSettings(org, $event)"
              >
                <IconSettings class="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </li>
        </ul>
      </div>

      <div v-if="canCreateOrganizationInContext" class="shrink-0 border-t border-slate-200 p-1.5 dark:border-slate-700">
        <button
          type="button"
          role="menuitem"
          data-test="org-switcher-add"
          class="d-btn d-btn-ghost d-btn-sm flex h-auto min-h-9 w-full items-center justify-start gap-2 rounded-lg border-none px-2.5 py-1.5 text-left text-sm font-normal text-slate-600 shadow-none hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-slate-300 dark:hover:bg-slate-700/50 dark:hover:text-white"
          @click="createNewOrg"
        >
          <IconPlus class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
          <span class="truncate">{{ t('add-organization') }}</span>
        </button>
      </div>
    </div>
  </Teleport>
</template>
