<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import EmptyState from '~/components/EmptyState.vue'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const { t } = useI18n()
const router = useRouter()
const appsHref = resolveRouterHref(router, '/apps')
</script>

<template>
  <EmptyState
    :icon="IconAlertCircle"
    icon-class="text-red-500"
    :title="t('app-not-found')"
    :description="t('app-not-found-description')"
  >
    <template #action>
      <a
        :href="appsHref"
        class="mt-4 text-white d-btn d-btn-primary"
        @click="handleNavigationClick($event, () => router.push('/apps'))"
      >
        {{ t('back-to-apps') }}
      </a>
    </template>
  </EmptyState>
</template>
