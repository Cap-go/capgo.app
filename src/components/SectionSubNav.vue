<script setup lang="ts">
import type { SectionSubNavGroup, SectionSubNavItem } from '~/utils/sectionSubNav'
import { useMediaQuery } from '@vueuse/core'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import IconCheck from '~icons/lucide/check'
import IconChevronDown from '~icons/lucide/chevron-down'
import IconSearch from '~icons/lucide/search'
import IconX from '~icons/lucide/x'
import { useAnchorPlacement } from '~/composables/useAnchorPopover'
import { findActiveSubNavItem } from '~/utils/sectionSubNav'

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<{
  groups: SectionSubNavGroup[]
  activeKey: string
  label: string
  /** Desktop sidebar width utility (Tailwind classes). */
  widthClass?: string
}>(), {
  widthClass: 'md:w-52',
})

const emit = defineEmits<{
  select: [key: string]
}>()

const { t } = useI18n()
const navId = useId()
// Render only the active responsive layout so screen readers and tests never
// see duplicate navigation landmarks or duplicate button names.
const isDesktop = useMediaQuery('(min-width: 768px)')
const mobileOpen = ref(false)
const mobileSearch = ref('')
const mobileMenuWidth = ref('')
const desktopNav = useTemplateRef<HTMLElement>('desktopNav')
const mobileWrapper = useTemplateRef<HTMLDivElement>('mobileWrapper')
const triggerButton = useTemplateRef<HTMLButtonElement>('triggerButton')
const mobileMenu = useTemplateRef<HTMLElement>('mobileMenu')

const { style: mobileMenuStyle, update: placeMobileMenu } = useAnchorPlacement({
  anchor: () => triggerButton.value,
  panelRef: mobileMenu,
  active: () => mobileOpen.value,
  defaultWidth: 320,
  margin: 12,
  maxHeight: () => 448,
})

function syncMobileMenuWidth() {
  const width = triggerButton.value?.offsetWidth
  mobileMenuWidth.value = width ? `${width}px` : ''
}

async function toggleMobile() {
  if (mobileOpen.value) {
    mobileOpen.value = false
    mobileSearch.value = ''
    return
  }
  mobileSearch.value = ''
  syncMobileMenuWidth()
  mobileOpen.value = true
  placeMobileMenu()
  await nextTick()
  if (!mobileOpen.value)
    return
  syncMobileMenuWidth()
  placeMobileMenu()
  const focusTarget = mobileMenu.value?.querySelector<HTMLButtonElement>('button[aria-current="page"]')
    ?? mobileMenu.value?.querySelector<HTMLButtonElement>('button[data-subnav-item]')
  focusTarget?.focus()
}

async function revealActiveDesktopItem() {
  if (!isDesktop.value)
    return
  await nextTick()
  desktopNav.value?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
}

const visibleGroups = computed(() => props.groups.filter(group => group.items.length > 0))
const totalVisibleItems = computed(() => visibleGroups.value.reduce((count, group) => count + group.items.length, 0))
const showMobileSearch = computed(() => totalVisibleItems.value > 5)
const filteredMobileGroups = computed(() => {
  const query = mobileSearch.value.trim().toLowerCase()
  if (!query)
    return visibleGroups.value
  return visibleGroups.value
    .map((group) => {
      const groupMatches = Boolean(group.label && t(group.label).toLowerCase().includes(query))
      const items = groupMatches
        ? group.items
        : group.items.filter(item => t(item.label).toLowerCase().includes(query))
      return { ...group, items }
    })
    .filter(group => group.items.length > 0)
})
const activeEntry = computed(() => findActiveSubNavItem(visibleGroups.value, props.activeKey))

const showMobileGroupPrefix = computed(() => {
  const entry = activeEntry.value
  if (!entry?.group.label)
    return false
  return t(entry.group.label).toLowerCase() !== t(entry.item.label).toLowerCase()
})

function itemTitle(item: SectionSubNavItem) {
  return item.description ? `${t(item.label)} — ${t(item.description)}` : undefined
}

function selectItem(key: string) {
  mobileOpen.value = false
  mobileSearch.value = ''
  emit('select', key)
}

function closeMobile(restoreFocus = false) {
  if (!mobileOpen.value)
    return
  mobileOpen.value = false
  mobileSearch.value = ''
  if (restoreFocus)
    triggerButton.value?.focus()
}

function handleMobileFocusOut(event: FocusEvent) {
  if (!mobileOpen.value)
    return
  const nextTarget = event.relatedTarget as Node | null
  if (nextTarget && !mobileWrapper.value?.contains(nextTarget) && !mobileMenu.value?.contains(nextTarget)) {
    mobileOpen.value = false
    mobileSearch.value = ''
  }
}

