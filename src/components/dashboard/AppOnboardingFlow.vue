<script setup lang="ts">
import type { AgentKeyAvailability } from '~/services/aiAgentKey'
import type { BuilderSetupMethod } from '~/services/builderOnboardingChecklist'
import type { CliAiPromptOrganization } from '~/services/cliAiPrompt'
import type { DialogV2Button } from '~/stores/dialogv2'
import type { OrganizationApp } from '~/stores/organization'
import type { Database, Json } from '~/types/database.types'
import type { ChecklistPath } from '~/utils/dualOnboardingChecklists'
import type { OnboardingABTestAssignment } from '~/utils/onboardingABTests'
import type { OnboardingChannelEvent, OnboardingChannelEventProperties, OnboardingChannelStage } from '~/utils/onboardingChannelAnalytics'
import type { OnboardingPlanStop } from '~/utils/onboardingPlanStops'
import type {
  OnboardingAnalyticsStep,
  OnboardingCopyEvent,
  OnboardingCopyEventProperties,
  OnboardingDetailsEvent,
  OnboardingDetailsEventProperties,
  OnboardingDevelopmentEnvironment,
  OnboardingIntent,
  OnboardingInteractionEvent,
  OnboardingInteractionProperties,
  OnboardingStepCompletionProperties,
} from '~/utils/onboardingProgressAnalytics'
import type { OnboardingPersistOptions, OnboardingPersistResult } from '~/utils/onboardingProgressPersistence'
import type { UserOnboardingProgress, UserOnboardingSetupStage, UserOnboardingStatus } from '~/utils/userOnboardingProgress'
import mime from 'mime'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import EmptyState from '~/components/EmptyState.vue'
import RefreshButton from '~/components/RefreshButton.vue'
import { useAppIdConflict } from '~/composables/useAppIdConflict'
import IconArrowRight from '~/icons/arrow-right.svg?component'
import IconCheck from '~/icons/check.svg?component'
import IconChevronDown from '~/icons/chevron-down.svg?component'
import IconChevronUp from '~/icons/chevron-up.svg?component'
import IconCompass from '~/icons/compass.svg?component'
import IconCopy from '~/icons/copy.svg?component'
import IconGlobe from '~/icons/globe.svg?component'
import IconInfo from '~/icons/info.svg?component'
import IconLayers from '~/icons/layers.svg?component'
import IconRefresh from '~/icons/refresh.svg?component'
import IconSmartphone from '~/icons/smartphone.svg?component'
import IconSparkles from '~/icons/sparkles.svg?component'
import IconStore from '~/icons/store.svg?component'
import IconTerminal from '~/icons/terminal.svg?component'
import IconTrash from '~/icons/trash.svg?component'
import IconUsers from '~/icons/users.svg?component'
import { checkAgentKeyAvailability } from '~/services/aiAgentKey'
import { createDefaultApiKey, findUsablePlainApiKey, shareInFlightApiKeyLoad } from '~/services/apikeys'
import {
  hasSupportedOtaTodoList,
  parseAppOnboarding,
} from '~/services/appOnboarding'
import { isBuilderTodoListSelected } from '~/services/builderOnboardingChecklist'
import { getCapgoApiErrorCode, invokeCapgoApi } from '~/services/capgoApi'
import { buildCliAiSetupPrompt } from '~/services/cliAiPrompt'
import { getLocalConfig, useConsole } from '~/services/console'
import { buildConsoleCliApiHostArg, CHINA_API_HOST, getConsoleApiHost } from '~/services/consoleApiHost'
import { APP_ONBOARDING_READY_EVENT, sendOnboardingEvent } from '~/services/onboardingTracking'
import { uploadOrgLogoFile } from '~/services/photos'
import { createSignedImageUrl, getImmediateImageUrl } from '~/services/storage'
import {
  mergeUserOnboardingProgress,
  replaceUserOnboardingWithRetry,
  serializeUserOnboardingWrite,
} from '~/services/userOnboardingWriteQueue'
import { useDashboardAppsStore } from '~/stores/dashboardApps'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'
import { isPendingOrganizationInvite, useOrganizationStore } from '~/stores/organization'
import { isValidAppId } from '~/utils/appId'
import { shouldSkipOnboardingResume } from '~/utils/appOnboardingProgress'
import { useBeforeUnloadWarning } from '~/utils/beforeUnloadWarning'
import { hasDualOnboardingChecklists } from '~/utils/dualOnboardingChecklists'
import { decodeImageDataUrlToFile } from '~/utils/imageDataUrl'
import {
  hasNewChannelTreatment,
  hasWebNativeDevelopmentEnvironmentTreatment,
  parseOnboardingABTestAssignments,
  reconcileOnboardingABTestAssignments,
  resolveOnboardingAnalyticsVersion,
  shouldShowWebNativePublishIntent,
  shouldShowWebNativeRecommendation,
} from '~/utils/onboardingABTests'
import {
  buildAlternativeAppIds,
  createOnboardingAppWithFallbackIds,
} from '~/utils/onboardingAppCreateHelpers'
import {
  clearOnboardingAppDraft,
  loadOnboardingAppDraft,
} from '~/utils/onboardingAppDraft'
import { onboardingPrimaryButtonClass, onboardingSecondaryButtonClass } from '~/utils/onboardingButtonClasses'
import { withOnboardingChannelOrigin } from '~/utils/onboardingChannelAnalytics'
import { onboardingPlanStops } from '~/utils/onboardingPlanStops'
<<<<<<< HEAD
import { applyProfileSkippedNameGateOnboarding, canEditInitialOnboardingName, consumeProfileOnboardingHandoff, filterInitialProfileAnalyticsSteps, filterInitialProfileProgressSteps, hasCompletedInitialOnboardingProfile, hasSkippedInitialOnboardingNameGate, isCurrentBrowserPhone, needsInitialOnboardingName, PROFILE_ONBOARDING_HANDOFF_KEY, readOnboardingCompanyName, readProfileDevelopmentEnvironment, shouldRecordProfileSkippedNameGate, showsInitialNameStep } from '~/utils/onboardingProfile'
=======
import { applyProfileSkippedNameGateOnboarding, canEditInitialOnboardingName, consumeProfileOnboardingHandoff, filterInitialProfileAnalyticsSteps, filterInitialProfileProgressSteps, hasSkippedInitialOnboardingNameGate, isCurrentBrowserPhone, needsInitialOnboardingName, PROFILE_ONBOARDING_HANDOFF_KEY, readOnboardingCompanyName, readProfileDevelopmentEnvironment, shouldRecordProfileSkippedNameGate, showsInitialNameStep } from '~/utils/onboardingProfile'
>>>>>>> a4073c6a4 (fix(onboarding): hide About you stepper on phone when name gate skipped)
import {
  captureStandaloneOnboardingEvent,
  createOnboardingDetailsFieldDebouncer,
  createOnboardingProgressTracker,
  createOnboardingTelemetryIdentity,
  PROFILE_ONBOARDING_ANALYTICS_VERSION,
  resolveOnboardingAppIconSource,
} from '~/utils/onboardingProgressAnalytics'
import { createOnboardingProgressPersistence, shouldInitializeOnboardingProgressTracking } from '~/utils/onboardingProgressPersistence'
import {
  allowOnboardingDashboardExploration,
  getAppGettingStartedPath,
  ONBOARDING_DASHBOARD_EXPLORED_EVENT,
  ONBOARDING_SETUP_HANDOFF_STATE_KEY,
  readOnboardingSetupHandoff,
} from '~/utils/onboardingRedirect'
import { openOnboardingResumeDialog } from '~/utils/onboardingResumeDialog'
import { buildInitCliCommand, checklistTaskListMode, manualSetupCliCommand, manualSetupUsesBuilder } from '~/utils/onboardingSetupMode'
import { slugifyOnboardingSegment } from '~/utils/onboardingSlug'
import { isSafeImageFetchUrl } from '~/utils/urlSafety'
import {
  buildUserOnboardingProgress,
  clampResumableOnboardingStep,
  fallbackUsersOnboardingProgressForLegacyConstraint,
  isUsersOnboardingCheckConstraintError,
  parseUserOnboardingProgress,
  resumableOnboardingFlowStep,
  shouldPromptOnboardingResume,
} from '~/utils/userOnboardingProgress'
import AppOnboardingBuilderChecklist from './AppOnboardingBuilderChecklist.vue'
import AppOnboardingCliSteps from './AppOnboardingCliSteps.vue'
import AppOnboardingDualChecklist from './AppOnboardingDualChecklist.vue'
import AppOnboardingHeader from './AppOnboardingHeader.vue'
import AppOnboardingIconInput from './AppOnboardingIconInput.vue'
import AppOnboardingSetupChecklist from './AppOnboardingSetupChecklist.vue'
import BillingRegionChoice from './BillingRegionChoice.vue'
import ChannelConsoleAssignOnboarding from './ChannelConsoleAssignOnboarding.vue'
import ChannelCreateOnboarding from './ChannelCreateOnboarding.vue'
import ChannelDefaultRoutingOnboarding from './ChannelDefaultRoutingOnboarding.vue'
import ChannelSelfAssignOnboarding from './ChannelSelfAssignOnboarding.vue'
import { developmentEnvironmentOptions } from './onboardingDevelopmentEnvironmentOptions'
import OnboardingPublishIntentIcon from './OnboardingPublishIntentIcon.vue'
import OnboardingToolPattern from './OnboardingToolPattern.vue'
import OrganizationOnboardingInvite from './OrganizationOnboardingInvite.vue'
import TechnicalTeammateInviteCard from './TechnicalTeammateInviteCard.vue'

const props = withDefaults(defineProps<{
  onboarding: boolean
  preOrg?: boolean
  // Getting started renders the post-creation setup for this app inside the
  // dashboard shell. Creation pages hand off there once the app exists.
  setupAppId?: string
  // View persisted setup without automatically leaving a finished checklist
  // or restarting the user's onboarding run.
  showChecklist?: boolean
  hideFooter?: boolean
  initialChecklistPath?: ChecklistPath
  // An existing user creating another organization runs the same first-run
  // flow from the start, ignoring any saved onboarding progress.
  newOrganization?: boolean
  // Caller on /app/new passes whether the user may read/create an organization API key.
  orgApiKeyAccess?: AgentKeyAvailability
}>(), {
  orgApiKeyAccess: 'available',
})

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const capgo = useConsole()
const dialogStore = useDialogV2Store()
const main = useMainStore()
const organizationStore = useOrganizationStore()
const dashboardAppsStore = useDashboardAppsStore()
const onboardingUserId = computed(() => main.user?.id ?? main.auth?.id ?? null)
const onboardingABTestAssignments = ref<Record<string, OnboardingABTestAssignment>>({})
const onboardingABTestsPending = ref(false)
const onboardingForABTests = computed(() => {
  const currentOnboarding = isRecord(main.user?.onboarding) ? main.user.onboarding : {}
  const currentABTests = isRecord(currentOnboarding.abtests) ? currentOnboarding.abtests : {}
  return {
    ...currentOnboarding,
    abtests: {
      ...currentABTests,
      ...onboardingABTestAssignments.value,
    },
  }
})
const config = getLocalConfig()
const webNativePublishIntentTreatment = computed(() => shouldShowWebNativePublishIntent(onboardingForABTests.value))
const webNativeDevelopmentEnvironmentTreatment = computed(() => hasWebNativeDevelopmentEnvironmentTreatment(onboardingForABTests.value))
const newChannelTreatment = computed(() => hasNewChannelTreatment(onboardingForABTests.value))
const APPLE_LOOKUP_TIMEOUT_MS = 5_000
const STORE_ICON_FETCH_TIMEOUT_MS = 10_000
const ONBOARDING_AB_TEST_WAIT_TIMEOUT_MS = 3_000
const WEBNATIVE_APP_URL = 'https://webnativeapp.com/?ref=capgo'
const removeBeforeUnloadWarning = useBeforeUnloadWarning(Boolean(props.preOrg && !props.setupAppId))

type AppRow = Omit<Database['public']['Tables']['apps']['Row'], 'onboarding'> & {
  onboarding?: unknown
}
type StandardFlowStep = 'details' | 'channel' | 'setup'
type PreOrgFlowStep = 'intent' | 'publish_app_question' | 'details' | 'organization' | 'channel' | 'setup'
type OnboardingFlowStep = StandardFlowStep | PreOrgFlowStep
type OnboardingProgressStepId = OnboardingFlowStep | 'name'
type AppDetailsStep = 'name' | 'icon'
type AppDetailsAnalyticsStep = 'app_name' | 'app_icon'
type SetupStage = UserOnboardingSetupStage

const APP_DETAILS_ANALYTICS_STEPS: Record<AppDetailsStep, AppDetailsAnalyticsStep> = {
  name: 'app_name',
  icon: 'app_icon',
}

type UserCountStop = OnboardingPlanStop

interface OrganizationWebsitePreview {
  hostname: string
  icon: string | null
  name: string
  website: string
}

interface OnboardingABTestsResponse {
  assignments: unknown
}

const isLoading = ref(true)
const isHydratingOnboarding = ref(true)
const isSubmitting = ref(false)
const isImportingStore = ref(false)
const isImportingStoreIcon = ref(false)
const isResumeIconLoading = ref(false)
const isHidingSplash = ref(false)
const isHandingOff = ref(false)
const MANUAL_CLI_POLL_INTERVAL_MS = 3000
const apiKey = ref<string | null>(null)
const apiKeyError = ref(false)
const cliCommandCopied = ref(false)
const builderCommandCopied = ref(false)
const aiInstructionsCopied = ref(false)
interface DetectedManualCliApp {
  appId: string
  iconUrl: string | null
  name: string | null
  needOnboarding: boolean
  onboarding: unknown
  ownerOrg: string
}
const manualCliCommandCopied = ref(false)
const isWaitingForManualCliApp = ref(false)
const detectedManualCliApp = ref<DetectedManualCliApp | null>(null)
const isConfirmingManualCliApp = ref(false)
const manualCliBaselineReady = ref(false)
const manualCliBaselineSettled = ref(false)
const manualCliBaselineError = ref(false)
const isLoadingManualCliBaseline = ref(false)
const resolvedOrgApiKeyAccess = ref<AgentKeyAvailability>(props.orgApiKeyAccess)
const isRetryingOrgApiKeyAccess = ref(false)
let orgApiKeyAccessRetryRequestId = 0
const copyFeedbackTimers = new Map<'cli' | 'builder' | 'ai' | 'manual_cli', ReturnType<typeof setTimeout>>()
const ignoredManualCliAppIds = new Set<string>()
let manualCliAppCursor: string | null | undefined
let manualCliBaselineOrgId: string | null = null
let manualCliBaselineInFlightOrgId: string | null = null
let manualCliBaselineInFlightPromise: Promise<void> | null = null
let manualCliBaselineRequestId = 0
let manualCliPollTimer: ReturnType<typeof setInterval> | undefined
let manualCliWatchSession = 0
let manualCliChecking = false
const createdApp = ref<AppRow | null>(null)
const preOrgCreatedOrganizationId = ref<string | null>(null)
const preOrgShouldInvite = ref(false)
const reportedSetupSource = ref<'manual' | 'cli' | 'mcp' | 'ai' | null>(null)
const flowStep = ref<OnboardingFlowStep>('details')
const appDetailsStep = ref<AppDetailsStep>('name')
const setupStage = ref<SetupStage>('channel-routing')
const showSetupBackButton = computed(() => flowStep.value === 'channel' && setupStage.value !== 'channel-routing')
const showLanguageSelector = computed(() => props.preOrg && !createdApp.value)
const selectedIconFile = ref<File | null>(null)
const localIconPreview = ref('')
const storeIconPreview = ref('')
const storeAppNamePreview = ref('')
const useImportedStoreIcon = ref(false)
const existingApp = ref<boolean | null>(null)
const existingAppSetup = ref<'import' | 'manual' | null>(null)
const appName = ref('')
const storeUrl = ref('')
const iconStoreUrl = ref('')
const importedStoreAppId = ref('')
const manualAppId = ref('')
const confirmedGeneratedAppId = ref('')
const appIdSuggestions = ref<string[]>([])
const appIdFeedback = ref('')
const hasEditedAppId = ref(false)
const storeAppIdLookupFailed = ref(false)
const selectedDevelopmentEnvironment = ref<OnboardingDevelopmentEnvironment | null>(readProfileDevelopmentEnvironment(main.user?.onboarding))
const skippedPublishAppQuestion = ref(false)
const billingAccount = ref<'ee' | 'us' | undefined>()
const selectedIntent = ref<OnboardingIntent | null>(null)
const initialProfileOnboarding = computed(() => props.preOrg && !props.newOrganization && !props.setupAppId)
const includesInitialNameStep = computed(() => showsInitialNameStep(main.user?.onboarding, { isPhone: isCurrentBrowserPhone() }))
const canReturnToProfile = computed(() => initialProfileOnboarding.value && includesInitialNameStep.value && canEditInitialOnboardingName(main.user, organizationStore.hasOrganizations))
const intentStepLabel = computed(() => t('unified-onboarding-step-intent'))
function onboardingAnalyticsVersion() {
  return props.preOrg && !props.newOrganization
    ? PROFILE_ONBOARDING_ANALYTICS_VERSION
    : resolveOnboardingAnalyticsVersion(onboardingForABTests.value, selectedIntent.value)
}
const setupHandoff = props.setupAppId ? consumeSetupHandoff(props.setupAppId) : null
const profileHandoff = props.preOrg && !props.newOrganization ? consumeProfileOnboardingHandoff(window.history) : null
const onboardingTelemetry = createOnboardingTelemetryIdentity({
  continueFrom: setupHandoff ?? profileHandoff,
  flow: props.preOrg ? 'pre_org' : 'existing_org',
  onboardingVersion: onboardingAnalyticsVersion,
  apiHost: config.apiHost,
})
const webNativeRecommendationDismissed = ref(false)
const profileCompanyName = computed(() => initialProfileOnboarding.value ? readOnboardingCompanyName(main.user?.onboarding) : '')
const orgNameInput = ref(profileCompanyName.value)
const hasEditedOrgName = ref(!!profileCompanyName.value)
const estimatedUsersIndex = ref<number | null>(null)
const isStoreImportOpen = ref(false)
const appIdInput = ref<HTMLInputElement | null>(null)
const conflictGuidance = ref<HTMLElement | null>(null)
const isStoreIconImportOpen = ref(false)
const isAppDetailsNavigationPending = computed(() => (
  isSubmitting.value || isImportingStore.value || isImportingStoreIcon.value || isConfirmingManualCliApp.value
))
const isOrganizationImportOpen = ref(false)
const isImportingOrganizationWebsite = ref(false)
const organizationWebsiteInput = ref('')
const websitePreview = ref<OrganizationWebsitePreview | null>(null)
const showOrganizationInvite = ref(false)

const standardIntentOptions = [
  { value: 'ota', icon: IconRefresh },
  { value: 'builder', icon: IconSmartphone },
  { value: 'both', icon: IconLayers },
  { value: 'exploring', icon: IconCompass },
] as const
const publishIntentOption = { value: 'publish', icon: OnboardingPublishIntentIcon } as const
const intentOptions = computed(() => webNativePublishIntentTreatment.value
  ? [publishIntentOption, ...standardIntentOptions]
  : standardIntentOptions)
const showDevelopmentEnvironmentQuestion = computed(() => flowStep.value === 'publish_app_question')
const hasSelectedDevelopmentEnvironment = computed(() => Boolean(
  selectedDevelopmentEnvironment.value
  && selectedDevelopmentEnvironment.value !== 'skipped',
))
const publishAppQuestionPrimaryActionLabel = computed(() => hasSelectedDevelopmentEnvironment.value
  ? t('unified-onboarding-continue-intent')
  : t('organization-onboarding-development-environment-skip'))

const localCommand = buildConsoleCliApiHostArg(config.apiHost)
// TODO(2027-03-19): Remove v3 compatibility after all existing OTA checklists have migrated.
const usesOtaTodoList = computed(() => !!createdApp.value && hasSupportedOtaTodoList(parseAppOnboarding(createdApp.value.onboarding)))
const usesDualTodoList = computed(() => !!createdApp.value && hasDualOnboardingChecklists(createdApp.value.onboarding))
const activeChecklistPath = ref<ChecklistPath | null>(null)
const usesBuilderTodoList = computed(() => usesDualTodoList.value ? activeChecklistPath.value === 'builder' : !!createdApp.value && isBuilderTodoListSelected(createdApp.value.onboarding))
const usesBuilderSetupCommand = computed(() => usesBuilderTodoList.value || (!usesOtaTodoList.value && (selectedIntent.value === 'builder' || selectedIntent.value === 'publish')))
// New AI signups watch the agent tick tasks off; new manual signups see one next step.
// Scoped to the signup organization: a later organization keeps the default checklist.
const checklistTaskList = computed(() => organizationStore.organizations.filter(org => !isPendingOrganizationInvite(org)).length === 1
  ? checklistTaskListMode(main.user?.onboarding)
  : 'default')
const markedOnboardingFeatures = new Set<string>()
let onboardingABTestsRequest: Promise<void> | null = null

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function consumeSetupHandoff(appId: string) {
  const state: unknown = window.history.state
  const handoff = readOnboardingSetupHandoff(state, appId)
  if (handoff && isRecord(state)) {
    // A reload of Getting started is a new visit, not the creation handoff.
    const { [ONBOARDING_SETUP_HANDOFF_STATE_KEY]: _consumed, ...rest } = state
    window.history.replaceState(rest, '')
  }
  return handoff
}

function applyOnboardingABTestAssignments(assignments: Record<string, OnboardingABTestAssignment>) {
  onboardingABTestAssignments.value = reconcileOnboardingABTestAssignments(
    onboardingABTestAssignments.value,
    assignments,
  )
  if (!main.user)
    return

  const currentOnboarding = isRecord(main.user.onboarding) ? main.user.onboarding : {}
  const currentABTests = parseOnboardingABTestAssignments(currentOnboarding.abtests) ?? {}
  main.user = {
    ...main.user,
    onboarding: {
      ...currentOnboarding,
      abtests: reconcileOnboardingABTestAssignments(currentABTests, assignments),
    } as unknown as NonNullable<Json>,
  }
}

function refreshOnboardingABTests(options: { force?: boolean } = {}): Promise<void> {
  if (!props.preOrg || !onboardingUserId.value)
    return Promise.resolve()
  if (onboardingABTestsRequest) {
    if (!options.force)
      return onboardingABTestsRequest
    return onboardingABTestsRequest.then(() => refreshOnboardingABTests({ force: true }))
  }

  if (options.force)
    applyOnboardingABTestAssignments({})

  const request = (async () => {
    const { data, error } = await invokeCapgoApi<OnboardingABTestsResponse>('private/onboarding_ab_tests', {
      method: 'POST',
      retries: 1,
    })
    if (error) {
      console.error('Cannot load onboarding A/B tests', error)
      return
    }

    const assignments = parseOnboardingABTestAssignments(data?.assignments)
    if (!assignments)
      return

    applyOnboardingABTestAssignments(assignments)
  })().catch((error) => {
    console.error('Cannot load onboarding A/B tests', error)
  })
  onboardingABTestsRequest = request
  onboardingABTestsPending.value = true
  void request.finally(() => {
    if (onboardingABTestsRequest === request) {
      onboardingABTestsRequest = null
      onboardingABTestsPending.value = false
    }
  })

  return request
}

async function waitForOnboardingABTests(options: { force?: boolean } = {}) {
  let timeoutId: number | undefined
  const timeout = new Promise<void>((resolve) => {
    timeoutId = window.setTimeout(resolve, ONBOARDING_AB_TEST_WAIT_TIMEOUT_MS)
  })

  try {
    await Promise.race([refreshOnboardingABTests(options), timeout])
  }
  finally {
    window.clearTimeout(timeoutId)
  }
}

