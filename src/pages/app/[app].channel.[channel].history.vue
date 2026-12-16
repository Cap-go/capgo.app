<script setup lang="ts">
import type { Database } from '~/types/database.types'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import EmptyState from '~/components/EmptyState.vue'
import PageHeader from '~/components/PageHeader.vue'
import { useChannelSubpage } from '~/composables/useChannelRecord'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

interface Channel {
  version: Database['public']['Tables']['app_versions']['Row']
}

const route = useRoute('/app/[app].channel.[channel].history')
const router = useRouter()
const { t } = useI18n()
const { packageId, id, loading, channel } = useChannelSubpage<Database['public']['Tables']['channels']['Row'] & Channel>(route, '/history')
</script>

<template>
  <div>
    <PageLoader v-if="loading" />
    <div v-else-if="channel">
      <div class="w-full h-full px-4 pt-4 mx-auto mb-8 space-y-5 overflow-y-auto sm:px-6 lg:px-8 max-w-9xl max-h-fit">
        <PageHeader
          :title="t('history')"
          :help="t('deployment-history-description')"
          :help-label="t('section-intro-question-history')"
          docs-url="https://capgo.app/docs/live-updates/channels/#channels-in-action"
        />
        <div class="flex flex-col overflow-hidden overflow-y-auto bg-white border shadow-sm md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <ChannelHistoryTable
            :channel-id="id"
            :app-id="channel.app_id"
          />
        </div>
      </div>
    </div>
    <EmptyState
      v-else
      :icon="IconAlertCircle"
      icon-class="text-red-500"
      :title="t('channel-not-found')"
      :description="t('channel-not-found-description')"
    >
      <template #action>
        <a
          :href="resolveRouterHref(router, `/app/${packageId}/channels`)"
          class="mt-4 text-white d-btn d-btn-primary"
          @click="handleNavigationClick($event, () => router.push(`/app/${packageId}/channels`))"
        >
          {{ t('back-to-channels') }}
        </a>
      </template>
    </EmptyState>
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
