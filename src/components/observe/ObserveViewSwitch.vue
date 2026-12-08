<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { observeViewTabs } from '~/constants/observeTabs'

// Picks a view inside an Observe page (?view=). It sits in the page toolbar
// instead of a third tab row, so the console never stacks three nav rows.
const props = defineProps<{
  page: keyof typeof observeViewTabs
  modelValue: string
}>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const views = computed(() => observeViewTabs[props.page] ?? [])

function select(view: string) {
  if (view !== props.modelValue)
    void router.replace({ query: { ...route.query, view } })
}
</script>

<template>
  <fieldset
    class="flex gap-1 p-1 min-w-0 max-w-full overflow-x-auto no-scrollbar bg-gray-200 rounded-lg sm:shrink-0 dark:bg-gray-800"
    data-test="observe-view-switch"
  >
    <legend class="sr-only">
      {{ t('view') }}
    </legend>
    <button
      v-for="view in views"
      :key="view.key"
      type="button"
      :aria-pressed="modelValue === view.key"
      :data-view="view.key"
      class="d-btn d-btn-sm h-auto min-h-9 shrink-0 gap-1.5 rounded-md border-none px-3 text-xs font-medium shadow-none first-letter:uppercase"
      :class="modelValue === view.key
        ? 'bg-white text-gray-900 shadow-sm hover:bg-white dark:bg-gray-700 dark:text-white dark:hover:bg-gray-700'
        : 'bg-transparent text-gray-600 hover:bg-gray-300/60 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700/60 dark:hover:text-white'"
      @click="select(view.key)"
    >
      <component :is="view.icon" class="w-4 h-4 shrink-0" aria-hidden="true" />
      <span class="whitespace-nowrap">{{ t(view.label) }}</span>
    </button>
  </fieldset>
</template>