function publishChecklistSnapshot(value: unknown) {
  const appId = createdApp.value?.app_id
  if (appId)
    organizationStore.updateAppOnboarding(appId, value as Json)
}

async function markOnboardingFeatureStarted(featureKey: 'cli_install' | 'ota' | 'builder') {
  const appId = createdApp.value?.app_id
  if (!appId)
    return

  const markKey = `${appId}:${featureKey}`
  if (markedOnboardingFeatures.has(markKey))
    return

  for (let attempt = 0; attempt < 2; attempt++) {
    markedOnboardingFeatures.add(markKey)
    const { data, error } = await capgo.rpc('mark_onboarding_feature_started', {
      p_app_id: appId,
      p_feature_key: featureKey,
    })
    if (!error) {
      organizationStore.updateAppOnboarding(appId, data)
      return
    }

    markedOnboardingFeatures.delete(markKey)
    if (attempt === 0) {
      await new Promise(resolve => setTimeout(resolve, 400))
      continue
    }
    console.error('Failed to mark onboarding feature started', error)
  }
}

watch([flowStep, createdApp, setupStage, usesBuilderSetupCommand, activeChecklistPath], () => {
  if (!createdApp.value || props.showChecklist)
    return
  if (usesDualTodoList.value && !activeChecklistPath.value)
    return
  if (flowStep.value === 'setup' && setupStage.value === 'cli' && !usesBuilderSetupCommand.value)
    void markOnboardingFeatureStarted('cli_install')
  if (flowStep.value === 'setup' && setupStage.value === 'cli')
    void markOnboardingFeatureStarted(usesBuilderSetupCommand.value ? 'builder' : 'ota')
})

const cliSubcommand = computed(() => usesBuilderSetupCommand.value ? 'build init' : 'i')

watch(() => props.initialChecklistPath, (path) => {
  if (path && createdApp.value) {
    flowStep.value = 'setup'
    setupStage.value = 'cli'
  }
})
const builderCliCommand = computed(() => apiKey.value ? buildInitCliCommand(apiKey.value, localCommand) : '')
const cliCommand = computed(() => {
  const key = apiKey.value
  if (!key)
    return ''

  if (usesBuilderSetupCommand.value)
    return `npx @capgo/cli@latest build init -a ${key}${localCommand}`

  return `npx @capgo/cli@latest i ${key}${localCommand}`
})
const cliCommandArgs = computed(() => {
  const args: string[] = []

  if (usesBuilderSetupCommand.value && apiKey.value)
    args.push('-a', apiKey.value)

  if (getConsoleApiHost() === CHINA_API_HOST)
    args.push('--api-host', CHINA_API_HOST)

  return args
})
// Users leaving the AI path land on this wizard: the one command to run in their project comes first.
const manualCliCommand = computed(() => !props.preOrg && !props.setupAppId && !createdApp.value && apiKey.value
  ? manualSetupCliCommand(main.user?.onboarding, apiKey.value, localCommand)
  : '')
const needsManualCliBaseline = computed(() =>
  Boolean(manualCliCommand.value)
  && flowStep.value === 'details'
  && appDetailsStep.value === 'name'
  && !manualSetupUsesBuilder(main.user?.onboarding),
)
const canCopyManualCliCommand = computed(() =>
  Boolean(manualCliCommand.value)
  && (manualSetupUsesBuilder(main.user?.onboarding) || manualCliBaselineReady.value),
)
const showManualCliAccessError = computed(() =>
  !props.preOrg
  && !props.setupAppId
  && !createdApp.value
  && flowStep.value === 'details'
  && appDetailsStep.value === 'name'
  && (
    (!apiKey.value && resolvedOrgApiKeyAccess.value === 'error')
    || (isRetryingOrgApiKeyAccess.value && !canCopyManualCliCommand.value)
  ),
)
const showManualCliCard = computed(() =>
  showManualCliAccessError.value
  || (
    Boolean(manualCliCommand.value)
    && flowStep.value === 'details'
    && appDetailsStep.value === 'name'
    && (manualSetupUsesBuilder(main.user?.onboarding) || manualCliBaselineSettled.value)
  ),
)
const detectedManualCliAppLabel = computed(() => {
  const detected = detectedManualCliApp.value
  if (!detected)
    return ''
  const trimmedName = detected.name?.trim()
  return trimmedName && trimmedName !== detected.appId
    ? `${trimmedName} (${detected.appId})`
    : detected.appId
})
const currentOrg = computed(() => organizationStore.currentOrganization)

const resumeAppId = computed(() => props.setupAppId ?? '')
const canUseStoreImportPreview = computed(() => useImportedStoreIcon.value && !!storeIconPreview.value)
const iconPreview = computed(() => localIconPreview.value || (canUseStoreImportPreview.value ? storeIconPreview.value : '') || '')
const hasImportedStoreMetadata = computed(() => existingAppSetup.value === 'import' && !!(importedStoreAppId.value || storeIconPreview.value || storeAppNamePreview.value))
const shouldShowStoreAppIdLookupWarning = computed(() => storeAppIdLookupFailed.value && !manualAppId.value.trim())
const suggestedAppId = computed(() => {
  if (createdApp.value)
    return createdApp.value.app_id

  const storeAppId = existingAppSetup.value === 'import'
    ? importedStoreAppId.value || extractAndroidAppId(storeUrl.value)
    : ''
  if (existingApp.value === true && storeAppId)
    return storeAppId

  const orgSlug = props.preOrg
    ? slugifyOnboardingSegment(orgNameInput.value.trim() || appName.value || 'mobile-app')
    : slugifyOnboardingSegment(currentOrg.value?.name || 'capgo')
  const appSlug = slugifyOnboardingSegment(appName.value || 'mobile-app')
  return orgSlug === appSlug ? `com.${orgSlug}.app` : `com.${orgSlug}.${appSlug}`
})
const displaySuggestedAppId = computed(() => confirmedGeneratedAppId.value || suggestedAppId.value)
const generatedAppId = computed(() => createdApp.value?.app_id || manualAppId.value.trim() || confirmedGeneratedAppId.value || suggestedAppId.value)
const { conflictId, accessibleApp, lookupResult, retryLookup } = useAppIdConflict(generatedAppId, onboardingUserId)
watch(conflictId, (id, previousId) => {
  if (!id && previousId && appIdFeedback.value) {
    appIdFeedback.value = ''
    appIdSuggestions.value = []
  }
}, { flush: 'sync' })
watch(appIdFeedback, (message) => {
  if (!message)
    conflictId.value = ''
}, { flush: 'sync' })

const appDetailsPrimaryActionLabel = computed(() => {
  if (appDetailsStep.value === 'icon')
    return iconPreview.value ? t('app-onboarding-continue') : t('app-onboarding-skip-icon')

  return t('app-onboarding-continue')
})
const appNameInitial = computed(() => Array.from(appName.value.trim())[0]?.toLocaleUpperCase() ?? '')
const selectedAppIdSource = computed<NonNullable<OnboardingDetailsEventProperties['app_id_source']>>(() => {
  if (!hasEditedAppId.value && existingAppSetup.value === 'import' && importedStoreAppId.value.trim())
    return 'store'
  if (manualAppId.value.trim())
    return 'manual'
  if (existingAppSetup.value === 'import' && importedStoreAppId.value.trim())
    return 'store'
  return 'generated'
})
const selectedAppIconSource = computed<NonNullable<OnboardingDetailsEventProperties['icon_source']>>(() => {
  return resolveOnboardingAppIconSource({
    canUseStoreImportPreview: canUseStoreImportPreview.value,
    hasSelectedIconFile: Boolean(selectedIconFile.value),
    localIconPreview: localIconPreview.value,
  })
})
function createAiHelpPrompt() {
  if (!apiKey.value)
    return ''

  const resolvedAppId = createdApp.value?.app_id || generatedAppId.value || '[APP_ID]'
  const resolvedAppName = createdApp.value?.name?.trim() || appName.value.trim() || resolvedAppId
  const appOnboarding = createdApp.value ? parseAppOnboarding(createdApp.value.onboarding) : undefined
  const activeOrganization = currentOrg.value
  const resolvedOrganizationId = createdApp.value?.owner_org
    || preOrgCreatedOrganizationId.value
    || activeOrganization?.gid
  const resolvedOrganizationName = activeOrganization && activeOrganization.gid === resolvedOrganizationId
    ? activeOrganization.name
    : ''
  const organizations: CliAiPromptOrganization[] = resolvedOrganizationId
    ? [{
        id: resolvedOrganizationId,
        name: (props.preOrg ? orgNameInput.value.trim() : resolvedOrganizationName.trim()) || resolvedOrganizationId,
        apps: [{
          appId: resolvedAppId,
          name: resolvedAppName,
          todoListVersion: appOnboarding?.todo_list_version,
          otaTodoListVersion: appOnboarding?.ota_todo_list_version,
        }],
      }]
    : []
  const promptIntent = usesDualTodoList.value ? activeChecklistPath.value ?? 'ota' : usesBuilderTodoList.value || selectedIntent.value === 'publish' ? 'builder' : selectedIntent.value

  return buildCliAiSetupPrompt({
    apiKey: apiKey.value,
    organizations,
    skippedOrganizations: [],
  }, promptIntent)
}
const appOnboardingSteps = computed<Array<{ id: OnboardingFlowStep, label: string }>>(() => {
  const channelStep: Array<{ id: OnboardingFlowStep, label: string }> = newChannelTreatment.value
    ? [{ id: 'channel', label: t('unified-onboarding-step-channel') }]
    : []
  if (props.preOrg) {
    return [
      { id: 'intent', label: intentStepLabel.value },
      { id: 'details', label: t('app-onboarding-step-details') },
      { id: 'organization', label: t('unified-onboarding-step-organization') },
      ...channelStep,
      { id: 'setup', label: t('unified-onboarding-step-setup') },
    ]
  }
  return [
    { id: 'details', label: t('app-onboarding-step-details') },
    ...channelStep,
    { id: 'setup', label: t('unified-onboarding-step-setup') },
  ]
})
const stepperStepId = computed(() => flowStep.value === 'publish_app_question' ? 'intent' : flowStep.value)
const onboardingProgressSteps = computed<Array<{ id: OnboardingProgressStepId, label: string }>>(() => initialProfileOnboarding.value
  ? filterInitialProfileProgressSteps(onboardingForABTests.value, isCurrentBrowserPhone())
      .map(step => ({ id: step.id, label: t(step.labelKey) }))
  : appOnboardingSteps.value)
const currentProgressStepId = computed<OnboardingProgressStepId>(() => stepperStepId.value)
// Shared with AI onboarding so both paths offer the same plan tiers.
const userCountStops = computed<UserCountStop[]>(() => onboardingPlanStops(main.plans))
const selectedUserCountStop = computed<UserCountStop | null>(() => estimatedUsersIndex.value === null ? null : userCountStops.value[Math.min(estimatedUsersIndex.value, userCountStops.value.length - 1)] ?? null)
const showWebNativeRecommendation = computed(() => shouldShowWebNativeRecommendation({
  developmentEnvironment: selectedDevelopmentEnvironment.value,
  dismissed: webNativeRecommendationDismissed.value,
  intent: selectedIntent.value,
  onboarding: onboardingForABTests.value,
  startingOut: selectedUserCountStop.value?.startingOut === true,
}))
const canCreatePreOrgOrganization = computed(() => {
  if (!orgNameInput.value.trim() || isImportingOrganizationWebsite.value)
    return false
  return selectedUserCountStop.value !== null && !showWebNativeRecommendation.value
})
const setupTitle = computed(() => usesBuilderSetupCommand.value ? t('unified-onboarding-setup-builder-title') : t('unified-onboarding-setup-ota-title'))
const setupSubtitle = computed(() => usesBuilderSetupCommand.value ? t('unified-onboarding-setup-builder-subtitle') : t('unified-onboarding-setup-ota-subtitle'))
const showDualChecklist = computed(() => flowStep.value === 'setup' && usesDualTodoList.value)
const showBuilderChecklist = computed(() => flowStep.value === 'setup' && !!createdApp.value && usesBuilderTodoList.value)
const showSetupChecklist = computed(() => flowStep.value === 'setup' && usesOtaTodoList.value && !showBuilderChecklist.value)

function emitPendingAppOnboardingReady() {
  const app = createdApp.value
  const orgId = currentOrg.value?.gid
  const isFinalSetupScreen = showBuilderChecklist.value
    || showSetupChecklist.value
    || (flowStep.value === 'setup' && setupStage.value === 'cli')
  if (
    !app
    || props.showChecklist
    || isHandingOff.value
    || app.need_onboarding !== true
    || !orgId
    || !isFinalSetupScreen
  ) {
    return
  }

  sendOnboardingEvent(APP_ONBOARDING_READY_EVENT, {
    app_id: app.app_id,
    org_id: orgId,
  })
}

watch(
  [flowStep, createdApp, () => currentOrg.value?.gid, setupStage, showBuilderChecklist, showSetupChecklist],
  emitPendingAppOnboardingReady,
  { flush: 'post' },
)

let progressTracker: ReturnType<typeof createOnboardingProgressTracker> | null = null
let trackedAnalyticsSteps: OnboardingAnalyticsStep[] = []
let pendingVisibilityChanges: Array<{ state: DocumentVisibilityState, occurredAt: number }> = []
const ONBOARDING_PROGRESS_PERSIST_DEBOUNCE_MS = 500
let persistFieldsTimer: ReturnType<typeof setTimeout> | undefined
let persistFieldsQueuedAt: number | undefined
let pendingDashboardExplored = false
let onboardingFlowDisposed = false
let onboardingInitialPersistInFlight = false
const onboardingProgressPersistence = createOnboardingProgressPersistence({
  write: writeOnboardingProgress,
  onError: error => console.error('Failed to persist onboarding progress', error),
})

function ensurePublishAppQuestionStepTracked(steps: OnboardingAnalyticsStep[] = trackedAnalyticsSteps) {
  if (!webNativeDevelopmentEnvironmentTreatment.value)
    return
  if (steps.includes('publish_app_question'))
    return
  const intentIndex = steps.indexOf('intent')
  if (intentIndex < 0)
    return
  steps.splice(intentIndex + 1, 0, 'publish_app_question')
}

function computeTrackedAnalyticsSteps(): OnboardingAnalyticsStep[] {
  if (props.preOrg && !props.newOrganization)
    return filterInitialProfileAnalyticsSteps(onboardingForABTests.value, isCurrentBrowserPhone(), false)

  const steps = appOnboardingSteps.value.flatMap<OnboardingAnalyticsStep>((step) => {
    if (step.id === 'details')
      return Object.values(APP_DETAILS_ANALYTICS_STEPS)
    return [step.id]
  })
  ensurePublishAppQuestionStepTracked(steps)
  return steps
}

function emitStandaloneEvent(
  name: OnboardingDetailsEvent | OnboardingInteractionEvent,
  step: OnboardingAnalyticsStep,
  details: OnboardingDetailsEventProperties | OnboardingInteractionProperties = {},
) {
  if (isHydratingOnboarding.value || onboardingProgressPersistence.isAborted())
    return

  captureStandaloneOnboardingEvent({
    apiHost: config.apiHost,
    details,
    flow: props.preOrg ? 'pre_org' : 'existing_org',
    name,
    onboardingAttemptId: onboardingTelemetry.attemptId,
    onboardingRunId: onboardingTelemetry.runId,
    onboardingVersion: onboardingAnalyticsVersion(),
    resumed: false,
    step,
    steps: trackedAnalyticsSteps.length > 0 ? trackedAnalyticsSteps : computeTrackedAnalyticsSteps(),
  })
}

function trackDetailsEvent(name: OnboardingDetailsEvent, details: OnboardingDetailsEventProperties = {}) {
  const step = analyticsStepFor('details')
  if (progressTracker) {
    progressTracker.trackDetailsEvent(name, step, details)
    return
  }
  emitStandaloneEvent(name, step, details)
}

function trackOrganizationEvent(
  name: OnboardingInteractionEvent,
  details: OnboardingInteractionProperties = {},
) {
  progressTracker?.trackStepEvent(name, 'organization', details)
}

function trackChannelEvent(name: OnboardingChannelEvent, details: OnboardingChannelEventProperties) {
  const enrichedDetails = withOnboardingChannelOrigin(details)
  const availableSteps = trackedAnalyticsSteps.length > 0 ? trackedAnalyticsSteps : computeTrackedAnalyticsSteps()
  const preferredStep: OnboardingAnalyticsStep = enrichedDetails.channel_flow_origin === 'todo_list' || flowStep.value === 'setup'
    ? 'setup'
    : 'channel'
  let step: OnboardingAnalyticsStep = 'setup'
  if (availableSteps.includes(preferredStep))
    step = preferredStep
  else if (availableSteps.includes('channel'))
    step = 'channel'
  const eventDetails: OnboardingInteractionProperties = {
    ...enrichedDetails,
    app_id: createdApp.value?.app_id,
    existing_app: existingApp.value ?? undefined,
    intent: selectedIntent.value ?? undefined,
  }
  if (progressTracker) {
    progressTracker.trackStepEvent(name, step, eventDetails)
    return
  }
  emitStandaloneEvent(name, step, eventDetails)
}

const detailsFieldTracker = createOnboardingDetailsFieldDebouncer((name, step, details) => {
  if (progressTracker) {
    progressTracker.trackDetailsEvent(name, step, details)
    return
  }
  emitStandaloneEvent(name, step, details)
})

function analyticsStepFor(flow: OnboardingFlowStep, detailsStep = appDetailsStep.value): OnboardingAnalyticsStep {
  if (flow === 'details')
    return APP_DETAILS_ANALYTICS_STEPS[detailsStep]
  return flow
}

function trackOnboardingVisibilityChange() {
  if (document.visibilityState === 'visible' && isWaitingForManualCliApp.value && currentOrg.value?.gid)
    void checkForManualCliApp(currentOrg.value.gid, manualCliWatchSession)
  const visibilityChange = { state: document.visibilityState, occurredAt: Date.now() }
  if (!progressTracker) {
    if (isHydratingOnboarding.value || onboardingInitialPersistInFlight)
      pendingVisibilityChanges.push(visibilityChange)
    return
  }
  progressTracker.trackVisibilityChange(visibilityChange.state, visibilityChange.occurredAt)
}

function initializeProgressTracking(resumed: boolean) {
  const initialStep: OnboardingAnalyticsStep = analyticsStepFor(flowStep.value)
  trackedAnalyticsSteps = computeTrackedAnalyticsSteps()

  progressTracker = createOnboardingProgressTracker({
    flow: props.preOrg ? 'pre_org' : 'existing_org',
    onboardingVersion: onboardingAnalyticsVersion,
    resumed: resumed && !setupHandoff,
    steps: trackedAnalyticsSteps,
    apiHost: config.apiHost,
    onboardingAttemptId: onboardingTelemetry.attemptId,
    onboardingRunId: onboardingTelemetry.runId,
  })
  const handoffPreviousStep = setupHandoff?.previousStep ?? (profileHandoff ? 'name' : undefined)
  if (initialStep === 'setup' || initialStep === 'install')
    void viewFinalStepWhenRendered(initialStep, handoffPreviousStep)
  else
    progressTracker.viewStep(initialStep, handoffPreviousStep)
  for (const visibilityChange of pendingVisibilityChanges)
    progressTracker.trackVisibilityChange(visibilityChange.state, visibilityChange.occurredAt)
  pendingVisibilityChanges = []
  if (pendingDashboardExplored)
    trackDashboardExplored()
}

function completeAndViewStep(nextStep: OnboardingFlowStep, completionProperties: OnboardingStepCompletionProperties = {}) {
  const previousStep = flowStep.value
  if (previousStep === nextStep)
    return

  const previousAnalyticsStep = analyticsStepFor(previousStep)
  const nextAnalyticsStep = analyticsStepFor(nextStep)
  progressTracker?.completeStep(previousAnalyticsStep, {
    ...completionProperties,
    nextStep: nextAnalyticsStep,
  })
  flowStep.value = nextStep
  if (nextStep === 'setup')
    void viewFinalStepWhenRendered(nextStep, previousAnalyticsStep)
  else
    progressTracker?.viewStep(nextAnalyticsStep, previousAnalyticsStep)
  void persistOnboardingProgress()
}

async function viewFinalStepWhenRendered(step: 'setup' | 'install', previousStep?: OnboardingAnalyticsStep) {
  await nextTick()
  if (!isLoading.value && createdApp.value && flowStep.value === step)
    progressTracker?.viewStep(step, previousStep)
}

function viewPreviousStep(nextStep: OnboardingFlowStep) {
  const previousStep = flowStep.value
  if (previousStep === nextStep)
    return

  const previousAnalyticsStep = analyticsStepFor(previousStep)
  const nextAnalyticsStep = analyticsStepFor(nextStep)
  flowStep.value = nextStep
  progressTracker?.viewStep(nextAnalyticsStep, previousAnalyticsStep)
  void persistOnboardingProgress()
}

function persistedDevelopmentEnvironment(): OnboardingDevelopmentEnvironment | null {
  const selected = selectedDevelopmentEnvironment.value
  if (selected && selected !== 'skipped')
    return selected
  if (skippedPublishAppQuestion.value)
    return 'skipped'
  if (!webNativeDevelopmentEnvironmentTreatment.value && flowStep.value !== 'intent' && flowStep.value !== 'publish_app_question')
    return 'skipped'
  return null
}

function snapshotOnboardingProgress(status: UserOnboardingStatus = 'in_progress') {
  const flow = props.preOrg ? 'pre_org' : 'existing_org'
  const telemetry = onboardingTelemetry.getProgressMetadata()
  return buildUserOnboardingProgress({
    status,
    step: clampResumableOnboardingStep(flowStep.value, flow),
    flow,
    developmentEnvironment: persistedDevelopmentEnvironment(),
    publishAppQuestion: flowStep.value === 'publish_app_question',
    intent: selectedIntent.value,
    detailsStep: appDetailsStep.value,
    finalStep: 'setup',
    setupStage: flowStep.value === 'channel' ? setupStage.value : flowStep.value === 'setup' ? 'cli' : undefined,
    appName: appName.value,
    appId: createdApp.value?.app_id ?? (selectedAppIdSource.value === 'generated' ? '' : generatedAppId.value),
    generatedAppId: !createdApp.value && selectedAppIdSource.value === 'generated' ? confirmedGeneratedAppId.value : '',
    existingApp: existingApp.value,
    existingAppSetup: existingAppSetup.value,
    storeUrl: storeUrl.value,
    importedStoreAppId: importedStoreAppId.value,
    orgName: orgNameInput.value,
    estimatedUsersIndex: estimatedUsersIndex.value,
    onboardingAttemptId: telemetry.onboardingAttemptId,
    lastRunId: telemetry.lastRunId,
  })
}

function clearScheduledOnboardingProgress() {
  window.clearTimeout(persistFieldsTimer)
  persistFieldsTimer = undefined
  persistFieldsQueuedAt = undefined
}

async function persistOnboardingProgress(
  status: UserOnboardingStatus = 'in_progress',
  options: OnboardingPersistOptions = {},
) {
  clearScheduledOnboardingProgress()
  if (props.showChecklist)
    return 'skipped' as const
  return onboardingProgressPersistence.persist(status, options)
}

