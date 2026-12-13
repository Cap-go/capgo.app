<script setup lang="ts">
import { computed, useId, useTemplateRef } from 'vue'
import IconSearch from '~/icons/search.svg?component'
import IconX from '~/icons/x.svg?component'

interface Props {
  modelValue: string
  placeholder?: string
  disabled?: boolean
  class?: string
  inputId?: string
  ariaLabel?: string
  size?: 'md' | 'sm'
  clearable?: boolean
  clearLabel?: string
  inputTestId?: string
}

const props = withDefaults(defineProps<Props>(), {
  placeholder: 'Search...',
  disabled: false,
  class: '',
  inputId: undefined,
  ariaLabel: undefined,
  size: 'md',
  clearable: false,
  clearLabel: 'Clear',
  inputTestId: undefined,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const inputEl = useTemplateRef<HTMLInputElement>('inputEl')
const generatedInputId = useId()
const resolvedInputId = computed(() => props.inputId ?? generatedInputId)
const resolvedAriaLabel = computed(() => props.ariaLabel ?? props.placeholder)

const localValue = computed({
  get: () => props.modelValue,
  set: (value: string) => emit('update:modelValue', value),
})

function clearValue() {
  localValue.value = ''
  inputEl.value?.focus()
}

defineExpose({
  focus: () => inputEl.value?.focus(),
})
</script>

<template>
  <div class="relative w-full">
    <label :for="resolvedInputId" class="sr-only">{{ resolvedAriaLabel }}</label>
    <input
      :id="resolvedInputId"
      ref="inputEl"
      v-model="localValue"
      type="text"
      :data-test="inputTestId"
      :placeholder="placeholder"
      :aria-label="resolvedAriaLabel"
      :disabled="disabled"
      class="w-full d-input"
      :class="[
        size === 'sm' ? 'd-input-sm h-8 pl-8 text-xs' : 'pl-10',
        clearable && 'pr-7',
        props.class,
      ]"
    >
    <IconSearch
      class="pointer-events-none absolute text-gray-400 transform -translate-y-1/2 top-1/2"
      :class="size === 'sm' ? 'w-3.5 h-3.5 left-2.5' : 'w-4 h-4 left-3'"
      aria-hidden="true"
    />
    <button
      v-if="clearable && localValue"
      type="button"
      class="d-btn d-btn-ghost d-btn-xs absolute right-1 top-1/2 -translate-y-1/2 h-5 w-5 min-h-0 border-none p-0 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
      :aria-label="clearLabel"
      @click="clearValue"
    >
      <IconX class="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  </div>
</template>
