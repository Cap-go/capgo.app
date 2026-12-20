<script setup lang="ts">
import type { BreadcrumbFooterAction, BreadcrumbOption, BreadcrumbSegment } from '~/composables/useBreadcrumbs'
import type { NavigationTarget } from '~/utils/navigationLink'
import { computed, ref, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import SearchInput from '~/components/forms/SearchInput.vue'
import Spinner from '~/components/Spinner.vue'
import { useDropdownMenu } from '~/composables/useDropdownMenu'
import IconCheck from '~/icons/check.svg?component'
import IconChevronDown from '~/icons/chevron-down.svg?component'
import { getCachedImageSrc, preloadImage } from '~/services/imageCache'
import { getOptionalRouter, handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const props = defineProps<{
  segment: BreadcrumbSegment
  isLast?: boolean
}>()

const { t } = useI18n()
const route = useRoute()
const router = getOptionalRouter()
const menuId = useId()
const searchQuery = ref('')

const triggerButton = useTemplateRef<HTMLButtonElement>('triggerButton')
const menuPanel = useTemplateRef<HTMLDivElement>('menuPanel')
const searchInput = useTemplateRef<InstanceType<typeof SearchInput>>('searchInput')

const options = computed(() => props.segment.options ?? [])
const showSearch = computed(() => Boolean(props.segment.searchable) || options.value.length > 5)

const filteredOptions = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  if (!query)
    return options.value
  return options.value.filter(option =>
    option.label.toLowerCase().includes(query)
    || (option.subtitle?.toLowerCase().includes(query) ?? false)
    || (option.groupLabel?.toLowerCase().includes(query) ?? false),
  )
})

const { isOpen, menuStyle, close, toggle, onMenuKeydown } = useDropdownMenu({
  triggerRef: triggerButton,
  panelRef: menuPanel,
  searchRef: searchInput,
  showSearch: () => showSearch.value,
  activeItemSelector: '[role="menuitem"][aria-current="page"]',
  onOpen: () => {
    searchQuery.value = ''
  },
  onClose: () => {
    searchQuery.value = ''
  },
})

function preloadOptionIcons() {
  let preloaded = 0
  for (const option of options.value) {
    if (!option.iconUrl)
      continue
    preloadImage(option.iconUrl)
    if (++preloaded >= 20)
      break
  }
}

function handleSelect(option: BreadcrumbOption) {
  close()
  option.onSelect()
}

function handleAction(option: BreadcrumbOption) {
  close()
  option.action?.onClick()
}

function handleFooterAction(action: BreadcrumbFooterAction) {
  close()
  action.onSelect()
}

function resolveHref(to: NavigationTarget): string {
  return resolveRouterHref(router, to)
}

watch(() => route.fullPath, () => {
  close()
})
</script>