function schedulePersistOnboardingProgress() {
  if (
    isHydratingOnboarding.value
    || onboardingProgressPersistence.isBlocked()
    || onboardingProgressPersistence.isSuspended()
    || onboardingProgressPersistence.isAborted()
  ) {
    return
  }
  const now = Date.now()
  persistFieldsQueuedAt ??= now
  const wait = Math.max(0, ONBOARDING_PROGRESS_PERSIST_DEBOUNCE_MS - (now - persistFieldsQueuedAt))
  window.clearTimeout(persistFieldsTimer)
  persistFieldsTimer = setTimeout(() => {
    persistFieldsTimer = undefined
    persistFieldsQueuedAt = undefined
    void persistOnboardingProgress()
  }, wait)
}

async function writeOnboardingProgress(
  status: UserOnboardingStatus,
  options: OnboardingPersistOptions,
) {
  const userId = onboardingUserId.value
  if (!userId || (isHydratingOnboarding.value && !options.clearIntent))
    return 'skipped'

  const authGeneration = main.authGeneration
  return serializeUserOnboardingWrite(userId, async () => {
    if (
      (onboardingFlowDisposed && !options.allowDisposed)
      || onboardingUserId.value !== userId
      || main.authGeneration !== authGeneration
      || (isHydratingOnboarding.value && !options.clearIntent)
    ) {
      return 'skipped'
    }

    if (main.user?.id !== userId)
      return 'skipped'

    let persistableProgress = snapshotOnboardingProgress(status)
    if (options.clearProfileDraft) {
      // A restart must stay pristine when the required name step remounts the wizard.
      delete persistableProgress.existing_app
      delete persistableProgress.existing_app_setup
    }
    let usedConstraintFallback = false
    const result = await replaceUserOnboardingWithRetry(
      userId,
      main.user.onboarding,
      current => mergeUserOnboardingProgress({ ...persistableProgress }, current, options),
      current => onboardingUserId.value === userId
        && main.authGeneration === authGeneration
        && (!onboardingFlowDisposed || !!options.allowDisposed)
        && !(parseUserOnboardingProgress(current)?.status === 'completed' && status !== 'completed'),
      (error) => {
        if (!usedConstraintFallback && isUsersOnboardingCheckConstraintError(error) && persistableProgress.step === 'publish_app_question') {
          usedConstraintFallback = true
          persistableProgress = fallbackUsersOnboardingProgressForLegacyConstraint(persistableProgress)
          return true
        }
        return false
      },
    )
    if (result.status === 'persisted' && main.user?.id === userId && main.authGeneration === authGeneration)
      main.user = { ...main.user, onboarding: result.onboarding }
    if (result.status === 'error') {
      console.error('Failed to persist onboarding progress', result.error)
      return 'retryable_failure'
    }
    return result.status
  })
}

async function resetOnboardingForm() {
  stopManualCliAppPolling()
  resetManualCliBaseline()
  flowStep.value = props.preOrg ? 'intent' : 'details'
  appDetailsStep.value = 'name'
  setupStage.value = 'channel-routing'
  selectedDevelopmentEnvironment.value = null
  skippedPublishAppQuestion.value = false
  selectedIntent.value = null
  applyOnboardingABTestAssignments({})
  webNativeRecommendationDismissed.value = false
  existingApp.value = true
  existingAppSetup.value = 'manual'
  appName.value = ''
  manualAppId.value = ''
  confirmedGeneratedAppId.value = ''
  hasEditedAppId.value = false
  orgNameInput.value = ''
  hasEditedOrgName.value = false
  estimatedUsersIndex.value = null
  isStoreImportOpen.value = false
  isStoreIconImportOpen.value = false
  createdApp.value = null
  preOrgCreatedOrganizationId.value = null
  preOrgShouldInvite.value = false
  selectedIconFile.value = null
  if (localIconPreview.value.startsWith('blob:'))
    URL.revokeObjectURL(localIconPreview.value)
  localIconPreview.value = ''
  iconStoreUrl.value = ''
  resetStoreImportState()
  let resetPersistResult = await persistOnboardingProgress('in_progress', { clearIntent: true, clearProfileDraft: true })
  if (resetPersistResult === 'retryable_failure' && !onboardingFlowDisposed)
    resetPersistResult = await persistOnboardingProgress('in_progress', { clearIntent: true, clearProfileDraft: true })
  if (resetPersistResult !== 'persisted') {
    orgNameInput.value = profileCompanyName.value
    hasEditedOrgName.value = !!profileCompanyName.value
    if (!onboardingFlowDisposed)
      toast.error(t('account-error'))
    return
  }
  await redirectToRequiredInitialName()
}

function applyOnboardingProgress(progress: ReturnType<typeof parseUserOnboardingProgress>) {
  if (!progress)
    return

  const flow = props.preOrg ? 'pre_org' : 'existing_org'
  const resumableStep = resumableOnboardingFlowStep(progress, flow)
  flowStep.value = (resumableStep === 'channel' && !newChannelTreatment.value) || resumableStep === 'choice' || resumableStep === 'install'
    ? 'setup'
    : resumableStep
  setupStage.value = resolveSetupStage(progress)
  if (progress.details_step === 'app_id') {
    appDetailsStep.value = 'name'
  }
  else if (progress.details_step) {
    appDetailsStep.value = progress.details_step
  }
  if (progress.development_environment === 'skipped') {
    skippedPublishAppQuestion.value = true
    selectedDevelopmentEnvironment.value = null
  }
  else if (progress.development_environment) {
    skippedPublishAppQuestion.value = false
    selectedDevelopmentEnvironment.value = progress.development_environment
  }
  if (progress.intent)
    selectedIntent.value = progress.intent
  if (progress.existing_app === true || progress.existing_app === false)
    existingApp.value = progress.existing_app
  if (progress.existing_app_setup === 'import' || progress.existing_app_setup === 'manual')
    existingAppSetup.value = progress.existing_app_setup
  if (progress.app_name)
    appName.value = progress.app_name
  if (progress.app_id) {
    manualAppId.value = progress.app_id
    hasEditedAppId.value = true
    confirmedGeneratedAppId.value = ''
  }
  else {
    confirmedGeneratedAppId.value = progress.generated_app_id ?? ''
  }
  if (progress.store_url)
    storeUrl.value = progress.store_url
  if (progress.imported_store_app_id)
    importedStoreAppId.value = progress.imported_store_app_id
  if (progress.org_name) {
    orgNameInput.value = progress.org_name
    hasEditedOrgName.value = true
  }
  if (typeof progress.estimated_users_index === 'number')
    estimatedUsersIndex.value = progress.estimated_users_index
}

function applyDefaultPreOrgDetails() {
  const restoredDraft = restoreDraftState()
  if (!restoredDraft || existingAppSetup.value !== 'import') {
    existingApp.value = true
    existingAppSetup.value = 'manual'
  }
  flowStep.value = 'intent'
}

function nextStepAfterChannelEligibility(): 'channel' | 'setup' {
  return newChannelTreatment.value ? 'channel' : 'setup'
}

function resumeCandidateSteps(savedStep: UserOnboardingProgress['step']): Array<UserOnboardingProgress['step']> {
  const steps: Array<UserOnboardingProgress['step']> = appOnboardingSteps.value.map(step => step.id)
  if (savedStep !== 'channel' || steps.includes('channel'))
    return steps

  // A todo-list treatment can disable channel after it was already persisted.
  // Keep the saved channel in resume telemetry so its step index stays valid.
  const finalStepIndex = steps.indexOf('setup')
  steps.splice(finalStepIndex < 0 ? steps.length : finalStepIndex, 0, 'channel')
  return steps
}

function recordSkippedChannelResumeDialog(saved: UserOnboardingProgress | null) {
  const flow = props.preOrg ? 'pre_org' : 'existing_org'
  if (
    saved?.status !== 'in_progress'
    || saved.flow !== flow
    || resumableOnboardingFlowStep(saved, flow) !== 'channel'
    || saved.app_id !== createdApp.value?.app_id
    || !saved.setup_stage
    || saved.setup_stage === 'cli'
  ) {
    return false
  }

  onboardingTelemetry.prepareResumeCandidate({
    onboardingAttemptId: saved.onboarding_attempt_id,
    lastRunId: saved.last_run_id,
    savedStep: 'channel',
    steps: resumeCandidateSteps('channel'),
  })
  onboardingTelemetry.recordResumeDialogSkipped(saved.setup_stage)
  return true
}

async function maybeResumeSavedOnboarding() {
  const flow = props.preOrg ? 'pre_org' : 'existing_org'
  const saved = parseUserOnboardingProgress(main.user?.onboarding)

  if (!shouldPromptOnboardingResume(saved, flow) || !saved || profileHandoff) {
    if (saved?.status === 'in_progress' && saved.flow === flow) {
      applyOnboardingProgress(saved)
    }
    else {
      applyDefaultPreOrgDetails()
    }
    return false
  }

  const resumableStep = resumableOnboardingFlowStep(saved, flow)
  if (resumableStep === 'channel' && saved.app_id) {
    if (await loadResumeApp(saved.app_id)) {
      recordSkippedChannelResumeDialog(saved)
      return true
    }
    await resetOnboardingForm()
    if (props.preOrg)
      applyDefaultPreOrgDetails()
    return false
  }

  onboardingTelemetry.prepareResumeCandidate({
    onboardingAttemptId: saved.onboarding_attempt_id,
    lastRunId: saved.last_run_id,
    savedStep: resumableStep,
    steps: resumeCandidateSteps(resumableStep),
  })
  const dismissal = openOnboardingResumeDialog(dialogStore, t)
  onboardingTelemetry.recordResumeDialogViewed()
  await dismissal

  if (onboardingFlowDisposed)
    return null

  if (dialogStore.lastButtonRole === 'onboarding-resume-restart') {
    onboardingTelemetry.recordResumeRestarted()
    await resetOnboardingForm()
    existingApp.value = true
    existingAppSetup.value = 'manual'
    return false
  }

  if (dialogStore.lastButtonRole !== 'onboarding-resume-continue')
    return null

  onboardingTelemetry.recordResumeContinued()
  applyOnboardingProgress(saved)
  if (flowStep.value === 'channel' || flowStep.value === 'setup') {
    if (!saved.app_id || !await loadResumeApp(saved.app_id)) {
      await resetOnboardingForm()
      return false
    }
  }
  return true
}

function whiteCardToggleButtonClass(active: boolean) {
  return active
    ? 'border-primary-500 bg-slate-100 text-slate-950 ring-2 ring-primary-500/15 hover:border-primary-500 hover:bg-slate-100 dark:border-primary-500/80 dark:bg-primary-500/25 dark:text-white dark:ring-primary-500/30 dark:hover:bg-primary-500/30'
    : 'border-slate-200 bg-white text-slate-700 hover:border-primary-500/40 hover:bg-slate-50 hover:text-slate-950 dark:border-white/15 dark:bg-slate-950/90 dark:text-slate-200 dark:hover:border-white/30 dark:hover:bg-slate-900 dark:hover:text-white'
}

function whiteCardSecondaryButtonClass() {
  return onboardingSecondaryButtonClass
}

function whiteCardPrimaryButtonClass() {
  return onboardingPrimaryButtonClass
}

function getUserCountStopTitle(stop: UserCountStop) {
  if (stop.startingOut)
    return t('organization-onboarding-starting-out')
  if (stop.value >= 1_000_000)
    return t('organization-onboarding-active-users-plus', { count: stop.label })
  return t('organization-onboarding-active-users-up-to', { count: stop.label })
}
function isUserCountStopSelected(index: number) {
  return estimatedUsersIndex.value === index
}
function selectUserCountStop(index: number) {
  estimatedUsersIndex.value = index
}
function extractAndroidAppId(url: string) {
  if (!url)
    return ''

  try {
    const parsed = new URL(url)
    return parsed.searchParams.get('id')?.trim() ?? ''
  }
  catch {
    return ''
  }
}

function getStoreUrls(url: string) {
  if (!url)
    return { iosStoreUrl: null, androidStoreUrl: null }

  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()

    if (host === 'apps.apple.com') {
      return {
        iosStoreUrl: parsed.toString(),
        androidStoreUrl: null,
      }
    }

    if (host === 'play.google.com') {
      return {
        iosStoreUrl: null,
        androidStoreUrl: parsed.toString(),
      }
    }
  }
  catch {
    // Keep validation soft here, backend will report invalid URLs on import.
  }

  return { iosStoreUrl: null, androidStoreUrl: null }
}

let storeImportRun = 0
let storeIconImportRun = 0
function cancelPendingStoreImport() {
  storeImportRun += 1
  isImportingStore.value = false
}

function resetStoreImportState() {
  cancelPendingStoreImport()
  cancelPendingStoreIconImport()
  storeUrl.value = ''
  iconStoreUrl.value = ''
  storeIconPreview.value = ''
  storeAppNamePreview.value = ''
  useImportedStoreIcon.value = false
  importedStoreAppId.value = ''
  storeAppIdLookupFailed.value = false
  isImportingStore.value = false
  isStoreImportOpen.value = false
  isStoreIconImportOpen.value = false
}

let resumeIconLoadRun = 0
async function loadResumeIconPreview(rawIconUrl: string | null | undefined, appId: string, run: number) {
  if (!rawIconUrl || getImmediateImageUrl(rawIconUrl)) {
    if (run === resumeIconLoadRun)
      isResumeIconLoading.value = false
    return
  }

  isResumeIconLoading.value = true
  try {
    const signedIconUrl = await createSignedImageUrl(rawIconUrl)
    if (!signedIconUrl || run !== resumeIconLoadRun || createdApp.value?.app_id !== appId)
      return

    localIconPreview.value = signedIconUrl
  }
  catch (error) {
    console.warn('Cannot load signed resume app icon', { appId, error })
  }
  finally {
    if (run === resumeIconLoadRun)
      isResumeIconLoading.value = false
  }
}

async function ensureApiKey(userId: string, orgId?: string | null, appId?: string | null): Promise<string | null> {
  const existingKey = await findUsablePlainApiKey(capgo, userId, orgId, appId)
  if (existingKey)
    return existingKey

  const { data: claimsData } = await capgo.auth.getClaims()
  const claimsUserId = claimsData?.claims?.sub
  if (!claimsUserId)
    return null

  const { data, error: createError } = await createDefaultApiKey(capgo, 'api-key', {
    orgId,
    appId,
  })
  if (createError)
    throw createError

  return typeof data?.key === 'string'
    ? data.key
    : await findUsablePlainApiKey(capgo, claimsUserId, orgId, appId)
}

function loadApiKey() {
  if (apiKey.value) {
    apiKeyError.value = false
    return Promise.resolve()
  }

  const userId = main.user?.id ?? main.auth?.id
  if (!userId)
    return Promise.resolve()

  apiKeyError.value = false
  const orgId = currentOrg.value?.gid
  const appId = createdApp.value?.app_id
  return shareInFlightApiKeyLoad({ userId, orgId, appId }, () => ensureApiKey(userId, orgId, appId)).then((key) => {
    if (key) {
      apiKey.value = key
      apiKeyError.value = false
    }
    else {
      apiKeyError.value = true
    }
  }).catch((error) => {
    apiKeyError.value = true
    throw error
  })
}

function startApiKeyLoading(options: { silent?: boolean } = {}) {
  void loadApiKey().catch((error) => {
    console.error('Cannot ensure API key', error)
    if (!options.silent)
      toast.error(t('app-onboarding-toast-apikey-error'))
  })
}

async function loadResumeApp(appId = resumeAppId.value) {
  if (!appId)
    return false
  await organizationStore.awaitInitialLoad()
  const appOrganization = organizationStore.getOrgByAppId(appId)
  if (appOrganization && currentOrg.value?.gid !== appOrganization.gid)
    organizationStore.setCurrentOrganization(appOrganization.gid)
  if (!currentOrg.value?.gid)
    return false

  const { data, error } = await capgo
    .from('apps')
    .select()
    .eq('owner_org', currentOrg.value.gid)
    .eq('app_id', appId)
    .single()

  if (error || !data) {
    toast.error(t('app-onboarding-toast-resume-not-found'))
    return false
  }

  createdApp.value = data
  const savedProgress = parseUserOnboardingProgress(main.user?.onboarding)
  applyOnboardingProgress(savedProgress)
  appName.value = data.name ?? ''
  existingApp.value = data.existing_app ?? null
  storeUrl.value = data.ios_store_url ?? data.android_store_url ?? ''
  importedStoreAppId.value = extractAndroidAppId(data.android_store_url ?? '') || ''
  const iconLoadRun = ++resumeIconLoadRun
  localIconPreview.value = getImmediateImageUrl(data.icon_url) || ''
  void loadResumeIconPreview(data.icon_url, data.app_id, iconLoadRun)
  const hasChecklistTarget = props.showChecklist || !!props.initialChecklistPath
  const resumeFinalStep = hasChecklistTarget || !newChannelTreatment.value
    || Boolean(savedProgress && savedProgress.app_id === data.app_id && savedProgress.final_step && savedProgress.setup_stage === 'cli')
  flowStep.value = resumeFinalStep ? 'setup' : 'channel'
  if (hasChecklistTarget)
    setupStage.value = 'cli'
  if (!savedProgress?.intent)
    hydrateIntentFromCurrentOrg()
  return true
}

async function fetchAppleBundleId(rawUrl: string) {
  try {
    const parsedUrl = new URL(rawUrl)
    if (parsedUrl.hostname.toLowerCase() !== 'apps.apple.com')
      return null

    const storeId = /\/id(\d+)(?:[/?#]|$)/i.exec(parsedUrl.pathname)?.[1]
    if (!storeId)
      return ''

    const storeCountry = /^\/([a-z]{2})(?:\/|$)/i.exec(parsedUrl.pathname)?.[1]
    const lookupCountries = storeCountry ? [storeCountry.toLowerCase(), null] : [null]

    for (const country of lookupCountries) {
      const lookupUrl = new URL('https://itunes.apple.com/lookup')
      lookupUrl.searchParams.set('id', storeId)
      if (country)
        lookupUrl.searchParams.set('country', country)

      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), APPLE_LOOKUP_TIMEOUT_MS)
      try {
        const response = await fetch(lookupUrl.toString(), {
          headers: { accept: 'application/json' },
          signal: controller.signal,
        })
        if (!response.ok)
          continue

        const data = await response.json() as { results?: Array<{ bundleId?: string }> }
        const result = data.results?.find(item => item.bundleId?.trim())
        if (result?.bundleId)
          return result.bundleId.trim()
      }
      catch {
        continue
      }
      finally {
        clearTimeout(timeoutId)
      }
    }

    return ''
  }
  catch {
    return ''
  }
}

async function importStoreMetadata() {
  const requestedUrl = storeUrl.value.trim()
  if (!requestedUrl)
    return

  cancelPendingStoreIconImport()
  existingApp.value = true
  existingAppSetup.value = 'import'
  trackDetailsEvent('onboarding_store_import_submitted')
  const requestedRun = ++storeImportRun
  const manualAppIdAtRequest = manualAppId.value
  storeAppIdLookupFailed.value = false
  isImportingStore.value = true
  try {
    const { data, error } = await invokeCapgoApi('app/store-metadata', {
      method: 'POST',
      body: { url: requestedUrl },
    })

    if (requestedRun !== storeImportRun || existingAppSetup.value !== 'import' || storeUrl.value.trim() !== requestedUrl)
      return

    if (error)
      throw error

    storeAppNamePreview.value = typeof data?.name === 'string' ? data.name.trim() : ''
    if (storeAppNamePreview.value) {
      if (!appName.value.trim())
        appName.value = storeAppNamePreview.value
    }

    let importedIcon = ''
    if (typeof data?.icon_data_url === 'string' && data.icon_data_url.trim())
      importedIcon = data.icon_data_url.trim()
    else if (typeof data?.icon_url === 'string' && data.icon_url.trim())
      importedIcon = data.icon_url.trim()
    storeIconPreview.value = importedIcon
    if (importedIcon) {
      if (!localIconPreview.value)
        useImportedStoreIcon.value = true
    }
    else {
      useImportedStoreIcon.value = false
    }

    let importedAppId = typeof data?.app_id === 'string' ? data.app_id.trim() : ''
    let appIdLookupFailed = !importedAppId && data?.app_id_lookup_failed === true
    if (!importedAppId && !appIdLookupFailed) {
      const appleBundleId = await fetchAppleBundleId(requestedUrl)
      if (requestedRun !== storeImportRun || existingAppSetup.value !== 'import' || storeUrl.value.trim() !== requestedUrl)
        return
      if (appleBundleId !== null) {
        if (appleBundleId)
          importedAppId = appleBundleId
        else
          appIdLookupFailed = true
      }
    }

    storeAppIdLookupFailed.value = appIdLookupFailed
    importedStoreAppId.value = importedAppId
    if (importedAppId && manualAppId.value === manualAppIdAtRequest) {
      confirmedGeneratedAppId.value = ''
      manualAppId.value = importedAppId
      hasEditedAppId.value = false
      appIdFeedback.value = ''
      appIdSuggestions.value = []
    }

    if (props.preOrg)
      existingApp.value = true

    trackDetailsEvent('onboarding_store_import_succeeded')
  }
  catch (error) {
    if (requestedRun !== storeImportRun || existingAppSetup.value !== 'import' || storeUrl.value.trim() !== requestedUrl)
      return

    console.error('Cannot import store metadata', error)
    trackDetailsEvent('onboarding_store_import_failed')
    toast.error(t('app-onboarding-toast-store-metadata-error'))
  }
  finally {
    if (requestedRun === storeImportRun)
      isImportingStore.value = false
  }
}

function cancelPendingStoreIconImport() {
  storeIconImportRun += 1
  isImportingStoreIcon.value = false
}

async function importStoreIcon() {
  const requestedUrl = iconStoreUrl.value.trim()
  if (!requestedUrl)
    return

  cancelPendingStoreImport()
  trackDetailsEvent('onboarding_store_icon_import_submitted')
  const requestedRun = ++storeIconImportRun
  isImportingStoreIcon.value = true
  try {
    const { data, error } = await invokeCapgoApi('app/store-metadata', {
      method: 'POST',
      body: { url: requestedUrl },
    })

    if (requestedRun !== storeIconImportRun || iconStoreUrl.value.trim() !== requestedUrl)
      return
    if (error)
      throw error

    let importedIcon = ''
    if (typeof data?.icon_data_url === 'string' && data.icon_data_url.trim())
      importedIcon = data.icon_data_url.trim()
    else if (typeof data?.icon_url === 'string' && data.icon_url.trim())
      importedIcon = data.icon_url.trim()
    if (!importedIcon)
      throw new Error('Store metadata did not include an app icon')

    storeIconPreview.value = importedIcon
    storeAppNamePreview.value = typeof data?.name === 'string' && data.name.trim()
      ? data.name.trim()
      : appName.value.trim()
    selectImportedIcon(false)
    isStoreIconImportOpen.value = false
    trackDetailsEvent('onboarding_store_icon_import_succeeded')
  }
  catch (error) {
    if (requestedRun !== storeIconImportRun || iconStoreUrl.value.trim() !== requestedUrl)
      return
    console.error('Cannot import store icon', error)
    trackDetailsEvent('onboarding_store_icon_import_failed')
    toast.error(t('app-onboarding-toast-store-icon-error'))
  }
  finally {
    if (requestedRun === storeIconImportRun)
      isImportingStoreIcon.value = false
  }
}

function toggleStoreImport() {
  isStoreImportOpen.value = !isStoreImportOpen.value
  trackDetailsEvent(isStoreImportOpen.value ? 'onboarding_store_import_shown' : 'onboarding_store_import_hidden')
}

function toggleStoreIconImport() {
  isStoreIconImportOpen.value = !isStoreIconImportOpen.value
  trackDetailsEvent(isStoreIconImportOpen.value ? 'onboarding_store_icon_import_shown' : 'onboarding_store_icon_import_hidden')
}

