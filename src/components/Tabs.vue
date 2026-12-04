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

useNativeNavbarSegments({
  groups: () => [
    { id: 'primary', items: segmentItems(props.tabs), selectedId: props.activeTab },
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
      ? 'border-b-2 border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400'
      : 'border-b-2 border-transparent text-slate-500/75 dark:text-slate-400/75 hover:text-slate-700 dark:hover:text-slate-200'
  }

  if (row === 'secondary') {
    return isActive
      ? 'text-blue-600 dark:text-blue-400 bg-white dark:bg-slate-800 border border-blue-200/70 dark:border-blue-800 shadow-sm hover:ring-1 hover:ring-blue-200 dark:hover:ring-blue-700 hover:bg-blue-50 dark:hover:bg-slate-900 transition-colors'
      : 'border border-transparent text-slate-500/75 dark:text-slate-400/75 hover:bg-white dark:hover:bg-slate-900 hover:text-slate-700 dark:hover:text-slate-200 transition-colors'
  }

  return isActive
    ? 'text-blue-500 dark:text-blue-300 bg-blue-50 dark:bg-slate-800/40 border-t border-l border-r border-blue-200/60 dark:border-blue-800/70 border-b-0 before:content-[\'\'] before:absolute before:bottom-[-1px] before:left-0 before:right-0 before:h-[3px] before:bg-blue-50 dark:before:bg-[#141e33] before:z-[11] hover:bg-blue-100 dark:hover:bg-[#1e3050] transition-colors'
    : 'border border-transparent text-slate-500/75 dark:text-slate-400/75 hover:bg-blue-100/70 dark:hover:bg-[#1a2744cc] hover:text-slate-700 dark:hover:text-slate-200 transition-colors'
}

const ulPrimaryClass = 'flex text-xs md:text-sm font-medium text-center text-gray-500 dark:text-gray-300 gap-1 pt-1 px-1'
const ulSecondaryClass = 'flex text-sm font-medium text-center text-gray-600 dark:text-gray-200 gap-2 py-2'
const ulTertiaryClass = 'flex text-sm font-medium text-center text-gray-600 dark:text-gray-200 gap-1 px-1'
const noWrapClass = 'flex-nowrap max-w-full overflow-x-auto overflow-y-hidden overscroll-x-contain touch-pan-x no-scrollbar px-1 pb-px'
const buttonPrimaryClass = 'inline-flex items-center gap-2 px-3 py-2 min-w-[42px] min-h-[38px] rounded-t-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-50 dark:focus-visible:ring-offset-slate-900 transition-colors group relative'
const buttonSecondaryClass = 'inline-flex items-center gap-2 px-3 py-1.5 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-50 dark:focus-visible:ring-offset-slate-900 transition-colors group'
const buttonTertiaryClass = 'inline-flex items-center gap-2 px-3 py-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-50 dark:focus-visible:ring-offset-slate-900 transition-colors group'
const iconClass = 'w-5 h-5 transition-colors'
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
          <span v-if="startsNewGroup(tabs, i)" class="self-center w-px h-5 mr-1 md:mr-2 bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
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
            <span v-if="tab.badge" class="hidden px-1.5 py-0.5 text-[10px] font-semibold uppercase rounded border md:inline border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200">{{ t(tab.badge) }}</span>
          </button>
        </li>
      </ul>
      <slot name="primary-end" />
    </div>
    <div class="relative -mt-px border-t bg-blue-50 dark:bg-slate-800/40 border-blue-200/60 dark:border-blue-800/70" :class="secondaryTabs?.length ? 'z-10' : 'z-0'">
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
            <span v-if="tab.badge" class="hidden px-1.5 py-0.5 text-[10px] font-semibold uppercase rounded border md:inline border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200">{{ t(tab.badge) }}</span>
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
            <span v-if="tab.badge" class="hidden px-1.5 py-0.5 text-[10px] font-semibold uppercase rounded border md:inline border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200">{{ t(tab.badge) }}</span>
          </button>
        </li>
      </ul>
    </div>
  </div>
  <div v-else-if="$slots['primary-end']" class="flex justify-end">
    <slot name="primary-end" />
  </div>
</template>
