<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import IconExternal from '~icons/heroicons/arrow-top-right-on-square'
import IconInfo from '~icons/heroicons/information-circle'

withDefaults(defineProps<{
  title: string
  description?: string
  /** Optional documentation link rendered as a "Learn more" pill beside the title. */
  docsUrl?: string
  /** Optional custom label for the docs pill (defaults to the i18n `learn-more` key). */
  docsLabel?: string
  /** `'page'` (default) renders the canonical console page h1; `'section'` renders a nested panel h2. */
  size?: 'page' | 'section'
}>(), {
  size: 'page',
})

const { t } = useI18n()
</script>

<template>
  <header class="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
    <div class="min-w-[min(100%,14rem)] flex-1">
      <div class="flex flex-wrap items-center gap-2.5">
        <component
          :is="size === 'section' ? 'h2' : 'h1'"
          :class="size === 'section'
            ? 'text-base font-semibold text-slate-900 dark:text-white sm:text-lg'
            : 'text-2xl font-bold tracking-tight text-slate-900 dark:text-white first-letter:uppercase'"
        >
          {{ title }}
        </component>
        <a
          v-if="docsUrl"
          :href="docsUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-full ring-1 ring-slate-300 text-slate-600 hover:bg-white hover:text-slate-900 dark:ring-white/15 dark:text-slate-300 dark:hover:bg-white/5 dark:hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500"
          data-test="page-header-docs-link"
        >
          <IconInfo class="w-4 h-4" aria-hidden="true" />
          {{ docsLabel || t('learn-more') }}
          <IconExternal class="w-3 h-3" aria-hidden="true" />
          <span class="sr-only">({{ t('open-in-new-tab') }})</span>
        </a>
        <slot name="badges" />
      </div>
      <p v-if="description" class="mt-1 text-sm text-slate-500 dark:text-slate-400">
        {{ description }}
      </p>
      <slot />
    </div>
    <div v-if="$slots.actions" class="flex min-w-0 max-w-full flex-wrap items-center gap-2">
      <slot name="actions" />
    </div>
  </header>
</template>
