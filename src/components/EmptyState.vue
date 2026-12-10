<script setup lang="ts">
import type { Component } from 'vue'

// Page-level state shown in place of content: missing record, disabled
// feature, nothing to show yet.
defineProps<{
  title: string
  description?: string
  icon?: Component
  iconClass?: string
  compact?: boolean
}>()
</script>

<template>
  <div
    class="flex flex-col justify-center items-center px-4 text-center"
    :class="compact ? 'py-5' : 'min-h-[50vh]'"
  >
    <component
      :is="icon"
      v-if="icon"
      :class="[compact ? 'mb-2 h-8 w-8' : 'mb-4 w-16 h-16', iconClass ?? 'text-slate-500 dark:text-slate-400']"
      aria-hidden="true"
    />
    <h2 :class="compact ? 'text-sm font-medium text-slate-900 dark:text-white' : 'text-xl font-semibold text-slate-900 dark:text-white'">
      {{ title }}
    </h2>
    <p
      v-if="description"
      :class="compact ? 'mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400' : 'mt-2 max-w-md text-slate-600 dark:text-slate-400'"
    >
      {{ description }}
    </p>
    <slot name="action" />
  </div>
</template>
