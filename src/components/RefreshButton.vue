<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import IconRefresh from '~icons/lucide/refresh-cw'

const props = withDefaults(defineProps<{
  loading?: boolean
  disabled?: boolean
  label?: string
  iconOnly?: boolean
  hideLabelOnMobile?: boolean
  size?: 'sm' | 'md'
  variant?: 'surface' | 'embedded'
}>(), {
  loading: false,
  disabled: false,
  label: undefined,
  iconOnly: false,
  hideLabelOnMobile: false,
  size: 'md',
  variant: 'surface',
})

const emit = defineEmits<{
  click: [event: MouseEvent]
}>()

const { t } = useI18n()

const resolvedLabel = computed(() => props.label || t('refresh'))

const sizeClass = computed(() => {
  if (props.size === 'sm') {
    return props.iconOnly
      ? 'h-9 min-h-9 w-9 rounded-md px-0'
      : 'h-9 min-h-9 rounded-lg px-3 gap-1.5 text-xs'
  }
  return props.iconOnly
    ? 'h-11 min-h-11 w-11 rounded-lg px-0'
    : 'h-11 min-h-11 rounded-lg px-3.5 gap-2 text-xs'
})

const variantClass = computed(() => {
  if (props.variant === 'embedded') {
    return 'bg-white text-gray-700 shadow-sm hover:bg-gray-50 hover:text-gray-900 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600 dark:hover:text-white'
  }
  return 'border border-slate-200 bg-white text-slate-700 shadow-xs hover:bg-slate-50 hover:text-slate-900 dark:border-white/10 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700 dark:hover:text-white'
})
</script>

<template>
  <button
    type="button"
    class="inline-flex shrink-0 items-center justify-center whitespace-nowrap font-medium transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-50 dark:focus-visible:ring-blue-400 dark:focus-visible:ring-offset-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
    :class="[sizeClass, variantClass]"
    :disabled="disabled || loading"
    :aria-busy="loading || undefined"
    :aria-label="resolvedLabel"
    :title="resolvedLabel"
    @click="emit('click', $event)"
  >
    <IconRefresh
      class="h-4 w-4 shrink-0"
      :class="{ 'motion-safe:animate-spin': loading }"
      aria-hidden="true"
    />
    <span
      v-if="!iconOnly"
      :class="hideLabelOnMobile ? 'hidden md:inline' : undefined"
    >
      {{ resolvedLabel }}
    </span>
  </button>
</template>
