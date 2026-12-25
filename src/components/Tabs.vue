<script setup lang="ts">
import type { Tab } from './comp_def'
import { useElementSize, useScroll } from '@vueuse/core'
import { computed, nextTick, onMounted, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { nativeNavbarSegmentsSupported, useNativeNavbarSegments } from '~/composables/useNativeChrome'
import { getOptionalRouter, handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const props = defineProps<{
  tabs: Tab[]
  activeTab: string
  secondaryTabs?: Tab[]
  secondaryActiveTab?: string
  noWrap?: boolean
  /** One in-page segmented row (e.g. views inside a page) instead of the navigation rows; never moves to the native navbar. */
  inline?: boolean
  /** Accessible name for the inline group. */
  label?: string
  /** Disables switching tabs (e.g. while an async action is in flight). */
  disabled?: boolean
}>()

const emit = defineEmits(['update:activeTab', 'update:secondaryActiveTab'])

const { t } = useI18n()
const router = getOptionalRouter()

function tabHref(tab: Tab): string | undefined {
  return tab.to && !props.disabled ? resolveRouterHref(router, tab.to) : undefined
}

// In the Capacitor app the rows render as native segments under the native navbar.
function segmentItems(tabs: Tab[] | undefined) {
  return (tabs ?? []).map((tab) => {
    const label = t(tab.label)
    return { id: tab.key, title: label.charAt(0).toUpperCase() + label.slice(1) }
  })
}

// Equal-width segments cut long labels ("Time to deli…"): scroll the row instead when it is crowded.
function primarySegmentStyle(items: { title: string }[]) {
  return items.length >= 4 || items.some(item => item.title.length > 12) ? 'scroll' as const : 'segmented' as const
}

if (!props.inline) {
  useNativeNavbarSegments({
    groups: () => [
      { id: 'primary', style: primarySegmentStyle(segmentItems(props.tabs)), items: segmentItems(props.tabs), selectedId: props.activeTab },
      { id: 'secondary', style: 'scroll' as const, items: segmentItems(props.secondaryTabs), selectedId: props.secondaryActiveTab },
    ].filter(group => group.items.length > 0),
    select: (groupId, id) => {
      if (props.disabled)
        return
      if (groupId === 'primary')
        emit('update:activeTab', id)
      else
        emit('update:secondaryActiveTab', id)
    },
  })
}

const primaryList = useTemplateRef<HTMLUListElement>('primaryList')

// Scrollable tab rows hide tabs off-screen on mobile; keep the active one visible.
async function revealActiveTab() {
  await nextTick()
  const list = primaryList.value
  const active = list?.querySelector<HTMLElement>('[aria-current="page"]')
  if (!list || !active || list.scrollWidth <= list.clientWidth)
    return
  const listBox = list.getBoundingClientRect()
  const activeBox = active.getBoundingClientRect()
  list.scrollLeft += activeBox.left - listBox.left - (listBox.width - activeBox.width) / 2
}

onMounted(revealActiveTab)
watch(() => props.activeTab, revealActiveTab)
watch(() => props.tabs.map(tab => tab.key).join('|'), revealActiveTab)

// Fade the trailing edge while more tabs sit off-screen, so the row reads as scrollable.
const { arrivedState } = useScroll(primaryList)
const { width: primaryListWidth } = useElementSize(primaryList)
watch(primaryListWidth, revealActiveTab)
const primaryOverflowClass = computed(() => {
  const list = primaryList.value
  if (!primaryListWidth.value || !props.noWrap || !list || arrivedState.right || list.scrollWidth <= list.clientWidth)
    return ''
  return '[mask-image:linear-gradient(to_right,#000_80%,transparent)]'
})

// A divider separates tab groups (e.g. ship / monitor / configure) so the
// row reads as a workflow instead of an unordered list of destinations.
function startsNewGroup(list: Tab[], index: number) {
  if (index === 0)
    return false
  const current = list[index]?.group
  return !!current && current !== list[index - 1]?.group
}

function tabTitle(tab: Tab) {
  return tab.description ? `${t(tab.label)} — ${t(tab.description)}` : undefined
}

function activeTabColor(tab: string) {
  const isActive = props.activeTab === tab

  return isActive
    ? 'text-blue-700 dark:text-blue-300 bg-slate-50 dark:bg-slate-800/40 border-t border-l border-r border-slate-200 dark:border-slate-700 border-b-0 before:content-[\'\'] before:absolute before:bottom-[-1px] before:left-0 before:right-0 before:h-[3px] before:bg-slate-50 dark:before:bg-[#141e33] before:z-[11]'
    : 'border border-transparent text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-200 active:bg-slate-200 dark:active:bg-slate-700/60'
}

const ulPrimaryClass = 'flex text-sm font-medium text-center text-slate-600 dark:text-slate-300 gap-1 pt-1 px-1'
const noWrapClass = 'flex-nowrap max-w-full overflow-x-auto overflow-y-hidden overscroll-x-contain touch-pan-x no-scrollbar px-1 pb-px'
const buttonPrimaryClass = 'inline-flex items-center gap-2 px-3 py-2 min-w-[42px] min-h-[38px] rounded-t-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-50 dark:focus-visible:ring-offset-slate-900 transition-colors duration-150 ease-out group relative'
const iconClass = 'w-5 h-5 shrink-0'
// Primary tabs always show their label: icon-only tabs are guesswork on mobile.
const primaryLabelClass = 'block text-sm font-medium whitespace-nowrap transition-colors first-letter:uppercase'
</script>

<template>
  <fieldset
    v-if="inline"
    :disabled="disabled"
    class="flex gap-1 p-1 min-w-0 max-w-full overflow-x-auto no-scrollbar bg-gray-200 rounded-lg sm:shrink-0 dark:bg-gray-800"
    data-test="inline-tabs"
  >
    <legend v-if="label" class="sr-only">
      {{ label }}
    </legend>
    <template v-for="tab in tabs" :key="tab.key">
      <a
        v-if="tabHref(tab)"
        :href="tabHref(tab)"
        :aria-current="activeTab === tab.key ? 'page' : undefined"
        :data-tab="tab.key"
        class="d-btn d-btn-sm h-auto min-h-9 shrink-0 gap-1.5 rounded-md border-none px-3 text-xs font-medium shadow-none first-letter:uppercase focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        :class="activeTab === tab.key
          ? 'bg-white text-gray-900 shadow-sm hover:bg-white dark:bg-gray-700 dark:text-white dark:hover:bg-gray-700'
          : 'bg-transparent text-gray-600 hover:bg-gray-300/60 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700/60 dark:hover:text-white'"
        @click="handleNavigationClick($event, () => activeTab !== tab.key && emit('update:activeTab', tab.key))"
      >
        <component :is="tab.icon" v-if="tab.icon" class="w-4 h-4 shrink-0" aria-hidden="true" />
        <span class="whitespace-nowrap">{{ t(tab.label) }}</span>
        <slot name="tab-badge" :tab="tab" :active="activeTab === tab.key">
          <span
            v-if="tab.badge"
            class="rounded-full bg-slate-200 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-white/10 dark:text-slate-200"
          >
            {{ t(tab.badge) }}
          </span>
        </slot>
      </a>
      <button
        v-else
        type="button"
        :disabled="disabled"
        :aria-pressed="activeTab === tab.key"
        :data-tab="tab.key"
        class="d-btn d-btn-sm h-auto min-h-9 shrink-0 gap-1.5 rounded-md border-none px-3 text-xs font-medium shadow-none first-letter:uppercase focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
        :class="activeTab === tab.key
          ? 'bg-white text-gray-900 shadow-sm hover:bg-white dark:bg-gray-700 dark:text-white dark:hover:bg-gray-700'
          : 'bg-transparent text-gray-600 hover:bg-gray-300/60 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700/60 dark:hover:text-white'"
        @click="!disabled && activeTab !== tab.key && emit('update:activeTab', tab.key)"
      >
        <component :is="tab.icon" v-if="tab.icon" class="w-4 h-4 shrink-0" aria-hidden="true" />
        <span class="whitespace-nowrap">{{ t(tab.label) }}</span>
        <slot name="tab-badge" :tab="tab" :active="activeTab === tab.key">
          <span
            v-if="tab.badge"
            class="rounded-full bg-slate-200 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-white/10 dark:text-slate-200"
          >
            {{ t(tab.badge) }}
          </span>
        </slot>
      </button>
    </template>
  </fieldset>
  <div v-else-if="!nativeNavbarSegmentsSupported" class="w-full min-w-0 shrink-0">
    <div class="flex items-start min-w-0 pb-0">
      <ul ref="primaryList" class="flex-1 min-w-0" :class="[ulPrimaryClass, noWrap ? noWrapClass : 'flex-wrap', primaryOverflowClass]">
        <li v-for="(tab, i) in tabs" :key="i" class="relative flex items-end mr-1 md:mr-2" :class="{ 'z-20': activeTab === tab.key }" :data-tab-group="tab.group">
          <span v-if="startsNewGroup(tabs, i)" class="self-center w-px h-4 mr-1 md:mr-2 bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
          <a
            v-if="tabHref(tab)"
            :href="tabHref(tab)"
            :aria-current="activeTab === tab.key ? 'page' : undefined"
            :aria-label="t(tab.label)"
            :title="tabTitle(tab)"
            :class="[buttonPrimaryClass, activeTabColor(tab.key)]"
            @click="handleNavigationClick($event, () => emit('update:activeTab', tab.key))"
          >
            <component :is="tab.icon" :class="iconClass" />
            <span :class="primaryLabelClass">{{ t(tab.label) }}</span>
            <span v-if="tab.badge" class="hidden px-2 text-xs font-medium rounded-full md:inline bg-slate-200 text-slate-700 dark:bg-white/10 dark:text-slate-200">{{ t(tab.badge) }}</span>
          </a>
          <button
            v-else
            type="button"
            :disabled="disabled"
            :aria-current="activeTab === tab.key ? 'page' : undefined"
            :aria-label="t(tab.label)"
            :title="tabTitle(tab)"
            :class="[buttonPrimaryClass, activeTabColor(tab.key)]"
            @click="!disabled && emit('update:activeTab', tab.key)"
          >
            <component :is="tab.icon" :class="iconClass" />
            <span :class="primaryLabelClass">{{ t(tab.label) }}</span>
            <span v-if="tab.badge" class="hidden px-2 text-xs font-medium rounded-full md:inline bg-slate-200 text-slate-700 dark:bg-white/10 dark:text-slate-200">{{ t(tab.badge) }}</span>
          </button>
        </li>
      </ul>
      <slot name="primary-end" />
    </div>
    <div class="relative z-0 -mt-px border-t bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700" />
    <!-- Secondary fallback row for older native binaries that do not support native navbar segments. -->
    <ul
      v-if="secondaryTabs && secondaryTabs.length > 0"
      class="flex flex-nowrap items-center gap-1 overflow-x-auto no-scrollbar border-b border-slate-200 bg-slate-50 px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800/40"
      data-test="tabs-secondary-fallback"
    >
      <li v-for="subTab in secondaryTabs" :key="subTab.key" class="shrink-0">
        <a
          v-if="tabHref(subTab)"
          :href="tabHref(subTab)"
          :aria-current="secondaryActiveTab === subTab.key ? 'page' : undefined"
          :aria-label="t(subTab.label)"
          class="d-btn d-btn-ghost d-btn-xs h-7 min-h-7 gap-1.5 rounded-md border-none px-2.5 font-medium shadow-none first-letter:uppercase"
          :class="secondaryActiveTab === subTab.key
            ? 'bg-blue-100 text-blue-700 hover:bg-blue-100 dark:bg-blue-500/20 dark:text-blue-300 dark:hover:bg-blue-500/20'
            : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700/60 dark:hover:text-white'"
          @click="handleNavigationClick($event, () => emit('update:secondaryActiveTab', subTab.key))"
        >
          <component :is="subTab.icon" v-if="subTab.icon" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span class="whitespace-nowrap">{{ t(subTab.label) }}</span>
        </a>
        <button
          v-else
          type="button"
          :disabled="disabled"
          :aria-current="secondaryActiveTab === subTab.key ? 'page' : undefined"
          :aria-label="t(subTab.label)"
          class="d-btn d-btn-ghost d-btn-xs h-7 min-h-7 gap-1.5 rounded-md border-none px-2.5 font-medium shadow-none first-letter:uppercase"
          :class="secondaryActiveTab === subTab.key
            ? 'bg-blue-100 text-blue-700 hover:bg-blue-100 dark:bg-blue-500/20 dark:text-blue-300 dark:hover:bg-blue-500/20'
            : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-700/60 dark:hover:text-white'"
          @click="!disabled && emit('update:secondaryActiveTab', subTab.key)"
        >
          <component :is="subTab.icon" v-if="subTab.icon" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span class="whitespace-nowrap">{{ t(subTab.label) }}</span>
        </button>
      </li>
    </ul>
  </div>
  <div v-else-if="$slots['primary-end']" class="flex justify-end">
    <slot name="primary-end" />
  </div>
</template>
