<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import IconLoader from '~/icons/loader.svg?component'

const props = defineProps<{
  skipping: boolean
  testId: string
}>()

const emit = defineEmits<{
  skip: [reason: string]
}>()

const { t } = useI18n()
const fieldId = useId()
const asking = ref(false)
const reason = ref('')
const input = ref<HTMLTextAreaElement>()
const presetReasons = computed(() => [
  { id: 'ai-ci', label: t('setup-checklist-skip-preset-ai-ci') },
  { id: 'existing', label: t('setup-checklist-skip-preset-existing') },
  { id: 'later', label: t('setup-checklist-skip-preset-later') },
])
// Matches the backend minimum so the request cannot be rejected for length.
const canSkip = computed(() => reason.value.trim().length >= 3)

function pickPreset(label: string) {
  reason.value = label
}

async function ask() {
  asking.value = true
  await nextTick()
  input.value?.focus()
}

function cancel() {
  if (props.skipping)
    return
  asking.value = false
  reason.value = ''
}

function submit() {
  if (canSkip.value)
    emit('skip', reason.value.trim())
}
</script>

<template>
  <!-- Do the step is the main panel content; Skip is a quiet escape hatch that asks why. -->
  <div class="mt-2" :data-test="`${testId}-missed-step`">
    <p v-if="!asking" class="flex flex-wrap items-center gap-x-2 text-sm leading-6 text-slate-500 dark:text-slate-400">
      <span>{{ t('setup-checklist-skip-prompt') }}</span>
      <button
        type="button"
        class="d-btn d-btn-link h-auto min-h-11 rounded-sm border-0 px-0 text-sm font-medium text-slate-700 underline underline-offset-4 shadow-none hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azure-500 dark:text-slate-200 dark:hover:text-white"
        :data-test="`${testId}-skip-step`"
        @click="ask"
      >
        {{ t('setup-checklist-skip-step') }}
      </button>
    </p>

    <form v-else class="border-t border-slate-200 pt-5 dark:border-white/10" @submit.prevent="submit">
      <label :for="fieldId" class="block text-sm font-medium text-slate-800 dark:text-slate-200">
        {{ t('setup-checklist-skip-reason-label') }}
      </label>
      <fieldset class="mt-2 flex flex-wrap gap-2" :data-test="`${testId}-skip-presets`">
        <legend class="sr-only">
          {{ t('setup-checklist-skip-presets-label') }}
        </legend>
        <button
          v-for="preset in presetReasons"
          :key="preset.id"
          type="button"
          class="d-btn d-btn-sm h-auto min-h-9 rounded-full border px-3 py-1 text-xs font-medium shadow-none transition"
          :class="reason.trim() === preset.label ? 'border-azure-500 bg-azure-500/10 text-sky-800 dark:border-azure-400 dark:text-azure-200' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-400 dark:border-white/15 dark:bg-slate-900 dark:text-slate-200'"
          :aria-pressed="reason.trim() === preset.label"
          :data-test="`${testId}-skip-preset-${preset.id}`"
          @click="pickPreset(preset.label)"
        >
          {{ preset.label }}
        </button>
      </fieldset>
      <textarea
        :id="fieldId"
        ref="input"
        v-model="reason"
        rows="2"
        minlength="3"
        maxlength="500"
        required
        class="d-textarea mt-2 w-full border-slate-300 bg-white text-base text-slate-900 dark:border-white/20 dark:bg-slate-950 dark:text-white"
        :placeholder="t('setup-checklist-skip-reason-placeholder')"
        :aria-describedby="`${fieldId}-help`"
        :data-test="`${testId}-skip-reason`"
        @keydown.esc="cancel"
      />
      <p :id="`${fieldId}-help`" class="mt-1 text-sm leading-6 text-slate-500 dark:text-slate-400">
        {{ t('setup-checklist-skip-reason-help') }}
      </p>
      <div class="mt-3 flex flex-wrap gap-3">
        <button type="submit" class="d-btn h-auto min-h-11 border-slate-800 bg-slate-800 px-4 text-white hover:border-slate-900 hover:bg-slate-900 disabled:opacity-50 dark:border-white/20 dark:bg-white dark:text-slate-900" :disabled="skipping || !canSkip" :data-test="`${testId}-skip-confirm`">
          <IconLoader v-if="skipping" class="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
          {{ t('setup-checklist-skip-confirm') }}
        </button>
        <button type="button" class="d-btn d-btn-ghost min-h-11 px-4 text-slate-700 dark:text-slate-200" :disabled="skipping" @click="cancel">
          {{ t('setup-checklist-skip-cancel') }}
        </button>
      </div>
    </form>
  </div>
</template>
