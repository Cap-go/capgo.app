<script setup lang="ts">
import type { Database } from '~/types/database.types'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import LiveReleaseDashboard from '~/components/dashboard/LiveReleaseDashboard.vue'
import EmptyState from '~/components/EmptyState.vue'
import { useChannelSubpage } from '~/composables/useChannelRecord'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

// Same screen as Observe > Live release, locked to this channel.
interface Channel {
  version: Database['public']['Tables']['app_versions']['Row']
}

const route = useRoute('/app/[app].channel.[channel].statistics')
const router = useRouter()
const { t } = useI18n()
const { packageId, id, loading, channel } = useChannelSubpage<Database['public']['Tables']['channels']['Row'] & Channel>(route, '/statistics')
</script>

<template>
  <div>
    <PageLoader v-if="loading" />
    <div v-else-if="channel" class="w-full h-full px-4 pt-4 mx-auto mb-8 sm:px-6 lg:px-8 max-w-9xl max-h-fit">
      <LiveReleaseDashboard :app-id="packageId" :channel-id="id" />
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
