<script setup lang="ts">
import type { Tab } from '~/components/comp_def'
import type { NavigationTarget } from '~/utils/navigationLink'
import { onClickOutside, onKeyStroke, useMediaQuery } from '@vueuse/core'
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { useAnchorPlacement } from '~/composables/useAnchorPopover'
import { useAppNavigation } from '~/composables/useAppNavigation'
import IconChevronsUpDown from '~/icons/chevrons-up-down.svg?component'
import IconExternal from '~/icons/external-link.svg?component'
import IconLogout from '~/icons/log-out.svg?component'
import IconUser from '~/icons/user-round-cog.svg?component'
import { useMainStore } from '~/stores/main'
import { handleNavigationClick, isRoutePath, resolveRouterHref } from '~/utils/navigationLink'
import { allowOnboardingDashboardExploration } from '~/utils/onboardingRedirect'

const props = withDefaults(defineProps<{
  compact?: boolean
}>(), {
  compact: false,
})

const emit = defineEmits<{ navigate: [] }>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const main = useMainStore()
// Help, community and staff links: rarely used, so they sit here instead of the sidebar.
const { menuTabs, openTab, tabLabel } = useAppNavigation({ onNavigate: () => emit('navigate') })
const menuSections = computed(() => ['help', 'admin']
  .map(group => menuTabs.value.filter(tab => tab.group === group))
  .filter(section => section.length > 0))
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const menu = useTemplateRef<HTMLElement>('menu')
const open = ref(false)
const isLoggingOut = ref(false)
const menuWidth = ref('')
const rawAppVersion = String(import.meta.env.VITE_APP_VERSION ?? '').trim()
const appVersionLabel = rawAppVersion ? (rawAppVersion.startsWith('v') ? rawAppVersion : `v${rawAppVersion}`) : ''
const displayName = computed(() => `${main.user?.first_name ?? ''} ${main.user?.last_name ?? ''}`.trim() || main.user?.email || '')
const triggerLabel = computed(() => [...new Set([displayName.value, main.user?.email].filter(Boolean))].join(', '))
const acronym = computed(() => {
  let res = 'MD'
  if (main.user?.first_name && main.user?.last_name)
    res = main.user?.first_name[0] + main.user?.last_name[0]
  else if (main.user?.first_name)
    res = main.user?.first_name[0]
  else if (main.user?.last_name)
    res = main.user?.last_name[0]
  else if (main.user?.email?.trim())
    res = main.user.email.trim()[0]
  return res.toUpperCase()
})

function close(restoreFocus = false) {
  open.value = false
  if (restoreFocus)
    trigger.value?.focus()
}

// Shared placement (useAnchorPlacement), teleported so the sidebar never clips it, with its height
// capped to the viewport and an internal scroll on short screens. Expanded: above the trigger
// (`below` flips up because the trigger sits at the bottom). Rail: beside the sidebar edge.
const { style: menuStyle, update: placeMenu } = useAnchorPlacement({
  anchor: () => trigger.value,
  sideAnchor: () => {
    const rail = trigger.value?.closest('#sidebar')
    return rail instanceof HTMLElement ? rail : null
  },
  panelRef: menu,
  active: () => open.value,
  defaultWidth: 240,
  side: () => props.compact ? 'end' : 'below',
  margin: 8,
})

async function toggle() {
  open.value = !open.value
  if (!open.value)
    return
  // Expanded mode matches the trigger width, as when the menu sat inside the sidebar.
  menuWidth.value = props.compact ? '' : `${trigger.value?.offsetWidth ?? 240}px`
  placeMenu()
  await nextTick()
  placeMenu()
  menu.value?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
}

onClickOutside(menu, () => close(), { ignore: [trigger] })
onKeyStroke('Escape', () => {
  if (open.value)
    close(true)
})
watch(() => route.fullPath, () => close())
// Rail and expanded layouts place the menu differently, so close it when the layout switches.
watch(() => props.compact, () => close())
// Below lg the sidebar becomes an offscreen drawer; the teleported menu would stay behind.
const isDesktop = useMediaQuery('(min-width: 1024px)')
watch(isDesktop, () => close())