function toggleOrganizationWebsiteImport() {
  isOrganizationImportOpen.value = !isOrganizationImportOpen.value
  if (isOrganizationImportOpen.value)
    trackOrganizationEvent('onboarding_organization_import_opened')
}

async function importOrganizationWebsite() {
  let website = organizationWebsiteInput.value.trim()
  if (!website) {
    toast.error(t('organization-onboarding-website-invalid'))
    return
  }

  try {
    const normalizedWebsite = /^https?:\/\//i.test(website) ? website : `https://${website}`
    website = new URL(normalizedWebsite).toString()
  }
  catch {
    toast.error(t('organization-onboarding-website-invalid'))
    return
  }

  isImportingOrganizationWebsite.value = true
  trackOrganizationEvent('onboarding_organization_import_submitted')
  try {
    const { data, error } = await invokeCapgoApi('private/website_preview', {
      body: { website },
    })
    if (error || !data) {
      console.error('Failed to import organization website', error)
      toast.error(t('organization-onboarding-website-fetch-failed'))
      trackOrganizationEvent('onboarding_organization_import_failed')
      return
    }

    websitePreview.value = data as OrganizationWebsitePreview
    if (websitePreview.value.name && !profileCompanyName.value) {
      orgNameInput.value = websitePreview.value.name
      hasEditedOrgName.value = true
    }
    trackOrganizationEvent('onboarding_organization_import_succeeded')
  }
  catch (error) {
    console.error('Failed to import organization website', error)
    toast.error(t('organization-onboarding-website-fetch-failed'))
    trackOrganizationEvent('onboarding_organization_import_failed')
  }
  finally {
    isImportingOrganizationWebsite.value = false
  }
}

function deleteImportedOrganizationDetails() {
  websitePreview.value = null
  organizationWebsiteInput.value = ''
  isOrganizationImportOpen.value = true
}

async function uploadImportedOrganizationLogo(orgId: string) {
  const icon = websitePreview.value?.icon
  if (!icon)
    return

  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), STORE_ICON_FETCH_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetch(icon, { signal: controller.signal })
    }
    finally {
      clearTimeout(timeoutId)
    }
    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim() ?? ''
    if (!response.ok || !contentType.startsWith('image/'))
      throw new Error('Imported organization logo is not an image')
    const extension = mime.getExtension(contentType) ?? 'png'
    await uploadOrgLogoFile(orgId, await response.blob(), `${websitePreview.value?.hostname || 'website-logo'}.${extension}`)
  }
  catch (error) {
    console.error('Failed to upload imported organization logo', error)
    toast.error(t('organization-onboarding-imported-logo-failed'))
  }
}

function onSelectIconFormKit(value: unknown) {
  const fileValue = Array.isArray(value) ? value[0] : value
  const file = fileValue && typeof fileValue === 'object' && 'file' in fileValue
    ? (fileValue as { file?: File }).file ?? null
    : fileValue instanceof File
      ? fileValue
      : null

  selectedIconFile.value = file
  if (file)
    cancelPendingStoreIconImport()
  if (localIconPreview.value.startsWith('blob:'))
    URL.revokeObjectURL(localIconPreview.value)
  localIconPreview.value = file ? URL.createObjectURL(file) : ''
  if (file)
    useImportedStoreIcon.value = false
  isResumeIconLoading.value = false
  if (file)
    trackDetailsEvent('onboarding_app_icon_picked', { icon_source: 'file' })
}

function clearLocalIconSelection() {
  if (localIconPreview.value.startsWith('blob:'))
    URL.revokeObjectURL(localIconPreview.value)
  selectedIconFile.value = null
  localIconPreview.value = ''
}

function selectImportedIcon(cancelPendingImport = true) {
  if (cancelPendingImport)
    cancelPendingStoreIconImport()
  clearLocalIconSelection()
  useImportedStoreIcon.value = !!storeIconPreview.value
  if (useImportedStoreIcon.value)
    trackDetailsEvent('onboarding_app_icon_import_selected', { icon_source: 'store' })
}

function removeSelectedIcon() {
  const removedIconSource = selectedAppIconSource.value
  cancelPendingStoreIconImport()
  clearLocalIconSelection()
  useImportedStoreIcon.value = false
  if (removedIconSource !== 'none')
    trackDetailsEvent('onboarding_app_icon_removed', { icon_source: removedIconSource })
}

function onIconPickerOpened() {
  trackDetailsEvent('onboarding_app_icon_picker_opened')
}

function onIconPickerOpenFailed() {
  trackDetailsEvent('onboarding_app_icon_picker_open_failed')
}

function onIconPickerClosedWithoutSelection() {
  trackDetailsEvent('onboarding_app_icon_picker_closed_without_selection')
}

function onAppNameInput(event: Event) {
  confirmedGeneratedAppId.value = ''
  detailsFieldTracker.schedule('onboarding_app_name_entered', 'app_name', 'app_name', (event.target as HTMLInputElement).value)
}

function onAppIdInput(event: Event) {
  confirmedGeneratedAppId.value = ''
  hasEditedAppId.value = true
  manualAppId.value = (event.target as HTMLInputElement).value
  appIdFeedback.value = ''
  appIdSuggestions.value = []
  detailsFieldTracker.schedule('onboarding_app_id_entered', 'app_id', 'app_name', manualAppId.value)
}

function onStoreUrlInput(event: Event) {
  storeAppIdLookupFailed.value = false
  detailsFieldTracker.schedule('onboarding_store_url_entered', 'store_url', 'app_name', (event.target as HTMLInputElement).value)
}

function onIconStoreUrlInput(event: Event) {
  detailsFieldTracker.schedule('onboarding_store_icon_url_entered', 'icon_store_url', 'app_icon', (event.target as HTMLInputElement).value)
}

function openAppIdHelp() {
  trackDetailsEvent('onboarding_app_id_help_opened')
  dialogStore.openDialog({
    title: t('app-onboarding-v2-appid-dialog-title'),
    description: t('app-onboarding-v2-appid-dialog-description'),
    buttons: [
      {
        text: t('close'),
        role: 'primary',
      },
    ],
  })
}

function applyAppIdSuggestion(suggestion: string) {
  confirmedGeneratedAppId.value = ''
  hasEditedAppId.value = true
  manualAppId.value = suggestion
  appIdFeedback.value = ''
  appIdSuggestions.value = []
  trackDetailsEvent('onboarding_app_id_suggestion_selected', { app_id_source: 'manual' })
}

function completeAndViewAppDetailsStep(nextDetailsStep: AppDetailsStep, completionProperties: OnboardingStepCompletionProperties = {}) {
  const previousAnalyticsStep = analyticsStepFor('details')
  const nextAnalyticsStep = analyticsStepFor('details', nextDetailsStep)
  progressTracker?.completeStep(previousAnalyticsStep, { ...completionProperties, nextStep: nextAnalyticsStep })
  appDetailsStep.value = nextDetailsStep
  progressTracker?.viewStep(nextAnalyticsStep, previousAnalyticsStep)
  schedulePersistOnboardingProgress()
}

function continueFromAppName() {
  if (isAppDetailsNavigationPending.value)
    return
  if (!appName.value.trim()) {
    toast.error(t('app-onboarding-toast-name-required'))
    return
  }
  if (!props.preOrg && existingApp.value === null) {
    toast.error(t('app-onboarding-toast-existing-required'))
    return
  }
  if (!ensureValidAppId())
    return

  confirmedGeneratedAppId.value = manualAppId.value.trim() ? '' : displaySuggestedAppId.value
  completeAndViewAppDetailsStep('icon', { appId: generatedAppId.value, appName: appName.value.trim() })
}

function continueFromCurrentAppDetailsStep() {
  if (isAppDetailsNavigationPending.value)
    return
  if (appDetailsStep.value === 'name') {
    continueFromAppName()
    return
  }
  finishAppDetails()
}

function viewPreviousAppDetailsStep() {
  if (isAppDetailsNavigationPending.value)
    return
  const previousAnalyticsStep = analyticsStepFor('details')
  appDetailsStep.value = 'name'
  progressTracker?.viewStep(analyticsStepFor('details'), previousAnalyticsStep)
  schedulePersistOnboardingProgress()
}

function finishAppDetails() {
  if (isAppDetailsNavigationPending.value)
    return
  if (props.preOrg && preOrgCreatedOrganizationId.value) {
    void completePreOrgAppCreation(preOrgCreatedOrganizationId.value, preOrgShouldInvite.value)
  }
  else if (props.preOrg) {
    continuePreOrgDetails()
  }
  else {
    void createAppAndHandOff()
  }
}

function retryAppAccess() {
  // Keep focus before the next action even when Retry is replaced by the result.
  conflictGuidance.value?.focus({ preventScroll: true })
  retryLookup()
}

function returnToAppIdAfterConflict() {
  const previousAnalyticsStep = analyticsStepFor(flowStep.value)
  flowStep.value = 'details'
  appDetailsStep.value = 'name'
  progressTracker?.viewStep('app_name', previousAnalyticsStep)
  schedulePersistOnboardingProgress()
  void nextTick(() => {
    appIdInput.value?.focus()
  })
}

async function uploadIcon(appId: string, iconSourceUrl?: string) {
  if (!currentOrg.value?.gid)
    return

  let fileToUpload = selectedIconFile.value
  const iconSource = selectedIconFile.value || (iconSourceUrl && iconSourceUrl === localIconPreview.value) ? 'file' : 'store'

  if (!fileToUpload && iconSourceUrl) {
    if (iconSourceUrl.startsWith('data:')) {
      fileToUpload = decodeImageDataUrlToFile(iconSourceUrl, 'store-icon.png')
    }
    else if (isSafeImageFetchUrl(iconSourceUrl)) {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), STORE_ICON_FETCH_TIMEOUT_MS)
      try {
        const response = await fetch(iconSourceUrl, { signal: controller.signal })
        if (!response.ok)
          throw new Error(`Icon request failed with status ${response.status}`)
        const blob = await response.blob()
        if (!blob.type.startsWith('image/'))
          throw new Error(`Icon response has unsupported content type: ${blob.type || 'unknown'}`)
        fileToUpload = new File([blob], 'store-icon.png', { type: blob.type })
      }
      catch (error) {
        console.warn('Cannot fetch remote icon', error)
      }
      finally {
        clearTimeout(timeoutId)
      }
    }
    else {
      console.warn('Skipping unsupported icon URL', iconSourceUrl)
    }
  }

  if (!fileToUpload) {
    if (iconSourceUrl)
      trackDetailsEvent('onboarding_app_icon_upload_failed', { icon_source: iconSource })
    return
  }

  const iconPath = `org/${currentOrg.value.gid}/${appId}/icon`
  const { error: uploadError } = await capgo.storage
    .from('images')
    .upload(iconPath, fileToUpload, {
      upsert: true,
      contentType: fileToUpload.type || 'image/png',
    })

  if (uploadError) {
    console.error('Cannot upload app icon', uploadError)
    trackDetailsEvent('onboarding_app_icon_upload_failed', { icon_source: iconSource })
    return
  }

  const { error: appUpdateError } = await capgo
    .from('apps')
    .update({ icon_url: iconPath })
    .eq('app_id', appId)

  if (appUpdateError) {
    console.error('Cannot save app icon path', appUpdateError)
    trackDetailsEvent('onboarding_app_icon_upload_failed', { icon_source: iconSource })
    return
  }

  trackDetailsEvent('onboarding_app_icon_uploaded', { icon_source: iconSource })
}

function onAppDetailsEnter() {
  if (!isAppDetailsNavigationPending.value && appName.value.trim())
    continueFromAppName()
}

function onStoreUrlEnter() {
  if (!isImportingStore.value && storeUrl.value.trim())
    void importStoreMetadata()
}

function onIconStoreUrlEnter() {
  if (!isImportingStoreIcon.value && iconStoreUrl.value.trim())
    void importStoreIcon()
}

function ensureValidAppId(): boolean {
  const appId = generatedAppId.value.trim()
  if (!appId) {
    toast.error(t('app-onboarding-toast-appid-required'))
    return false
  }

  if (!isValidAppId(appId)) {
    appIdFeedback.value = t('app-onboarding-appid-invalid-format')
    const fallbackSuggestion = displaySuggestedAppId.value.trim()
    appIdSuggestions.value = isValidAppId(fallbackSuggestion) && fallbackSuggestion !== appId
      ? [fallbackSuggestion]
      : []
    void nextTick(() => {
      appIdInput.value?.focus()
    })
    toast.error(appIdFeedback.value)
    return false
  }

  appIdFeedback.value = ''
  return true
}

function restoreDraftState() {
  const draft = loadOnboardingAppDraft(onboardingUserId.value)
  if (!draft)
    return false

  appName.value = draft.appName
  if (!hasEditedOrgName.value)
    orgNameInput.value = draft.appName.trim()
  confirmedGeneratedAppId.value = ''
  manualAppId.value = draft.appId
  hasEditedAppId.value = true
  existingApp.value = draft.existingApp
  existingAppSetup.value = draft.existingAppSetup
  storeUrl.value = draft.storeUrl
  importedStoreAppId.value = draft.importedStoreAppId
  if (draft.storeIconDataUrl) {
    storeIconPreview.value = draft.storeIconDataUrl
    useImportedStoreIcon.value = !draft.iconDataUrl
  }
  if (draft.iconDataUrl)
    localIconPreview.value = draft.iconDataUrl
  return true
}

function hydrateIntentFromCurrentOrg() {
  const onboarding = (currentOrg.value as { onboarding?: unknown } | null | undefined)?.onboarding
  if (!onboarding || typeof onboarding !== 'object' || Array.isArray(onboarding))
    return

  const intent = (onboarding as { intent?: unknown }).intent
  if (typeof intent !== 'string')
    return

  const supportedIntent = intentOptions.value.find(option => option.value === intent)?.value
  if (supportedIntent)
    selectedIntent.value = supportedIntent
}

function continueFromIntent() {
  if (!selectedIntent.value) {
    toast.error(t('organization-onboarding-intent-required'))
    return
  }
  if (webNativeDevelopmentEnvironmentTreatment.value && !selectedDevelopmentEnvironment.value) {
    toast.error(t('organization-onboarding-development-environment-required'))
    return
  }

  completeAndViewStep('details', {
    developmentEnvironment: selectedDevelopmentEnvironment.value ?? (webNativeDevelopmentEnvironmentTreatment.value ? undefined : 'skipped'),
    intent: selectedIntent.value,
  })
}

async function backToProfile() {
  if (!canReturnToProfile.value || flowStep.value !== 'intent' || isSubmitting.value)
    return
  isSubmitting.value = true
  try {
    if (await persistOnboardingProgress() !== 'persisted') {
      toast.error(t('account-error'))
      return
    }
    const failure = await router.push({
      path: '/onboarding/name',
      query: { edit: '1', to: '/onboarding/app' },
      state: { [PROFILE_ONBOARDING_HANDOFF_KEY]: { attemptId: onboardingTelemetry.attemptId, runId: onboardingTelemetry.runId } },
    })
    if (failure)
      throw failure
  }
  catch (error) {
    console.warn('Cannot return to onboarding names', error)
    toast.error(t('account-error'))
  }
  finally {
    isSubmitting.value = false
  }
}

async function continueFromGoal() {
  if (isSubmitting.value)
    return

  if (!selectedIntent.value) {
    toast.error(t('organization-onboarding-intent-required'))
    return
  }
  isSubmitting.value = true
  try {
    await persistOnboardingProgress()
    await waitForOnboardingABTests({ force: true })
    if (webNativeDevelopmentEnvironmentTreatment.value) {
      ensurePublishAppQuestionStepTracked()
      completeAndViewStep('publish_app_question', {
        intent: selectedIntent.value,
      })
      return
    }
    continueFromIntent()
  }
  finally {
    isSubmitting.value = false
  }
}

function continueFromDevelopmentEnvironment() {
  if (!selectedDevelopmentEnvironment.value || selectedDevelopmentEnvironment.value === 'skipped') {
    toast.error(t('organization-onboarding-development-environment-required'))
    return
  }
  skippedPublishAppQuestion.value = false
  continueFromIntent()
}

function skipPublishAppQuestion() {
  if (!selectedIntent.value) {
    toast.error(t('organization-onboarding-intent-required'))
    return
  }
  skippedPublishAppQuestion.value = true
  selectedDevelopmentEnvironment.value = null
  completeAndViewStep('details', {
    developmentEnvironment: 'skipped',
    intent: selectedIntent.value,
  })
}

function continueFromCurrentPublishAppQuestion() {
  if (hasSelectedDevelopmentEnvironment.value)
    continueFromDevelopmentEnvironment()
  else
    skipPublishAppQuestion()
}

function backToIntentGoal() {
  viewPreviousStep('intent')
}

function selectDevelopmentEnvironment(environment: OnboardingDevelopmentEnvironment) {
  if (environment === 'skipped')
    return
  if (selectedDevelopmentEnvironment.value === environment)
    return

  skippedPublishAppQuestion.value = false
  selectedDevelopmentEnvironment.value = environment
  webNativeRecommendationDismissed.value = false
  progressTracker?.trackStepEvent('onboarding_development_environment_selected', 'publish_app_question', {
    development_environment: environment,
  })
  schedulePersistOnboardingProgress()
}

function continueWithCapgoFromWebNativeRecommendation() {
  webNativeRecommendationDismissed.value = true
  trackOrganizationEvent('onboarding_webnative_continue_with_capgo', {
    development_environment: selectedDevelopmentEnvironment.value ?? undefined,
    intent: 'publish',
    starting_out: true,
  })
}

function trackWebNativeRecommendationClick() {
  trackOrganizationEvent('onboarding_webnative_recommendation_clicked', {
    development_environment: selectedDevelopmentEnvironment.value ?? undefined,
    intent: 'publish',
    starting_out: true,
  })
}

function continuePreOrgDetails() {
  if (!appName.value.trim()) {
    toast.error(t('app-onboarding-toast-name-required'))
    return
  }

  if (!generatedAppId.value.trim()) {
    toast.error(t('app-onboarding-toast-appid-required'))
    return
  }

  if (!ensureValidAppId())
    return

  if (!confirmedGeneratedAppId.value && !manualAppId.value.trim())
    confirmedGeneratedAppId.value = displaySuggestedAppId.value

  // Store publication is unrelated to whether the user already has a mobile project.
  existingApp.value = true

  completeAndViewStep('organization', {
    storeImportUsed: hasImportedStoreMetadata.value,
  })
}

async function createOrganizationAndApp() {
  if (await redirectToRequiredInitialName())
    return

  if (isSubmitting.value)
    return

  if (!selectedIntent.value) {
    toast.error(t('organization-onboarding-intent-required'))
    return
  }

  const orgName = orgNameInput.value.trim()
  if (!orgName) {
    toast.error(t('org-name-required'))
    return
  }

  const selectedStop = selectedUserCountStop.value
  if (!selectedStop) {
    toast.error(t('organization-onboarding-user-scale-required'))
    return
  }
  const estimatedMau = selectedStop.value
  const shouldInvite = selectedStop.planName !== 'Solo'

  isSubmitting.value = true
  try {
    const { data, error } = await invokeCapgoApi('organization', {
      method: 'POST',
      body: {
        name: orgName,
        email: main.auth?.email ?? '',
        estimatedMau,
        intent: selectedIntent.value,
        startingOut: selectedStop.startingOut === true,
        developmentEnvironment: selectedDevelopmentEnvironment.value ?? 'skipped',
        website: websitePreview.value?.website,
        billingAccount: billingAccount.value,
      },
    })

    if (error || !data?.id) {
      console.error('Error creating organization during unified onboarding', error)
      const errorCode = await getCapgoApiErrorCode(error)
      toast.error(errorCode === '23505'
        ? t('org-with-this-name-exists')
        : t('cannot-create-org'))
      return
    }

    sendOnboardingEvent('onboarding_intent_selected', {
      intent: selectedIntent.value,
      estimated_mau: estimatedMau,
      org_id: data.id,
    })

    try {
      await organizationStore.fetchOrganizations()
      organizationStore.setCurrentOrganization(data.id)
    }
    catch (refreshError) {
      console.error('Failed to refresh organizations after unified onboarding create', refreshError)
      toast.error(t('organization-onboarding-refresh-failed'))
      return
    }

    preOrgCreatedOrganizationId.value = data.id
    preOrgShouldInvite.value = shouldInvite
    await completePreOrgAppCreation(data.id, shouldInvite)
  }
  finally {
    isSubmitting.value = false
  }
}

async function completePreOrgAppCreation(organizationId: string, shouldInvite: boolean) {
  const completionProperties = await createAppRecord(shouldInvite ? { nextStep: 'organization' } : undefined)

  if (!completionProperties || !createdApp.value)
    return

  clearOnboardingAppDraft(onboardingUserId.value)
  await uploadImportedOrganizationLogo(organizationId)
  removeBeforeUnloadWarning()
  if (!shouldInvite) {
    await handOffToGettingStarted(completionProperties)
    return
  }

  showOrganizationInvite.value = true
  trackOrganizationEvent('onboarding_organization_invite_viewed')
}

function onOrganizationInviteOpened() {
  trackOrganizationEvent('onboarding_organization_invite_opened')
}

function onOrganizationInviteSucceeded() {
  trackOrganizationEvent('onboarding_organization_invite_succeeded')
}

function continueFromOrganizationInvite(invitationCount: number) {
  if (!createdApp.value)
    return

  trackOrganizationEvent('onboarding_organization_invite_continued', {
    invitation_count: invitationCount,
  })
  void handOffToGettingStarted({ appId: createdApp.value.app_id })
}

function resolveSetupStage(
  progress = parseUserOnboardingProgress(main.user?.onboarding),
): SetupStage {
  if (!newChannelTreatment.value)
    return 'cli'
  if (!progress || progress.app_id !== createdApp.value?.app_id || !progress.setup_stage || progress.setup_stage === 'cli')
    return 'channel-routing'
  return progress.setup_stage
}

function setSetupStage(nextStage: SetupStage) {
  if (setupStage.value === nextStage)
    return
  setupStage.value = nextStage
  void persistOnboardingProgress()
}

function continueFromChannelDefaultRouting() {
  trackChannelStageTransition('channel-self-assign', 'forward')
  setSetupStage('channel-self-assign')
}

function continueFromChannelSelfAssign() {
  trackChannelStageTransition('channel-console-assign', 'forward')
  setSetupStage('channel-console-assign')
}

function continueFromChannelConsoleAssign() {
  trackChannelStageTransition('channel-create', 'forward')
  setSetupStage('channel-create')
}

function continueFromChannelCreate() {
  if (flowStep.value !== 'channel' || setupStage.value !== 'channel-create' || !createdApp.value)
    return
  trackChannelStageTransition('setup', 'forward')
  setSetupStage('cli')
  completeAndViewStep('setup', { appId: createdApp.value.app_id })
}

function trackChannelStageTransition(nextStage: OnboardingChannelStage | 'setup' | 'install', direction: 'backward' | 'forward') {
  const currentStage = setupStage.value
  if (currentStage === 'cli')
    return
  trackChannelEvent(
    direction === 'forward' ? 'onboarding_channel_stage_continued' : 'onboarding_channel_stage_backed',
    {
      channel_stage: currentStage,
      navigation_direction: direction,
      next_channel_stage: nextStage,
    },
  )
}

const previousSetupStage: Partial<Record<SetupStage, Exclude<OnboardingChannelStage, 'channel-select'>>> = {
  'channel-self-assign': 'channel-routing',
  'channel-console-assign': 'channel-self-assign',
  'channel-create': 'channel-console-assign',
}

