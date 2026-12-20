<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import AppPageFrame from '~/components/dashboard/AppPageFrame.vue'
import BuildSigningCredentials from '~/components/dashboard/BuildSigningCredentials.vue'
import CodeSyncSettings from '~/components/dashboard/CodeSyncSettings.vue'
import OtaKeyVault from '~/components/dashboard/OtaKeyVault.vue'
import PageHeader from '~/components/PageHeader.vue'
import { useAppPage } from '~/composables/useAppPage'

// Signing credentials and the OTA key vault live on their own Builds sub-tab
// so the build history page stays about builds.
const { t } = useI18n()
const { id, app, isLoading } = useAppPage({
  routeName: '/app/[app].builds.credentials',
  navTitle: t('build-credentials-tab'),
})
</script>

<template>
  <AppPageFrame :found="!!app" :loading="isLoading">
    <div v-if="app && id" class="space-y-6 px-4 pt-4 sm:px-0 md:pt-0">
      <PageHeader
        :title="t('build-credentials-tab')"
        :help="t('build-credentials-description')"
        :help-label="t('section-intro-question-credentials')"
        docs-url="https://capgo.app/docs/builder/credentials/"
      >
        <template #badges>
          <span class="px-2 py-0.5 text-[10px] font-semibold uppercase rounded border border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200">{{ t('beta') }}</span>
        </template>
      </PageHeader>
      <BuildSigningCredentials :key="`credentials-${id}`" :app-id="id" />
      <OtaKeyVault :key="`ota-key-vault-${id}`" :app-id="id" />
      <CodeSyncSettings :key="`code-sync-${id}`" :app-id="id" />
    </div>
  </AppPageFrame>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
