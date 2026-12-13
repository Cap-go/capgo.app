<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAppSectionNav } from '~/composables/useAppSectionNav'
import { useBreadcrumbs } from '~/composables/useBreadcrumbs'
import IconChevronLeft from '~/icons/chevron-left.svg?component'
import IconChevronRight from '~/icons/chevron-right.svg?component'
import IconMenu from '~/icons/menu.svg?component'
import IconPanelLeft from '~/icons/panel-left.svg?component'
import { getCachedImageSrc } from '~/services/imageCache'
import { useAppAlertsStore } from '~/stores/appAlerts'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import Banner from './Banner.vue'
import BreadcrumbDropdown from './BreadcrumbDropdown.vue'
import AlertsMenu from './dashboard/AlertsMenu.vue'
import DropdownOrganization from './dashboard/DropdownOrganization.vue'

const props = defineProps({
  sidebarOpen: {
    type: Boolean,
    default: false,
  },
  sidebarCollapsed: {
    type: Boolean,
    default: false,
  },
  showMobileMenu: {
    type: Boolean,
    default: true,
  },
  stickyMobile: {
    type: Boolean,
    default: false,
  },
  nativeShell: {
    type: Boolean,
    default: false,
  },
  showBackButton: {
    type: Boolean,
    default: false,
  },
})

defineEmits(['toggleSidebar', 'toggleSidebarCollapse', 'back'])
const displayStore = useDisplayStore()
const main = useMainStore()
const organizationStore = useOrganizationStore()
const appAlertsStore = useAppAlertsStore()
const appSectionNav = useAppSectionNav()
const { t } = useI18n()
const { segments } = useBreadcrumbs()
const breadcrumbNav = useTemplateRef<HTMLElement>('breadcrumbNav')
const hasOrgCrumb = computed(() => Boolean(main.user) && organizationStore.organizations.length > 0)

const activeAlertAppId = computed(() => (main.user && appSectionNav.isInApp.value ? appSectionNav.appId.value : ''))
const activeAlertApp = computed(() => (activeAlertAppId.value ? organizationStore.getAppByAppId(activeAlertAppId.value) : null))
const currentOrgApps = computed(() => {
  const orgId = organizationStore.currentOrganization?.gid
  return orgId ? organizationStore.getAppsByOrgId(orgId) : []
})
const activeLiveAlerts = computed(() => {
  const current = appAlertsStore.liveState
  if (!current || current.appId !== activeAlertAppId.value)
    return null
  return current
})

watch(
  () => segments.value.map(segment => `${segment.id}:${segment.label}`).join('|'),
  async () => {
    await nextTick()
    if (breadcrumbNav.value)
      breadcrumbNav.value.scrollLeft = breadcrumbNav.value.scrollWidth
  },
  { immediate: true },
)

// Flat top-level pages have no breadcrumbs; fall back to the page title on mobile.
const mobileTitle = computed(() => {
  if (displayStore.NavTitle)
    return displayStore.NavTitle
  const last = displayStore.pathTitle.at(-1)
  if (!last)
    return ''
  return last.translate === false ? last.name : t(last.name)
})
</script>