// Tab out of the menu closes it, like an outside click.
function onMenuFocusout(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  if (next && !menu.value?.contains(next) && !trigger.value?.contains(next))
    close()
}

function onMenuKeydown(event: KeyboardEvent) {
  // Tab leaves a menu (ARIA menu pattern), even toward browser chrome where focusout has no relatedTarget.
  // Focus the trigger first so the browser's Tab moves on from there, not from the removed menu.
  if (event.key === 'Tab') {
    close(true)
    return
  }
  if (event.key === ' ' || event.key === 'Spacebar') {
    if (event.repeat)
      return
    const active = document.activeElement
    if (
      active instanceof HTMLAnchorElement
      && active.getAttribute('role') === 'menuitem'
      && menu.value?.contains(active)
    ) {
      event.preventDefault()
      active.click()
    }
    return
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
    return
  const items = Array.from(menu.value?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])
  if (!items.length)
    return
  event.preventDefault()
  const current = items.indexOf(document.activeElement as HTMLElement)
  const step = event.key === 'ArrowDown' ? 1 : -1
  items[(current + step + items.length) % items.length]?.focus()
}

function allowPendingOnboardingDashboardExploration() {
  const resumeAppId = typeof route.query.resume === 'string' ? route.query.resume : null
  if (route.path === '/app/new' && resumeAppId)
    allowOnboardingDashboardExploration(main.user?.id ?? main.auth?.id, resumeAppId)
}

async function openAccountSettings() {
  allowPendingOnboardingDashboardExploration()
  close()
  await router.push('/settings/account')
  emit('navigate')
}

async function openMenuTab(tab: Tab) {
  close()
  await openTab(tab)
}

function resolveHref(to: NavigationTarget): string {
  return resolveRouterHref(router, to)
}

async function logOut() {
  if (isLoggingOut.value)
    return
  isLoggingOut.value = true
  try {
    await main.logout()
    await router.replace('/login')
  }
  catch (error) {
    console.error('Sign out failed', error)
    toast.error(t('something-went-wrong-try-again-later'))
  }
  finally {
    isLoggingOut.value = false
  }
}
</script>

