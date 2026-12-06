<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import AppPageFrame from '~/components/dashboard/AppPageFrame.vue'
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
    <BuildTable v-if="app && id" :key="`history-${id}`" :app-id="id" />
  </AppPageFrame>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
