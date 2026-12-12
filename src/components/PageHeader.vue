<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import IconExternal from '~icons/heroicons/arrow-top-right-on-square'
import IconInfo from '~icons/heroicons/information-circle'
import IconClose from '~icons/heroicons/x-mark'

const props = withDefaults(defineProps<{
  title: string
  /** Always-visible inline subtitle (use sparingly for status/error context; prefer `help` for page explanations). */
  description?: string
  /** Collapsible explanation text shown when the user clicks the "(i)" pill (always collapsed by default). */
  help?: string
  /** Optional uppercase eyebrow shown inside the expanded help card. */
  helpGroup?: string
  /** Optional custom label for the help / docs pill (defaults to the i18n `learn-more` key). */
  helpLabel?: string
  /** Optional documentation URL (shown inside the expanded help card when `help` is set, or as a direct pill link otherwise). */
  docsUrl?: string
  /** Optional `data-test` prefix for the help toggle, docs link, and dismiss controls. */
  helpTestPrefix?: string
  /** `'page'` (default) renders the canonical console page h1; `'section'` renders a nested panel h2. */
  size?: 'page' | 'section'
}>(), {
  size: 'page',
  helpTestPrefix: 'page-header',
})

const { t } = useI18n()
const panelId = useId()
const helpOpen = ref(false)

const headerWrapperRef = ref<HTMLElement | null>(null)
const headerRef = ref<HTMLElement | null>(null)
const titleRef = ref<HTMLElement | null>(null)
const helpPillRef = ref<HTMLElement | null>(null)
const actionsRef = ref<HTMLElement | null>(null)

const HEIGHT_TRANSITION = 'height 300ms cubic-bezier(0.4, 0, 0.2, 1)'
const TRANSFORM_TRANSITION = 'transform 300ms cubic-bezier(0.4, 0, 0.2, 1)'

interface Point {
  x: number
  y: number
}

let resizeObserver: ResizeObserver | null = null
let cleanupTimer: ReturnType<typeof setTimeout> | null = null
let lastHeight: number | null = null
let lastTitlePos: Point | null = null
let lastPillPos: Point | null = null
let lastActionsPos: Point | null = null

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

function getLayoutOffset(el: HTMLElement | null, ancestor: HTMLElement): Point | null {
  if (!el)
    return null
  let x = 0
  let y = 0
  let current: HTMLElement | null = el
  while (current && current !== ancestor) {
    x += current.offsetLeft
    y += current.offsetTop
    current = current.offsetParent as HTMLElement | null
  }
  return current === ancestor ? { x, y } : null
}

function clearInlineAnimation() {
  if (cleanupTimer !== null) {
    clearTimeout(cleanupTimer)
    cleanupTimer = null
  }
  const wrapper = headerWrapperRef.value
  if (wrapper) {
    wrapper.style.transition = ''
    wrapper.style.height = ''
    wrapper.style.overflowY = ''
  }
  for (const el of [titleRef.value, helpPillRef.value, actionsRef.value]) {
    if (el) {
      el.style.transition = ''
      el.style.transform = ''
    }
  }
}

function resetMeasurements() {
  clearInlineAnimation()
  lastHeight = null
  lastTitlePos = null
  lastPillPos = null
  lastActionsPos = null
}