function handleResize() {
  if (mobileOpen.value)
    syncMobileMenuWidth()
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && mobileOpen.value) {
    event.preventDefault()
    closeMobile(true)
  }
}

watch(() => props.activeKey, () => {
  mobileOpen.value = false
  void revealActiveDesktopItem()
})

watch(isDesktop, (desktop) => {
  if (desktop) {
    mobileOpen.value = false
    void revealActiveDesktopItem()
  }
})

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('resize', handleResize)
  void revealActiveDesktopItem()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('resize', handleResize)
})
</script>

<template>
  <!-- Desktop: contextual vertical left sub-navigation (standard DevTools pattern). -->
  <nav
    v-if="isDesktop && visibleGroups.length > 0"
    ref="desktopNav"
    data-test="section-subnav-desktop"
    v-bind="$attrs"
    :aria-label="label"
    class="shrink-0 overflow-y-auto border-r border-slate-200 bg-slate-50/70 px-2.5 py-3 dark:border-slate-700/80 dark:bg-slate-900/30"
    :class="widthClass"
  >
    <div v-for="(group, groupIndex) in visibleGroups" :key="group.id">
      <div
        v-if="group.dividerBefore && groupIndex > 0"
        class="my-2 border-t border-slate-200 dark:border-slate-700/80"
        aria-hidden="true"
      />
      <section
        :aria-labelledby="group.label ? `${navId}-group-${group.id}` : undefined"
        :class="groupIndex > 0 && !group.dividerBefore ? 'mt-3' : ''"
      >
        <div
          v-if="group.label"
          :id="`${navId}-group-${group.id}`"
          class="select-none px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
        >
          {{ t(group.label) }}
        </div>
        <ul class="space-y-0.5">
          <li v-for="item in group.items" :key="item.key">
            <button
              type="button"
              :aria-current="item.key === activeKey ? 'page' : undefined"
              :aria-label="t(item.label)"
              :title="itemTitle(item)"
              :data-test="item.testId"
              class="d-btn d-btn-ghost group relative flex h-auto min-h-8 w-full justify-start gap-2.5 rounded-lg border-none px-2.5 py-1 text-left text-sm shadow-none transition-colors duration-150 ease-out motion-reduce:!transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              :class="item.key === activeKey
                ? 'bg-white font-medium text-blue-700 shadow-xs ring-1 ring-slate-200/90 hover:bg-white dark:bg-slate-800 dark:text-blue-300 dark:ring-slate-700 dark:hover:bg-slate-800'
                : 'font-normal text-slate-600 hover:bg-slate-200/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-white'"
              @click="selectItem(item.key)"
            >
              <span
                v-if="item.key === activeKey"
                class="absolute left-0.5 top-1/2 h-4 w-1 -translate-y-1/2 rounded-full bg-azure-500"
                aria-hidden="true"
              />
              <component
                :is="item.icon"
                v-if="item.icon"
                class="size-4 shrink-0 transition-colors duration-150"
                :class="item.key === activeKey
                  ? 'text-azure-500'
                  : 'text-slate-400 group-hover:text-slate-600 dark:text-slate-500 dark:group-hover:text-slate-300'"
                aria-hidden="true"
              />
              <span class="min-w-0 flex-1 truncate first-letter:uppercase">{{ t(item.label) }}</span>
              <span
                v-if="item.badge"
                class="shrink-0 rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-white/10 dark:text-slate-200"
              >
                {{ t(item.badge) }}
              </span>
            </button>
          </li>
        </ul>
      </section>
    </div>
  </nav>

  <!-- Mobile: compact grouped section picker (always shows full current label, zero hidden overflow tabs). -->
  <div
    v-else-if="visibleGroups.length > 0 && activeEntry"
    ref="mobileWrapper"
    data-test="section-subnav-mobile"
    v-bind="$attrs"
    class="relative z-30 shrink-0 border-b border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-800/60"
    @focusout="handleMobileFocusOut"
  >
    <button
      ref="triggerButton"
      type="button"
      data-test="section-subnav-trigger"
      :aria-expanded="mobileOpen"
      :aria-controls="`${navId}-mobile-menu`"
      class="d-btn d-btn-ghost relative z-30 flex h-auto min-h-11 w-full justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-left font-normal shadow-xs transition-colors duration-150 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700/70"
      @click="toggleMobile"
    >
      <span class="flex min-w-0 items-center gap-2">
        <component
          :is="activeEntry.item.icon"
          v-if="activeEntry.item.icon"
          class="size-4 shrink-0 text-azure-500"
          aria-hidden="true"
        />
        <span
          v-if="showMobileGroupPrefix && activeEntry.group.label"
          class="shrink-0 text-xs font-medium text-slate-500 dark:text-slate-400"
        >
          {{ t(activeEntry.group.label) }}
        </span>
        <span
          v-if="showMobileGroupPrefix && activeEntry.group.label"
          class="shrink-0 text-xs text-slate-300 dark:text-slate-600"
          aria-hidden="true"
        >
          /
        </span>
        <span class="truncate text-sm font-semibold text-slate-900 first-letter:uppercase dark:text-white">
          {{ t(activeEntry.item.label) }}
        </span>
        <span
          v-if="activeEntry.item.badge"
          class="shrink-0 rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-white/10 dark:text-slate-200"
        >
          {{ t(activeEntry.item.badge) }}
        </span>
      </span>
      <IconChevronDown
        class="size-4 shrink-0 text-slate-500 transition-transform duration-150 dark:text-slate-400"
        :class="{ 'rotate-180': mobileOpen }"
        aria-hidden="true"
      />
    </button>

    <Teleport to="body">
      <button
        v-if="mobileOpen"
        type="button"
        tabindex="-1"
        data-test="section-subnav-backdrop"
        class="fixed inset-0 z-40 border-0 bg-slate-900/25 p-0 dark:bg-slate-950/45"
        aria-hidden="true"
        @mousedown.prevent
        @click="closeMobile(true)"
      />

      <nav
        v-if="mobileOpen"
        :id="`${navId}-mobile-menu`"
        ref="mobileMenu"
        :aria-label="label"
        data-test="section-subnav-menu"
        :style="[mobileMenuStyle, mobileMenuWidth ? { width: mobileMenuWidth } : {}]"
        class="fixed z-50 flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-800"
        @focusout="handleMobileFocusOut"
      >
        <div v-if="showMobileSearch" class="shrink-0 border-b border-slate-200 p-2 dark:border-slate-700">
          <label class="relative flex items-center">
            <IconSearch class="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            <input
              v-model="mobileSearch"
              type="text"
              class="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-7 text-xs text-slate-900 placeholder-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:placeholder-slate-500 dark:focus:bg-slate-900"
              :placeholder="t('breadcrumb-filter-placeholder')"
              data-test="section-subnav-search"
            >
            <button
              v-if="mobileSearch"
              type="button"
              class="d-btn d-btn-ghost d-btn-xs absolute right-1 h-5 w-5 min-h-0 border-none p-0 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              :aria-label="t('clear-filters')"
              @click="mobileSearch = ''"
            >
              <IconX class="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </label>
        </div>

        <div class="flex-1 overflow-y-auto p-2">
          <p
            v-if="filteredMobileGroups.length === 0"
            class="px-2.5 py-2 text-xs text-slate-500 dark:text-slate-400"
          >
            {{ t('no-matching-results') }}
          </p>
          <div v-for="(group, groupIndex) in filteredMobileGroups" :key="group.id">
            <div
              v-if="group.dividerBefore && groupIndex > 0 && !mobileSearch.trim()"
              class="my-2 border-t border-slate-200 dark:border-slate-700"
              aria-hidden="true"
            />
            <section
              :aria-labelledby="group.label ? `${navId}-m-group-${group.id}` : undefined"
              :class="groupIndex > 0 && !group.dividerBefore ? 'mt-2.5' : ''"
            >
              <div
                v-if="group.label"
                :id="`${navId}-m-group-${group.id}`"
                class="select-none px-2.5 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                {{ t(group.label) }}
              </div>
              <ul class="space-y-0.5">
                <li v-for="item in group.items" :key="item.key">
                  <button
                    type="button"
                    data-subnav-item
                    :aria-current="item.key === activeKey ? 'page' : undefined"
                    :aria-label="t(item.label)"
                    :data-test="item.testId"
                    class="d-btn d-btn-ghost flex h-auto min-h-11 w-full justify-start gap-2.5 rounded-lg border-none px-2.5 py-2 text-left text-sm shadow-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                    :class="item.key === activeKey
                      ? 'bg-slate-100 font-semibold text-blue-700 hover:bg-slate-100 dark:bg-slate-700/80 dark:text-blue-300 dark:hover:bg-slate-700/80'
                      : 'font-normal text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-700/50'"
                    @click="selectItem(item.key)"
                  >
                    <component
                      :is="item.icon"
                      v-if="item.icon"
                      class="size-4 shrink-0"
                      :class="item.key === activeKey ? 'text-azure-500' : 'text-slate-400 dark:text-slate-500'"
                      aria-hidden="true"
                    />
                    <span class="min-w-0 flex-1 truncate first-letter:uppercase">{{ t(item.label) }}</span>
                    <span
                      v-if="item.badge"
                      class="shrink-0 rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-white/10 dark:text-slate-200"
                    >
                      {{ t(item.badge) }}
                    </span>
                    <IconCheck
                      v-if="item.key === activeKey"
                      class="size-4 shrink-0 text-azure-500"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              </ul>
            </section>
          </div>
        </div>
      </nav>
    </Teleport>
  </div>
</template>