<template>
  <div class="relative">
    <button
      ref="trigger"
      type="button"
      class="flex h-auto min-h-11 w-full items-center justify-start gap-0 rounded-lg border-none bg-transparent p-0 text-left font-normal text-gray-300 shadow-none transition-colors duration-150 cursor-pointer select-none hover:bg-slate-700/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-azure-500"
      :class="{ 'bg-slate-700/50': open }"
      :title="props.compact ? displayName || main.user?.email : undefined"
      :aria-label="triggerLabel"
      aria-haspopup="menu"
      :aria-expanded="open"
      data-test="sidebar-account"
      @click="toggle"
    >
      <span class="flex w-12 h-11 shrink-0 items-center justify-center">
        <img v-if="main.user?.image_url" class="w-8 h-8 d-mask d-mask-squircle" :src="main.user?.image_url" alt="" width="32" height="32">
        <span v-else class="flex items-center justify-center w-8 h-8 bg-gray-700 d-mask d-mask-squircle">
          <span class="font-medium">
            {{ acronym }}
          </span>
        </span>
      </span>
      <span class="min-w-0 flex-1 py-2 pr-3">
        <span class="block font-medium truncate">
          {{ displayName }}
        </span>
        <span v-if="main.user?.email && main.user.email !== displayName" class="block text-sm text-gray-400 truncate">
          {{ main.user?.email }}
        </span>
      </span>
      <IconChevronsUpDown class="mr-3 size-4 shrink-0 text-slate-400" aria-hidden="true" />
    </button>
    <Teleport to="body">
      <div
        v-if="open"
        ref="menu"
        role="menu"
        data-test="sidebar-account-menu"
        class="fixed z-[100] p-1.5 overflow-y-auto overscroll-contain rounded-xl border border-slate-600/70 bg-slate-800 text-slate-200 shadow-2xl shadow-black/40"
        :class="{ 'w-60': props.compact }"
        :style="[menuStyle, menuWidth ? { width: menuWidth } : {}]"
        @keydown="onMenuKeydown"
        @focusout="onMenuFocusout"
      >
        <a
          role="menuitem"
          :href="resolveHref('/settings/account')"
          data-test="sidebar-account-settings"
          class="d-btn d-btn-ghost h-auto min-h-0 w-full justify-start gap-2.5 rounded-lg border-none px-2.5 py-2 text-sm font-normal text-slate-200 shadow-none hover:bg-slate-700 focus:outline-none focus-visible:bg-slate-700"
          @click="handleNavigationClick($event, openAccountSettings)"
        >
          <IconUser class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
          {{ t('account-settings') }}
        </a>
        <template v-for="section in menuSections" :key="section[0]?.group">
          <hr class="my-1.5 h-px border-0 bg-slate-700">
          <template v-for="tab in section" :key="tab.key">
            <a
              v-if="isRoutePath(tab.key)"
              :href="resolveHref(tab.key)"
              role="menuitem"
              :data-test="`sidebar-menu-${tab.key.replace(/^[#/]/, '')}`"
              :aria-label="tab.key === '/changelog' && appVersionLabel ? `${tabLabel(tab)} (${appVersionLabel})` : tabLabel(tab)"
              class="d-btn d-btn-ghost h-auto min-h-0 w-full justify-start gap-2.5 rounded-lg border-none px-2.5 py-2 text-sm font-normal text-slate-200 shadow-none hover:bg-slate-700 focus:outline-none focus-visible:bg-slate-700"
              @click="handleNavigationClick($event, () => openMenuTab(tab))"
            >
              <component :is="tab.icon" class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
              <span class="flex-1 text-left first-letter:uppercase">{{ tabLabel(tab) }}</span>
              <span
                v-if="tab.key === '/changelog' && appVersionLabel"
                data-test="sidebar-account-version"
                class="shrink-0 font-mono text-xs tabular-nums text-slate-400"
              >
                {{ appVersionLabel }}
              </span>
              <IconExternal v-if="tab.redirect" class="size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
            </a>
            <a
              v-else-if="tab.href"
              :href="tab.href"
              target="_blank"
              rel="noopener noreferrer"
              role="menuitem"
              :data-test="`sidebar-menu-${tab.key.replace(/^[#/]/, '')}`"
              :aria-label="tabLabel(tab)"
              class="d-btn d-btn-ghost h-auto min-h-0 w-full justify-start gap-2.5 rounded-lg border-none px-2.5 py-2 text-sm font-normal text-slate-200 shadow-none hover:bg-slate-700 focus:outline-none focus-visible:bg-slate-700"
              @click="handleNavigationClick($event, () => openMenuTab(tab))"
            >
              <component :is="tab.icon" class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
              <span class="flex-1 text-left first-letter:uppercase">{{ tabLabel(tab) }}</span>
              <IconExternal v-if="tab.redirect" class="size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
            </a>
            <button
              v-else
              type="button"
              role="menuitem"
              :data-test="`sidebar-menu-${tab.key.replace(/^[#/]/, '')}`"
              :aria-label="tabLabel(tab)"
              class="d-btn d-btn-ghost h-auto min-h-0 w-full justify-start gap-2.5 rounded-lg border-none px-2.5 py-2 text-sm font-normal text-slate-200 shadow-none hover:bg-slate-700 focus:outline-none focus-visible:bg-slate-700"
              @click="openMenuTab(tab)"
            >
              <component :is="tab.icon" class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
              <span class="flex-1 text-left first-letter:uppercase">{{ tabLabel(tab) }}</span>
              <IconExternal v-if="tab.redirect" class="size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
            </button>
          </template>
        </template>
        <hr class="my-1.5 h-px border-0 bg-slate-700">
        <button
          type="button"
          role="menuitem"
          data-test="sidebar-sign-out"
          class="d-btn d-btn-ghost h-auto min-h-0 w-full justify-start gap-2.5 rounded-lg border-none px-2.5 py-2 text-sm font-normal text-slate-200 shadow-none hover:bg-slate-700 focus:outline-none focus-visible:bg-slate-700 disabled:opacity-50"
          :disabled="isLoggingOut"
          @click="logOut"
        >
          <IconLogout class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
          {{ t('sign-out') }}
        </button>
      </div>
    </Teleport>
  </div>
</template>
