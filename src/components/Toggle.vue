<script setup lang="ts">
import { Capacitor } from '@capacitor/core'
import { Haptics, ImpactStyle } from '@capacitor/haptics'

const props = defineProps({
  value: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
})
const emit = defineEmits(['update:value', 'change'])

function onChange(event: Event) {
  const target = event.target as HTMLInputElement | null
  const nextValue = target ? target.checked : !props.value
  // Native switches tick under the finger. Ignored where the plugin is missing.
  if (Capacitor.isNativePlatform())
    Haptics.impact({ style: ImpactStyle.Light }).catch(() => {})
  emit('update:value', nextValue)
  emit('change', nextValue)
}
</script>

<template>
  <label class="inline-flex relative items-center cursor-pointer">
    <input type="checkbox" class="sr-only peer" :checked="value" :disabled="disabled" @change="onChange">
    <div class="w-11 h-6 bg-gray-200 rounded-full dark:bg-gray-700 dark:border-gray-600 peer after:absolute after:left-[2px] after:top-0.5 after:h-5 after:w-5 after:border after:border-gray-300 after:rounded-full after:bg-white peer-checked:bg-blue-600 transition-colors after:transition-[translate,border-color] after:duration-150 after:ease-out after:content-[''] peer-checked:after:translate-x-full peer-checked:after:border-white" />
  </label>
</template>