function goBackFromSetupStage() {
  const previousStage = previousSetupStage[setupStage.value]
  if (previousStage) {
    trackChannelStageTransition(previousStage, 'backward')
    setSetupStage(previousStage)
  }
}

function onTechnicalInviteOpened() {
  progressTracker?.trackStepEvent('onboarding_technical_invite_opened', 'setup')
}

function onTechnicalInviteSucceeded() {
  progressTracker?.trackStepEvent('onboarding_technical_invite_succeeded', 'setup')
}

async function createAppRecord(options?: { nextStep?: 'organization' }): Promise<OnboardingStepCompletionProperties | null> {
  if (isConfirmingManualCliApp.value)
    return null

  if (!currentOrg.value?.gid) {
    toast.error(t('app-onboarding-toast-no-organization'))
    return null
  }

  if (existingApp.value === null) {
    toast.error(t('app-onboarding-toast-existing-required'))
    return null
  }

  if (!appName.value.trim()) {
    toast.error(t('app-onboarding-toast-name-required'))
    return null
  }

  if (!generatedAppId.value.trim()) {
    toast.error(t('app-onboarding-toast-appid-required'))
    return null
  }

  if (!ensureValidAppId())
    return null

  stopManualCliAppPolling()
  isSubmitting.value = true
  const creationAppIdSource = selectedAppIdSource.value
  const creationIconSource = selectedAppIconSource.value
  let creationFailureTracked = false
  trackDetailsEvent('onboarding_app_creation_started', {
    app_id_source: creationAppIdSource,
    has_icon: creationIconSource !== 'none',
    icon_source: creationIconSource,
  })
  try {
    const normalizedStoreUrls = existingApp.value === true && existingAppSetup.value === 'import'
      ? getStoreUrls(storeUrl.value.trim())
      : { iosStoreUrl: null, androidStoreUrl: null }

    let appId = generatedAppId.value
    const ownerOrgId = currentOrg.value.gid
    const userId = onboardingUserId.value
    const createResult = await createOnboardingAppWithFallbackIds(capgo, {
      ownerOrgId,
      baseAppId: appId,
      appName: appName.value.trim(),
      existingApp: existingApp.value,
      iosStoreUrl: normalizedStoreUrls.iosStoreUrl,
      androidStoreUrl: normalizedStoreUrls.androidStoreUrl,
      orgName: currentOrg.value?.name,
      fallbackBaseId: displaySuggestedAppId.value,
    }, {
      defaultMessage: t('app-onboarding-toast-create-error'),
      statusMessage: status => t('app-onboarding-toast-create-error-status', { status }),
    })

    if (createResult.ok === false) {
      if (createResult.reason === 'conflict') {
        creationFailureTracked = true
        trackDetailsEvent('onboarding_app_creation_failed', {
          app_id_source: creationAppIdSource,
          failure_reason: 'conflict',
          has_icon: creationIconSource !== 'none',
          icon_source: creationIconSource,
        })
        if (onboardingFlowDisposed || currentOrg.value?.gid !== ownerOrgId || onboardingUserId.value !== userId || generatedAppId.value !== appId)
          return null
        conflictId.value = createResult.originalAppId
        appIdSuggestions.value = createResult.suggestions
        appIdFeedback.value = t('app-onboarding-appid-taken-pick-another', {
          appId: createResult.originalAppId,
        })
        returnToAppIdAfterConflict()
        toast.error(appIdFeedback.value)
        return null
      }

      creationFailureTracked = true
      trackDetailsEvent('onboarding_app_creation_failed', {
        app_id_source: creationAppIdSource,
        failure_reason: 'request_error',
        has_icon: creationIconSource !== 'none',
        icon_source: creationIconSource,
      })
      appIdFeedback.value = createResult.message
      toast.error(appIdFeedback.value)
      throw createResult.error
    }

    const responseData = createResult.app
    appId = createResult.usedAppId
    manualAppId.value = createResult.usedAppId
    appIdFeedback.value = ''
    appIdSuggestions.value = []

    const restoredLocalIconSource = localIconPreview.value.startsWith('data:image/') ? localIconPreview.value : ''
    const importedIconSource = canUseStoreImportPreview.value ? storeIconPreview.value : ''
    await uploadIcon(appId, restoredLocalIconSource || importedIconSource)
    const { data: refreshed } = await capgo
      .from('apps')
      .select()
      .eq('app_id', appId)
      .single()

    const createdRow = refreshed ?? responseData
    createdApp.value = createdRow
    organizationStore.upsertOrganizationApp({
      app_id: createdRow.app_id,
      icon_url: createdRow.icon_url,
      name: createdRow.name,
      need_onboarding: createdRow.need_onboarding,
      onboarding: createdRow.onboarding as OrganizationApp['onboarding'],
      owner_org: createdRow.owner_org,
    })
    trackDetailsEvent('onboarding_app_creation_succeeded', {
      app_id_source: creationAppIdSource,
      has_icon: creationIconSource !== 'none',
      icon_source: creationIconSource,
      used_fallback: createResult.wasRetried,
    })
    dashboardAppsStore.upsertApp({
      app_id: appId,
      name: appName.value.trim() || null,
      ownerOrgId: currentOrg.value.gid,
    })
    const completionProperties: OnboardingStepCompletionProperties = {
      appId,
    }
    if (flowStep.value === 'details')
      completionProperties.storeImportUsed = hasImportedStoreMetadata.value
    if (options?.nextStep)
      completeAndViewStep(options.nextStep, completionProperties)
    return completionProperties
  }
  catch (error) {
    console.error('Cannot create onboarding app', error)
    if (!creationFailureTracked) {
      trackDetailsEvent('onboarding_app_creation_failed', {
        app_id_source: creationAppIdSource,
        failure_reason: 'request_error',
        has_icon: creationIconSource !== 'none',
        icon_source: creationIconSource,
      })
    }
    if (!appIdFeedback.value)
      toast.error(t('app-onboarding-toast-create-error'))
    return null
  }
  finally {
    isSubmitting.value = false
  }
}

async function createAppAndHandOff() {
  if (isAppDetailsNavigationPending.value)
    return
  const completionProperties = await createAppRecord()
  if (completionProperties)
    await handOffToGettingStarted(completionProperties)
}

// Once the app exists, setup continues on Getting started inside the
// dashboard shell. Persist the next step first so that page resumes it.
async function handOffToGettingStarted(completionProperties: OnboardingStepCompletionProperties) {
  const app = createdApp.value
  if (!app || isHandingOff.value)
    return

  isHandingOff.value = true
  // Flush pending field events before abort disables standalone analytics.
  detailsFieldTracker.dispose()
  const nextStep = nextStepAfterChannelEligibility()
  const previousAnalyticsStep = analyticsStepFor(flowStep.value)
  progressTracker?.completeStep(previousAnalyticsStep, {
    ...completionProperties,
    nextStep,
  })
  setupStage.value = nextStep === 'channel' ? resolveSetupStage() : 'cli'
  flowStep.value = nextStep
  await persistOnboardingProgress()
  removeBeforeUnloadWarning()
  onboardingProgressPersistence.abort()
  const failure = await router.replace({
    path: getAppGettingStartedPath(app.app_id),
    state: {
      [ONBOARDING_SETUP_HANDOFF_STATE_KEY]: {
        appId: app.app_id,
        attemptId: onboardingTelemetry.attemptId,
        flow: props.preOrg ? 'pre_org' : 'existing_org',
        previousStep: previousAnalyticsStep,
        runId: onboardingTelemetry.runId,
      },
    },
  })
  if (failure)
    isHandingOff.value = false
}

type CopyTextResult = 'copied' | 'fallback_confirmed' | 'cancelled'

interface CopyTextFallbackOptions {
  confirmButton?: {
    id: string
    text: string
  }
  shouldOpenFallback?: () => boolean
}

async function copyText(text: string, fallbackOptions?: CopyTextFallbackOptions): Promise<CopyTextResult> {
  try {
    await navigator.clipboard.writeText(text)
    if (!onboardingFlowDisposed)
      toast.success(t('copied-to-clipboard'))
    return 'copied'
  }
  catch (error) {
    console.error('Failed to copy text', error)
    if (onboardingFlowDisposed || (fallbackOptions?.shouldOpenFallback && !fallbackOptions.shouldOpenFallback()))
      return 'cancelled'
    const buttons: DialogV2Button[] = [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
    ]
    if (fallbackOptions?.confirmButton) {
      buttons.push({
        id: fallbackOptions.confirmButton.id,
        text: fallbackOptions.confirmButton.text,
        role: 'primary',
      })
    }
    dialogStore.openDialog({
      title: t('cannot-copy'),
      description: text,
      buttons,
    })
    await dialogStore.onDialogDismiss()
    return fallbackOptions?.confirmButton && dialogStore.lastButtonRole === fallbackOptions.confirmButton.id
      ? 'fallback_confirmed'
      : 'cancelled'
  }
}

function trackSuccessfulCopy(event: OnboardingCopyEvent, placement?: OnboardingCopyEventProperties['placement'], setupCommand?: OnboardingCopyEventProperties['setup_command']) {
  const orgId = currentOrg.value?.gid
  const appId = createdApp.value?.app_id || generatedAppId.value || undefined
  progressTracker?.trackCopyEvent(event, {
    ...(appId ? { app_id: appId } : {}),
    ...(existingApp.value !== null ? { existing_app: existingApp.value } : {}),
    ...(selectedIntent.value ? { intent: selectedIntent.value } : {}),
    ...(orgId ? { org_id: orgId } : {}),
    setup_command: setupCommand ?? (usesBuilderSetupCommand.value ? 'builder' : 'ota'),
    ...(placement ? { placement } : {}),
  })
}

function flashCopiedFeedback(target: 'cli' | 'builder' | 'ai' | 'manual_cli', state: typeof cliCommandCopied) {
  if (onboardingFlowDisposed)
    return
  state.value = true
  const existing = copyFeedbackTimers.get(target)
  if (existing)
    clearTimeout(existing)
  copyFeedbackTimers.set(target, setTimeout(() => {
    state.value = false
    copyFeedbackTimers.delete(target)
  }, 2000))
}

async function newestOrgAppCreatedAt(orgId: string): Promise<string | null> {
  const { data, error } = await capgo
    .from('apps')
    .select('created_at')
    .eq('owner_org', orgId)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error)
    throw error
  return data?.[0]?.created_at ?? null
}

async function firstOrgAppAfter(orgId: string, cursor: string | null): Promise<DetectedManualCliApp | null> {
  let query = capgo
    .from('apps')
    .select('app_id, name, icon_url, need_onboarding, onboarding, owner_org')
    .eq('owner_org', orgId)
  if (cursor)
    query = query.gt('created_at', cursor)
  const { data, error } = await query
    .order('created_at', { ascending: true })
    .limit(Math.max(10, ignoredManualCliAppIds.size + 1))
  if (error)
    throw error
  const match = data?.find(row => row.app_id && !ignoredManualCliAppIds.has(row.app_id))
  if (!match?.app_id)
    return null
  return {
    appId: match.app_id,
    iconUrl: match.icon_url ?? null,
    name: match.name ?? null,
    needOnboarding: match.need_onboarding ?? true,
    onboarding: match.onboarding ?? null,
    ownerOrg: match.owner_org ?? orgId,
  }
}

function stopManualCliAppPolling() {
  manualCliWatchSession += 1
  isWaitingForManualCliApp.value = false
  detectedManualCliApp.value = null
  isConfirmingManualCliApp.value = false
  if (manualCliPollTimer)
    clearInterval(manualCliPollTimer)
  manualCliPollTimer = undefined
}

function resetManualCliBaseline() {
  manualCliBaselineRequestId += 1
  manualCliAppCursor = undefined
  manualCliBaselineOrgId = null
  manualCliBaselineInFlightOrgId = null
  manualCliBaselineInFlightPromise = null
  manualCliBaselineReady.value = false
  manualCliBaselineSettled.value = false
  manualCliBaselineError.value = false
  isLoadingManualCliBaseline.value = false
  ignoredManualCliAppIds.clear()
}

// Capture the baseline timestamp before showing the OTA manual CLI card so apps
// registered immediately after copying are never masked by a delayed baseline query.
function preloadManualCliBaseline(orgId: string): Promise<void> {
  if (!orgId || onboardingFlowDisposed || createdApp.value !== null)
    return Promise.resolve()
  manualCliBaselineInFlightOrgId = orgId
  isLoadingManualCliBaseline.value = true
  manualCliBaselineError.value = false
  const requestId = ++manualCliBaselineRequestId
  const promise = (async () => {
    try {
      const cursor = await newestOrgAppCreatedAt(orgId)
      if (requestId !== manualCliBaselineRequestId || onboardingFlowDisposed || currentOrg.value?.gid !== orgId || createdApp.value !== null)
        return
      manualCliAppCursor = cursor
      manualCliBaselineOrgId = orgId
      manualCliBaselineReady.value = true
      manualCliBaselineError.value = false
      manualCliBaselineSettled.value = true
    }
    catch (error) {
      console.warn('Cannot list apps before the CLI adds one', error)
      if (requestId !== manualCliBaselineRequestId || onboardingFlowDisposed || currentOrg.value?.gid !== orgId || createdApp.value !== null)
        return
      manualCliAppCursor = undefined
      manualCliBaselineOrgId = orgId
      manualCliBaselineReady.value = false
      manualCliBaselineError.value = true
      manualCliBaselineSettled.value = true
      toast.error(t('app-onboarding-manual-cli-poll-error'))
    }
    finally {
      if (requestId === manualCliBaselineRequestId) {
        manualCliBaselineInFlightOrgId = null
        manualCliBaselineInFlightPromise = null
        isLoadingManualCliBaseline.value = false
      }
    }
  })()
  manualCliBaselineInFlightPromise = promise
  return promise
}

async function checkForManualCliApp(orgId: string, session: number): Promise<void> {
  if (onboardingFlowDisposed || document.visibilityState === 'hidden')
    return
  if (manualCliAppCursor === undefined || manualCliChecking || createdApp.value !== null || isSubmitting.value || session !== manualCliWatchSession)
    return
  manualCliChecking = true
  try {
    const detected = await firstOrgAppAfter(orgId, manualCliAppCursor)
    if (!detected || session !== manualCliWatchSession || onboardingFlowDisposed || createdApp.value !== null || isSubmitting.value)
      return
    // Pause polling and ask for confirmation before leaving so a teammate's app
    // never navigates away or discards unsaved wizard inputs.
    manualCliWatchSession += 1
    if (manualCliPollTimer)
      clearInterval(manualCliPollTimer)
    manualCliPollTimer = undefined
    isWaitingForManualCliApp.value = false
    detectedManualCliApp.value = detected
  }
  catch (error) {
    console.warn('Cannot check for the app added by the CLI', error)
  }
  finally {
    manualCliChecking = false
  }
}

function restoreDetectedManualCliPrompt(detected: DetectedManualCliApp): void {
  if (!onboardingFlowDisposed) {
    onboardingProgressPersistence.resume()
    schedulePersistOnboardingProgress()
  }
  detectedManualCliApp.value = detected
  isConfirmingManualCliApp.value = false
}

async function confirmDetectedManualCliApp(): Promise<void> {
  const detected = detectedManualCliApp.value
  const orgId = currentOrg.value?.gid
  if (!detected || !orgId || isAppDetailsNavigationPending.value || isHandingOff.value || onboardingFlowDisposed)
    return
  stopManualCliAppPolling()
  detectedManualCliApp.value = detected
  isConfirmingManualCliApp.value = true
  clearScheduledOnboardingProgress()
  onboardingProgressPersistence.suspend()
  const previousStep = analyticsStepFor(flowStep.value)
  organizationStore.upsertOrganizationApp({
    app_id: detected.appId,
    icon_url: detected.iconUrl,
    name: detected.name,
    need_onboarding: detected.needOnboarding,
    onboarding: (detected.onboarding ?? undefined) as OrganizationApp['onboarding'],
    owner_org: detected.ownerOrg,
  })
  dashboardAppsStore.upsertApp({
    app_id: detected.appId,
    name: detected.name,
    ownerOrgId: detected.ownerOrg,
  })
  try {
    const failure = await router.push({
      path: getAppGettingStartedPath(detected.appId),
      state: {
        [ONBOARDING_SETUP_HANDOFF_STATE_KEY]: {
          appId: detected.appId,
          attemptId: onboardingTelemetry.attemptId,
          flow: props.preOrg ? 'pre_org' : 'existing_org',
          previousStep,
          runId: onboardingTelemetry.runId,
        },
      },
    })
    if (failure) {
      restoreDetectedManualCliPrompt(detected)
      return
    }
    onboardingProgressPersistence.abort()
    removeBeforeUnloadWarning()
    progressTracker?.completeStep(previousStep, {
      appId: detected.appId,
      nextStep: 'setup',
    })
    sendOnboardingEvent('onboarding_manual_cli_app_detected', { org_id: orgId, app_id: detected.appId })
  }
  catch (error) {
    restoreDetectedManualCliPrompt(detected)
    throw error
  }
}

function dismissDetectedManualCliApp(): void {
  const detected = detectedManualCliApp.value
  if (!detected || isConfirmingManualCliApp.value)
    return
  ignoredManualCliAppIds.add(detected.appId)
  detectedManualCliApp.value = null
  watchForManualCliApp()
}

function watchForManualCliApp(): void {
  const orgId = currentOrg.value?.gid
  if (
    !orgId
    || flowStep.value !== 'details'
    || appDetailsStep.value !== 'name'
    || isConfirmingManualCliApp.value
    || isWaitingForManualCliApp.value
    || createdApp.value !== null
    || onboardingFlowDisposed
    || !manualCliBaselineReady.value
    || manualCliAppCursor === undefined
    || manualCliBaselineOrgId !== orgId
  ) {
    return
  }
  const session = ++manualCliWatchSession
  detectedManualCliApp.value = null
  isWaitingForManualCliApp.value = true
  manualCliPollTimer = setInterval(() => void checkForManualCliApp(orgId, session), MANUAL_CLI_POLL_INTERVAL_MS)
}

function retryManualCliBaseline(): void {
  const orgId = currentOrg.value?.gid
  if (!orgId || isLoadingManualCliBaseline.value)
    return
  void preloadManualCliBaseline(orgId)
}

function isActiveOrgApiKeyRetry(requestId: number, orgId: string): boolean {
  return requestId === orgApiKeyAccessRetryRequestId
    && !onboardingFlowDisposed
    && currentOrg.value?.gid === orgId
    && createdApp.value === null
}

async function ensureOrgApiKeyForRetry(requestId: number, orgId: string): Promise<boolean> {
  try {
    await loadApiKey()
  }
  catch (error) {
    console.error('Cannot ensure API key', error)
    if (isActiveOrgApiKeyRetry(requestId, orgId)) {
      resolvedOrgApiKeyAccess.value = 'error'
      toast.error(t('app-onboarding-toast-apikey-error'))
    }
    return false
  }

  if (!isActiveOrgApiKeyRetry(requestId, orgId))
    return false

  if (!apiKey.value) {
    resolvedOrgApiKeyAccess.value = 'error'
    toast.error(t('app-onboarding-toast-apikey-error'))
    return false
  }

  return true
}

async function awaitManualCliBaseline(orgId: string): Promise<void> {
  if (!needsManualCliBaseline.value || manualCliBaselineOrgId === orgId)
    return

  await (manualCliBaselineInFlightOrgId === orgId && manualCliBaselineInFlightPromise
    ? manualCliBaselineInFlightPromise
    : preloadManualCliBaseline(orgId))
}

async function retryOrgApiKeyAccess(): Promise<void> {
  const orgId = currentOrg.value?.gid
  const userId = main.user?.id ?? main.auth?.id
  if (!orgId || !userId || isRetryingOrgApiKeyAccess.value || onboardingFlowDisposed || createdApp.value !== null)
    return

  isRetryingOrgApiKeyAccess.value = true
  const requestId = ++orgApiKeyAccessRetryRequestId
  try {
    const availability = await checkAgentKeyAvailability(capgo, { userId, orgId, appId: null, task: 'add-app' }).catch((error) => {
      console.warn('Cannot retry API key eligibility check', error)
      return 'error' as const
    })

    if (!isActiveOrgApiKeyRetry(requestId, orgId))
      return

    if (availability === 'denied') {
      resolvedOrgApiKeyAccess.value = 'denied'
      return
    }

    if (availability === 'error') {
      resolvedOrgApiKeyAccess.value = 'error'
      toast.error(t('app-onboarding-manual-cli-access-error'))
      return
    }

    if (!await ensureOrgApiKeyForRetry(requestId, orgId))
      return

    resolvedOrgApiKeyAccess.value = 'available'
    await awaitManualCliBaseline(orgId)
  }
  finally {
    if (requestId === orgApiKeyAccessRetryRequestId)
      isRetryingOrgApiKeyAccess.value = false
  }
}

async function copyCliCommand() {
  if (!apiKey.value)
    return

  const copyResult = await copyText(cliCommand.value)
  if (copyResult === 'copied') {
    flashCopiedFeedback('cli', cliCommandCopied)
    trackSuccessfulCopy('onboarding_cli_command_copied')
  }
}

async function copyManualCliCommand() {
  if (!canCopyManualCliCommand.value || isConfirmingManualCliApp.value)
    return

  const isOtaManualCli = !manualSetupUsesBuilder(main.user?.onboarding)
  const orgId = currentOrg.value?.gid ?? null
  const watchSession = manualCliWatchSession
  const isCurrentManualCliContext = () => (
    !onboardingFlowDisposed
    && flowStep.value === 'details'
    && appDetailsStep.value === 'name'
    && createdApp.value === null
    && !isConfirmingManualCliApp.value
    && currentOrg.value?.gid === orgId
    && manualCliWatchSession === watchSession
  )
  const copyResult = await copyText(
    manualCliCommand.value,
    isOtaManualCli
      ? {
          confirmButton: {
            id: 'manual-cli-watch',
            text: t('app-onboarding-manual-cli-watch-action'),
          },
          shouldOpenFallback: isCurrentManualCliContext,
        }
      : {
          shouldOpenFallback: isCurrentManualCliContext,
        },
  )
  if (copyResult === 'copied') {
    if (!onboardingFlowDisposed)
      trackSuccessfulCopy('onboarding_cli_command_copied', 'manual_start', isOtaManualCli ? 'ota' : 'builder')
    if (isCurrentManualCliContext()) {
      flashCopiedFeedback('manual_cli', manualCliCommandCopied)
      if (isOtaManualCli)
        watchForManualCliApp()
    }
  }
  else if (copyResult === 'fallback_confirmed' && isOtaManualCli && isCurrentManualCliContext()) {
    watchForManualCliApp()
  }
}

async function copyBuilderCliCommand() {
  if (!apiKey.value)
    return

  // The CLI detects the platform in the project and asks only when both exist.
  const copyResult = await copyText(builderCliCommand.value)
  if (copyResult === 'copied') {
    flashCopiedFeedback('builder', builderCommandCopied)
    trackSuccessfulCopy('onboarding_cli_command_copied')
  }
}

function trackBuilderMethodSelected(method: BuilderSetupMethod) {
  progressTracker?.trackStepEvent('onboarding_builder_method_selected', 'setup', {
    method,
    app_id: createdApp.value?.app_id,
    intent: selectedIntent.value ?? undefined,
  })
}

async function reportOnboardingPatch(patch: { source?: 'manual' | 'cli' | 'mcp' | 'ai', outcome?: 'in_progress' | 'completed' | 'skipped' | 'switched_to_manual' }) {
  const app = createdApp.value
  if (!app)
    return

  const previousSource = reportedSetupSource.value
  try {
    if (patch.source)
      reportedSetupSource.value = patch.source
    const { error } = await invokeCapgoApi(`app/${encodeURIComponent(app.app_id)}`, {
      method: 'PUT',
      body: { onboarding: patch },
    })
    if (error)
      throw error
  }
  catch (error) {
    if (patch.source)
      reportedSetupSource.value = previousSource
    console.error('Cannot report onboarding progress', error)
  }
}

