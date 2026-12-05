<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import IconCopy from '~icons/ion/copy-outline'
import IconCheck from '~icons/lucide/check'
import { onboardingPrimaryButtonClass } from '~/utils/onboardingButtonClasses'

defineProps<{ prominent?: boolean }>()

const emit = defineEmits<{
  copy: []
}>()

const { t } = useI18n()
const copied = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | undefined

function handleCopy() {
  emit('copy')
  copied.value = true
  if (copiedTimer)
    clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    copied.value = false
  }, 2000)
}

onUnmounted(() => {
  if (copiedTimer)
    clearTimeout(copiedTimer)
})
</script>

<template>
  <button
    type="button"
    class="d-btn h-auto min-h-11 gap-2 rounded-lg px-3 py-2 text-sm font-medium shadow-none focus-visible:ring-2 focus-visible:ring-azure-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
    :class="prominent ? [onboardingPrimaryButtonClass, 'min-w-0 max-w-full whitespace-normal'] : 'd-btn-ghost shrink-0 border-slate-200 bg-transparent text-slate-600 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-950 dark:border-white/15 dark:text-slate-300 dark:hover:border-white/25 dark:hover:bg-white/5 dark:hover:text-white'"
    data-test="setup-checklist-copy-ai"
    @click="handleCopy"
  >
    <IconCheck v-if="copied" class="h-4 w-4 shrink-0 text-emerald-500" aria-hidden="true" />
    <IconCopy v-else class="h-4 w-4 shrink-0" aria-hidden="true" />
    <span v-if="copied">{{ t('setup-checklist-ai-copied') }}</span>
    <slot v-else>
      {{ t('setup-checklist-ai-action') }}
    </slot>
  </button>
</template>
