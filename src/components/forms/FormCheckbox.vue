<script setup lang="ts">
import { computed, useAttrs, useId } from 'vue'

/** Native checkbox with label and help text, styled like the former FormKit checkbox. */
defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<{
  label?: string
  help?: string
  id?: string
  disabled?: boolean
  outerClass?: string
  /** `'card'` stretches the clickable label to fill a card container and aligns the checkbox with the top line. */
  variant?: 'default' | 'card'
}>(), {
  variant: 'default',
})

const model = defineModel<boolean>({ default: false })
const attrs = useAttrs()
const generatedId = useId()
const inputId = computed(() => props.id ?? generatedId)
const helpId = computed(() => `${inputId.value}-help`)
const isCard = computed(() => props.variant === 'card')
</script>

<template>
  <div
    class="group min-w-0 grow text-base"
    :class="[isCard ? '' : 'mb-4', outerClass, disabled ? 'select-none opacity-50' : '']"
    :data-disabled="disabled || undefined"
  >
    <label
      :for="inputId"
      class="cursor-pointer"
      :class="[
        isCard ? 'flex h-full w-full items-start gap-3 p-3.5' : 'inline-flex items-center mb-1',
        disabled ? 'cursor-not-allowed' : '',
      ]"
    >
      <input
        v-bind="attrs"
        :id="inputId"
        v-model="model"
        type="checkbox"
        :disabled="disabled"
        :aria-describedby="help && (!isCard || Boolean(attrs['aria-label'])) ? helpId : undefined"
        class="w-4 h-4 rounded-sm border border-slate-400 accent-blue-600 shadow cursor-pointer disabled:cursor-not-allowed dark:border-slate-500"
        :class="isCard ? 'mt-0.5 shrink-0' : 'mr-1.5'"
      >
      <span :class="isCard ? 'block min-w-0 flex-1 text-sm text-neutral-700 dark:text-neutral-300' : 'text-sm text-neutral-700 dark:text-neutral-300'">
        <slot name="label">{{ label }}</slot>
        <span v-if="help && isCard" :id="helpId" class="mt-1 block text-xs leading-5 text-slate-600 dark:text-slate-300">
          {{ help }}
        </span>
        <slot v-if="isCard" name="after-help" />
      </span>
    </label>
    <p v-if="help && !isCard" :id="helpId" class="mb-1 text-xs text-neutral-700 dark:text-neutral-400">
      {{ help }}
    </p>
  </div>
</template>
