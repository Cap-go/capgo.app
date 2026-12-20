<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import PageHeader from '~/components/PageHeader.vue'

type Section = 'apps' | 'bundles' | 'channels' | 'devices' | 'builds' | 'apikeys'

const props = defineProps<{
  section: Section
}>()

const { t } = useI18n()

// Plain-language framing for each console area. The group eyebrow matches the
// product groups on capgo.app so the console and the website tell one story.
const sections: Record<Section, { group: string, title: string, description: string, docs: string }> = {
  apps: { group: 'section-group-workspace', title: 'apps', description: 'apps-description', docs: 'https://capgo.app/docs/getting-started/add-an-app/' },
  bundles: { group: 'section-group-ship', title: 'bundles', description: 'bundles-description', docs: 'https://capgo.app/docs/webapp/bundles/' },
  channels: { group: 'section-group-ship', title: 'channels', description: 'channels-description', docs: 'https://capgo.app/docs/live-updates/channels/#channels-in-action' },
  builds: { group: 'section-group-ship', title: 'builds', description: 'builds-description', docs: 'https://capgo.app/docs/cli/cloud-build/' },
  devices: { group: 'section-group-monitor', title: 'devices', description: 'devices-description', docs: 'https://capgo.app/docs/webapp/devices/' },
  apikeys: { group: 'section-group-workspace', title: 'api-keys', description: 'apikeys-description', docs: 'https://capgo.app/docs/public-api/api-keys/' },
}

const config = computed(() => sections[props.section])
</script>

<template>
  <section
    class="px-4 pb-4 sm:px-0 lg:pb-6"
    :aria-label="t(config.title)"
    data-test="section-intro"
  >
    <PageHeader
      :title="t(config.title)"
      :help="t(config.description)"
      :help-group="t(config.group)"
      :help-label="t(`section-intro-question-${section}`)"
      :docs-url="config.docs"
      help-test-prefix="section-intro"
    >
      <template v-if="$slots.actions" #actions>
        <slot name="actions" />
      </template>
    </PageHeader>
  </section>
</template>
