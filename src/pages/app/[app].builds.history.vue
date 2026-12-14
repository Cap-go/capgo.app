<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import AppPageFrame from '~/components/dashboard/AppPageFrame.vue'
import PageHeader from '~/components/PageHeader.vue'
import { useAppPage } from '~/composables/useAppPage'

// The build history table (with build details, the setup flow and next steps)
// lives on its own Builds sub-tab; the Builds overview keeps the charts.
const { t } = useI18n()
const { id, app, isLoading } = useAppPage({
  routeName: '/app/[app].builds.history',
  navTitle: t('build-history-tab'),
})
</script>

<template>
  <AppPageFrame :found="!!app" :loading="isLoading">
    <div v-if="app && id" class="space-y-5">
      <PageHeader
        :title="t('build-history-tab')"
        :help="t('build-history-description')"
        :help-label="t('section-intro-question-build-history')"
        docs-url="https://capgo.app/docs/cli/cloud-build/"
        class="px-4 pt-4 sm:px-0 md:pt-0"
      />
      <BuildTable :key="`history-${id}`" :app-id="id" />
    </div>
  </AppPageFrame>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
