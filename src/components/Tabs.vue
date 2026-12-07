<script setup lang="ts">
import type { Tab } from './comp_def'
import { useElementSize, useScroll } from '@vueuse/core'
import { computed, nextTick, onMounted, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { nativeNavbarSegmentsSupported, useNativeNavbarSegments } from '~/composables/useNativeChrome'

const props = defineProps<{
  tabs: Tab[]
  activeTab: string
  secondaryTabs?: Tab[]
  secondaryActiveTab?: string
  tertiaryTabs?: Tab[]
  tertiaryActiveTab?: string
  noWrap?: boolean
}>()

const emit = defineEmits(['update:activeTab', 'update:secondaryActiveTab', 'update:tertiaryActiveTab'])

const { t } = useI18n()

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

useNativeNavbarSegments({
  groups: () => [
    { id: 'primary', style: primarySegmentStyle(segmentItems(props.tabs)), items: segmentItems(props.tabs), selectedId: props.activeTab },
    { id: 'secondary', style: 'scroll' as const, items: segmentItems(props.secondaryTabs), selectedId: props.secondaryActiveTab },
    { id: 'tertiary', style: 'scroll' as const, items: segmentItems(props.tertiaryTabs), selectedId: props.tertiaryActiveTab },
  ].filter(group => group.items.length > 0),
  select: (groupId, id) => {
    if (groupId === 'primary')
      emit('update:activeTab', id)
    else if (groupId === 'secondary')
      emit('update:secondaryActiveTab', id)
    else
      emit('update:tertiaryActiveTab', id)
  },
})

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

function activeTabColor(tab: string, row: 'primary' | 'secondary' | 'tertiary' = 'primary') {
  const isActive = row === 'tertiary'
    ? props.tertiaryActiveTab === tab
    : row === 'secondary'
      ? props.secondaryActiveTab === tab
      : props.activeTab === tab

  if (row === 'tertiary') {
    return isActive
      ? 'border-b-2 border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
      : 'border-b-2 border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 active:text-slate-900 dark:hover:text-slate-200'
  }

  if (row === 'secondary') {
    return isActive
      ? 'text-blue-700 dark:text-blue-400 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-sm'
      : 'border border-transparent text-slate-600 dark:text-slate-400 hover:bg-white dark:hover:bg-slate-900 hover:text-slate-900 dark:hover:text-slate-200 active:bg-slate-200/70 dark:active:bg-slate-900'
  }

  return isActive
    ? 'text-blue-700 dark:text-blue-300 bg-slate-50 dark:bg-slate-800/40 border-t border-l border-r border-slate-200 dark:border-slate-700 border-b-0 before:content-[\'\'] before:absolute before:bottom-[-1px] before:left-0 before:right-0 before:h-[3px] before:bg-slate-50 dark:before:bg-[#141e33] before:z-[11]'
    : 'border border-transparent text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-200 active:bg-slate-200 dark:active:bg-slate-700/60'
}

const ulPrimaryClass = 'flex text-sm font-medium text-center text-slate-600 dark:text-slate-300 gap-1 pt-1 px-1'
const ulSecondaryClass = 'flex text-sm font-medium text-center text-slate-600 dark:text-slate-200 gap-2 py-2'
const ulTertiaryClass = 'flex text-sm font-medium text-center text-slate-600 dark:text-slate-200 gap-1 px-1'
const noWrapClass = 'flex-nowrap max-w-full overflow-x-auto overflow-y-hidden overscroll-x-contain touch-pan-x no-scrollbar px-1 pb-px'
const buttonPrimaryClass = 'inline-flex items-center gap-2 px-3 py-2 min-w-[42px] min-h-[38px] rounded-t-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-50 dark:focus-visible:ring-offset-slate-900 transition-colors duration-150 ease-out group relative'
const buttonSecondaryClass = 'inline-flex items-center gap-2 px-3 py-1.5 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-50 dark:focus-visible:ring-offset-slate-900 transition-colors duration-150 ease-out group'
const buttonTertiaryClass = 'inline-flex items-center gap-2 px-3 py-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-50 dark:focus-visible:ring-offset-slate-900 transition-colors duration-150 ease-out group'
const iconClass = 'w-5 h-5 shrink-0'
// Primary tabs always show their label: icon-only tabs are guesswork on mobile.
// Secondary rows keep icons on small screens but always label the active tab.
const primaryLabelClass = 'block text-sm font-medium whitespace-nowrap transition-colors first-letter:uppercase'
const labelClass = 'md:block text-xs md:text-sm font-medium whitespace-nowrap transition-colors first-letter:uppercase'
</script>

<template>
  <div v-if="!nativeNavbarSegmentsSupported" class="w-full min-w-0 shrink-0">
    <div class="flex items-start min-w-0 pb-0">
      <ul ref="primaryList" class="flex-1 min-w-0" :class="[ulPrimaryClass, noWrap ? noWrapClass : 'flex-wrap', primaryOverflowClass]">
        <li v-for="(tab, i) in tabs" :key="i" class="relative flex items-end mr-1 md:mr-2" :class="{ 'z-20': activeTab === tab.key }" :data-tab-group="tab.group">
          <span v-if="startsNewGroup(tabs, i)" class="self-center w-px h-4 mr-1 md:mr-2 bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
          <button
            type="button"
            :aria-current="activeTab === tab.key ? 'page' : undefined"
            :aria-label="t(tab.label)"
            :title="tabTitle(tab)"
            :class="[buttonPrimaryClass, activeTabColor(tab.key)]"
            @click="emit('update:activeTab', tab.key)"
          >
            <component :is="tab.icon" :class="iconClass" />
            <span :class="primaryLabelClass">{{ t(tab.label) }}</span>
            <span v-if="tab.badge" class="hidden px-2 text-xs font-medium rounded-full md:inline bg-slate-200 text-slate-700 dark:bg-white/10 dark:text-slate-200">{{ t(tab.badge) }}</span>
          </button>
        </li>
      </ul>
      <slot name="primary-end" />
    </div>
    <div class="relative -mt-px border-t bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700" :class="secondaryTabs?.length ? 'z-10' : 'z-0'">
      <ul v-if="secondaryTabs?.length" :class="[ulSecondaryClass, noWrap ? noWrapClass : 'flex-wrap']">
        <li v-for="(tab, i) in secondaryTabs" :key="i" class="mr-2">
          <button
            type="button"
            :aria-current="secondaryActiveTab === tab.key ? 'page' : undefined"
            :aria-label="t(tab.label)"
            :title="tabTitle(tab)"
            :class="[buttonSecondaryClass, activeTabColor(tab.key, 'secondary')]"
            @click="emit('update:secondaryActiveTab', tab.key)"
          >
            <component :is="tab.icon" :class="iconClass" />
            <span :class="[labelClass, secondaryActiveTab === tab.key || !tab.icon ? 'block' : 'hidden']">{{ t(tab.label) }}</span>
            <span v-if="tab.badge" class="hidden px-2 text-xs font-medium rounded-full md:inline bg-slate-200 text-slate-700 dark:bg-white/10 dark:text-slate-200">{{ t(tab.badge) }}</span>
          </button>
        </li>
      </ul>
      <ul v-if="tertiaryTabs?.length" :class="[ulTertiaryClass, noWrap ? noWrapClass : 'flex-wrap']">
        <li v-for="(tab, i) in tertiaryTabs" :key="i" class="mr-1">
          <button
            type="button"
            :aria-current="tertiaryActiveTab === tab.key ? 'page' : undefined"
            :aria-label="t(tab.label)"
            :title="tabTitle(tab)"
            :class="[buttonTertiaryClass, activeTabColor(tab.key, 'tertiary')]"
            @click="emit('update:tertiaryActiveTab', tab.key)"
          >
            <component :is="tab.icon" :class="iconClass" />
            <span :class="[labelClass, tertiaryActiveTab === tab.key || !tab.icon ? 'block' : 'hidden']">{{ t(tab.label) }}</span>
            <span v-if="tab.badge" class="hidden px-2 text-xs font-medium rounded-full md:inline bg-slate-200 text-slate-700 dark:bg-white/10 dark:text-slate-200">{{ t(tab.badge) }}</span>
          </button>
        </li>
      </ul>
    </div>
  </div>
  <div v-else-if="$slots['primary-end']" class="flex justify-end">
    <slot name="primary-end" />
  </div>
</template>