<template>
  <button
    ref="triggerButton"
    type="button"
    class="d-btn d-btn-ghost d-btn-sm h-8 min-h-8 max-w-[9.5rem] gap-1 rounded-md border-none px-1.5 font-normal shadow-none transition-colors hover:bg-slate-200/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:max-w-[14rem] sm:px-2 dark:hover:bg-slate-800 lg:hover:bg-slate-700/70"
    :class="props.isLast
      ? 'font-medium text-slate-900 dark:text-white lg:text-white'
      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 lg:text-slate-300 lg:hover:text-white'"
    :data-test="props.segment.testId"
    :aria-label="t('breadcrumb-switch-label', { label: props.segment.label })"
    :aria-expanded="isOpen"
    :aria-controls="menuId"
    aria-haspopup="menu"
    @click="toggle"
    @pointerenter="preloadOptionIcons"
  >
    <img
      v-if="props.segment.iconUrl"
      :src="getCachedImageSrc(props.segment.iconUrl)"
      :alt="`${props.segment.label} icon`"
      class="size-4 shrink-0 rounded-[4px] object-cover ring-1 ring-slate-200 dark:ring-white/10 lg:ring-white/15"
    >
    <span
      v-else-if="props.segment.iconLoading"
      class="flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-slate-200 dark:bg-slate-700 lg:bg-slate-700"
    >
      <Spinner size="size-2.5" color="fill-blue-500 text-slate-300 dark:text-slate-600" />
    </span>
    <span
      v-else-if="props.segment.iconFallback"
      class="flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-slate-200 text-[9px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200 lg:bg-slate-700 lg:text-slate-200"
      aria-hidden="true"
    >
      {{ props.segment.iconFallback }}
    </span>
    <span class="truncate">{{ props.segment.label }}</span>
    <IconChevronDown
      class="h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform duration-150 dark:text-slate-500 lg:text-slate-400"
      :class="{ 'rotate-180': isOpen }"
      aria-hidden="true"
    />
  </button>

  <Teleport to="body">
    <div
      v-if="isOpen"
      :id="menuId"
      ref="menuPanel"
      role="menu"
      :style="menuStyle"
      class="fixed z-70 flex w-[min(calc(100vw-24px),18rem)] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg sm:w-auto sm:min-w-[13.5rem] sm:max-w-[18rem] dark:border-slate-700 dark:bg-slate-800"
      data-test="breadcrumb-dropdown-menu"
      @keydown="onMenuKeydown"
    >
      <div v-if="showSearch" class="shrink-0 border-b border-slate-200 p-2 dark:border-slate-700">
        <SearchInput
          ref="searchInput"
          v-model="searchQuery"
          size="sm"
          clearable
          :placeholder="t('breadcrumb-filter-placeholder')"
          :aria-label="t('breadcrumb-filter-placeholder')"
          :clear-label="t('clear-filters')"
          input-test-id="breadcrumb-dropdown-search"
        />
      </div>

      <div class="flex-1 overflow-y-auto p-1.5">
        <p
          v-if="filteredOptions.length === 0"
          class="px-2.5 py-2 text-xs text-slate-500 dark:text-slate-400"
        >
          {{ t('no-matching-results') }}
        </p>
        <template v-for="option in filteredOptions" :key="option.id">
          <div
            v-if="option.dividerBefore && !searchQuery.trim()"
            class="my-1.5 border-t border-slate-200 dark:border-slate-700"
            role="separator"
          />
          <div
            v-if="option.groupLabel && !searchQuery.trim()"
            class="px-2.5 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500"
          >
            {{ option.groupLabel }}
          </div>
          <div
            class="group/row flex items-center gap-0.5 rounded-lg transition-colors"
            :class="option.active
              ? 'bg-slate-100 dark:bg-slate-700/80'
              : 'hover:bg-slate-100/80 dark:hover:bg-slate-700/50'"
          >
            <a
              v-if="option.to"
              :href="resolveHref(option.to)"
              role="menuitem"
              :aria-label="option.label"
              :aria-current="option.active ? 'page' : undefined"
              class="d-btn d-btn-ghost d-btn-sm flex h-auto min-h-10 flex-1 min-w-0 items-center justify-between gap-2 rounded-lg border-none bg-transparent px-2.5 py-2 text-left text-sm font-normal shadow-none transition-colors hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:min-h-8 sm:py-1.5"
              :class="option.active
                ? 'font-medium text-slate-900 dark:text-white'
                : 'text-slate-700 group-hover/row:text-slate-900 dark:text-slate-200 dark:group-hover/row:text-white'"
              @click="handleNavigationClick($event, () => handleSelect(option))"
            >
              <span class="flex min-w-0 items-center gap-2">
                <img
                  v-if="option.iconUrl"
                  :src="getCachedImageSrc(option.iconUrl)"
                  :alt="`${option.label} icon`"
                  loading="lazy"
                  class="size-5 shrink-0 rounded-md object-cover ring-1 ring-slate-200 dark:ring-white/10"
                >
                <span
                  v-else-if="option.iconLoading"
                  class="flex size-5 shrink-0 items-center justify-center rounded-md bg-slate-200 dark:bg-slate-700"
                >
                  <Spinner size="size-2.5" color="fill-blue-500 text-slate-300 dark:text-slate-600" />
                </span>
                <span
                  v-else-if="option.iconFallback"
                  class="flex size-5 shrink-0 items-center justify-center rounded-md bg-slate-200 text-[10px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200"
                  aria-hidden="true"
                >
                  {{ option.iconFallback }}
                </span>
                <component
                  :is="option.icon"
                  v-else-if="option.icon"
                  class="h-4 w-4 shrink-0"
                  :class="option.active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 dark:text-slate-500'"
                  aria-hidden="true"
                />
                <span class="flex min-w-0 flex-col">
                  <span class="truncate">{{ option.label }}</span>
                  <span
                    v-if="option.subtitle"
                    class="truncate font-mono text-[11px] text-slate-400 dark:text-slate-500"
                  >
                    {{ option.subtitle }}
                  </span>
                </span>
                <span
                  v-if="option.badge"
                  class="d-badge d-badge-xs shrink-0 border-0 bg-slate-200 text-[10px] font-medium text-slate-600 dark:bg-slate-700 dark:text-slate-300"
                >
                  {{ option.badge }}
                </span>
              </span>
              <IconCheck
                v-if="option.active"
                class="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400"
                aria-hidden="true"
              />
            </a>
            <button
              v-else
              type="button"
              role="menuitem"
              :aria-label="option.label"
              :aria-current="option.active ? 'page' : undefined"
              class="d-btn d-btn-ghost d-btn-sm flex h-auto min-h-10 flex-1 min-w-0 items-center justify-between gap-2 rounded-lg border-none bg-transparent px-2.5 py-2 text-left text-sm font-normal shadow-none transition-colors hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:min-h-8 sm:py-1.5"
              :class="option.active
                ? 'font-medium text-slate-900 dark:text-white'
                : 'text-slate-700 group-hover/row:text-slate-900 dark:text-slate-200 dark:group-hover/row:text-white'"
              @click="handleSelect(option)"
            >
              <span class="flex min-w-0 items-center gap-2">
                <img
                  v-if="option.iconUrl"
                  :src="getCachedImageSrc(option.iconUrl)"
                  :alt="`${option.label} icon`"
                  loading="lazy"
                  class="size-5 shrink-0 rounded-md object-cover ring-1 ring-slate-200 dark:ring-white/10"
                >
                <span
                  v-else-if="option.iconLoading"
                  class="flex size-5 shrink-0 items-center justify-center rounded-md bg-slate-200 dark:bg-slate-700"
                >
                  <Spinner size="size-2.5" color="fill-blue-500 text-slate-300 dark:text-slate-600" />
                </span>
                <span
                  v-else-if="option.iconFallback"
                  class="flex size-5 shrink-0 items-center justify-center rounded-md bg-slate-200 text-[10px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200"
                  aria-hidden="true"
                >
                  {{ option.iconFallback }}
                </span>
                <component
                  :is="option.icon"
                  v-else-if="option.icon"
                  class="h-4 w-4 shrink-0"
                  :class="option.active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 dark:text-slate-500'"
                  aria-hidden="true"
                />
                <span class="flex min-w-0 flex-col">
                  <span class="truncate">{{ option.label }}</span>
                  <span
                    v-if="option.subtitle"
                    class="truncate font-mono text-[11px] text-slate-400 dark:text-slate-500"
                  >
                    {{ option.subtitle }}
                  </span>
                </span>
                <span
                  v-if="option.badge"
                  class="d-badge d-badge-xs shrink-0 border-0 bg-slate-200 text-[10px] font-medium text-slate-600 dark:bg-slate-700 dark:text-slate-300"
                >
                  {{ option.badge }}
                </span>
              </span>
              <IconCheck
                v-if="option.active"
                class="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400"
                aria-hidden="true"
              />
            </button>
            <a
              v-if="option.action?.to"
              :href="resolveHref(option.action.to)"
              class="d-btn d-btn-ghost d-btn-xs mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border-none p-0 text-slate-400 shadow-none transition-colors hover:bg-slate-200/80 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-slate-400 dark:hover:bg-slate-600/80 dark:hover:text-white"
              :aria-label="option.action.label"
              :title="option.action.title ?? option.action.label"
              @click.stop="handleNavigationClick($event, () => handleAction(option))"
            >
              <component :is="option.action.icon" class="size-3.5" aria-hidden="true" />
            </a>
            <button
              v-else-if="option.action"
              type="button"
              class="d-btn d-btn-ghost d-btn-xs mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border-none p-0 text-slate-400 shadow-none transition-colors hover:bg-slate-200/80 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-slate-400 dark:hover:bg-slate-600/80 dark:hover:text-white"
              :aria-label="option.action.label"
              :title="option.action.title ?? option.action.label"
              @click.stop="handleAction(option)"
            >
              <component :is="option.action.icon" class="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </template>
      </div>
      <div
        v-if="props.segment.footerActions?.length"
        class="shrink-0 space-y-0.5 border-t border-slate-200 p-1.5 dark:border-slate-700"
      >
        <template v-for="footerAction in props.segment.footerActions" :key="footerAction.id">
          <a
            v-if="footerAction.to"
            :href="resolveHref(footerAction.to)"
            role="menuitem"
            :data-test="footerAction.testId"
            class="d-btn d-btn-ghost d-btn-sm flex h-auto min-h-9 w-full items-center justify-between gap-2 rounded-lg border-none px-2.5 py-1.5 text-left text-sm font-normal text-slate-600 shadow-none hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-slate-300 dark:hover:bg-slate-700/50 dark:hover:text-white"
            @click="handleNavigationClick($event, () => handleFooterAction(footerAction))"
          >
            <span class="flex min-w-0 items-center gap-2">
              <component
                :is="footerAction.icon"
                v-if="footerAction.icon"
                class="size-4 shrink-0 text-slate-400"
                aria-hidden="true"
              />
              <span class="truncate">{{ footerAction.label }}</span>
            </span>
            <span
              v-if="footerAction.count !== undefined"
              class="d-badge d-badge-xs shrink-0 border-0 bg-slate-200/90 text-[10px] font-medium tabular-nums text-slate-600 dark:bg-slate-700 dark:text-slate-300"
            >
              {{ footerAction.count }}
            </span>
          </a>
          <button
            v-else
            type="button"
            role="menuitem"
            :data-test="footerAction.testId"
            class="d-btn d-btn-ghost d-btn-sm flex h-auto min-h-9 w-full items-center justify-between gap-2 rounded-lg border-none px-2.5 py-1.5 text-left text-sm font-normal text-slate-600 shadow-none hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-slate-300 dark:hover:bg-slate-700/50 dark:hover:text-white"
            @click="handleFooterAction(footerAction)"
          >
            <span class="flex min-w-0 items-center gap-2">
              <component
                :is="footerAction.icon"
                v-if="footerAction.icon"
                class="size-4 shrink-0 text-slate-400"
                aria-hidden="true"
              />
              <span class="truncate">{{ footerAction.label }}</span>
            </span>
            <span
              v-if="footerAction.count !== undefined"
              class="d-badge d-badge-xs shrink-0 border-0 bg-slate-200/90 text-[10px] font-medium tabular-nums text-slate-600 dark:bg-slate-700 dark:text-slate-300"
            >
              {{ footerAction.count }}
            </span>
          </button>
        </template>
      </div>
    </div>
  </Teleport>
</template>