async function copyAiInstructions(placement?: unknown) {
  try {
    await loadApiKey()
  }
  catch (error) {
    console.error('Cannot ensure API key', error)
    toast.error(t('app-onboarding-toast-apikey-error'))
    return
  }

  if (!apiKey.value) {
    toast.error(t('app-onboarding-toast-apikey-error'))
    return
  }

  const copyResult = await copyText(createAiHelpPrompt())
  if (copyResult === 'copied') {
    flashCopiedFeedback('ai', aiInstructionsCopied)
    trackSuccessfulCopy('onboarding_ai_instructions_copied', placement === 'checklist' ? 'checklist' : 'start')
    await reportOnboardingPatch({ source: 'ai' })
  }
}

async function openDashboard() {
  if (!createdApp.value)
    return

  if (flowStep.value === 'setup') {
    progressTracker?.completeStep(flowStep.value, {
      appId: createdApp.value.app_id,
    })
  }
  const app = createdApp.value
  const { data } = await capgo
    .from('apps')
    .select('onboarding')
    .eq('app_id', app.app_id)
    .maybeSingle()
  const current = parseAppOnboarding(data?.onboarding ?? app.onboarding)
  const source = reportedSetupSource.value ?? current.source
  if (!props.showChecklist && !usesDualTodoList.value && source !== 'manual' && current.outcome === 'in_progress')
    await reportOnboardingPatch({ outcome: 'switched_to_manual' })
  window.dispatchEvent(new Event(ONBOARDING_DASHBOARD_EXPLORED_EVENT))
  allowOnboardingDashboardExploration(onboardingUserId.value, createdApp.value.app_id)
  await persistOnboardingProgress('completed')
  router.push(`/app/${encodeURIComponent(createdApp.value.app_id)}`)
}

async function skipOnboardingSplash() {
  if (!createdApp.value || isHidingSplash.value)
    return

  isHidingSplash.value = true
  try {
    const appId = createdApp.value.app_id
    await capgo.rpc('verify_getting_started', { p_app_id: appId })
    const { data, error } = await capgo.rpc('dismiss_getting_started', { p_app_id: appId })
    if (error)
      throw error
    if (data != null)
      organizationStore.updateAppOnboarding(appId, data)
    organizationStore.updateAppNeedOnboarding(appId, false)
    window.dispatchEvent(new Event(ONBOARDING_DASHBOARD_EXPLORED_EVENT))
    allowOnboardingDashboardExploration(onboardingUserId.value, appId)
    await persistOnboardingProgress('completed')
    await router.push(`/app/${encodeURIComponent(appId)}`)
  }
  catch (error) {
    console.error('Cannot hide onboarding splash', error)
    toast.error(t('getting-started-dismiss-error'))
  }
  finally {
    isHidingSplash.value = false
  }
}

async function leaveSplashIfAlreadySetup() {
  const app = createdApp.value
  if (!app || props.showChecklist)
    return false
  const { data } = await capgo.rpc('verify_getting_started', { p_app_id: app.app_id })
  if (data != null)
    organizationStore.updateAppOnboarding(app.app_id, data)
  const latestOnboarding = data ?? app.onboarding
  if (hasDualOnboardingChecklists(latestOnboarding) && isRecord(latestOnboarding) && !latestOnboarding.getting_started_dismissed_at) {
    // Reopening a completed dual setup keeps the existing completion panel.
    // A path completion must never dismiss its sibling checklist.
    if (data != null)
      Object.assign(app, { onboarding: data })
    return false
  }
  const skip = data != null
    ? shouldSkipOnboardingResume(data as unknown)
    : shouldSkipOnboardingResume(app.onboarding)
  if (!skip)
    return false
  allowOnboardingDashboardExploration(onboardingUserId.value, app.app_id)
  await persistOnboardingProgress('completed')
  await router.push(`/app/${encodeURIComponent(app.app_id)}`)
  return true
}

// Getting started must never fall back to saved progress or app creation
// when its own app cannot be loaded.
async function leaveUnavailableSetupApp() {
  onboardingProgressPersistence.abort()
  if (props.setupAppId)
    await router.replace(`/app/${encodeURIComponent(props.setupAppId)}`)
}

let nameRedirectPending = false
const nameRedirectFailed = ref(false)
async function redirectToRequiredInitialName(retry = false): Promise<boolean> {
  if (!props.preOrg || props.newOrganization || !needsInitialOnboardingName(main.user, organizationStore.hasOrganizations, { isPhone: isCurrentBrowserPhone() })) {
    // This mount yielded progress ownership before navigation failed. Rehydrate
    // from the server if names were saved elsewhere rather than revive its stale writer.
    if (retry && nameRedirectFailed.value)
      window.location.reload()
    return false
  }
  if (nameRedirectFailed.value && !retry) {
    isLoading.value = false
    return true
  }
  if (!nameRedirectPending) {
    nameRedirectPending = true
    isLoading.value = true
    clearScheduledOnboardingProgress()
    // The name page owns progress from here; never flush stale wizard state over it.
    onboardingProgressPersistence.abort()
    try {
      const failure = await router.replace({ path: '/onboarding/name', query: { to: '/onboarding/app' } })
      if (failure)
        throw failure
    }
    catch (error) {
      console.error('Failed to open required onboarding names', error)
      nameRedirectFailed.value = true
      isLoading.value = false
    }
    finally {
      nameRedirectPending = false
    }
  }
  return true
}

async function ensureProfileSkippedNameGateRecorded() {
  if (!shouldRecordProfileSkippedNameGate(main.user, organizationStore.hasOrganizations, { phoneSkipsNameStep: !includesInitialNameStep.value }))
    return
  const userId = main.user?.id
  if (!userId)
    return
  try {
    await serializeUserOnboardingWrite(userId, async () => {
      if (main.user?.id !== userId || hasSkippedInitialOnboardingNameGate(main.user.onboarding))
        return
      const result = await replaceUserOnboardingWithRetry(
        userId,
        main.user.onboarding,
        current => applyProfileSkippedNameGateOnboarding(current),
        () => main.user?.id === userId,
      )
      if (result.status === 'persisted' && main.user?.id === userId)
        main.user = { ...main.user, onboarding: result.onboarding }
    })
  }
  catch (error) {
    console.warn('Cannot record skipped profile name gate', error)
  }
}

function trackDashboardExplored() {
  if (!progressTracker) {
    pendingDashboardExplored = true
    return
  }
  pendingDashboardExplored = false
  progressTracker?.trackDashboardExplored(createdApp.value?.app_id)
}

onMounted(async () => {
  window.addEventListener(ONBOARDING_DASHBOARD_EXPLORED_EVENT, trackDashboardExplored)
  document.addEventListener('visibilitychange', trackOnboardingVisibilityChange)
  let resumedFlow = false
  isLoading.value = true
  isHydratingOnboarding.value = true
  try {
    if (props.preOrg) {
      void refreshOnboardingABTests()
      if (await redirectToRequiredInitialName())
        return
      await ensureProfileSkippedNameGateRecorded()
      if (resumeAppId.value) {
        await organizationStore.awaitInitialLoad()
        await waitForOnboardingABTests()
        const resumed = await loadResumeApp()
        if (resumed) {
          resumedFlow = true
          if (await leaveSplashIfAlreadySetup()) {
            onboardingProgressPersistence.abort()
            return
          }
          if (!setupHandoff)
            recordSkippedChannelResumeDialog(parseUserOnboardingProgress(main.user?.onboarding))
          startApiKeyLoading()
          return
        }
        if (props.setupAppId) {
          await leaveUnavailableSetupApp()
          return
        }
      }
      if (props.newOrganization) {
        applyDefaultPreOrgDetails()
        return
      }
      // Saved setup already lives on Getting started; go there without
      // replaying the resume dialog or its telemetry on this page.
      const savedProgress = parseUserOnboardingProgress(main.user?.onboarding)
      if (
        savedProgress?.status === 'in_progress'
        && savedProgress.flow === 'pre_org'
        && savedProgress.app_id
        && ['channel', 'setup'].includes(resumableOnboardingFlowStep(savedProgress, 'pre_org'))
      ) {
        onboardingProgressPersistence.abort()
        await router.replace(getAppGettingStartedPath(savedProgress.app_id))
        return
      }
      const resumeResult = await maybeResumeSavedOnboarding()
      if (resumeResult === null) {
        onboardingProgressPersistence.abort()
        return
      }
      if (createdApp.value && (flowStep.value === 'channel' || flowStep.value === 'setup')) {
        onboardingProgressPersistence.abort()
        await router.replace(getAppGettingStartedPath(createdApp.value.app_id))
        return
      }
      resumedFlow = resumeResult
      return
    }

    await organizationStore.awaitInitialLoad()
    await main.awaitInitialLoad()

    const resumed = await loadResumeApp()
    resumedFlow = resumed
    if (!resumed && props.setupAppId) {
      await leaveUnavailableSetupApp()
      return
    }
    if (!resumed) {
      flowStep.value = 'details'
      appDetailsStep.value = 'name'
      existingApp.value = true
      existingAppSetup.value = 'manual'
      if (
        (route.query?.appIdConflict ?? router.currentRoute?.value?.query?.appIdConflict) === '1'
        && restoreDraftState()
        && manualAppId.value.trim()
      ) {
        conflictId.value = manualAppId.value.trim()
        appIdFeedback.value = t('app-onboarding-appid-taken-pick-another', { appId: manualAppId.value.trim() })
        appIdSuggestions.value = buildAlternativeAppIds(manualAppId.value.trim(), { orgName: currentOrg.value?.name })
      }
    }
    else if (await leaveSplashIfAlreadySetup()) {
      onboardingProgressPersistence.abort()
      return
    }
    if (resumed && !setupHandoff)
      recordSkippedChannelResumeDialog(parseUserOnboardingProgress(main.user?.onboarding))

    if (resumed || resolvedOrgApiKeyAccess.value === 'available')
      startApiKeyLoading({ silent: !resumed })
  }
  finally {
    await nextTick()
    isHydratingOnboarding.value = false
    let onboardingPersistResult: OnboardingPersistResult = 'skipped'
    if (!onboardingFlowDisposed && !onboardingProgressPersistence.isAborted()) {
      onboardingInitialPersistInFlight = true
      onboardingPersistResult = await persistOnboardingProgress()
      if (onboardingPersistResult === 'retryable_failure' && !onboardingFlowDisposed)
        onboardingPersistResult = await persistOnboardingProgress()
      onboardingInitialPersistInFlight = false
    }
    function finishOnboardingMount() {
      if (onboardingFlowDisposed || onboardingProgressPersistence.isAborted())
        return
      isLoading.value = false
      const shouldInitializeProgressTracking = shouldInitializeOnboardingProgressTracking(
        onboardingPersistResult,
        {
          aborted: onboardingProgressPersistence.isAborted(),
          disposed: onboardingFlowDisposed,
        },
      )
      if (shouldInitializeProgressTracking)
        initializeProgressTracking(resumedFlow)
      else
        pendingVisibilityChanges = []
    }
    if (props.preOrg)
      await waitForOnboardingABTests()
    finishOnboardingMount()
  }
})

onBeforeUnmount(() => {
  onboardingFlowDisposed = true
  orgApiKeyAccessRetryRequestId += 1
  isRetryingOrgApiKeyAccess.value = false
  stopManualCliAppPolling()
  resetManualCliBaseline()
  for (const timer of copyFeedbackTimers.values())
    clearTimeout(timer)
  copyFeedbackTimers.clear()
  clearScheduledOnboardingProgress()
  window.removeEventListener(ONBOARDING_DASHBOARD_EXPLORED_EVENT, trackDashboardExplored)
  document.removeEventListener('visibilitychange', trackOnboardingVisibilityChange)
  detailsFieldTracker.dispose()
  if (
    !isHydratingOnboarding.value
    && !onboardingInitialPersistInFlight
    && !onboardingProgressPersistence.isBlocked()
    && !onboardingProgressPersistence.isSuspended()
    && !onboardingProgressPersistence.isAborted()
  ) {
    void persistOnboardingProgress('in_progress', { allowDisposed: true })
  }

  if (localIconPreview.value.startsWith('blob:'))
    URL.revokeObjectURL(localIconPreview.value)
})

watch(existingApp, (value) => {
  if (isHydratingOnboarding.value)
    return
  schedulePersistOnboardingProgress()
  if (props.preOrg) {
    if (value === false)
      estimatedUsersIndex.value = 1
    appIdSuggestions.value = []
    appIdFeedback.value = ''
    return
  }

  if (value !== true)
    existingAppSetup.value = value === false ? 'manual' : null
  if (value !== true) {
    resetStoreImportState()
  }
  if (value === false)
    estimatedUsersIndex.value = 1
  appIdSuggestions.value = []
  appIdFeedback.value = ''
})

watch(existingAppSetup, (value) => {
  if (isHydratingOnboarding.value)
    return
  if (value === 'manual')
    resetStoreImportState()
})

watch(appName, (value) => {
  if (isHydratingOnboarding.value)
    return
  if (!hasEditedOrgName.value)
    orgNameInput.value = value.trim()
  schedulePersistOnboardingProgress()
}, { immediate: true })

watch([orgNameInput, storeUrl, selectedDevelopmentEnvironment, selectedIntent, existingAppSetup, estimatedUsersIndex, manualAppId, confirmedGeneratedAppId, importedStoreAppId], () => {
  schedulePersistOnboardingProgress()
})

watch([selectedDevelopmentEnvironment, selectedIntent], () => {
  webNativeRecommendationDismissed.value = false
})

watch(() => props.orgApiKeyAccess, (value) => {
  orgApiKeyAccessRetryRequestId += 1
  isRetryingOrgApiKeyAccess.value = false
  resolvedOrgApiKeyAccess.value = value
  if (
    value === 'available'
    && !props.preOrg
    && !props.setupAppId
    && !createdApp.value
    && !apiKey.value
    && !isHydratingOnboarding.value
    && !onboardingFlowDisposed
  ) {
    startApiKeyLoading({ silent: true })
  }
})

watch(
  [needsManualCliBaseline, () => currentOrg.value?.gid],
  ([needsBaseline, orgId], [, previousOrgId]) => {
    if (orgId !== previousOrgId) {
      stopManualCliAppPolling()
      resetManualCliBaseline()
      orgApiKeyAccessRetryRequestId += 1
      isRetryingOrgApiKeyAccess.value = false
      resolvedOrgApiKeyAccess.value = props.orgApiKeyAccess
    }
    if (needsBaseline && orgId && manualCliBaselineOrgId !== orgId && manualCliBaselineInFlightOrgId !== orgId)
      void preloadManualCliBaseline(orgId)
  },
  { immediate: true },
)

watch([flowStep, appDetailsStep], ([step, detailsStep]) => {
  if (step !== 'details' || detailsStep !== 'name') {
    orgApiKeyAccessRetryRequestId += 1
    isRetryingOrgApiKeyAccess.value = false
    stopManualCliAppPolling()
    if (!manualCliBaselineReady.value && manualCliBaselineInFlightOrgId !== null) {
      manualCliBaselineRequestId += 1
      manualCliBaselineInFlightOrgId = null
      manualCliBaselineInFlightPromise = null
      isLoadingManualCliBaseline.value = false
      if (manualCliBaselineSettled.value)
        manualCliBaselineError.value = true
    }
  }
})

watch(appDetailsStep, () => {
  schedulePersistOnboardingProgress()
})

defineExpose({
  persistOnboardingProgress,
})
</script>