function flipElement(el: HTMLElement | null, prev: Point | null, next: Point | null) {
  if (!el || !prev || !next)
    return
  const dx = prev.x - next.x
  const dy = prev.y - next.y
  if (Math.abs(dy) < 2)
    return
  el.style.transition = 'none'
  el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`
}

function syncHeaderLayout() {
  const wrapper = headerWrapperRef.value
  const header = headerRef.value
  if (!wrapper || !header)
    return

  const nextHeight = Math.round(header.getBoundingClientRect().height)
  const nextTitlePos = getLayoutOffset(titleRef.value, header)
  const nextPillPos = getLayoutOffset(helpPillRef.value, header)
  const nextActionsPos = getLayoutOffset(actionsRef.value, header)

  if (
    !prefersReducedMotion()
    && lastHeight !== null
    && lastHeight > 0
    && nextHeight > 0
    && Math.abs(nextHeight - lastHeight) >= 2
  ) {
    const startHeight = Math.round(wrapper.getBoundingClientRect().height) || lastHeight
    if (cleanupTimer !== null) {
      clearTimeout(cleanupTimer)
      cleanupTimer = null
    }

    wrapper.style.transition = 'none'
    wrapper.style.height = `${startHeight}px`
    wrapper.style.overflowY = 'clip'

    flipElement(titleRef.value, lastTitlePos, nextTitlePos)
    flipElement(helpPillRef.value, lastPillPos, nextPillPos)
    flipElement(actionsRef.value, lastActionsPos, nextActionsPos)

    // Commit start frame before enabling transitions.
    void wrapper.offsetHeight

    wrapper.style.transition = HEIGHT_TRANSITION
    wrapper.style.height = `${nextHeight}px`

    for (const el of [titleRef.value, helpPillRef.value, actionsRef.value]) {
      if (el && el.style.transform) {
        el.style.transition = TRANSFORM_TRANSITION
        el.style.transform = 'translate3d(0, 0, 0)'
      }
    }

    cleanupTimer = setTimeout(clearInlineAnimation, 340)
  }

  lastHeight = nextHeight
  lastTitlePos = nextTitlePos
  lastPillPos = nextPillPos
  lastActionsPos = nextActionsPos
}

onMounted(() => {
  const header = headerRef.value
  if (!header || typeof ResizeObserver === 'undefined')
    return
  syncHeaderLayout()
  resizeObserver = new ResizeObserver(() => {
    syncHeaderLayout()
  })
  resizeObserver.observe(header)
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  clearInlineAnimation()
})

watch(
  () => [props.title, props.help, props.docsUrl],
  () => {
    helpOpen.value = false
    resetMeasurements()
  },
)

const hasExpandableHelp = computed(() => Boolean(props.help))
const pillLabel = computed(() => props.helpLabel || (hasExpandableHelp.value ? t('page-header-what-is-this') : t('learn-more')))
</script>

<template>
  <div class="space-y-3">
    <div ref="headerWrapperRef">
      <header ref="headerRef" class="relative flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div class="min-w-0 flex-1 basis-52">
          <div class="flex flex-wrap items-center gap-2.5">
            <component
              :is="size === 'section' ? 'h2' : 'h1'"
              ref="titleRef"
              :class="size === 'section'
                ? 'text-base font-semibold text-slate-900 dark:text-white sm:text-lg'
                : 'text-2xl font-bold tracking-tight text-slate-900 dark:text-white first-letter:uppercase'"
            >
              {{ title }}
            </component>
            <slot name="badges" />
            <button
              v-if="hasExpandableHelp"
              ref="helpPillRef"
              type="button"
              class="d-btn d-btn-ghost d-btn-xs inline-flex h-auto min-h-0 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border-0 px-2.5 py-1 text-xs font-medium ring-1 ring-slate-300 text-slate-600 hover:bg-white hover:text-slate-900 dark:ring-white/15 dark:text-slate-300 dark:hover:bg-white/5 dark:hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500"
              :aria-expanded="helpOpen"
              :aria-controls="panelId"
              :data-test="`${helpTestPrefix}-toggle`"
              @click="helpOpen = !helpOpen"
            >
              <IconInfo class="w-4 h-4 shrink-0" aria-hidden="true" />
              {{ pillLabel }}
            </button>
            <a
              v-else-if="docsUrl"
              ref="helpPillRef"
              :href="docsUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-2.5 py-1 text-xs font-medium rounded-full ring-1 ring-slate-300 text-slate-600 hover:bg-white hover:text-slate-900 dark:ring-white/15 dark:text-slate-300 dark:hover:bg-white/5 dark:hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500"
              :data-test="`${helpTestPrefix}-docs-link`"
            >
              <IconInfo class="w-4 h-4 shrink-0" aria-hidden="true" />
              {{ pillLabel }}
              <IconExternal class="w-3 h-3 shrink-0" aria-hidden="true" />
              <span class="sr-only">({{ t('open-in-new-tab') }})</span>
            </a>
          </div>
          <p v-if="description" class="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {{ description }}
          </p>
          <slot />
        </div>
        <div v-if="$slots.actions" ref="actionsRef" class="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <slot name="actions" />
        </div>
      </header>
    </div>

    <div
      v-if="hasExpandableHelp && helpOpen"
      :id="panelId"
      class="relative flex flex-col gap-4 rounded-xl bg-white p-4 pr-12 ring-1 ring-slate-200 lg:flex-row lg:items-center lg:justify-between dark:bg-white/[0.03] dark:ring-white/10"
    >
      <div class="min-w-0">
        <p v-if="helpGroup" class="text-xs font-semibold tracking-wide uppercase text-slate-500 dark:text-slate-400">
          {{ helpGroup }}
        </p>
        <p class="text-sm max-w-2xl text-slate-600 dark:text-slate-300" :class="helpGroup ? 'mt-1' : ''">
          {{ help }}
          <a
            v-if="docsUrl"
            :href="docsUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="ml-1 inline-flex items-center gap-1 font-medium whitespace-nowrap rounded-sm text-blue-700 hover:underline dark:text-azure-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500"
          >
            {{ t('learn-more') }}
            <IconExternal class="w-3 h-3" aria-hidden="true" />
            <span class="sr-only">({{ t('open-in-new-tab') }})</span>
          </a>
        </p>
      </div>
      <slot name="help-extra" />
      <button
        type="button"
        class="d-btn d-btn-ghost d-btn-sm d-btn-square absolute top-2 right-2 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
        :aria-label="t('section-intro-dismiss')"
        :title="t('section-intro-dismiss')"
        :data-test="`${helpTestPrefix}-dismiss`"
        @click="helpOpen = false"
      >
        <IconClose class="w-5 h-5" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>
