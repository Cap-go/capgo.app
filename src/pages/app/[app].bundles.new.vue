<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import StepsBundle from '~/components/dashboard/StepsBundle.vue'
import { useConsole } from '~/services/console'
import { organizationAccessKey } from '~/services/organizationWatchKeys'
import { useDisplayStore } from '~/stores/display'
import { useOrganizationStore } from '~/stores/organization'

const route = useRoute('/app/[app].bundles.new')
const router = useRouter()
const capgo = useConsole()
const displayStore = useDisplayStore()
const organizationStore = useOrganizationStore()
const { currentOrganization } = storeToRefs(organizationStore)

const appId = computed(() => String(route.params.app || ''))
const isLoading = ref(true)
const bundlesCount = ref<number | null>(null)
let initGeneration = 0

onBeforeUnmount(() => {
  initGeneration++
})

const lacksSecurityAccess = computed(() => {
  const org = organizationStore.currentOrganization
  const lacks2FA = org?.enforcing_2fa === true && org?.['2fa_has_access'] === false
  const lacksPassword = org?.password_policy_config?.enabled && org?.password_has_access === false
  return lacks2FA || lacksPassword
})

// Only treat an app as first-time onboarding when the bundle count query succeeded with 0.
const isOnboarding = computed(() => bundlesCount.value === 0)

async function fetchBundlesCount(generation: number, requestedAppId: string) {
  const orgId = organizationStore.currentOrganization?.gid
  if (!orgId || !requestedAppId) {
    if (generation === initGeneration)
      bundlesCount.value = null
    return
  }
  const { count, error } = await capgo
    .from('app_versions')
    .select('id', { count: 'exact', head: true })
    .eq('owner_org', orgId)
    .eq('app_id', requestedAppId)
    .eq('deleted', false)
    .neq('storage_provider', 'revert_to_builtin')

  if (generation !== initGeneration)
    return

  bundlesCount.value = error ? null : (count ?? 0)
}

function onClose() {
  router.push(`/app/${encodeURIComponent(appId.value)}/bundles`)
}

function onDone() {
  router.push(`/app/${encodeURIComponent(appId.value)}/bundles?refresh=true`)
}

async function init() {
  const generation = ++initGeneration
  const requestedAppId = appId.value
  isLoading.value = true
  displayStore.defaultBack = `/app/${encodeURIComponent(requestedAppId)}/bundles`
  try {
    if (lacksSecurityAccess.value)
      return

    await organizationStore.awaitInitialLoad()
    if (generation !== initGeneration)
      return
    await fetchBundlesCount(generation, requestedAppId)
  }
  catch (error) {
    if (generation === initGeneration) {
      console.error(error)
      bundlesCount.value = null
    }
  }
  finally {
    if (generation === initGeneration)
      isLoading.value = false
  }
}

// Only rerun when the organization or its access gates change, not when the
// store swaps in a refreshed copy of the same organization (logo, settings).
watch(() => organizationAccessKey(currentOrganization.value), () => {
  void init()
})
watch(() => appId.value, () => {
  void init()
})

onMounted(() => {
  displayStore.NavTitle = ''
  displayStore.defaultBack = `/app/${encodeURIComponent(appId.value)}/bundles`
  void init()
})
</script>

<template>
  <div class="h-full">
    <div v-if="lacksSecurityAccess" class="overflow-y-auto px-0 pt-0 mx-auto mb-8 w-full h-full sm:px-6 md:pt-8 lg:px-8 max-w-9xl max-h-fit">
      <FailedCard />
    </div>

    <PageLoader v-else-if="isLoading" />

    <div v-else>
      <StepsBundle
        :onboarding="isOnboarding"
        :app-id="appId"
        @done="onDone"
        @close-step="onClose"
      />
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
