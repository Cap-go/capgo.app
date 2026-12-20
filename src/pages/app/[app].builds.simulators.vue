<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import AppPageFrame from '~/components/dashboard/AppPageFrame.vue'
import SimulatorSessionCard from '~/components/dashboard/SimulatorSessionCard.vue'
import PageHeader from '~/components/PageHeader.vue'
import { useAppPage } from '~/composables/useAppPage'

// Cloud simulators live on their own Builds sub-tab so the build history page
// stays about builds.
const { t } = useI18n()
const { id, app, isLoading } = useAppPage({
  routeName: '/app/[app].builds.simulators',
  navTitle: t('simulators-tab'),
})
</script>

<template>
  <AppPageFrame :found="!!app" :loading="isLoading">
    <div v-if="app && id" class="px-4 pt-4 space-y-5 sm:px-0 md:pt-0">
      <PageHeader
        :title="t('simulators-tab')"
        :help="t('simulators-description')"
        :help-label="t('section-intro-question-simulators')"
        docs-url="https://capgo.app/docs/cli/cloud-build/"
      >
        <template #badges>
          <span class="px-2 py-0.5 text-[10px] font-semibold uppercase rounded border border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200">{{ t('beta') }}</span>
        </template>
      </PageHeader>
      <SimulatorSessionCard :key="`simulators-${id}`" :app-id="id" />
    </div>
  </AppPageFrame>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
