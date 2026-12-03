<script setup lang="ts">
import type { OnboardingChannelEvent, OnboardingChannelEventProperties } from '~/utils/onboardingChannelAnalytics'
import { onMounted, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import IconArrowRight from '~icons/lucide/arrow-right'
import IconGitBranch from '~icons/lucide/git-branch'
import IconLoader from '~icons/lucide/loader-2'
import { invokeCapgoApi } from '~/services/capgoApi'
import { analyticsChannelName } from '~/utils/onboardingChannelAnalytics'

const props = defineProps<{
  appId: string
  /** Channel names of the app, as loaded by the parent dialog. */
  channels: Array<{ name: string, public: boolean }>
}>()

const emit = defineEmits<{
  analytics: [event: OnboardingChannelEvent, properties: OnboardingChannelEventProperties]
  continue: []
}>()

const { t } = useI18n()
const groupId = useId()
const DESCRIPTION_KEYS: Record<string, string> = {
  production: 'channel-select-onboarding-production',
  beta: 'channel-select-onboarding-beta',
  dev: 'channel-select-onboarding-dev',
}
// Pre-select production (or whatever is the default channel) to explain the concept;
// most people are expected to continue without changing it.
const initialSelection = props.channels.find(channel => channel.name === 'production')?.name
  ?? props.channels.find(channel => channel.public)?.name
  ?? props.channels[0]?.name
  ?? ''
const selected = ref(initialSelection)
const changeCount = ref(0)
const isSubmitting = ref(false)
const submitError = ref('')

function track(event: OnboardingChannelEvent, properties: Omit<OnboardingChannelEventProperties, 'channel_stage'> = {}) {
  emit('analytics', event, { channel_stage: 'channel-select', ...properties })
}

function select(name: string) {
  if (selected.value === name)
    return
  selected.value = name
  changeCount.value += 1
  track('onboarding_channel_select_changed', {
    selected_channel: analyticsChannelName(name),
    selection_change_count: changeCount.value,
  })
}

async function submit() {
  if (isSubmitting.value || !selected.value)
    return
  isSubmitting.value = true
  submitError.value = ''
  const properties = {
    kept_default_selection: selected.value === initialSelection,
    selected_channel: analyticsChannelName(selected.value),
    selection_change_count: changeCount.value,
  }
  track('onboarding_channel_select_submitted', properties)
  const { error } = await invokeCapgoApi('private/onboarding_progress/select_channel', {
    body: { appId: props.appId, channel: selected.value },
    retries: 0,
  })
  isSubmitting.value = false
  if (error) {
    console.error('Cannot select onboarding channel', error)
    submitError.value = t('channel-select-onboarding-error')
    track('onboarding_channel_select_failed', { ...properties, failure_reason: 'request_failed' })
    return
  }
  track('onboarding_channel_select_continued', properties)
  emit('continue')
}

onMounted(() => {
  track('onboarding_channel_stage_viewed', {
    channel_count: props.channels.length,
    selected_channel: analyticsChannelName(initialSelection),
  })
})

defineExpose({ isSubmitting })
</script>

<template>
  <section class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-white/15 dark:bg-slate-900/95" data-test="channel-select-onboarding">
    <header class="flex flex-col gap-4 border-b border-slate-200 px-5 py-5 sm:flex-row sm:items-start sm:justify-between sm:px-7 dark:border-white/10">
      <div>
        <p class="text-xs font-bold uppercase tracking-[0.18em] text-primary-500 dark:text-sky-300">
          {{ t('channel-create-onboarding-kicker') }}
        </p>
        <h2 :id="groupId" class="mt-2 text-2xl font-semibold tracking-tight text-slate-950 sm:text-[1.75rem] dark:text-white">
          {{ t('channel-select-onboarding-title') }}
        </h2>
        <p class="mt-2 max-w-3xl text-sm leading-6 text-slate-600 dark:text-slate-300">
          {{ t('channel-select-onboarding-description') }}
        </p>
      </div>
      <span class="inline-flex shrink-0 items-center gap-2 self-start rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs font-medium text-slate-600 dark:border-white/10 dark:bg-slate-950 dark:text-slate-300">
        <IconGitBranch class="h-3.5 w-3.5 text-primary-500" aria-hidden="true" />
        {{ appId }}
      </span>
    </header>

    <form class="px-5 py-6 sm:px-7" @submit.prevent="submit">
      <div role="radiogroup" :aria-labelledby="groupId" class="grid gap-3 sm:grid-cols-3">
        <label
          v-for="channel in channels"
          :key="channel.name"
          class="flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition focus-within:ring-2 focus-within:ring-primary-500"
          :class="selected === channel.name
            ? 'border-primary-500 bg-primary-500/5 dark:border-sky-400 dark:bg-sky-400/10'
            : 'border-slate-200 bg-white hover:border-slate-300 dark:border-white/10 dark:bg-slate-950 dark:hover:border-white/20'"
          :data-test="`channel-select-option-${channel.name}`"
        >
          <input
            type="radio"
            name="onboarding-channel"
            class="d-radio d-radio-primary mt-0.5 h-4.5 w-4.5 shrink-0"
            :value="channel.name"
            :checked="selected === channel.name"
            @change="select(channel.name)"
          >
          <span class="min-w-0">
            <span class="flex flex-wrap items-center gap-2">
              <span class="truncate font-mono text-sm font-semibold text-slate-950 dark:text-white">{{ channel.name }}</span>
              <span v-if="channel.public" class="rounded-full bg-emerald-100 px-2 py-0.5 text-[0.68rem] font-semibold text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300">
                {{ t('channel-select-onboarding-default-badge') }}
              </span>
            </span>
            <span v-if="DESCRIPTION_KEYS[channel.name]" class="mt-1 block text-xs leading-5 text-slate-500 dark:text-slate-400">
              {{ t(DESCRIPTION_KEYS[channel.name]!) }}
            </span>
          </span>
        </label>
      </div>

      <p class="mt-4 text-sm leading-6 text-slate-500 dark:text-slate-400">
        {{ t('channel-select-onboarding-more-later') }}
      </p>

      <p v-if="submitError" class="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-700 dark:border-red-400/20 dark:bg-red-400/10 dark:text-red-200" role="alert">
        {{ submitError }}
      </p>

      <div class="mt-5 flex justify-end">
        <button type="submit" class="d-btn min-h-12 d-btn-primary px-6" data-test="channel-select-continue" :disabled="isSubmitting || !selected">
          <IconLoader v-if="isSubmitting" class="h-4 w-4 animate-spin" aria-hidden="true" />
          <template v-else>
            {{ t('channel-create-onboarding-continue') }}
            <IconArrowRight class="h-4 w-4" aria-hidden="true" />
          </template>
        </button>
      </div>
    </form>
  </section>
</template>
