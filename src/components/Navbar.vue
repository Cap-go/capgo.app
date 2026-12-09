<script setup lang="ts">
import { useMediaQuery } from '@vueuse/core'
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import IconChevronRight from '~icons/lucide/chevron-right'
import IconPanelLeft from '~icons/lucide/panel-left'
import IconMenu from '~icons/material-symbols/menu-rounded'
import { useBreadcrumbs } from '~/composables/useBreadcrumbs'
import { getCachedImageSrc } from '~/services/imageCache'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import Banner from './Banner.vue'
import BreadcrumbDropdown from './BreadcrumbDropdown.vue'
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
})

defineEmits(['toggleSidebar', 'toggleSidebarCollapse'])
const displayStore = useDisplayStore()
const main = useMainStore()
const organizationStore = useOrganizationStore()
const { t } = useI18n()
const { segments } = useBreadcrumbs()
const isSmallAndUp = useMediaQuery('(min-width: 640px)')
const breadcrumbNav = useTemplateRef<HTMLElement>('breadcrumbNav')
const hasOrgCrumb = computed(() => Boolean(main.user) && organizationStore.organizations.length > 0)

// On narrow phones (< sm), drop the static "Apps" root prefix when the searchable
// app switcher follows it so the active app and section crumbs fit cleanly.
const visibleSegments = computed(() => {
  if (!isSmallAndUp.value && segments.value.length > 2 && segments.value[0]?.id === 'apps')
    return segments.value.slice(1)
  return segments.value
})

watch(
  () => visibleSegments.value.map(segment => `${segment.id}:${segment.label}`).join('|'),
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
    class="relative z-40 shrink-0 bg-slate-100 dark:bg-slate-900"
    :class="{ 'border-b border-slate-200/80 dark:border-slate-800': visibleSegments.length > 0 || hasOrgCrumb }"
  >
    <div class="px-2 sm:px-4 lg:px-6">
      <div class="relative flex h-14 items-center justify-between gap-2">
        <!-- Header: Left side -->
        <div class="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2 lg:gap-2.5">
          <div class="hidden shrink-0 lg:block">
            <button
              type="button"
              class="d-btn d-btn-ghost d-btn-square d-btn-sm dark:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 text-slate-500 dark:hover:text-slate-50 hover:text-slate-600"
              data-test="sidebar-collapse-toggle"
              aria-controls="sidebar"
              :aria-expanded="!props.sidebarCollapsed"
              :aria-label="props.sidebarCollapsed ? t('expand-sidebar') : t('collapse-sidebar')"
              @click.stop="$emit('toggleSidebarCollapse')"
            >
              <span class="sr-only">{{ props.sidebarCollapsed ? t('expand-sidebar') : t('collapse-sidebar') }}</span>
              <IconPanelLeft class="h-5 w-5 [stroke-width:1.5]" />
            </button>
          </div>
          <!-- Hamburger button -->
          <button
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
            v-if="main.user || visibleSegments.length > 0"
            ref="breadcrumbNav"
            class="min-w-0 flex-1 overflow-x-auto no-scrollbar"
            aria-label="Breadcrumb"
            data-test="navbar-breadcrumbs"
          >
            <ol class="inline-flex items-center gap-0.5 whitespace-nowrap text-sm">
              <li v-if="main.user" class="flex shrink-0 items-center">
                <DropdownOrganization :is-last="visibleSegments.length === 0" />
              </li>
              <li v-for="(segment, i) in visibleSegments" :key="segment.id" class="flex shrink-0 items-center">
                <IconChevronRight
                  v-if="i > 0 || hasOrgCrumb"
                  class="mx-0.5 h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-slate-500"
                  aria-hidden="true"
                />
                <BreadcrumbDropdown
                  v-if="segment.options && segment.options.length > 1"
                  :segment="segment"
                  :is-last="i === visibleSegments.length - 1"
                />
                <router-link
                  v-else-if="segment.to && i < visibleSegments.length - 1"
                  :to="segment.to"
                  :data-test="segment.testId"
                  class="inline-flex h-8 max-w-[10rem] items-center gap-1.5 rounded-md px-1.5 text-sm text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:max-w-[14rem] sm:px-2 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                >
                  <img
                    v-if="segment.iconUrl"
                    :src="getCachedImageSrc(segment.iconUrl)"
                    :alt="`${segment.label} icon`"
                    class="size-4 shrink-0 rounded-[4px] object-cover ring-1 ring-slate-200 dark:ring-white/10"
                  >
                  <span
                    v-else-if="segment.iconFallback"
                    class="flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-slate-200 text-[9px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200"
                    aria-hidden="true"
                  >
                    {{ segment.iconFallback }}
                  </span>
                  <span class="truncate">{{ segment.label }}</span>
                </router-link>
                <span
                  v-else
                  :data-test="segment.testId"
                  class="inline-flex h-8 max-w-[11rem] items-center px-1.5 text-sm font-medium text-slate-900 sm:max-w-[16rem] sm:px-2 dark:text-white"
                  :aria-current="i === visibleSegments.length - 1 ? 'page' : undefined"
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

        <!-- Right side: banner (on mobile/tablet, yield full width to deep breadcrumbs) -->
        <div :class="visibleSegments.length > 1 ? 'hidden shrink-0 lg:flex' : 'flex shrink-0'">
          <Banner desktop />
        </div>
      </div>
    </div>
  </header>
</template>
