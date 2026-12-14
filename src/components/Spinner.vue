<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import IconLoader from '~/icons/loader.svg?component'
import IconSpinner from '~/icons/spinner.svg?component'

const props = defineProps<{
  inline?: boolean
  size?: string
  color?: string
}>()

const { t } = useI18n()
const customClass = computed(() => {
  return `${props.size || 'h-8 w-8'} ${props.color || 'fill-blue-600 text-gray-200 dark:text-gray-600'}`
})
</script>

<template>
  <output :class="{ 'inline-flex': inline }">
    <IconLoader v-if="inline" class="size-full motion-safe:animate-spin" />
    <IconSpinner v-else :class="customClass" class="animate-spin" />
    <span class="sr-only">{{ t('loading') }}</span>
  </output>
</template>