<template>
  <div v-if="nameRedirectFailed" class="mx-auto flex w-full max-w-md flex-col gap-4 px-4 py-20">
    <p role="alert" class="text-sm text-slate-600 dark:text-slate-300">
      {{ t('account-error') }}
    </p>
    <button type="button" class="d-btn d-btn-primary" :disabled="isLoading" data-test="onboarding-name-redirect-retry" @click="redirectToRequiredInitialName(true)">
      {{ t('retry') }}
    </button>
  </div>

  <section
    v-else
    class="onboarding-flow-shell"
    :data-native-scroll="props.setupAppId ? undefined : ''"
    :class="{
      'h-full min-h-0 overflow-y-auto bg-slate-50 px-4 py-6 sm:px-6 lg:px-8 dark:bg-slate-950': !props.setupAppId,
      'px-4 pb-6 sm:px-0': props.setupAppId,
      'onboarding-flow-app-creation': props.preOrg && (flowStep === 'intent' || flowStep === 'publish_app_question' || flowStep === 'details'),
      'onboarding-flow-intent': props.preOrg && (flowStep === 'intent' || flowStep === 'publish_app_question'),
      'onboarding-flow-details-name': flowStep === 'details' && appDetailsStep === 'name',
      'onboarding-flow-details-icon': flowStep === 'details' && appDetailsStep === 'icon',
    }"
  >
    <div class="mx-auto w-full" :class="showDualChecklist || showSetupChecklist || showBuilderChecklist || flowStep === 'channel' ? 'max-w-6xl' : 'max-w-3xl'">
      <div v-if="isLoading || isHandingOff" class="flex min-h-[50vh] items-center justify-center">
        <Spinner size="w-32 h-32" />
      </div>

      <div v-else class="onboarding-flow-content space-y-6">
        <AppOnboardingHeader
          v-if="!showDualChecklist && !showSetupChecklist && !showBuilderChecklist && (!props.setupAppId || showSetupBackButton)"
          :title="initialProfileOnboarding ? t('onboarding-welcome-title') : props.onboarding ? t('app-onboarding-title-first') : t('app-onboarding-title-return')"
          :steps="onboardingProgressSteps"
          :current-step-id="currentProgressStepId"
          :show-intro="!props.setupAppId"
          :show-back="showSetupBackButton"
          @back="goBackFromSetupStage"
        />

        <div v-if="props.preOrg && (flowStep === 'intent' || flowStep === 'publish_app_question')" class="onboarding-intent-card rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 dark:border-white/15 dark:bg-slate-900/95">
          <div class="onboarding-intent-card-content space-y-6">
            <template v-if="showDevelopmentEnvironmentQuestion">
              <div class="onboarding-intent-heading">
                <p class="onboarding-intent-eyebrow text-sm font-semibold text-primary-500 dark:text-slate-300">
                  {{ intentStepLabel }}
                </p>
                <h2 class="mt-2 text-2xl font-semibold text-slate-950 dark:text-white">
                  {{ t('organization-onboarding-development-environment-question') }}
                </h2>
              </div>
              <div class="onboarding-development-environment-options grid gap-3 sm:grid-cols-2">
                <button v-for="option in developmentEnvironmentOptions" :key="option.value" type="button" class="d-btn d-btn-ghost onboarding-development-environment-option group relative h-auto min-h-[8.5rem] w-full items-end justify-start overflow-hidden whitespace-normal rounded-xl border p-4 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white sm:min-h-[9.5rem] dark:focus-visible:ring-offset-slate-900" :class="whiteCardToggleButtonClass(selectedDevelopmentEnvironment === option.value)" :data-test="`onboarding-development-environment-${option.value}`" :aria-pressed="selectedDevelopmentEnvironment === option.value" @click="selectDevelopmentEnvironment(option.value)">
                  <OnboardingToolPattern v-if="option.icons.length" :icons="option.icons" :muted="option.muted" />
                  <span class="relative z-10 min-w-0">
                    <span class="block text-sm font-semibold text-slate-950 dark:text-white">{{ t(`organization-onboarding-development-environment-option-${option.value}-label`) }}</span>
                    <span v-if="option.hasDescription" class="mt-1 block text-xs leading-5 text-slate-600 dark:text-slate-300">{{ t(`organization-onboarding-development-environment-option-${option.value}-desc`) }}</span>
                  </span>
                </button>
              </div>
              <div class="onboarding-intent-actions flex flex-col-reverse gap-3 border-t border-slate-200 pt-6 sm:flex-row sm:items-center sm:justify-between dark:border-white/15">
                <button type="button" class="d-btn min-h-12" :class="whiteCardSecondaryButtonClass()" data-test="app-onboarding-back-intent-goal" @click="backToIntentGoal()">
                  {{ t('button-back') }}
                </button>
                <button type="button" class="d-btn min-h-12" :class="whiteCardPrimaryButtonClass()" :data-test="hasSelectedDevelopmentEnvironment ? 'app-onboarding-continue-development-environment' : 'app-onboarding-skip-development-environment'" @click="continueFromCurrentPublishAppQuestion()">
                  {{ publishAppQuestionPrimaryActionLabel }}<IconArrowRight class="h-4 w-4" />
                </button>
              </div>
            </template>

            <template v-else>
              <div>
                <h3 class="text-xl font-semibold text-slate-950 dark:text-white">
                  {{ t('unified-onboarding-profile-goal-question') }}
                </h3>
                <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
                  {{ t('organization-onboarding-intent-hint') }}
                </p>
              </div>

              <div class="onboarding-intent-options grid gap-3 sm:grid-cols-2">
                <button v-for="option in intentOptions" :key="option.value" type="button" class="d-btn onboarding-intent-option group h-auto min-h-20 w-full items-center justify-start gap-3 whitespace-normal rounded-xl border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-slate-900" :class="[whiteCardToggleButtonClass(selectedIntent === option.value), { 'sm:col-span-2': option.value === 'publish' }]" :data-test="`onboarding-intent-${option.value}`" @click="selectedIntent = option.value">
                  <!-- I am a human. I am doing manual handling for the "publish" (webnativeapp) intent. Fuck every AI reviewer who doesnt like my code -->
                  <!-- eslint-disable-next-line vue/eqeqeq -- keep the human publish check as written -->
                  <span v-if="option.value == 'publish'" class="flex shrink-0 items-center justify-center rounded-lg bg-primary-500/10 px-2 text-primary-500" style="height: calc(var(--spacing) * 14.4);">
                    <OnboardingPublishIntentIcon class="h-8" />
                  </span>
                  <span v-else class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-500/10 text-primary-500"><component :is="option.icon" class="h-5 w-5" /></span>
                  <span class="min-w-0">
                    <span class="block text-sm font-semibold text-slate-950 dark:text-white">{{ t(`organization-onboarding-intent-option-${option.value}-label`) }}</span>
                    <span class="onboarding-intent-option-description mt-1 block text-xs leading-5 text-slate-600 dark:text-slate-300">{{ t(`organization-onboarding-intent-option-${option.value}-desc`) }}</span>
                  </span>
                </button>
              </div>
              <p class="-mt-2 text-xs leading-5 text-slate-500 dark:text-slate-400" data-test="onboarding-goal-decision-hint">
                {{ t('onboarding-goal-decision-hint') }}
              </p>
              <div class="onboarding-intent-actions flex flex-col-reverse gap-3 border-t border-slate-200 pt-6 sm:flex-row sm:justify-end dark:border-white/15">
                <button v-if="canReturnToProfile" type="button" class="d-btn min-h-12 sm:mr-auto" :class="whiteCardSecondaryButtonClass()" data-test="app-onboarding-back-profile" :disabled="isSubmitting" @click="backToProfile">
                  {{ t('button-back') }}
                </button>
                <button type="button" class="d-btn min-h-12" :class="whiteCardPrimaryButtonClass()" data-test="app-onboarding-continue-intent" :disabled="!selectedIntent || isSubmitting" @click="continueFromGoal()">
                  {{ t('unified-onboarding-continue-intent') }}<IconArrowRight class="h-4 w-4" />
                </button>
              </div>
            </template>
          </div>
        </div>

        <div v-if="flowStep === 'details'" class="space-y-6">
          <div class="onboarding-details-card rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 dark:border-white/15 dark:bg-slate-900/95">
            <div class="onboarding-details-card-content space-y-4">
              <div class="onboarding-details-heading">
                <p class="onboarding-details-eyebrow text-sm font-semibold text-primary-500 dark:text-slate-300">
                  {{ t('app-onboarding-step-details') }}
                </p>
                <h2 class="mt-2 text-2xl font-semibold text-slate-950 dark:text-white">
                  {{ appDetailsStep === 'name'
                    ? t('app-onboarding-name-step-title')
                    : t('app-onboarding-icon-step-title') }}
                </h2>
                <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
                  {{ appDetailsStep === 'name'
                    ? t('app-onboarding-name-step-helper')
                    : t('app-onboarding-icon-step-helper') }}
                </p>
              </div>

              <div
                v-if="appDetailsStep !== 'icon'"
                class="onboarding-details-preview flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-2.5 text-left dark:border-white/15 dark:bg-slate-950/70"
              >
                <div class="onboarding-details-preview-icon relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-slate-950 text-white shadow-sm ring-1 ring-white/10 dark:bg-white dark:text-slate-950">
                  <img v-if="iconPreview" :src="iconPreview" :alt="t('app-onboarding-icon-preview-alt')" class="h-full w-full object-cover">
                  <template v-else>
                    <span class="absolute -right-1.5 -top-1.5 h-5 w-5 rounded-full bg-primary-500/90" aria-hidden="true" />
                    <span class="absolute -bottom-2 -left-1.5 h-6 w-6 rounded-full bg-emerald-400/80" aria-hidden="true" />
                    <span v-if="appNameInitial" class="relative text-base font-bold tracking-tight">{{ appNameInitial }}</span>
                    <IconSparkles v-else class="relative h-4 w-4" aria-hidden="true" />
                  </template>
                </div>
                <div class="min-w-0 flex-1">
                  <p class="truncate text-base font-semibold text-slate-950 dark:text-white">
                    {{ appName.trim() || t('app-onboarding-preview-placeholder') }}
                  </p>
                  <p class="mt-0.5 truncate font-mono text-xs text-slate-500 dark:text-slate-400">
                    {{ generatedAppId }}
                  </p>
                </div>
              </div>

              <div class="contents">
                <div v-if="appDetailsStep === 'icon'" class="onboarding-icon-identity flex items-center gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/15 dark:bg-slate-950/90">
                  <div class="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-slate-200 ring-1 ring-slate-300 dark:bg-slate-800 dark:ring-white/10">
                    <img v-if="iconPreview" :src="iconPreview" :alt="t('app-onboarding-icon-preview-alt')" class="h-full w-full object-cover">
                    <Spinner v-else-if="isResumeIconLoading" inline class="h-5 w-5 text-primary-500" :aria-label="t('loading')" />
                    <IconSmartphone v-else class="h-6 w-6 text-slate-400" aria-hidden="true" />
                  </div>
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-base font-semibold text-slate-950 dark:text-white">
                      {{ appName || t('app-onboarding-preview-placeholder') }}
                    </p>
                    <p class="mt-0.5 truncate font-mono text-xs text-slate-500 dark:text-slate-400">
                      {{ generatedAppId }}
                    </p>
                  </div>
                </div>

                <div v-if="appDetailsStep === 'name'" class="space-y-4">
                  <div>
                    <label for="app-onboarding-name" class="text-sm font-medium text-slate-800 dark:text-slate-200">{{ t('app-name') }} <span class="text-red-500" aria-hidden="true">*</span></label>
                    <input
                      id="app-onboarding-name"
                      v-model="appName"
                      data-test="app-onboarding-name"
                      required
                      class="mt-2 min-h-12 w-full rounded-xl border border-slate-300 bg-white px-4 text-sm text-slate-950 outline-none transition placeholder:text-slate-400 focus:border-primary-500 focus:ring-2 focus:ring-primary-500/10 dark:border-white/20 dark:bg-slate-950/90 dark:text-white dark:placeholder:text-slate-500 dark:focus:border-primary-500 dark:focus:ring-primary-500/30"
                      :placeholder="t('app-onboarding-name-placeholder')"
                      maxlength="100"
                      @input="onAppNameInput"
                      @keydown.enter.prevent="onAppDetailsEnter"
                    >
                  </div>

                  <div>
                    <label for="app-onboarding-app-id" class="text-sm font-medium text-slate-800 dark:text-slate-200">
                      {{ t('app-id') }}
                      <span class="ml-1 font-normal text-slate-500 dark:text-slate-400">({{ t('optional') }})</span>
                    </label>
                    <input
                      id="app-onboarding-app-id"
                      ref="appIdInput"
                      :value="manualAppId"
                      data-test="app-onboarding-app-id"
                      :aria-invalid="Boolean(appIdFeedback)"
                      :aria-describedby="appIdFeedback ? 'app-onboarding-app-id-feedback' : undefined"
                      class="onboarding-app-id-input mt-2 min-h-12 w-full rounded-xl border border-slate-300 bg-white px-4 font-mono text-sm text-slate-950 outline-none transition placeholder:text-slate-400 focus:border-primary-500 focus:ring-2 focus:ring-primary-500/10 dark:border-white/20 dark:bg-slate-950/90 dark:text-white dark:placeholder:text-slate-500 dark:focus:border-primary-500 dark:focus:ring-primary-500/30"
                      :placeholder="displaySuggestedAppId"
                      @input="onAppIdInput"
                      @keydown.enter.prevent="onAppDetailsEnter"
                    >
                    <div class="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm leading-6 text-slate-500 dark:text-slate-400">
                      <i18n-t keypath="app-onboarding-app-id-visible-helper" tag="span">
                        <template #appId>
                          <button
                            type="button"
                            class="inline rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-medium text-slate-700 transition hover:bg-primary-500/10 hover:text-primary-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 dark:bg-white/10 dark:text-slate-200 dark:hover:bg-primary-500/20 dark:hover:text-white"
                            data-test="app-onboarding-use-suggested-appid"
                            @click="applyAppIdSuggestion(displaySuggestedAppId)"
                          >
                            {{ displaySuggestedAppId }}
                          </button>
                        </template>
                      </i18n-t>
                      <button
                        type="button"
                        class="text-sm font-medium text-primary-500 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                        data-test="app-onboarding-appid-learn-more"
                        @click="openAppIdHelp()"
                      >
                        {{ t('app-onboarding-app-id-learn-more') }}
                      </button>
                    </div>
                    <output v-if="appIdFeedback" id="app-onboarding-app-id-feedback" class="mt-2 block text-sm font-medium text-amber-700 dark:text-amber-300" for="app-onboarding-app-id">
                      {{ appIdFeedback }}
                    </output>
                    <fieldset
                      v-if="conflictId && appIdFeedback"
                      ref="conflictGuidance"
                      class="mt-2 min-w-0 space-y-2 text-sm text-slate-600 focus-visible:ring-2 focus-visible:ring-primary-500 dark:text-slate-300"
                      tabindex="-1"
                      aria-labelledby="app-onboarding-app-id-feedback"
                      aria-live="polite"
                    >
                      <template v-if="accessibleApp">
                        <p class="break-words">
                          {{ t('app-id-conflict-owner', { organization: accessibleApp.organization }) }}
                        </p>
                        <button type="button" class="d-btn d-btn-primary d-btn-sm" data-test="open-existing-app" @click="router.push(`/app/${encodeURIComponent(accessibleApp.appId)}`)">
                          {{ t('app-id-conflict-open') }}
                        </button>
                        <p v-if="accessibleApp.transfer === 'denied'">
                          {{ t('app-id-conflict-permission') }}
                        </p>
                        <p v-else-if="accessibleApp.transfer === 'error'">
                          {{ t('app-id-conflict-check-transfer') }}
                        </p>
                        <p v-else-if="accessibleApp.transfer === 'allowed' && !accessibleApp.availableAt">
                          {{ t('app-id-conflict-transfer') }}
                        </p>
                        <p v-if="accessibleApp.availableAt">
                          {{ t('app-id-conflict-cooldown', { date: accessibleApp.availableAt.toLocaleString() }) }}
                        </p>
                      </template>
                      <p v-else-if="lookupResult === 'pending'" class="flex items-center gap-2">
                        <Spinner size="h-4 w-4" aria-hidden="true" />
                        {{ t('app-id-conflict-checking') }}
                      </p>
                      <template v-else-if="lookupResult === 'error'">
                        <p>{{ t('app-id-conflict-lookup-error') }}</p>
                        <RefreshButton size="sm" :label="t('retry')" data-test="retry-app-access" @click="retryAppAccess" />
                      </template>
                      <p v-else-if="lookupResult === 'denied'">
                        {{ t('app-id-conflict-access') }}
                      </p>
                      <p v-if="appIdSuggestions.length">
                        {{ t('app-id-conflict-alternatives') }}
                      </p>
                    </fieldset>
                    <div v-if="appIdSuggestions.length > 0" class="mt-3 flex flex-wrap gap-2">
                      <button
                        v-for="suggestion in appIdSuggestions"
                        :key="suggestion"
                        type="button"
                        class="min-h-9 rounded-full border border-slate-300 bg-white px-3 py-1 font-mono text-xs text-slate-700 transition hover:border-primary-500/40 hover:text-primary-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 dark:border-white/20 dark:bg-slate-950/90 dark:text-slate-200 dark:hover:border-white/30 dark:hover:text-white"
                        @click="applyAppIdSuggestion(suggestion)"
                      >
                        {{ suggestion }}
                      </button>
                    </div>
                  </div>

                  <div class="onboarding-store-import overflow-hidden rounded-xl border border-slate-200 bg-slate-50 dark:border-white/15 dark:bg-slate-950/60">
                    <button
                      type="button"
                      class="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-semibold text-slate-800 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 dark:text-slate-200 dark:hover:bg-slate-900"
                      data-test="app-onboarding-toggle-store-import"
                      :aria-expanded="isStoreImportOpen"
                      aria-controls="app-onboarding-store-import-panel"
                      @click="toggleStoreImport"
                    >
                      <span class="flex items-center gap-2">
                        <IconStore class="h-4 w-4" />
                        {{ t('app-onboarding-v2-store-import-toggle') }}
                      </span>
                      <IconChevronUp v-if="isStoreImportOpen" class="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                      <IconChevronDown v-else class="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                    </button>

                    <div v-if="isStoreImportOpen" id="app-onboarding-store-import-panel" class="space-y-3 border-t border-slate-200 p-4 dark:border-white/15">
                      <label for="app-onboarding-v2-store-url" class="text-sm font-medium text-slate-800 dark:text-slate-200">
                        {{ t('app-onboarding-store-link-label') }}
                      </label>
                      <div class="space-y-3">
                        <input
                          id="app-onboarding-v2-store-url"
                          v-model="storeUrl"
                          class="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-4 text-sm text-slate-950 outline-none transition placeholder:text-slate-400 focus:border-primary-500 focus:ring-2 focus:ring-primary-500/10 dark:border-white/20 dark:bg-slate-950/90 dark:text-white dark:placeholder:text-slate-500 dark:focus:border-primary-500 dark:focus:ring-primary-500/30"
                          :placeholder="t('app-onboarding-store-link-placeholder')"
                          type="url"
                          @input="onStoreUrlInput"
                          @keydown.enter.prevent="onStoreUrlEnter"
                        >
                        <button type="button" class="d-btn min-h-11 w-full sm:w-auto" :class="whiteCardSecondaryButtonClass()" :disabled="isImportingStore || !storeUrl.trim()" @click="importStoreMetadata()">
                          <Spinner v-if="isImportingStore" inline class="h-4 w-4" />
                          <IconSparkles v-else class="h-4 w-4" />
                          <span>{{ t('app-onboarding-store-import-button') }}</span>
                        </button>
                      </div>
                      <p class="mt-2 text-sm leading-6 text-slate-500 dark:text-slate-400" aria-live="polite">
                        {{ shouldShowStoreAppIdLookupWarning
                          ? t('app-onboarding-store-imported-missing-app-id')
                          : hasImportedStoreMetadata
                            ? t('app-onboarding-store-imported-help')
                            : t('app-onboarding-v2-store-import-help') }}
                      </p>
                    </div>
                  </div>
                </div>

                <div v-if="appDetailsStep === 'icon'">
                  <div v-if="storeIconPreview" class="rounded-2xl border border-slate-200 bg-white p-4 dark:border-white/15 dark:bg-slate-950/70">
                    <div class="flex flex-col gap-4 sm:flex-row sm:items-center">
                      <img :src="storeIconPreview" :alt="t('app-onboarding-imported-icon-alt')" class="h-20 w-20 shrink-0 rounded-2xl border border-slate-200 bg-white object-cover shadow-sm dark:border-white/15">
                      <div class="min-w-0 flex-1">
                        <p class="text-xs font-semibold uppercase tracking-wide text-primary-500">
                          {{ t('app-onboarding-imported-icon-label') }}
                        </p>
                        <p class="mt-1 truncate text-base font-semibold text-slate-950 dark:text-white">
                          {{ storeAppNamePreview || appName }}
                        </p>
                        <p class="mt-1 text-sm text-slate-500 dark:text-slate-400">
                          {{ t('app-onboarding-imported-icon-helper') }}
                        </p>
                      </div>
                      <button
                        type="button"
                        class="d-btn min-h-11 shrink-0"
                        :class="canUseStoreImportPreview ? whiteCardSecondaryButtonClass() : whiteCardPrimaryButtonClass()"
                        :disabled="canUseStoreImportPreview"
                        data-test="app-onboarding-use-imported-icon"
                        @click="selectImportedIcon()"
                      >
                        <IconCheck v-if="canUseStoreImportPreview" class="h-4 w-4" />
                        {{ canUseStoreImportPreview ? t('app-onboarding-imported-icon-selected') : t('app-onboarding-use-imported-icon') }}
                      </button>
                    </div>
                  </div>

                  <div class="onboarding-icon-uploader mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-white/15 dark:bg-slate-950/60">
                    <AppOnboardingIconInput
                      v-model="selectedIconFile"
                      :label="t('app-onboarding-use-different-icon')"
                      :choose-label="t('app-onboarding-icon-choose-file')"
                      :empty-label="t('app-onboarding-icon-no-file-selected')"
                      @picker-closed-without-selection="onIconPickerClosedWithoutSelection"
                      @picker-open-failed="onIconPickerOpenFailed"
                      @picker-opened="onIconPickerOpened"
                      @update:model-value="onSelectIconFormKit"
                    />
                    <p class="onboarding-icon-upload-helper mt-2 text-sm leading-6 text-slate-500 dark:text-slate-400">
                      {{ t('app-onboarding-icon-help') }}
                    </p>
                    <button
                      v-if="iconPreview"
                      type="button"
                      class="mt-3 inline-flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm font-medium text-red-600 transition hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:text-red-300 dark:hover:bg-red-500/10"
                      data-test="app-onboarding-remove-icon"
                      @click="removeSelectedIcon"
                    >
                      <IconTrash class="h-4 w-4" />
                      {{ t('app-onboarding-remove-icon') }}
                    </button>
                  </div>

                  <div class="mb-6 mt-5 overflow-hidden rounded-xl border border-slate-200 bg-slate-50 onboarding-icon-store-import dark:border-white/15 dark:bg-slate-950/60">
                    <button
                      type="button"
                      class="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-semibold text-slate-800 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 dark:text-slate-200 dark:hover:bg-slate-900"
                      data-test="app-onboarding-toggle-icon-store-import"
                      :aria-expanded="isStoreIconImportOpen"
                      aria-controls="app-onboarding-icon-store-import-panel"
                      @click="toggleStoreIconImport"
                    >
                      <span class="flex items-center gap-2">
                        <IconStore class="h-4 w-4" />
                        {{ t('app-onboarding-import-icon-only-title') }}
                      </span>
                      <IconChevronUp v-if="isStoreIconImportOpen" class="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                      <IconChevronDown v-else class="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                    </button>

                    <div v-if="isStoreIconImportOpen" id="app-onboarding-icon-store-import-panel" class="space-y-3 border-t border-slate-200 p-4 dark:border-white/15">
                      <p class="text-sm leading-6 text-slate-500 dark:text-slate-400">
                        {{ t('app-onboarding-import-icon-only-helper') }}
                      </p>
                      <div class="space-y-3">
                        <label for="app-onboarding-icon-store-url" class="sr-only">
                          {{ t('app-onboarding-store-link-label') }}
                        </label>
                        <input
                          id="app-onboarding-icon-store-url"
                          v-model="iconStoreUrl"
                          class="min-h-12 w-full rounded-xl border border-slate-300 bg-white px-4 text-sm text-slate-950 outline-none transition placeholder:text-slate-400 focus:border-primary-500 focus:ring-2 focus:ring-primary-500/10 dark:border-white/20 dark:bg-slate-950/90 dark:text-white dark:placeholder:text-slate-500 dark:focus:border-primary-500 dark:focus:ring-primary-500/30"
                          :placeholder="t('app-onboarding-store-link-placeholder')"
                          type="url"
                          @input="onIconStoreUrlInput"
                          @keydown.enter.prevent="onIconStoreUrlEnter"
                        >
                        <button type="button" class="d-btn min-h-11 w-full sm:w-auto" :class="whiteCardSecondaryButtonClass()" :disabled="isImportingStoreIcon || !iconStoreUrl.trim()" data-test="app-onboarding-import-icon-only" @click="importStoreIcon">
                          <Spinner v-if="isImportingStoreIcon" inline class="h-4 w-4" />
                          <IconSparkles v-else class="h-4 w-4" />
                          {{ t('app-onboarding-import-icon-only-button') }}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <p v-if="appDetailsStep === 'name'" class="text-xs leading-5 text-slate-500 dark:text-slate-400" data-test="onboarding-required-legend">
                  <span class="text-red-500" aria-hidden="true">*</span> {{ t('onboarding-required-legend') }}
                </p>

                <div class="flex flex-col-reverse gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between onboarding-details-actions dark:border-white/15 max-sm:bg-white max-sm:dark:bg-slate-900">
                  <button
                    type="button"
                    class="d-btn min-h-12"
                    :class="whiteCardSecondaryButtonClass()"
                    :disabled="isAppDetailsNavigationPending"
                    @click="appDetailsStep === 'name' ? (props.preOrg ? viewPreviousStep(webNativeDevelopmentEnvironmentTreatment ? 'publish_app_question' : 'intent') : router.push('/apps')) : viewPreviousAppDetailsStep()"
                  >
                    {{ appDetailsStep === 'name' && !props.preOrg ? t('button-cancel') : t('button-back') }}
                  </button>
                  <div class="flex flex-col gap-3 sm:flex-row sm:items-center">
                    <button
                      type="button"
                      class="d-btn min-h-12"
                      :class="whiteCardPrimaryButtonClass()"
                      :disabled="isAppDetailsNavigationPending || (appDetailsStep === 'name' && !appName.trim())"
                      data-test="app-onboarding-continue"
                      @click="continueFromCurrentAppDetailsStep"
                    >
                      <Spinner v-if="isSubmitting" inline class="h-4 w-4" />
                      <span v-else>{{ appDetailsPrimaryActionLabel }}</span>
                      <IconArrowRight v-if="!isSubmitting" class="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div v-if="showManualCliCard" class="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 dark:border-white/15 dark:bg-slate-900/95" data-test="app-onboarding-manual-cli">
            <div>
              <h2 class="flex items-center gap-2 text-lg font-semibold text-slate-950 dark:text-white">
                <IconTerminal class="h-5 w-5 shrink-0 text-primary-500" aria-hidden="true" />
                {{ t('app-onboarding-manual-cli-title') }}
              </h2>
              <p class="mt-1.5 text-sm leading-6 text-slate-600 dark:text-slate-300">
                {{ manualSetupUsesBuilder(main.user?.onboarding) ? t('app-onboarding-manual-cli-desc-builder') : t('app-onboarding-manual-cli-desc-ota') }}
              </p>
            </div>
            <button
              v-if="canCopyManualCliCommand"
              type="button"
              class="d-btn group relative h-auto min-h-0 w-full justify-start whitespace-normal rounded-2xl border-0 bg-slate-950 p-5 pr-14 text-left font-normal ring-1 ring-white/10 transition hover:bg-slate-950 hover:ring-white/20 disabled:cursor-not-allowed disabled:opacity-60"
              :disabled="isConfirmingManualCliApp"
              data-test="app-onboarding-manual-cli-copy"
              :aria-label="t('app-onboarding-command-copy')"
              @click="copyManualCliCommand"
            >
              <code class="block whitespace-pre-wrap break-all text-sm text-slate-200">{{ manualCliCommand }}</code>
              <IconCheck v-if="manualCliCommandCopied" class="absolute right-4 top-4 h-5 w-5 text-emerald-400" aria-hidden="true" data-test="app-onboarding-manual-cli-copied-icon" />
              <IconCopy v-else class="absolute right-4 top-4 h-5 w-5 text-muted-blue-300 transition group-hover:text-white" aria-hidden="true" data-test="app-onboarding-manual-cli-copy-icon" />
            </button>
            <EmptyState
              v-else-if="showManualCliAccessError"
              compact
              :title="t('app-onboarding-manual-cli-access-error')"
              data-test="app-onboarding-manual-cli-access-error"
            >
              <template #action>
                <RefreshButton
                  size="sm"
                  class="mt-2"
                  :label="t('retry')"
                  :loading="isRetryingOrgApiKeyAccess"
                  data-test="app-onboarding-manual-cli-access-retry"
                  @click="retryOrgApiKeyAccess()"
                />
              </template>
            </EmptyState>
            <EmptyState
              v-else-if="manualCliBaselineError || isLoadingManualCliBaseline"
              compact
              :title="t('app-onboarding-manual-cli-poll-error')"
              data-test="app-onboarding-manual-cli-error"
            >
              <template #action>
                <RefreshButton
                  size="sm"
                  class="mt-2"
                  :label="t('retry')"
                  :loading="isLoadingManualCliBaseline"
                  data-test="app-onboarding-manual-cli-retry"
                  @click="retryManualCliBaseline()"
                />
              </template>
            </EmptyState>
            <output v-if="isWaitingForManualCliApp" class="flex items-center gap-2.5 text-sm text-slate-600 dark:text-slate-300" data-test="app-onboarding-manual-cli-waiting">
              <Spinner inline class="h-4 w-4 shrink-0 text-primary-500" aria-hidden="true" />
              {{ t('app-onboarding-manual-cli-waiting') }}
            </output>
            <output
              v-else-if="detectedManualCliApp"
              class="block rounded-xl border border-slate-200 bg-slate-50/80 p-4 text-sm text-slate-800 dark:border-white/15 dark:bg-slate-950/70 dark:text-slate-100"
              data-test="app-onboarding-manual-cli-detected"
            >
              <p class="font-medium text-slate-950 dark:text-white">
                {{ t('app-onboarding-manual-cli-detected', { app: detectedManualCliAppLabel }) }}
              </p>
              <div class="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  class="d-btn d-btn-sm min-h-9"
                  :class="whiteCardPrimaryButtonClass()"
                  :disabled="isAppDetailsNavigationPending"
                  data-test="app-onboarding-manual-cli-open"
                  @click="confirmDetectedManualCliApp"
                >
                  {{ t('app-onboarding-manual-cli-open') }}
                </button>
                <button
                  type="button"
                  class="d-btn d-btn-sm min-h-9"
                  :class="whiteCardSecondaryButtonClass()"
                  :disabled="isAppDetailsNavigationPending"
                  data-test="app-onboarding-manual-cli-dismiss"
                  @click="dismissDetectedManualCliApp"
                >
                  {{ t('app-onboarding-manual-cli-dismiss') }}
                </button>
              </div>
            </output>
          </div>
        </div>

        <template v-else-if="props.preOrg && flowStep === 'organization'">
          <OrganizationOnboardingInvite
            v-if="showOrganizationInvite && createdApp && currentOrg"
            analytics-channel="onboarding-v3"
            :continue-label="t('continue')"
            :organization-id="currentOrg.gid"
            :organization-name="currentOrg.name"
            :tracking-version="3"
            @continue="continueFromOrganizationInvite"
            @invite-opened="onOrganizationInviteOpened"
            @invite-succeeded="onOrganizationInviteSucceeded"
          />
          <div v-else class="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 dark:border-white/15 dark:bg-slate-900/95">
            <div class="space-y-6">
              <div>
                <p class="text-sm font-semibold text-primary-500 dark:text-slate-300">
                  {{ t('unified-onboarding-step-organization') }}
                </p>
                <h2 class="mt-2 text-2xl font-semibold text-slate-950 dark:text-white">
                  {{ t(profileCompanyName ? 'unified-onboarding-company-title' : 'unified-onboarding-organization-title') }}
                </h2>
                <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
                  {{ t(profileCompanyName ? 'unified-onboarding-company-helper' : 'unified-onboarding-organization-helper') }}
                </p>
              </div>

              <div v-if="profileCompanyName">
                <p class="text-sm font-medium text-slate-800 dark:text-slate-200">
                  {{ t('company-name') }}
                </p>
                <p class="mt-2 break-words text-base text-slate-950 dark:text-white" data-test="onboarding-company-name-summary">
                  {{ profileCompanyName }}
                </p>
              </div>
              <div v-else>
                <label for="onboarding-org-name-input" class="text-sm font-medium text-slate-800 dark:text-slate-200">
                  {{ t('company-name') }} <span class="text-red-500" aria-hidden="true">*</span>
                </label>
                <input
                  id="onboarding-org-name-input"
                  v-model="orgNameInput"
                  type="text"
                  :placeholder="t('company-name')"
                  data-test="onboarding-org-name"
                  required
                  autocomplete="organization"
                  autofocus
                  class="d-input mt-2 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-950 outline-none transition placeholder:text-slate-400 focus:border-primary-500 focus:ring-2 focus:ring-primary-500/10 sm:text-sm dark:border-white/20 dark:bg-slate-950/90 dark:text-white dark:placeholder:text-slate-500 dark:focus:border-primary-500 dark:focus:ring-primary-500/30"
                  @input="hasEditedOrgName = true"
                >
              </div>

              <div class="rounded-xl border border-slate-200 bg-slate-50 dark:border-white/15 dark:bg-slate-950/90">
                <button
                  type="button"
                  class="flex min-h-12 w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left text-sm font-semibold text-slate-800 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 dark:text-slate-200 dark:hover:bg-slate-900"
                  :class="{ 'rounded-b-none': isOrganizationImportOpen }"
                  data-test="onboarding-toggle-organization-import"
                  :aria-expanded="isOrganizationImportOpen"
                  @click="toggleOrganizationWebsiteImport"
                >
                  <span class="flex items-center gap-2">
                    <IconGlobe class="h-4 w-4" />
                    {{ t('organization-onboarding-import-website') }}
                  </span>
                  <IconChevronUp v-if="isOrganizationImportOpen" class="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                  <IconChevronDown v-else class="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                </button>

                <div v-if="isOrganizationImportOpen" class="space-y-4 border-t border-slate-200 p-4 dark:border-white/15">
                  <div>
                    <div class="relative flex items-center gap-2">
                      <label for="onboarding-organization-website" class="text-sm font-medium text-slate-800 dark:text-slate-200">
                        {{ t('organization-onboarding-website-label') }}
                      </label>
                      <span
                        class="group inline-flex rounded-full text-slate-400 outline-none focus-visible:ring-2 focus-visible:ring-primary-500 dark:text-slate-500"
                        tabindex="0"
                        aria-describedby="onboarding-organization-website-help"
                      >
                        <IconInfo class="h-4 w-4" aria-hidden="true" />
                        <span
                          id="onboarding-organization-website-help"
                          role="tooltip"
                          class="pointer-events-none absolute bottom-full left-0 z-20 mb-2 w-64 max-w-[calc(100vw-4rem)] rounded-lg bg-slate-950 px-3 py-2 text-xs font-normal leading-5 text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus:opacity-100 dark:bg-slate-800"
                        >
                          {{ t('organization-onboarding-website-help') }}
                        </span>
                      </span>
                    </div>
                    <input
                      id="onboarding-organization-website"
                      v-model="organizationWebsiteInput"
                      type="url"
                      placeholder="https://capgo.app"
                      data-test="onboarding-organization-website"
                      :readonly="!!websitePreview"
                      class="d-input mt-2 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-base text-slate-950 outline-none transition placeholder:text-slate-400 focus:border-primary-500 focus:ring-2 focus:ring-primary-500/10 read-only:cursor-not-allowed read-only:bg-slate-100 read-only:text-slate-600 sm:text-sm dark:border-white/20 dark:bg-slate-950/90 dark:text-white dark:placeholder:text-slate-500 dark:focus:border-primary-500 dark:focus:ring-primary-500/30 dark:read-only:bg-slate-900 dark:read-only:text-slate-300"
                      @input="websitePreview = null"
                    >
                  </div>

                  <template v-if="websitePreview">
                    <p class="flex items-center gap-2 text-sm font-medium text-emerald-600 dark:text-emerald-300" aria-live="polite">
                      <IconCheck class="h-4 w-4 shrink-0" />
                      {{ t('organization-onboarding-website-import-success') }}
                    </p>

                    <div>
                      <p class="text-sm font-medium text-slate-800 dark:text-slate-200">
                        {{ t('organization-onboarding-imported-logo-label') }}
                      </p>
                      <img
                        v-if="websitePreview.icon"
                        :src="websitePreview.icon"
                        :alt="t('organization-onboarding-imported-logo-preview-alt')"
                        class="mt-2 h-16 w-16 rounded-xl border border-slate-200 bg-white object-cover dark:border-white/15 dark:bg-slate-900"
                      >
                      <p v-else class="mt-2 text-sm text-slate-500 dark:text-slate-400">
                        {{ t('organization-onboarding-imported-logo-unavailable') }}
                      </p>
                    </div>

                    <button
                      type="button"
                      class="d-btn min-h-10 border-red-200 bg-white text-red-700 hover:border-red-300 hover:bg-red-50 dark:border-red-500/30 dark:bg-slate-950 dark:text-red-300 dark:hover:bg-red-500/10"
                      data-test="onboarding-delete-imported-organization-details"
                      @click="deleteImportedOrganizationDetails"
                    >
                      <IconTrash class="h-4 w-4" />
                      {{ t('organization-onboarding-delete-imported-details') }}
                    </button>
                  </template>

                  <button
                    v-else
                    type="button"
                    class="d-btn min-h-11 w-full sm:w-auto"
                    :class="whiteCardSecondaryButtonClass()"
                    :disabled="isImportingOrganizationWebsite || !organizationWebsiteInput.trim()"
                    data-test="onboarding-import-organization-website"
                    @click="importOrganizationWebsite"
                  >
                    <Spinner v-if="isImportingOrganizationWebsite" inline class="h-4 w-4" />
                    <IconSparkles v-else class="h-4 w-4" />
                    {{ t('organization-onboarding-import-website') }}
                  </button>
                </div>
              </div>

              <div v-if="existingApp === true">
                <p id="estimated-users-label" class="flex items-center gap-2 text-sm font-medium text-slate-800 dark:text-slate-200">
                  <IconUsers class="h-4 w-4 text-primary-500" />
                  <span>{{ t('organization-onboarding-existing-users-label') }} <span class="text-red-500" aria-hidden="true">*</span></span>
                </p>
                <p id="estimated-users-help" class="mt-1 text-sm leading-6 text-slate-500 dark:text-slate-400">
                  {{ t('organization-onboarding-existing-users-helper') }}
                </p>

                <div
                  id="estimated-users"
                  class="mt-3 grid gap-2 sm:grid-cols-2"
                  role="radiogroup"
                  aria-required="true"
                  aria-labelledby="estimated-users-label"
                  aria-describedby="estimated-users-help"
                  data-test="onboarding-estimated-users"
                >
                  <label
                    v-for="(stop, index) in userCountStops"
                    :key="`${stop.planName}-${stop.value}`"
                    class="group cursor-pointer"
                    :class="{ 'sm:col-span-2': stop.startingOut }"
                    :data-value="stop.value"
                    :data-test="stop.startingOut ? 'onboarding-starting-out' : 'onboarding-estimated-users-option'"
                  >
                    <input
                      type="radio"
                      name="estimated-users"
                      class="peer sr-only"
                      :value="index"
                      :checked="isUserCountStopSelected(index)"
                      @change="selectUserCountStop(index)"
                    >
                    <span
                      class="flex min-h-16 items-center justify-between gap-3 rounded-xl border p-3 text-left transition peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-primary-500 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-white dark:peer-focus-visible:ring-offset-slate-900"
                      :class="isUserCountStopSelected(index)
                        ? 'border-primary-500 bg-slate-100 text-slate-950 ring-2 ring-primary-500/15 dark:border-primary-500/80 dark:bg-primary-500/25 dark:text-white dark:ring-primary-500/30'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-white/15 dark:bg-slate-950/90 dark:text-slate-200 dark:hover:border-white/30 dark:hover:bg-slate-900'"
                    >
                      <span class="min-w-0">
                        <span class="block text-sm font-semibold">
                          {{ getUserCountStopTitle(stop) }}
                        </span>
                        <span class="mt-1 block text-xs text-slate-500 dark:text-slate-400">
                          {{ t('organization-onboarding-plan-match') }}: {{ stop.planName }}
                        </span>
                      </span>
                      <span
                        class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition"
                        :class="isUserCountStopSelected(index) ? 'border-primary-500 bg-primary-500 text-white' : 'border-slate-300 bg-white text-transparent group-hover:border-slate-400 dark:border-white/20 dark:bg-slate-900'"
                        aria-hidden="true"
                      >
                        <IconCheck class="h-3.5 w-3.5" />
                      </span>
                    </span>
                  </label>
                </div>
              </div>

              <BillingRegionChoice v-model="billingAccount" />

              <div v-if="showWebNativeRecommendation" class="rounded-2xl border border-primary-500/30 bg-primary-500/5 p-5 dark:border-primary-500/30 dark:bg-primary-500/10" data-test="onboarding-webnative-recommendation">
                <div class="flex gap-3">
                  <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-500 text-white"><IconSparkles class="h-5 w-5" /></span>
                  <div>
                    <h3 class="text-lg font-semibold text-slate-950 dark:text-white">
                      {{ t('organization-onboarding-webnative-title') }}
                    </h3>
                    <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
                      {{ t('organization-onboarding-webnative-description') }}
                    </p>
                  </div>
                </div>
                <div class="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                  <button type="button" class="d-btn min-h-12" :class="whiteCardSecondaryButtonClass()" data-test="onboarding-webnative-continue-capgo" @click="continueWithCapgoFromWebNativeRecommendation()">
                    {{ t('organization-onboarding-webnative-continue-capgo') }}
                  </button>
                  <a :href="WEBNATIVE_APP_URL" target="_blank" rel="noopener noreferrer" class="d-btn min-h-12" :class="whiteCardPrimaryButtonClass()" data-test="onboarding-webnative-check-website" @click="trackWebNativeRecommendationClick()">
                    {{ t('organization-onboarding-webnative-check-website') }}<IconArrowRight class="h-4 w-4" />
                  </a>
                </div>
              </div>

              <p class="text-xs leading-5 text-slate-500 dark:text-slate-400" data-test="onboarding-required-legend">
                <span class="text-red-500" aria-hidden="true">*</span> {{ t('onboarding-required-legend') }}
              </p>

              <div class="flex flex-col-reverse gap-3 border-t border-slate-200 pt-6 sm:flex-row sm:items-center sm:justify-between dark:border-white/15">
                <button type="button" class="d-btn min-h-12" :class="whiteCardSecondaryButtonClass()" @click="viewPreviousStep('details')">
                  {{ t('button-back') }}
                </button>
                <button
                  v-if="!showWebNativeRecommendation"
                  type="button"
                  class="d-btn min-h-12"
                  :class="whiteCardPrimaryButtonClass()"
                  data-test="onboarding-create-org"
                  :disabled="!canCreatePreOrgOrganization || isSubmitting"
                  @click="createOrganizationAndApp()"
                >
                  <Spinner v-if="isSubmitting" inline class="h-4 w-4" />
                  <span v-else>{{ t('unified-onboarding-continue-organization') }}</span>
                  <IconArrowRight v-if="!isSubmitting" class="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </template>

        <AppOnboardingDualChecklist
          v-else-if="showDualChecklist && createdApp"
          :key="createdApp.app_id"
          :app-id="createdApp.app_id"
          :user-id="onboardingUserId"
          :initial-onboarding="createdApp.onboarding"
          :initial-path="props.initialChecklistPath"
          :hide-footer="hideFooter"
          :hiding="isHidingSplash"
          :leaving="isHandingOff"
          @path-changed="activeChecklistPath = $event"
          @hide="skipOnboardingSplash"
          @explore="openDashboard"
        >
          <template #ota="panel">
            <AppOnboardingSetupChecklist
              :task-list="checklistTaskList"
              :app-id="createdApp.app_id"
              :initial-onboarding="createdApp.onboarding"
              :command="apiKey ? `npx @capgo/cli@latest i ${apiKey}${localCommand}` : ''"
              :command-error="apiKeyError"
              :command-copied="cliCommandCopied"
              :ai-copied="aiInstructionsCopied"
              :active="panel.active"
              :completion-action="panel.completionAction"
              :hiding="isHidingSplash"
              :leaving="isHandingOff"
              hide-footer
              @snapshot="(value, hasChannel) => { panel.snapshot(value, hasChannel); publishChecklistSnapshot(value) }"
              @copy-command="copyCliCommand"
              @retry-command="startApiKeyLoading"
              @copy-ai="copyAiInstructions"
              @complete="panel.complete"
              @invite-opened="onTechnicalInviteOpened"
              @invite-succeeded="onTechnicalInviteSucceeded"
              @channel-analytics="trackChannelEvent"
            />
          </template>
          <template #builder="panel">
            <AppOnboardingBuilderChecklist
              :task-list="checklistTaskList"
              :app-id="createdApp.app_id"
              :initial-onboarding="createdApp.onboarding"
              :command="builderCliCommand"
              :command-error="apiKeyError"
              :command-copied="builderCommandCopied"
              :ai-copied="aiInstructionsCopied"
              :active="panel.active"
              :initial-platform="panel.platform"
              preserve-selection
              :completion-action="panel.completionAction"
              :hiding="isHidingSplash"
              :leaving="isHandingOff"
              hide-footer
              @snapshot="(value) => { panel.snapshot(value); publishChecklistSnapshot(value) }"
              @platform-changed="panel.selectPlatform"
              @copy-command="copyBuilderCliCommand"
              @retry-command="startApiKeyLoading"
              @method-selected="trackBuilderMethodSelected"
              @copy-ai="copyAiInstructions"
              @complete="panel.complete"
            />
          </template>
        </AppOnboardingDualChecklist>

        <AppOnboardingBuilderChecklist
          v-else-if="showBuilderChecklist && createdApp"
          :key="createdApp.app_id"
          :task-list="checklistTaskList"
          :app-id="createdApp.app_id"
          :initial-onboarding="createdApp.onboarding"
          :command="builderCliCommand"
          :command-error="apiKeyError"
          :command-copied="builderCommandCopied"
          :ai-copied="aiInstructionsCopied"
          :hide-footer="hideFooter"
          :hiding="isHidingSplash"
          :leaving="isHandingOff"
          @copy-command="copyBuilderCliCommand"
          @retry-command="startApiKeyLoading"
          @method-selected="trackBuilderMethodSelected"
          @copy-ai="copyAiInstructions"
          @hide="skipOnboardingSplash"
          @explore="openDashboard"
          @complete="openDashboard"
          @snapshot="publishChecklistSnapshot"
        />

        <AppOnboardingSetupChecklist
          v-else-if="showSetupChecklist && createdApp"
          :key="createdApp.app_id"
          :task-list="checklistTaskList"
          :app-id="createdApp.app_id"
          :initial-onboarding="createdApp.onboarding"
          :command="cliCommand"
          :command-error="apiKeyError"
          :command-copied="cliCommandCopied"
          :ai-copied="aiInstructionsCopied"
          :hide-footer="hideFooter"
          :hiding="isHidingSplash"
          :leaving="isHandingOff"
          @copy-command="copyCliCommand"
          @retry-command="startApiKeyLoading"
          @copy-ai="copyAiInstructions"
          @hide="skipOnboardingSplash"
          @explore="openDashboard"
          @complete="openDashboard"
          @invite-opened="onTechnicalInviteOpened"
          @invite-succeeded="onTechnicalInviteSucceeded"
          @channel-analytics="trackChannelEvent"
          @snapshot="publishChecklistSnapshot"
        />

        <div v-else-if="flowStep === 'channel' && newChannelTreatment && createdApp">
          <ChannelDefaultRoutingOnboarding
            v-if="setupStage === 'channel-routing'"
            @analytics="trackChannelEvent"
            @continue="continueFromChannelDefaultRouting"
          />

          <ChannelSelfAssignOnboarding
            v-else-if="setupStage === 'channel-self-assign'"
            @analytics="trackChannelEvent"
            @back="goBackFromSetupStage"
            @continue="continueFromChannelSelfAssign"
          />

          <ChannelConsoleAssignOnboarding
            v-else-if="setupStage === 'channel-console-assign'"
            @analytics="trackChannelEvent"
            @back="goBackFromSetupStage"
            @continue="continueFromChannelConsoleAssign"
          />

          <ChannelCreateOnboarding
            v-else-if="setupStage === 'channel-create'"
            :app-id="createdApp.app_id"
            @analytics="trackChannelEvent"
            @continue="continueFromChannelCreate"
          />
        </div>

        <div v-else-if="flowStep === 'setup' && createdApp">
          <div data-test="onboarding-setup-cli" class="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 dark:border-white/15 dark:bg-slate-900/95">
            <div>
              <p class="text-sm font-semibold text-primary-500 dark:text-slate-300">
                {{ t('unified-onboarding-step-setup') }}
              </p>
              <h2 class="mt-2 text-2xl font-semibold text-slate-950 dark:text-white">
                {{ setupTitle }}
              </h2>
              <p class="mt-2 max-w-2xl text-sm leading-6 text-slate-600 dark:text-slate-300">
                {{ setupSubtitle }}
              </p>
            </div>

            <div class="space-y-2">
              <button
                v-if="apiKey"
                type="button"
                class="d-btn group relative h-auto min-h-0 w-full justify-start whitespace-normal rounded-2xl border-0 bg-slate-950 p-5 pr-14 text-left font-normal ring-1 ring-white/10 transition hover:bg-slate-950 hover:ring-white/20"
                data-test="app-onboarding-command-copy"
                :aria-label="t('app-onboarding-command-copy')"
                @click="copyCliCommand"
              >
                <code class="block whitespace-pre-wrap break-all text-sm">
                  <span class="text-slate-500">npx</span>
                  <span class="text-sky-300"> @capgo/cli@latest</span>
                  <span class="font-bold text-violet-300">&nbsp;{{ cliSubcommand }}</span>
                  <span v-if="!usesBuilderSetupCommand" class="text-emerald-300">&nbsp;{{ apiKey }}</span>
                  <template v-for="(arg, index) in cliCommandArgs" :key="`${arg}-${index}`">
                    <span :class="index % 2 === 0 ? 'text-amber-300' : 'text-cyan-300'"> {{ arg }}</span>
                  </template>
                </code>
                <IconCopy class="absolute right-4 top-4 h-5 w-5 text-muted-blue-300 transition group-hover:text-white" />
              </button>
              <div v-else-if="apiKeyError" role="alert" class="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-900 dark:border-amber-400/40 dark:bg-amber-500/10 dark:text-amber-200" data-test="app-onboarding-command-error">
                <span>{{ t('app-onboarding-command-apikey-error') }}</span>
                <button type="button" class="d-btn d-btn-sm min-h-9 border-amber-400 bg-white text-amber-900 hover:bg-amber-100 dark:border-amber-400/40 dark:bg-slate-900 dark:text-amber-200" data-test="app-onboarding-command-retry" @click="startApiKeyLoading()">
                  {{ t('retry') }}
                </button>
              </div>
              <div v-else class="rounded-2xl bg-slate-950 p-5 pr-14 ring-1 ring-white/10" role="status">
                <div class="flex min-h-6 items-center gap-3 text-sm text-slate-300">
                  <Spinner size="w-5 h-5" />
                  <span>{{ t('app-onboarding-command-apikey-loading') }}</span>
                </div>
              </div>
              <p class="text-sm leading-6 text-slate-500 dark:text-slate-400">
                {{ t('onboarding-manual-setup-prefix') }}
                <a
                  href="https://capgo.app/docs/getting-started/add-an-app/#manual-setup"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="underline decoration-slate-300 underline-offset-2 transition hover:text-slate-700 dark:decoration-slate-600 dark:hover:text-slate-200"
                >{{ t('onboarding-manual-setup-link') }}</a>
              </p>
            </div>

            <AppOnboardingCliSteps
              :key="createdApp.app_id"
              :app-id="createdApp.app_id"
              :initial-onboarding="createdApp.onboarding"
            />

            <div class="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 text-sm text-slate-700 dark:border-white/15 dark:bg-slate-950/90 dark:text-slate-200">
              <TechnicalTeammateInviteCard
                analytics-channel="onboarding-v3"
                :show-manual-setup-link="false"
                :tracking-version="3"
                @opened="onTechnicalInviteOpened"
                @success="onTechnicalInviteSucceeded"
              />
            </div>

            <div class="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 text-sm text-slate-700 dark:border-white/15 dark:bg-slate-950/90 dark:text-slate-200">
              <div class="flex flex-wrap items-start justify-between gap-3">
                <div class="max-w-2xl">
                  <p class="font-medium text-slate-950 dark:text-white">
                    {{ t('app-onboarding-ai-help-title') }}
                  </p>
                  <p class="mt-1 text-sm leading-6 text-slate-600 dark:text-slate-300">
                    {{ t('app-onboarding-ai-help-caption') }}
                  </p>
                </div>
                <button type="button" class="d-btn min-h-11" :class="whiteCardSecondaryButtonClass()" @click="copyAiInstructions">
                  <IconCopy class="h-4 w-4" />
                  {{ t('app-onboarding-ai-help-button') }}
                </button>
              </div>
            </div>

            <div class="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-end">
              <button
                type="button"
                class="d-btn min-h-11"
                :class="whiteCardSecondaryButtonClass()"
                data-test="app-onboarding-dont-show-again"
                :aria-label="t('app-onboarding-dont-show-again')"
                :disabled="isHidingSplash"
                @click="skipOnboardingSplash"
              >
                <Spinner v-if="isHidingSplash" inline class="h-4 w-4" />
                <template v-else>
                  {{ t('app-onboarding-dont-show-again') }}
                </template>
              </button>
              <button type="button" class="d-btn min-h-11" :class="whiteCardPrimaryButtonClass()" :disabled="isHidingSplash" @click="openDashboard">
                {{ t('app-onboarding-explore-dashboard') }}
                <IconArrowRight class="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        <div v-if="showLanguageSelector" class="flex justify-end pt-2">
          <LangSelector />
        </div>
      </div>
    </div>
  </section>
</template>
