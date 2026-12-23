<script setup lang="ts">
import type { AgentKeyAvailability } from '~/services/aiAgentKey'
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AddAppSetupChoice from '~/components/dashboard/AddAppSetupChoice.vue'
import AppOnboardingFlow from '~/components/dashboard/AppOnboardingFlow.vue'
import { checkAgentKeyAvailability } from '~/services/aiAgentKey'
import { useConsole } from '~/services/console'
import { organizationAccessKey } from '~/services/organizationWatchKeys'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import { hasOnboardingConflictResumeQuery } from '~/utils/onboardingRedirect'

const route = useRoute('/app/new')
const capgo = useConsole()
const displayStore = useDisplayStore()
const main = useMainStore()
const organizationStore = useOrganizationStore()
const { currentOrganization } = storeToRefs(organizationStore)

const isLoading = ref(true)
const appsCount = ref<number | null>(null)
// The user first picks their AI agent or the manual wizard, unless they already chose manual.
const showManualFlow = ref(route.query.mode === 'manual' || hasOnboardingConflictResumeQuery(route.query))
// The AI prompt carries an organization API key: only users who own or may create one get the choice.
const orgApiKeyAccess = ref<AgentKeyAvailability>('denied')
const canUseAiAgent = computed(() => orgApiKeyAccess.value === 'available')
// Each init() supersedes the previous one (organization switch): only the latest may apply.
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

// Only treat an org as first-time onboarding when the app count query succeeded with 0.
const isOnboarding = computed(() => appsCount.value === 0)

async function fetchAppsCount(generation: number) {
  const orgId = organizationStore.currentOrganization?.gid
  if (!orgId) {
    if (generation === initGeneration)
      appsCount.value = null
    return
  }

  const { count, error } = await capgo
    .from('apps')
    .select('id', { count: 'exact', head: true })
    .eq('owner_org', orgId)

  if (generation !== initGeneration)
    return

  appsCount.value = error ? null : (count ?? 0)
}

async function init() {
  const generation = ++initGeneration
  isLoading.value = true
  try {
    if (lacksSecurityAccess.value)
      return

    await organizationStore.awaitInitialLoad()
    if (generation !== initGeneration)
      return
    const orgId = organizationStore.currentOrganization?.gid
    const userId = main.user?.id ?? main.auth?.id
    const [, keyAccess] = await Promise.all([
      fetchAppsCount(generation),
      orgId && userId ? checkAgentKeyAvailability(capgo, { userId, orgId, appId: null, task: 'add-app' }) : Promise.resolve<AgentKeyAvailability>('denied'),
    ])
    if (generation === initGeneration)
      orgApiKeyAccess.value = keyAccess
  }
  catch (error) {
    if (generation === initGeneration) {
      console.error(error)
      appsCount.value = null
      orgApiKeyAccess.value = 'error'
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

onMounted(() => {
  displayStore.NavTitle = ''
  displayStore.defaultBack = '/apps'
  void init()
})
</script>

<template>
  <div class="h-full">
    <div v-if="lacksSecurityAccess" class="overflow-y-auto px-0 pt-0 mx-auto mb-8 w-full h-full sm:px-6 md:pt-8 lg:px-8 max-w-9xl max-h-fit">
      <FailedCard />
    </div>

    <PageLoader v-else-if="isLoading" />

    <AddAppSetupChoice v-else-if="canUseAiAgent && !showManualFlow" @manual="showManualFlow = true" />

    <AppOnboardingFlow v-else :onboarding="isOnboarding" :org-api-key-access="orgApiKeyAccess" />
  </div>
</template>
