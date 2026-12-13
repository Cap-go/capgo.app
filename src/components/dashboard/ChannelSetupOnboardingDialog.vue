<script setup lang="ts">
import type { OnboardingChannelEvent, OnboardingChannelEventProperties, OnboardingChannelStage } from '~/utils/onboardingChannelAnalytics'
import { useScrollLock } from '@vueuse/core'
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import IconArrowLeft from '~/icons/arrow-left.svg?component'
import IconExternal from '~/icons/arrow-up-right.svg?component'
import IconLoader from '~/icons/loader.svg?component'
import { useConsole } from '~/services/console'
import { withOnboardingChannelOrigin } from '~/utils/onboardingChannelAnalytics'
import ChannelCreateOnboarding from './ChannelCreateOnboarding.vue'
import ChannelSelectOnboarding from './ChannelSelectOnboarding.vue'

const props = defineProps<{ appId: string, defaultChannels?: boolean }>()

const emit = defineEmits<{
  analytics: [event: OnboardingChannelEvent, properties: OnboardingChannelEventProperties]
  close: []
  complete: []
}>()

const { t } = useI18n()
const titleId = useId()
const dialog = ref<HTMLDialogElement | null>(null)
const channelCreate = ref<InstanceType<typeof ChannelCreateOnboarding> | null>(null)
const channelSelect = ref<InstanceType<typeof ChannelSelectOnboarding> | null>(null)
const submitting = computed(() => (channelCreate.value?.isSubmitting || channelSelect.value?.isSubmitting) ?? false)
const capgo = useConsole()
// Apps in new orgs start with a default channel: pick it instead of creating one.
// null while loading; an empty list falls back to creation.
const existingChannels = ref<Array<{ name: string, public: boolean }> | null>(null)
const stage = computed<'channel-select' | 'channel-create'>(() => (
  props.defaultChannels && !channelCreate.value?.keepCreatorMounted
    ? 'channel-select'
    : 'channel-create'
))
const activeStage = computed<OnboardingChannelStage>(() => (
  stage.value === 'channel-select' && existingChannels.value !== null && existingChannels.value.length === 0
    ? 'channel-create'
    : stage.value
))

async function loadChannels() {
  const { data, error } = await capgo
    .from('channels')
    .select('name, public')
    .eq('app_id', props.appId)
    .order('created_at', { ascending: true })
  if (error)
    console.error('Cannot load onboarding channels', error)
  // On error, fall back to the create stage, which handles existing channels too.
  existingChannels.value = data ?? []
}

const scrollLocked = useScrollLock(document.body)
let exiting = false

function track(event: OnboardingChannelEvent, properties: OnboardingChannelEventProperties) {
  emit('analytics', event, withOnboardingChannelOrigin(properties, 'todo_list'))
}

function exit(action: 'closed' | 'completed') {
  if (submitting.value || exiting)
    return
  exiting = true
  if (action === 'completed') {
    track('onboarding_channel_stage_continued', {
      channel_stage: activeStage.value,
      navigation_direction: 'forward',
      next_channel_stage: 'setup',
    })
  }
  track('onboarding_channel_flow_closed', {
    channel_stage: activeStage.value,
    flow_exit_action: action,
  })
  if (action === 'completed')
    emit('complete')
  else
    emit('close')
}

onMounted(() => {
  dialog.value?.showModal()
  scrollLocked.value = true
  track('onboarding_channel_flow_opened', { channel_stage: activeStage.value })
})

watch(() => props.defaultChannels, (enabled) => {
  if (enabled && existingChannels.value === null)
    void loadChannels()
}, { immediate: true })

onBeforeUnmount(() => {
  dialog.value?.close()
  scrollLocked.value = false
})
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      :aria-labelledby="titleId"
      class="channel-setup-dialog m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 p-4 text-slate-950 shadow-xl backdrop:bg-black/50 sm:p-6 dark:border-white/15 dark:bg-slate-950 dark:text-white"
      data-test="setup-checklist-channel-dialog"
      @cancel.prevent="exit('closed')"
    >
      <header class="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 :id="titleId" class="text-lg font-semibold">
          {{ t(activeStage === 'channel-select' ? 'setup-checklist-step-select_channel' : 'setup-checklist-step-add_channel') }}
        </h2>
        <div class="flex flex-wrap items-center gap-2">
          <a
            href="https://capgo.app/docs/live-updates/channels/"
            target="_blank"
            rel="noopener noreferrer"
            class="d-btn d-btn-ghost min-h-11 gap-1 px-3 text-sm font-medium text-slate-500 dark:text-slate-400"
            data-test="setup-checklist-channel-learn-more"
          >
            {{ t('learn-more') }}
            <IconExternal class="h-3.5 w-3.5" aria-hidden="true" />
            <span class="sr-only">({{ t('open-in-new-tab') }})</span>
          </a>
          <button type="button" class="d-btn d-btn-ghost min-h-11 text-sm" :disabled="submitting" data-test="setup-checklist-channel-close" @click="exit('closed')">
            <IconArrowLeft class="h-4 w-4" aria-hidden="true" />
            {{ t('setup-checklist-return-checklist') }}
          </button>
        </div>
      </header>

      <div v-if="stage === 'channel-select' && existingChannels === null" class="flex justify-center py-16" data-test="channel-select-loading">
        <IconLoader class="h-6 w-6 animate-spin text-slate-400" aria-hidden="true" />
      </div>
      <ChannelSelectOnboarding
        v-else-if="stage === 'channel-select' && existingChannels?.length"
        ref="channelSelect"
        :app-id="appId"
        :channels="existingChannels"
        @analytics="track"
        @continue="exit('completed')"
      />
      <ChannelCreateOnboarding v-else ref="channelCreate" :app-id="appId" @analytics="track" @continue="exit('completed')" />
    </dialog>
  </Teleport>
</template>
