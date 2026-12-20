<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import IconArrowRight from '~/icons/arrow-right.svg?component'
import IconExternal from '~/icons/arrow-up-right.svg?component'
import IconGitBranch from '~/icons/git-branch.svg?component'
import IconGlobe from '~/icons/globe.svg?component'
import IconSliders from '~/icons/sliders.svg?component'
import IconUsers from '~/icons/users.svg?component'

defineProps<{ canCreate: boolean }>()

const emit = defineEmits<{ create: [] }>()
const { t } = useI18n()
</script>

<template>
  <section class="channel-introduction rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7 dark:border-white/15 dark:bg-slate-900/95" data-test="channel-introduction" :aria-label="t('channel-intro-title')">
    <header class="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
      <div class="max-w-2xl">
        <span class="mb-3 inline-flex items-center gap-2 text-xs font-semibold text-blue-700 dark:text-sky-300">
          <IconGitBranch class="h-4 w-4" aria-hidden="true" />
          {{ t('channel-intro-kicker') }}
        </span>
        <h2 class="text-2xl font-semibold tracking-tight text-slate-950 dark:text-white">
          {{ t('channel-intro-title') }}
        </h2>
        <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
          {{ t('channel-intro-description') }}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2 self-start">
        <a
          href="https://capgo.app/docs/live-updates/channels/"
          target="_blank"
          rel="noopener noreferrer"
          class="d-btn d-btn-ghost min-h-11 gap-1 px-3 text-sm font-medium text-slate-600 dark:text-slate-300"
          data-test="channel-intro-learn-more"
        >
          {{ t('learn-more') }}
          <IconExternal class="h-3.5 w-3.5" aria-hidden="true" />
          <span class="sr-only">({{ t('open-in-new-tab') }})</span>
        </a>
        <button
          v-if="canCreate"
          type="button"
          class="d-btn d-btn-primary min-h-11 shrink-0"
          data-test="channel-intro-create"
          @click="emit('create')"
        >
          {{ t('channel-create-onboarding-title') }}
          <IconArrowRight class="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </header>

    <div class="mt-6 grid gap-4 border-t border-slate-200 pt-6 sm:grid-cols-3 dark:border-white/10">
      <div class="flex items-start gap-3">
        <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-600 dark:bg-sky-400/15 dark:text-sky-300" aria-hidden="true">
          <IconGlobe class="h-4 w-4" />
        </span>
        <div>
          <p class="text-sm font-semibold text-slate-900 dark:text-white">
            {{ t('channel-create-onboarding-default-title') }}
          </p>
          <p class="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">
            {{ t('channel-create-onboarding-default-description') }}
          </p>
        </div>
      </div>

      <div class="flex items-start gap-3">
        <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600 dark:bg-violet-400/15 dark:text-violet-300" aria-hidden="true">
          <IconUsers class="h-4 w-4" />
        </span>
        <div>
          <p class="text-sm font-semibold text-slate-900 dark:text-white">
            {{ t('channel-create-onboarding-self-assign-title') }}
          </p>
          <p class="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">
            {{ t('channel-create-onboarding-self-assign-description') }}
          </p>
        </div>
      </div>

      <div class="flex items-start gap-3">
        <span class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-300" aria-hidden="true">
          <IconSliders class="h-4 w-4" />
        </span>
        <div>
          <p class="text-sm font-semibold text-slate-900 dark:text-white">
            {{ t('channel-intro-override-title') }}
          </p>
          <p class="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">
            {{ t('channel-intro-override-description') }}
          </p>
        </div>
      </div>
    </div>
  </section>
</template>
