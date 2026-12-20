<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import EmptyState from '~/components/EmptyState.vue'
import PageHeader from '~/components/PageHeader.vue'
import { useDeviceSubpage } from '~/composables/useDeviceSubpage'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const router = useRouter()

const { t } = useI18n()
const {
  packageId,
  id,
  device,
  isLoading,
  loadError,
  loadDevice,
  backToDevices,
  emptyStateTitle,
  emptyStateDescription,
} = useDeviceSubpage('/deployments')
</script>

<template>
  <div>
    <PageLoader v-if="isLoading" />
    <div v-else-if="device" id="deployments">
      <div class="w-full h-full px-4 pt-4 mx-auto mb-8 space-y-5 overflow-y-auto sm:px-6 lg:px-8 max-w-9xl max-h-fit">
        <PageHeader
          :title="t('deployments')"
          :help="t('deployment-history-description')"
          :help-label="t('section-intro-question-history')"
          docs-url="https://capgo.app/docs/webapp/devices/"
        />
        <div class="flex flex-col overflow-hidden overflow-y-auto bg-white border shadow-sm md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <DeploymentTable
            class="p-3"
            :device-id="id"
            :app-id="packageId"
          />
        </div>
      </div>
    </div>
    <EmptyState
      v-else
      :icon="IconAlertCircle"
      icon-class="text-red-500"
      :title="emptyStateTitle"
      :description="emptyStateDescription"
    >
      <template #action>
        <div v-if="loadError" class="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button type="button" class="text-white d-btn d-btn-primary" @click="loadDevice()">
            {{ t('retry') }}
          </button>
          <a
            :href="resolveRouterHref(router, `/app/${packageId}/devices`)"
            class="d-btn d-btn-outline"
            @click="handleNavigationClick($event, backToDevices)"
          >
            {{ t('back-to-devices') }}
          </a>
        </div>
        <a
          v-else
          :href="resolveRouterHref(router, `/app/${packageId}/devices`)"
          class="mt-4 text-white d-btn d-btn-primary"
          @click="handleNavigationClick($event, backToDevices)"
        >
          {{ t('back-to-devices') }}
        </a>
      </template>
    </EmptyState>
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
