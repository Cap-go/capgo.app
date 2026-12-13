<script setup lang="ts">
import { computed } from 'vue'
import IconSpinner from '~/icons/spinner.svg?component'

const props = defineProps<{
  size?: string
  color?: string
}>()

const customClass = computed(() => {
  return `${props.size || 'h-8 w-8'} ${props.color || 'fill-blue-600 text-gray-200 dark:text-gray-600'}`
})
</script>

<template>
  <output>
    <IconSpinner :class="customClass" class="animate-spin" />
    <span class="sr-only">Loading...</span>
  </output>
</template>
