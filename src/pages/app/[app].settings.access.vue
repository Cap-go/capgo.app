<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import AppPageFrame from '~/components/dashboard/AppPageFrame.vue'
import PageHeader from '~/components/PageHeader.vue'
import AccessTable from '~/components/tables/AccessTable.vue'
import { useAppPage } from '~/composables/useAppPage'

const { t } = useI18n()
const { id, app, isLoading } = useAppPage({
  routeName: '/app/[app].settings.access',
  navTitle: t('app-access-control'),
})
</script>

<template>
  <AppPageFrame :found="!!app" :loading="isLoading">
    <div class="space-y-5">
      <PageHeader
        :title="t('app-access-control')"
        :help="t('app-access-control-description')"
        docs-url="https://capgo.app/docs/webapp/organization-roles/"
        class="px-4 pt-4 sm:px-0 md:pt-0"
      />
      <AccessTable :app-id="id" />
    </div>
  </AppPageFrame>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
