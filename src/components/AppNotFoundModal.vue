<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import IconArrowLeft from '~/icons/arrow-left.svg?component'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const { t } = useI18n()
const router = useRouter()
const appsHref = resolveRouterHref(router, '/apps')

function goToApps() {
  router.push('/apps')
}
</script>

<template>
  <div class="flex absolute inset-0 z-10 flex-col justify-center items-center bg-white/60 dark:bg-gray-900/60">
    <div class="p-8 text-center bg-white rounded-xl border shadow-xl dark:bg-gray-800 border-red-200 dark:border-red-700">
      <div class="flex justify-center mb-4">
        <div class="flex justify-center items-center w-16 h-16 bg-red-100 rounded-full dark:bg-red-900/30">
          <IconAlertCircle class="w-8 h-8 text-red-500" />
        </div>
      </div>
      <h2 class="mb-2 text-2xl font-bold text-gray-900 dark:text-white">
        {{ t('app-not-found') }}
      </h2>
      <p class="mb-6 max-w-sm text-gray-600 dark:text-gray-400">
        {{ t('app-not-found-description') }}
      </p>
      <a
        :href="appsHref"
        class="d-btn d-btn-primary gap-2"
        @click="handleNavigationClick($event, goToApps)"
      >
        <IconArrowLeft class="w-5 h-5" />
        {{ t('back-to-apps') }}
      </a>
    </div>
  </div>
</template>
