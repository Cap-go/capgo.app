<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import AppPageFrame from '~/components/dashboard/AppPageFrame.vue'
import PageHeader from '~/components/PageHeader.vue'
import LogTable from '~/components/tables/LogTable.vue'
import { useAppPage } from '~/composables/useAppPage'
import { LOG_DEBUGGING_DOC_BASE } from '~/services/logDocLinks'

const { t } = useI18n()
const { id, app, isLoading } = useAppPage({ routeName: '/app/[app].observe.logs' })
</script>

<template>
  <AppPageFrame :found="!!app" :loading="isLoading">
    <div class="space-y-5">
      <PageHeader
        :title="t('logs')"
        :docs-url="LOG_DEBUGGING_DOC_BASE"
        class="px-4 pt-4 sm:px-0 md:pt-0"
      />
      <div class="flex flex-col overflow-hidden overflow-y-auto bg-white border shadow-sm md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
        <LogTable :app-id="id" />
      </div>
    </div>
  </AppPageFrame>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