<template>
  <header
    class="z-40 w-full shrink-0 border-b border-slate-200/90 bg-slate-100 dark:border-slate-800 dark:bg-slate-900 lg:border-slate-700/80 lg:bg-slate-800 lg:dark:border-slate-700/80 lg:dark:bg-slate-800"
    :class="props.stickyMobile ? 'sticky top-0 pt-safe lg:relative lg:pt-0' : (props.nativeShell ? 'relative pt-safe px-safe' : 'relative')"
  >
    <div
      class="px-2 sm:px-4 transition-[padding-inline] duration-500 ease-in-out motion-reduce:!transition-none"
      :class="props.nativeShell ? 'px-2 sm:px-4' : (props.sidebarCollapsed ? 'lg:pl-0 lg:pr-3' : 'lg:px-3')"
    >
      <div class="relative flex h-14 items-center justify-between gap-2 lg:h-12">
        <!-- Header: Left side -->
        <div class="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
          <div v-if="!props.nativeShell" class="hidden shrink-0 items-center lg:flex">
            <router-link
              class="capgo-logo-link flex h-10 w-12 shrink-0 items-center justify-center rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              to="/apps"
              aria-label="Capgo - Go to dashboard"
            >
              <img src="/capgo.webp" alt="Capgo logo" class="capgo-logo-mark h-7 w-7 shrink-0">
            </router-link>
            <button
              type="button"
              class="d-btn d-btn-ghost d-btn-square d-btn-sm text-slate-300 hover:bg-slate-700/70 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              data-test="sidebar-collapse-toggle"
              aria-controls="sidebar"
              :aria-expanded="!props.sidebarCollapsed"
              :aria-label="props.sidebarCollapsed ? t('expand-sidebar') : t('collapse-sidebar')"
              @click.stop="$emit('toggleSidebarCollapse')"
            >
              <span class="sr-only">{{ props.sidebarCollapsed ? t('expand-sidebar') : t('collapse-sidebar') }}</span>
              <IconPanelLeft class="h-5 w-5 [stroke-width:1.5]" />
            </button>
            <span
              v-if="hasOrgCrumb || segments.length > 0"
              class="mx-1.5 h-4 w-px shrink-0 bg-slate-600"
              aria-hidden="true"
            />
          </div>
          <!-- Native shell back button (below tab roots) -->
          <button
            v-if="props.showBackButton"
            type="button"
            class="d-btn d-btn-ghost d-btn-square d-btn-sm shrink-0 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-white lg:text-slate-200 lg:hover:bg-slate-700/70 lg:hover:text-white"
            data-test="navbar-back-button"
            :aria-label="t('back')"
            @click="$emit('back')"
          >
            <IconChevronLeft class="h-5 w-5" aria-hidden="true" />
          </button>
          <!-- Hamburger button (hidden on mobile web when the floating bottom tabbar replaces the drawer) -->
          <button
            v-if="props.showMobileMenu && !props.nativeShell"
            type="button"
            class="shrink-0 p-1 rounded-md lg:hidden dark:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 text-slate-500 dark:hover:text-slate-50 hover:text-slate-600"
            data-test="sidebar-mobile-toggle"
            aria-controls="sidebar"
            :aria-expanded="props.sidebarOpen"
            :aria-label="props.sidebarOpen ? t('close-sidebar') : t('open-sidebar')"
            @click.stop="$emit('toggleSidebar')"
          >
            <span class="sr-only">{{ props.sidebarOpen ? t('close-sidebar') : t('open-sidebar') }}</span>
            <IconMenu class="w-6 h-6 fill-current" />
          </button>

          <!-- Interactive hierarchy breadcrumbs (Org > App > Section > Sub-page) on desktop and mobile -->
          <nav
            v-if="main.user || segments.length > 0"
            ref="breadcrumbNav"
            class="flex min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden touch-pan-x overscroll-x-contain no-scrollbar"
            aria-label="Breadcrumb"
            data-test="navbar-breadcrumbs"
          >
            <ol class="flex shrink-0 items-center gap-0.5 whitespace-nowrap text-sm">
              <li v-if="main.user" class="flex shrink-0 items-center">
                <DropdownOrganization :is-last="segments.length === 0" />
              </li>
              <li v-for="(segment, i) in segments" :key="segment.id" class="flex shrink-0 items-center">
                <IconChevronRight
                  v-if="i > 0 || hasOrgCrumb"
                  class="mx-0.5 h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-slate-500 lg:text-slate-500"
                  aria-hidden="true"
                />
                <BreadcrumbDropdown
                  v-if="(segment.options && segment.options.length > 1) || segment.footerActions?.length"
                  :segment="segment"
                  :is-last="i === segments.length - 1"
                />
                <router-link
                  v-else-if="segment.to && i < segments.length - 1"
                  :to="segment.to"
                  :data-test="segment.testId"
                  class="inline-flex h-8 max-w-[10rem] items-center gap-1.5 rounded-md px-1.5 text-sm text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:max-w-[14rem] sm:px-2 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 lg:text-slate-300 lg:hover:bg-slate-700/70 lg:hover:text-white"
                >
                  <img
                    v-if="segment.iconUrl"
                    :src="getCachedImageSrc(segment.iconUrl)"
                    :alt="`${segment.label} icon`"
                    class="size-4 shrink-0 rounded-[4px] object-cover ring-1 ring-slate-200 dark:ring-white/10 lg:ring-white/15"
                  >
                  <span
                    v-else-if="segment.iconFallback"
                    class="flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-slate-200 text-[9px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200 lg:bg-slate-700 lg:text-slate-200"
                    aria-hidden="true"
                  >
                    {{ segment.iconFallback }}
                  </span>
                  <span class="truncate">{{ segment.label }}</span>
                </router-link>
                <span
                  v-else
                  :data-test="segment.testId"
                  class="inline-flex h-8 max-w-[11rem] items-center px-1.5 text-sm font-medium text-slate-900 sm:max-w-[16rem] sm:px-2 dark:text-white lg:text-white"
                  :aria-current="i === segments.length - 1 ? 'page' : undefined"
                >
                  <span class="truncate">{{ segment.label }}</span>
                </span>
              </li>
            </ol>
          </nav>

          <!-- Centered title on mobile for flat top-level pages (when there are no breadcrumbs) -->
          <div v-else class="min-w-0 flex-1 px-2 text-center lg:hidden">
            <div class="font-bold truncate dark:text-white first-letter:uppercase">
              {{ mobileTitle }}
            </div>
          </div>
        </div>

        <!-- Right side: billing banner + app notifications bell -->
        <div class="flex shrink-0 items-center gap-1.5">
          <div v-if="!props.nativeShell" :class="segments.length > 1 ? 'hidden shrink-0 lg:flex' : 'flex shrink-0'">
            <Banner desktop dark-surface />
          </div>
          <AlertsMenu
            v-if="main.user"
            :app-id="activeAlertAppId"
            :app-name="appSectionNav.appName.value"
            :app-icon-url="activeAlertApp?.icon_url ?? null"
            :organization-name="organizationStore.currentOrganization?.name ?? ''"
            :organization-apps="currentOrgApps"
            :release="activeLiveAlerts?.release ?? null"
            :adoption-percent="activeLiveAlerts?.adoptionPercent ?? null"
            :rollout="activeLiveAlerts?.rollout ?? null"
            @deployed="activeAlertAppId && appAlertsStore.notifyDeployed(activeAlertAppId)"
          />
        </div>
      </div>
    </div>
  </header>
</template>

<style scoped>
.capgo-logo-mark {
  transition: transform 0.3s cubic-bezier(0.3, 1.6, 0.5, 1);
}

.capgo-logo-link:focus-visible .capgo-logo-mark {
  transform: rotate(90deg) scale(1.06);
}

@media (hover: hover) and (pointer: fine) {
  .capgo-logo-link:hover .capgo-logo-mark {
    transform: rotate(90deg) scale(1.06);
  }
}

@media (prefers-reduced-motion: reduce) {
  .capgo-logo-mark {
    transition: none;
  }

  .capgo-logo-link:focus-visible .capgo-logo-mark {
    transform: none;
  }

  @media (hover: hover) and (pointer: fine) {
    .capgo-logo-link:hover .capgo-logo-mark {
      transform: none;
    }
  }
}
</style>
