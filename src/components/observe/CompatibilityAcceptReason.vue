<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

defineProps<{ saving: boolean }>()

const { t } = useI18n()
const input = useTemplateRef<HTMLTextAreaElement>('input')
const reason = ref('')
const error = ref('')
const note = computed(() => reason.value.trim())

onMounted(() => input.value?.focus())

watch(note, (value) => {
  if (value)
    error.value = ''
})

function showRequiredError() {
  error.value = t('compatibility-reason-required')
  input.value?.focus()
}

defineExpose({ note, showRequiredError })
</script>

<template>
  <div class="space-y-2">
    <label class="block text-sm font-medium text-slate-800 dark:text-slate-100" for="compatibility-accept-reason">
      {{ t('compatibility-reason') }}
      <span class="text-red-500" aria-hidden="true">*</span>
    </label>
    <textarea
      id="compatibility-accept-reason"
      ref="input"
      v-model="reason"
      data-test="compatibility-accept-reason"
      rows="3"
      required
      :readonly="saving"
      aria-required="true"
      :aria-invalid="error ? 'true' : undefined"
      aria-describedby="compatibility-accept-reason-error"
      class="w-full px-3 py-2 text-sm border rounded-md focus:ring-blue-500 dark:bg-slate-800 dark:text-slate-100"
      :class="error
        ? 'border-red-500 focus:border-red-500'
        : 'border-slate-300 focus:border-blue-500 dark:border-slate-600'"
      :placeholder="t('compatibility-reason-placeholder')"
    />
    <p
      v-if="error"
      id="compatibility-accept-reason-error"
      data-test="compatibility-accept-reason-error"
      class="text-sm text-red-600 dark:text-red-400"
    >
      {{ error }}
    </p>
  </div>
</template>
