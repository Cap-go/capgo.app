<script setup lang="ts">
import type { Component } from 'vue'

// Empty state shown in place of content: missing record, disabled feature, or
// nothing to show yet. Pass `compact` for popover/panel surfaces.
withDefaults(defineProps<{
  title: string
  description?: string
  icon?: Component
  iconClass?: string
  compact?: boolean
}>(), {
  compact: false,
})
</script>

<template>
  <div
    class="flex flex-col items-center justify-center px-4 text-center"
    :class="compact ? 'gap-1.5 py-6' : 'min-h-[50vh]'"
  >
    <component
      :is="icon"
      v-if="icon"
      :class="[
        compact ? 'size-5' : 'mb-4 w-16 h-16',
        iconClass ?? (compact ? 'text-slate-300 dark:text-slate-600' : 'text-slate-500 dark:text-slate-400'),
      ]"
      aria-hidden="true"
    />
    <p v-if="compact" class="text-sm text-slate-500 dark:text-slate-400">
      {{ title }}
    </p>
    <h2 v-else class="text-xl font-semibold text-slate-900 dark:text-white">
      {{ title }}
    </h2>
    <p
      v-if="description"
      :class="compact ? 'max-w-xs text-xs text-slate-500 dark:text-slate-400' : 'mt-2 max-w-md text-slate-600 dark:text-slate-400'"
    >
      {{ description }}
    </p>
    <slot name="action" />
  </div>
</template>
