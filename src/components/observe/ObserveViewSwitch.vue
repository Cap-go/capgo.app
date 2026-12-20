<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import Tabs from '~/components/Tabs.vue'
import { observeViewTabs } from '~/constants/observeTabs'

// Picks a view inside an Observe page (?view=). It renders the shared Tabs in
// its inline variant in the page toolbar, so the console never stacks three
// navigation rows.
const props = defineProps<{
  page: keyof typeof observeViewTabs
  modelValue: string
}>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const views = computed(() => (observeViewTabs[props.page] ?? []).map(tab => ({
  ...tab,
  to: { path: route.path, query: { ...route.query, view: tab.key } },
})))

function select(view: string) {
  void router.replace({ query: { ...route.query, view } })
}
</script>

<template>
  <Tabs
    inline
    :label="t('view')"
    :tabs="views"
    :active-tab="modelValue"
    data-test="observe-view-switch"
    @update:active-tab="select"
  />
</template>
