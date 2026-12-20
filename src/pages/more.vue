<script setup lang="ts">
import type { Tab } from '~/components/comp_def'
import type { NavigationTarget } from '~/utils/navigationLink'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import PageHeader from '~/components/PageHeader.vue'
import { useAppNavigation } from '~/composables/useAppNavigation'
import { TABBAR_KEYS } from '~/composables/useNativeChrome'
import IconChevronRight from '~/icons/chevron-right.svg?component'
import IconExternal from '~/icons/external-link.svg?component'
import IconLogout from '~/icons/log-out.svg?component'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { handleNavigationClick, isRoutePath, resolveRouterHref } from '~/utils/navigationLink'

// The "More" tab of the Capacitor app: account first (the native app has no
// profile menu), then the destinations that are not on the tabbar, then help
// and staff links. Same entries as the web sidebar and account menu.
const { t } = useI18n()
const router = useRouter()
const main = useMainStore()
const dialogStore = useDialogV2Store()
const displayStore = useDisplayStore()
const { tabs, menuTabs, openTab, tabLabel } = useAppNavigation()
displayStore.NavTitle = t('more-menu')

const rawAppVersion = String(import.meta.env.VITE_APP_VERSION ?? '').trim()
const appVersionLabel = rawAppVersion ? (rawAppVersion.startsWith('v') ? rawAppVersion : `v${rawAppVersion}`) : ''

const tabbarKeys: readonly string[] = TABBAR_KEYS
const unspoofTab = computed(() => tabs.value.find(tab => tab.key === '#unspoof'))
const sections = computed(() => [
  tabs.value.filter(tab => !tabbarKeys.includes(tab.key) && tab.key !== '#unspoof'),
  menuTabs.value.filter(tab => tab.group === 'help'),
  menuTabs.value.filter(tab => tab.group === 'admin'),
].filter(section => section.length > 0))

const displayName = computed(() => `${main.user?.first_name ?? ''} ${main.user?.last_name ?? ''}`.trim())
const initials = computed(() => {
  const first = main.user?.first_name?.[0] ?? ''
  const last = main.user?.last_name?.[0] ?? ''
  return (first + last || main.user?.email?.[0] || '?').toUpperCase()
})

// The single Settings entry opens organization settings; here, next to the account row, name it for what it opens.
function rowLabel(tab: Tab) {
  return tab.key === '/settings/organization' ? t('organization') : tabLabel(tab)
}

function resolveHref(to: NavigationTarget): string {
  return resolveRouterHref(router, to)
}

async function signOut() {
  dialogStore.openDialog({
    title: t('are-u-sure'),
    buttons: [
      { text: t('button-cancel'), role: 'cancel' },
      {
        text: t('logout'),
        role: 'danger',
        id: 'confirm-button',
        handler: async () => {
          await main.logout()
          await router.replace('/login')
        },
      },
    ],
  })
  await dialogStore.onDialogDismiss()
}
</script>

<template>
  <div data-native-scroll data-test="more-page" class="h-full overflow-y-auto px-4 pt-2 pb-8 sm:px-6">
    <div class="mx-auto flex max-w-xl flex-col gap-4">
      <PageHeader :title="t('more-menu')" />
      <button
        v-if="unspoofTab"
        type="button"
        data-test="more-unspoof"
        class="d-btn d-btn-error d-btn-outline h-auto min-h-12 w-full justify-start gap-3 rounded-xl px-4 text-left text-sm font-medium"
        @click="openTab(unspoofTab)"
      >
        <component :is="unspoofTab.icon" class="size-5 shrink-0" aria-hidden="true" />
        <span class="flex-1">{{ tabLabel(unspoofTab) }}</span>
      </button>

      <RouterLink
        to="/settings/account"
        data-test="more-account"
        class="d-btn d-btn-ghost h-auto min-h-16 w-full justify-start gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-left font-normal shadow-sm dark:border-white/10 dark:bg-slate-800/60"
      >
        <img v-if="main.user?.image_url" :src="main.user.image_url" alt="" class="size-10 shrink-0 rounded-full object-cover">
        <span v-else class="flex size-10 shrink-0 items-center justify-center rounded-full bg-slate-700 text-sm font-semibold text-white" aria-hidden="true">{{ initials }}</span>
        <span class="min-w-0 flex-1">
          <span class="block truncate text-sm font-semibold text-slate-900 dark:text-white">{{ displayName || main.user?.email }}</span>
          <span class="block truncate text-xs text-slate-500 dark:text-slate-400">{{ t('account-settings') }}</span>
        </span>
        <IconChevronRight class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
      </RouterLink>

      <ul
        v-for="(section, index) in sections"
        :key="index"
        class="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:divide-white/10 dark:border-white/10 dark:bg-slate-800/60"
      >
        <li v-for="tab in section" :key="tab.key">
          <a
            v-if="isRoutePath(tab.key)"
            :href="resolveHref(tab.key)"
            :data-test="`more-item-${tab.key.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}`"
            class="d-btn d-btn-ghost h-auto min-h-12 w-full justify-start gap-3 rounded-none border-none px-4 text-left text-sm font-normal text-slate-800 dark:text-slate-100"
            @click="handleNavigationClick($event, () => openTab(tab))"
          >
            <component :is="tab.icon" class="size-5 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
            <span class="flex-1">{{ rowLabel(tab) }}</span>
            <span
              v-if="tab.key === '/changelog' && appVersionLabel"
              data-test="more-version"
              class="shrink-0 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400"
            >
              {{ appVersionLabel }}
            </span>
            <IconExternal v-if="tab.redirect" class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
            <IconChevronRight v-else class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
          </a>
          <a
            v-else-if="tab.href"
            :href="tab.href"
            target="_blank"
            rel="noopener noreferrer"
            :data-test="`more-item-${tab.key.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}`"
            class="d-btn d-btn-ghost h-auto min-h-12 w-full justify-start gap-3 rounded-none border-none px-4 text-left text-sm font-normal text-slate-800 dark:text-slate-100"
            @click="handleNavigationClick($event, () => openTab(tab))"
          >
            <component :is="tab.icon" class="size-5 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
            <span class="flex-1">{{ rowLabel(tab) }}</span>
            <IconExternal v-if="tab.redirect" class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
            <IconChevronRight v-else class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
          </a>
          <button
            v-else
            type="button"
            :data-test="`more-item-${tab.key.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}`"
            class="d-btn d-btn-ghost h-auto min-h-12 w-full justify-start gap-3 rounded-none border-none px-4 text-left text-sm font-normal text-slate-800 dark:text-slate-100"
            @click="openTab(tab)"
          >
            <component :is="tab.icon" class="size-5 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
            <span class="flex-1">{{ rowLabel(tab) }}</span>
            <IconExternal v-if="tab.redirect" class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
            <IconChevronRight v-else class="size-4 shrink-0 text-slate-400" aria-hidden="true" />
          </button>
        </li>
      </ul>

      <button
        type="button"
        data-test="more-sign-out"
        class="d-btn d-btn-ghost h-auto min-h-12 w-full justify-start gap-3 rounded-xl border border-slate-200 bg-white px-4 text-left text-sm font-medium text-red-600 shadow-sm dark:border-white/10 dark:bg-slate-800/60 dark:text-red-400"
        @click="signOut"
      >
        <IconLogout class="size-5 shrink-0" aria-hidden="true" />
        <span class="flex-1">{{ t('logout') }}</span>
      </button>
    </div>
  </div>
</template>

<route lang="yaml">
path: /more
</route>
