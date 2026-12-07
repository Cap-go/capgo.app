<script setup lang="ts">
import type { Tab } from '~/components/comp_def'
import { onClickOutside, onKeyStroke, useEventListener } from '@vueuse/core'
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import IconChevronsUpDown from '~icons/lucide/chevrons-up-down'
import IconExternal from '~icons/lucide/external-link'
import IconLogout from '~icons/lucide/log-out'
import IconUser from '~icons/lucide/user-round-cog'
import { useAppNavigation } from '~/composables/useAppNavigation'
import { useMainStore } from '~/stores/main'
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
const menuStyle = ref<Record<string, string>>({})
const displayName = computed(() => `${main.user?.first_name ?? ''} ${main.user?.last_name ?? ''}`.trim())
const triggerLabel = computed(() => [displayName.value, main.user?.email].filter(Boolean).join(', '))
const acronym = computed(() => {
  let res = 'MD'
  if (main.user?.first_name && main.user?.last_name)
    res = main.user?.first_name[0] + main.user?.last_name[0]
  else if (main.user?.first_name)
    res = main.user?.first_name[0]
  else if (main.user?.last_name)
    res = main.user?.last_name[0]
  return res.toUpperCase()
})

function close(restoreFocus = false) {
  open.value = false
  if (restoreFocus)
    trigger.value?.focus()
}

// The menu grows upward from the trigger, so cap it to the space above and scroll inside it on short screens.
// The rail is too narrow for the menu, so in compact mode it opens beside the sidebar instead of above the trigger.
function placeMenu() {
  const rect = trigger.value?.getBoundingClientRect()
  if (!rect)
    return
  const viewportMargin = 8
  const sidebarRect = trigger.value?.closest('#sidebar')?.getBoundingClientRect()
  if (!props.compact) {
    // The sidebar clips overflow, so the expanded menu must fit between its top and the trigger.
    const top = Math.max(sidebarRect?.top ?? 0, 0)
    menuStyle.value = { maxHeight: `${Math.max(0, Math.round(rect.top - top - 6 - viewportMargin))}px` }
    return
  }
  // The trigger is wider than the visible rail, so align on the sidebar edge.
  const railRight = sidebarRect?.right ?? rect.right
  menuStyle.value = {
    left: `${Math.round(railRight + 8)}px`,
    bottom: `${Math.round(window.innerHeight - rect.bottom)}px`,
    maxHeight: `${Math.max(0, Math.round(rect.bottom - viewportMargin))}px`,
  }
}

async function toggle() {
  open.value = !open.value
  if (!open.value)
    return
  placeMenu()
  await nextTick()
  menu.value?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
}

onClickOutside(menu, () => close(), { ignore: [trigger] })
onKeyStroke('Escape', () => {
  if (open.value)
    close(true)
})
// Mobile browsers fire resize when the URL bar moves, so only reposition instead of closing.
useEventListener(window, 'resize', () => {
  if (open.value)
    placeMenu()
})
watch(() => route.fullPath, () => close())
// Rail and expanded layouts place the menu differently, so close it when the layout switches.
watch(() => props.compact, () => close())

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
      class="flex items-center w-full min-h-11 rounded-lg cursor-pointer text-left text-gray-300 hover:bg-slate-700/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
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
        <span class="block text-sm text-gray-400 truncate">
          {{ main.user?.email }}
        </span>
      </span>
      <IconChevronsUpDown class="mr-3 size-4 shrink-0 text-slate-400" aria-hidden="true" />
    </button>
    <Teleport to="body" :disabled="!props.compact">
      <div
        v-if="open"
        ref="menu"
        role="menu"
        data-test="sidebar-account-menu"
        class="p-1.5 overflow-y-auto overscroll-contain rounded-xl border border-slate-600/70 bg-slate-800 text-slate-200 shadow-2xl shadow-black/40"
        :class="props.compact ? 'fixed z-[100] w-60' : 'absolute inset-x-0 bottom-full mb-1.5 z-50'"
        :style="menuStyle"
        @keydown="onMenuKeydown"
        @focusout="onMenuFocusout"
      >
        <button
          type="button"
          role="menuitem"
          data-test="sidebar-account-settings"
          class="flex items-center gap-2.5 w-full px-2.5 py-2 text-sm rounded-lg cursor-pointer hover:bg-slate-700 focus:outline-none focus-visible:bg-slate-700"
          @click="openAccountSettings"
        >
          <IconUser class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
          {{ t('account-settings') }}
        </button>
        <template v-for="section in menuSections" :key="section[0]?.group">
          <hr class="my-1.5 h-px border-0 bg-slate-700">
          <button
            v-for="tab in section"
            :key="tab.key"
            type="button"
            role="menuitem"
            :data-test="`sidebar-menu-${tab.key.replace(/^[#/]/, '')}`"
            :aria-label="tabLabel(tab)"
            class="flex items-center gap-2.5 w-full px-2.5 py-2 text-sm rounded-lg cursor-pointer hover:bg-slate-700 focus:outline-none focus-visible:bg-slate-700"
            @click="openMenuTab(tab)"
          >
            <component :is="tab.icon" class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
            <span class="flex-1 text-left first-letter:uppercase">{{ tabLabel(tab) }}</span>
            <IconExternal v-if="tab.redirect" class="size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
          </button>
        </template>
        <hr class="my-1.5 h-px border-0 bg-slate-700">
        <button
          type="button"
          role="menuitem"
          data-test="sidebar-sign-out"
          class="flex items-center gap-2.5 w-full px-2.5 py-2 text-sm rounded-lg cursor-pointer hover:bg-slate-700 focus:outline-none focus-visible:bg-slate-700 disabled:opacity-50"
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
