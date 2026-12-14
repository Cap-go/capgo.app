<script setup lang="ts">
import type { CodeSyncStatus } from '~/components/dashboard/CodeSyncSettings.vue'
import type { OrganizationApp } from '~/stores/organization'
import type { Json } from '~/types/database.types'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import AppOnboardingHeader from '~/components/dashboard/AppOnboardingHeader.vue'
import CodeSyncSettings from '~/components/dashboard/CodeSyncSettings.vue'
import McpConnectCard from '~/components/McpConnectCard.vue'
import Spinner from '~/components/Spinner.vue'
import IconAppWindow from '~/icons/app-window.svg?component'
import IconArrowLeft from '~/icons/arrow-left.svg?component'
import IconArrowRight from '~/icons/arrow-right.svg?component'
import IconCheck from '~/icons/check.svg?component'
import IconClipboard from '~/icons/clipboard.svg?component'
import IconGitBranch from '~/icons/git-branch.svg?component'
import IconMailCheck from '~/icons/mail-check.svg?component'
import IconSparkles from '~/icons/sparkles.svg?component'
import { getCapgoApiErrorCode, invokeCapgoApi } from '~/services/capgoApi'
import { useConsole } from '~/services/console'
import { requestConsoleCaptchaFallbackEmail } from '~/services/consoleCaptchaFallback'
import { sendOnboardingEvent } from '~/services/onboardingTracking'
import { checkPermissions } from '~/services/permissions'
import { replaceUserOnboardingWithRetry, serializeUserOnboardingWrite } from '~/services/userOnboardingWriteQueue'
import { useMainStore } from '~/stores/main'
import { isPendingOrganizationInvite, useOrganizationStore } from '~/stores/organization'
import { isValidAppId } from '~/utils/appId'
import {
  buildMobileVibePrompt,
  deriveAppFromGithubOrName,
  readMobileOnboardingState,
  withMobileOnboardingState,
} from '~/utils/mobileOnboarding'
import { createOnboardingAppWithFallbackIds } from '~/utils/onboardingAppCreateHelpers'
import { onboardingPrimaryButtonClass, onboardingSecondaryButtonClass } from '~/utils/onboardingButtonClasses'
import { hasCompletedInitialOnboardingProfile, isCurrentBrowserPhone, readOnboardingCompanyName } from '~/utils/onboardingProfile'
import { recordProfileSkippedNameGateIfNeeded } from '~/utils/onboardingProfilePersistence'
import { getAppGettingStartedPath } from '~/utils/onboardingRedirect'
import { defaultAiOrganizationName } from '~/utils/onboardingSetupMode'

type MobileScreen = 'choice' | 'desktop_handoff' | 'vibe_coded'
type VibeStep = 'workspace' | 'github' | 'mcp'

const emit = defineEmits<{ continueHere: [] }>()
const { t } = useI18n()
const router = useRouter()
const capgo = useConsole()
const main = useMainStore()
const organizationStore = useOrganizationStore()

let savedState = readMobileOnboardingState(main.user?.onboarding)
const selectableOrganizations = computed(() => organizationStore.organizations.filter(org => !isPendingOrganizationInvite(org)))

const hasSavedOrganization = Boolean(
  savedState.appId
  && savedState.orgId
  && selectableOrganizations.value.some(org => org.gid === savedState.orgId),
)

const screen = ref<MobileScreen>(savedState.path === 'vibe_coded' && !savedState.completedAt ? 'vibe_coded' : 'choice')
const vibeStep = ref<VibeStep>('workspace')
const scrollSection = ref<HTMLElement | null>(null)
const isSending = ref(false)
const isSavingPhoneChoice = ref(false)
const isChoiceBusy = computed(() => isSending.value || isSavingPhoneChoice.value)
const isProvisioning = ref(false)
const isOpeningApp = ref(false)
const isCheckingOrgs = ref(false)
const codeSyncBusy = ref(false)
const savingSkip = ref(false)
const pendingAppSave = ref(false)
const pendingOrgId = ref<string | null>(null)
const lookupFailed = ref(false)
const retryMessage = () => toast.error(t('something-went-wrong-try-again-later'))
const repoOrAppInput = ref(savedState.repository ?? savedState.appName ?? '')
const customAppIdInput = ref('')
const editingAppId = ref(false)
const editingOrgName = ref(false)
const hasEditedOrgName = ref(false)
const orgNameInput = ref('')
const orgNameInputEl = ref<HTMLInputElement | null>(null)
const orgNameError = ref<string | null>(null)
const vibeOrgId = ref<string | null>(hasSavedOrganization ? savedState.orgId : null)
const vibeAppId = ref<string | null>(null)
const vibeAppName = ref<string | null>(savedState.appName)
const vibeRepository = ref<string>(savedState.repository ?? '')
const codeSyncStatus = ref<CodeSyncStatus | null>(null)
const hasVisitedMcp = ref(false)
let refreshingOrganizations = false
let orgCheckGeneration = 0
let codeSyncLoadGeneration = 0
const pendingAppSnapshot = ref<AppCreateSnapshot | null>(null)
let unmounted = false

async function findEligibleOrganization(): Promise<string | null> {
  const candidates = selectableOrganizations.value
  if (candidates.length === 0)
    return null
  const ordered = savedState.orgId
    ? [
        ...candidates.filter(org => org.gid === savedState.orgId),
        ...candidates.filter(org => org.gid !== savedState.orgId),
      ]
    : candidates
  const checks = await Promise.all(
    ordered.map(async org => ({
      gid: org.gid,
      allowed: await checkPermissions('org.create_app', { orgId: org.gid }, { throwOnError: true }),
    })),
  )
  return checks.find(entry => entry.allowed)?.gid ?? null
}

async function resolveReusableOrganization() {
  if (vibeAppId.value || pendingOrgId.value) {
    isCheckingOrgs.value = false
    return
  }
  const token = ++orgCheckGeneration
  isCheckingOrgs.value = true
  try {
    lookupFailed.value = false
    if (savedState.appId && savedState.orgId && await restoreSavedApp(token))
      return
    const eligible = await findEligibleOrganization()
    if (!unmounted && token === orgCheckGeneration && !vibeAppId.value)
      vibeOrgId.value = eligible
  }
  catch {
    if (!unmounted && token === orgCheckGeneration) {
      lookupFailed.value = true
      retryMessage()
    }
  }
  finally {
    if (!unmounted && token === orgCheckGeneration)
      isCheckingOrgs.value = false
  }
}

async function loadCodeSyncStatus(appId: string) {
  const gen = ++codeSyncLoadGeneration
  try {
    const { data, error } = await invokeCapgoApi<CodeSyncStatus>(`build/code-sync?app_id=${encodeURIComponent(appId)}`, { method: 'GET' })
    if (unmounted || gen !== codeSyncLoadGeneration || error || !data || vibeAppId.value !== appId)
      return
    codeSyncStatus.value = data
    if (data.configured && data.repository) {
      vibeRepository.value = data.repository
      if (savedState.githubSkipped) {
        void rememberMobileOnboarding(current => withMobileOnboardingState(current, {
          repository: data.repository,
          githubSkipped: false,
        })).then((persisted) => {
          if (persisted)
            savedState = readMobileOnboardingState(main.user?.onboarding)
        })
      }
    }
  }
  catch {
    // Non-blocking background refresh when restoring directly to Step 3.
  }
}

async function restoreSavedApp(token: number) {
  const { appId, orgId } = savedState
  if (!appId || !orgId || !selectableOrganizations.value.some(org => org.gid === orgId))
    throw new Error('Saved organization unavailable')

  const userId = main.user?.id
  const { data, error } = await capgo.from('apps')
    .select('app_id')
    .eq('owner_org', orgId)
    .eq('app_id', appId)
    .maybeSingle()
  if (unmounted || token !== orgCheckGeneration || main.user?.id !== userId)
    return true
  if (error)
    throw error
  if (!data) {
    await clearUnavailableSelection(appId, orgId)
    return false
  }
  vibeOrgId.value = orgId
  vibeAppId.value = appId
  if (savedState.githubSkipped) {
    hasVisitedMcp.value = true
    vibeStep.value = 'mcp'
    void loadCodeSyncStatus(appId)
  }
  else {
    vibeStep.value = 'github'
  }
  return true
}

async function clearUnavailableSelection(appId: string, orgId: string) {
  const saved = await rememberMobileOnboarding((current) => {
    const selection = readMobileOnboardingState(current)
    if (selection.orgId !== orgId || selection.appId !== appId)
      return current
    return withMobileOnboardingState(current, {
      orgId: null,
      appId: null,
      appName: null,
      repository: null,
      githubSkipped: false,
      ...(selection.path === 'this_phone' ? {} : { completedAt: null }),
    })
  })
  if (!saved)
    throw new Error('Cannot reset unavailable mobile workspace')
  savedState = readMobileOnboardingState(main.user?.onboarding)
  vibeAppName.value = savedState.appName
  vibeRepository.value = savedState.repository ?? ''
  repoOrAppInput.value = savedState.repository ?? savedState.appName ?? ''
}

async function refreshOrganizations() {
  const userId = main.user?.id
  refreshingOrganizations = true
  isCheckingOrgs.value = true
  try {
    await organizationStore.fetchOrganizations({ loadImages: false })
    if (unmounted || !userId || main.user?.id !== userId)
      return
    // Only a successful refresh distinguishes lost membership from a network failure.
    const { appId, orgId } = savedState
    if (appId && orgId && !selectableOrganizations.value.some(org => org.gid === orgId))
      await clearUnavailableSelection(appId, orgId)
    await resolveReusableOrganization()
  }
  catch {
    lookupFailed.value = true
    retryMessage()
  }
  finally {
    refreshingOrganizations = false
    isCheckingOrgs.value = false
  }
}

onMounted(() => {
  if (screen.value === 'vibe_coded' && savedState.appId && !hasSavedOrganization)
    void refreshOrganizations()
  else
    void resolveReusableOrganization()
})

onBeforeUnmount(() => {
  unmounted = true
})

watch(
  () => selectableOrganizations.value.map(org => org.gid).join(','),
  () => {
    if (!isProvisioning.value && !refreshingOrganizations)
      void resolveReusableOrganization()
  },
)

watch([repoOrAppInput, customAppIdInput, editingAppId], () => {
  pendingAppSnapshot.value = null
})

watch([screen, vibeStep], async () => {
  await nextTick()
  scrollSection.value?.scrollTo({ top: 0 })
})

const email = computed(() => main.user?.email ?? main.auth?.email ?? '')
const profileCompanyName = computed(() => readOnboardingCompanyName(main.user?.onboarding))
const defaultOrgName = computed(() => {
  if (profileCompanyName.value)
    return profileCompanyName.value
  return defaultAiOrganizationName(
    main.user?.first_name,
    t('ai-onboarding-default-org-name-fallback'),
    first => t('ai-onboarding-default-org-name', { name: first }),
    main.user?.email ?? main.auth?.email,
  )
})
const orgName = computed({
  get: () => hasEditedOrgName.value ? orgNameInput.value : defaultOrgName.value,
  set: (value: string) => {
    editingOrgName.value = true
    hasEditedOrgName.value = true
    orgNameInput.value = value
    orgNameError.value = null
    pendingAppSnapshot.value = null
  },
})
const orgNameTooShort = computed(() => !vibeOrgId.value && orgName.value.trim().length > 0 && orgName.value.trim().length < 3)
const visibleOrgNameError = computed(() => orgNameTooShort.value ? t('onboarding-company-name-min-length') : orgNameError.value)
const showOrgNameInput = computed(() => !vibeOrgId.value && (editingOrgName.value || Boolean(visibleOrgNameError.value) || orgName.value.trim().length < 3))
const currentOrgName = computed(() => {
  const existing = selectableOrganizations.value.find(org => org.gid === vibeOrgId.value)
  return existing?.name ?? orgName.value.trim()
})

const derivedApp = computed(() => deriveAppFromGithubOrName(repoOrAppInput.value, currentOrgName.value || 'capgo'))
const effectiveAppId = computed(() => {
  if (editingAppId.value)
    return customAppIdInput.value.trim()
  return pendingAppSnapshot.value?.baseAppId ?? derivedApp.value?.appId ?? ''
})
const isEffectiveAppIdValid = computed(() => isValidAppId(effectiveAppId.value))
const canCreateWorkspace = computed(() => {
  if (isProvisioning.value || isCheckingOrgs.value)
    return false
  if (lookupFailed.value || pendingAppSave.value)
    return true
  return Boolean(derivedApp.value) && isEffectiveAppIdValid.value
    && (Boolean(vibeOrgId.value) || orgName.value.trim().length >= 3)
})

const steps = computed(() => {
  const nameStep = hasCompletedInitialOnboardingProfile(main.user?.onboarding)
    ? [{ id: 'name', label: t('unified-onboarding-step-about-you') }]
    : []
  if (screen.value === 'vibe_coded') {
    return [
      ...nameStep,
      { id: 'workspace', label: t('onboarding-mobile-vibe-step-tab-app') },
      { id: 'github', label: t('onboarding-mobile-vibe-step-tab-github') },
      { id: 'mcp', label: t('onboarding-mobile-vibe-step-tab-build') },
    ]
  }
  return [
    ...nameStep,
    { id: 'mode', label: t('ai-onboarding-step-mode') },
  ]
})

const currentHeaderStepId = computed(() => (screen.value === 'vibe_coded' ? vibeStep.value : 'mode'))

const vibePrompt = computed(() => {
  if (!vibeAppId.value)
    return t('onboarding-mobile-vibe-prompt')
  return buildMobileVibePrompt({
    appId: vibeAppId.value,
    appName: vibeAppName.value,
    organizationName: currentOrgName.value,
    repository: codeSyncStatus.value?.repository ?? (vibeRepository.value || null),
    branch: codeSyncStatus.value?.branch ?? null,
    githubConnected: Boolean(codeSyncStatus.value?.configured),
  })
})

const cardClass = 'd-btn d-btn-ghost h-auto min-h-32 w-full flex-col items-start justify-end gap-0 whitespace-normal rounded-xl border border-slate-200 bg-white p-5 text-left transition hover:border-primary-500/40 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 dark:border-white/15 dark:bg-slate-950/90 dark:hover:border-white/30 dark:hover:bg-slate-900'

async function rememberMobileOnboarding(update: (current: Json) => Json): Promise<boolean> {
  const userId = main.user?.id
  if (!userId)
    return false
  try {
    return await serializeUserOnboardingWrite(userId, async () => {
      const result = await replaceUserOnboardingWithRetry(
        userId,
        main.user!.onboarding,
        update,
        () => main.user?.id === userId,
      )
      if (result.status !== 'persisted' || main.user?.id !== userId)
        return false
      main.user = { ...main.user, onboarding: result.onboarding }
      return true
    })
  }
  catch (error) {
    console.warn('Cannot save mobile onboarding state', error)
    return false
  }
}

// The magic link signs the user in on the computer, where the console resumes the onboarding.
async function sendDesktopLink() {
  if (isSending.value || !email.value)
    return
  isSending.value = true
  try {
    const { error } = await requestConsoleCaptchaFallbackEmail(email.value, 'magic_link')
    sendOnboardingEvent('onboarding_desktop_handoff_email_requested', { status: error ? 'failed' : 'sent' })
    if (error) {
      toast.error(t('onboarding-mobile-email-failed'))
      return false
    }
    return true
  }
  finally {
    isSending.value = false
  }
}

async function choose(path: 'desktop_handoff' | 'vibe_coded' | 'this_phone') {
  if (isChoiceBusy.value)
    return
  sendOnboardingEvent('onboarding_mobile_path_selected', { path })
  if (path === 'this_phone') {
    isSavingPhoneChoice.value = true
    try {
      const saved = await rememberMobileOnboarding(current => withMobileOnboardingState(current, { path: 'this_phone', completedAt: new Date().toISOString() }))
      if (!saved) {
        retryMessage()
        return
      }
      emit('continueHere')
    }
    finally {
      isSavingPhoneChoice.value = false
    }
    return
  }
  if (path === 'desktop_handoff') {
    if (!await sendDesktopLink())
      return
    void rememberMobileOnboarding(current => withMobileOnboardingState(current, { path: 'desktop_handoff' }))
    screen.value = 'desktop_handoff'
    return
  }
  if (vibeAppId.value && savedState.githubSkipped) {
    hasVisitedMcp.value = true
    vibeStep.value = 'mcp'
    if (!codeSyncStatus.value)
      void loadCodeSyncStatus(vibeAppId.value)
  }
  else {
    vibeStep.value = vibeAppId.value ? 'github' : 'workspace'
  }
  screen.value = 'vibe_coded'
}

async function backToChoice() {
  if (savedState.path === 'vibe_coded' && !await rememberMobileOnboarding(current => withMobileOnboardingState(current, { path: null }))) {
    retryMessage()
    return
  }
  screen.value = 'choice'
}

function toggleCustomAppId() {
  if (!editingAppId.value)
    customAppIdInput.value = effectiveAppId.value
  editingAppId.value = !editingAppId.value
}

async function openOrgNameEditor() {
  editingOrgName.value = true
  await nextTick()
  orgNameInputEl.value?.focus()
}

function randomOrgSuffix(): string {
  const bytes = new Uint8Array(2)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

function requestCreateOrganization(name: string) {
  return invokeCapgoApi<{ id: string }>('organization', {
    method: 'POST',
    body: {
      name,
      email: main.auth?.email ?? '',
      estimatedMau: 0,
      startingOut: true,
      intent: 'builder',
      developmentEnvironment: 'hosted_builder',
    },
  })
}

// The catalog cannot index an app until its owner is in the organization store.
// A failed or stale refresh must retry the read without repeating the POST.
async function loadCreatedOrganization(orgId: string): Promise<string> {
  const maxStaleRetries = 2
  for (let attempt = 0; attempt <= maxStaleRetries; attempt++) {
    if (attempt > 0) {
      await new Promise(resolve => setTimeout(resolve, 250 * attempt))
      if (unmounted)
        throw new Error('Created organization load cancelled')
    }
    await organizationStore.fetchOrganizations({ loadImages: false })
    if (unmounted)
      throw new Error('Created organization load cancelled')
    if (selectableOrganizations.value.some(org => org.gid === orgId)) {
      organizationStore.setCurrentOrganization(orgId)
      pendingOrgId.value = null
      return orgId
    }
  }
  throw new Error('Created organization not yet available')
}

async function ensureOrganizationForMobileVibe(): Promise<string | null> {
  if (pendingOrgId.value)
    return loadCreatedOrganization(pendingOrgId.value)

  const existingOrgId = await findEligibleOrganization()
  if (unmounted)
    return null
  if (!existingOrgId && vibeOrgId.value) {
    vibeOrgId.value = null
    retryMessage()
    return null
  }
  if (existingOrgId) {
    vibeOrgId.value = existingOrgId
    organizationStore.setCurrentOrganization(existingOrgId)
    return existingOrgId
  }
  vibeOrgId.value = null

  orgNameError.value = null
  const name = orgName.value.trim()
  if (name.length < 3) {
    editingOrgName.value = true
    orgNameError.value = t('onboarding-company-name-min-length')
    toast.error(t('cannot-create-org'))
    return null
  }
  let { data, error } = await requestCreateOrganization(name)
  if (unmounted)
    return null
  if ((error || !data?.id) && !hasEditedOrgName.value && await getCapgoApiErrorCode(error) === '23505') {
    // A conflict on the untouched default name can mean this user already created it
    // (for example after a lost POST response or in another tab). Reuse it before creating another;
    // if refresh or permission lookup fails, let the error surface so we never create a duplicate.
    await organizationStore.fetchOrganizations({ loadImages: false })
    if (unmounted)
      return null
    const recoveredOrgId = await findEligibleOrganization()
    if (unmounted)
      return null
    if (recoveredOrgId) {
      vibeOrgId.value = recoveredOrgId
      organizationStore.setCurrentOrganization(recoveredOrgId)
      return recoveredOrgId
    }
    const disambiguated = `${name.slice(0, 75).trim()} ${randomOrgSuffix()}`
    const retry = await requestCreateOrganization(disambiguated)
    if (unmounted)
      return null
    if (!retry.error && retry.data?.id) {
      hasEditedOrgName.value = true
      orgNameInput.value = disambiguated
    }
    data = retry.data
    error = retry.error
  }
  if (error || !data?.id) {
    const code = await getCapgoApiErrorCode(error)
    const message = code === '23505' ? t('org-with-this-name-exists') : t('cannot-create-org')
    if (code === '23505') {
      editingOrgName.value = true
      orgNameError.value = message
    }
    toast.error(message)
    return null
  }

  vibeOrgId.value = data.id
  pendingOrgId.value = data.id
  return loadCreatedOrganization(data.id)
}

interface AppCreateSnapshot {
  derived: NonNullable<typeof derivedApp.value>
  baseAppId: string
}

async function createAppForMobileVibe(ownerOrgId: string, snapshot?: AppCreateSnapshot) {
  const derived = snapshot?.derived ?? derivedApp.value
  if (!derived)
    return null

  const baseAppId = snapshot?.baseAppId ?? effectiveAppId.value
  const createInput = {
    ownerOrgId,
    baseAppId,
    appName: derived.appName,
    existingApp: false,
    iosStoreUrl: null,
    androidStoreUrl: null,
    orgName: currentOrgName.value,
    fallbackBaseId: derived.appId,
  }
  let result = await createOnboardingAppWithFallbackIds(capgo, createInput, {
    defaultMessage: t('onboarding-mobile-vibe-create-failed'),
  })

  // Auto-retry once with the first generated suffix when the auto-derived bundle ID is taken.
  if (!result.ok && result.reason === 'conflict' && !editingAppId.value && result.suggestions[0]) {
    result = await createOnboardingAppWithFallbackIds(capgo, {
      ...createInput,
      baseAppId: result.suggestions[0],
    }, {
      defaultMessage: t('onboarding-mobile-vibe-create-failed'),
    })
  }

  if (!result.ok) {
    if (result.reason === 'conflict') {
      editingAppId.value = true
      customAppIdInput.value = result.suggestions[0] ?? baseAppId
      toast.error(t('onboarding-mobile-vibe-appid-taken'))
    }
    else {
      toast.error(result.message || t('onboarding-mobile-vibe-create-failed'))
    }
    return null
  }

  organizationStore.upsertOrganizationApp({
    app_id: result.usedAppId,
    owner_org: ownerOrgId,
    name: result.app.name ?? derived.appName,
    icon_url: result.app.icon_url,
    need_onboarding: result.app.need_onboarding,
    onboarding: result.app.onboarding as OrganizationApp['onboarding'],
  })
  return { appId: result.usedAppId, appName: derived.appName, repository: derived.repository ?? '' }
}

async function setupWorkspaceAndApp() {
  if (!canCreateWorkspace.value)
    return
  isProvisioning.value = true
  try {
    if (lookupFailed.value) {
      await refreshOrganizations()
      return
    }
    if (!vibeAppId.value) {
      if (!pendingOrgId.value && !organizationStore.organizations.length) {
        await refreshOrganizations()
        if (unmounted || lookupFailed.value || vibeAppId.value)
          return
      }
      // Snapshot the previewed app ID before org creation so a disambiguated org suffix or retry cannot mutate it.
      if (!pendingAppSnapshot.value && derivedApp.value)
        pendingAppSnapshot.value = { derived: derivedApp.value, baseAppId: effectiveAppId.value }
      if ((await recordProfileSkippedNameGateIfNeeded(main, organizationStore.hasOrganizations, isCurrentBrowserPhone())) === 'failed') {
        retryMessage()
        return
      }
      if (unmounted)
        return
      const ownerOrgId = await ensureOrganizationForMobileVibe()
      if (unmounted || !ownerOrgId)
        return
      const created = await createAppForMobileVibe(ownerOrgId, pendingAppSnapshot.value ?? undefined)
      if (!created)
        return
      pendingAppSnapshot.value = null

      vibeOrgId.value = ownerOrgId
      vibeAppId.value = created.appId
      vibeAppName.value = created.appName
      vibeRepository.value = created.repository
      pendingAppSave.value = true
      sendOnboardingEvent('onboarding_mobile_vibe_app_created', {
        org_id: ownerOrgId,
        app_id: created.appId,
        has_github_repo_input: Boolean(created.repository),
      })
    }

    const hasGithubRepo = Boolean(vibeRepository.value)
    if (!await rememberMobileOnboarding(current => withMobileOnboardingState(current, {
      path: 'vibe_coded',
      orgId: vibeOrgId.value,
      appId: vibeAppId.value,
      appName: vibeAppName.value,
      repository: vibeRepository.value || null,
      githubSkipped: !hasGithubRepo,
      completedAt: null,
    }))) {
      retryMessage()
      return
    }
    savedState = readMobileOnboardingState(main.user?.onboarding)
    pendingAppSave.value = false
    if (hasGithubRepo) {
      vibeStep.value = 'github'
    }
    else {
      hasVisitedMcp.value = true
      vibeStep.value = 'mcp'
    }
  }
  catch {
    if (!unmounted)
      retryMessage()
  }
  finally {
    isProvisioning.value = false
  }
}

function onCodeSyncLoaded(loaded: CodeSyncStatus | null) {
  codeSyncLoadGeneration++
  codeSyncStatus.value = loaded
  if (loaded?.configured && loaded.repository)
    vibeRepository.value = loaded.repository
  if ((loaded?.configured || savedState.githubSkipped) && !hasVisitedMcp.value) {
    hasVisitedMcp.value = true
    vibeStep.value = 'mcp'
  }
}

function onCodeSyncSaved(saved: CodeSyncStatus) {
  codeSyncLoadGeneration++
  codeSyncStatus.value = saved
  if (saved.repository) {
    vibeRepository.value = saved.repository
    void rememberMobileOnboarding(current => withMobileOnboardingState(current, {
      repository: saved.repository,
      githubSkipped: false,
    }))
  }
  sendOnboardingEvent('onboarding_mobile_vibe_github_connected', {
    org_id: vibeOrgId.value ?? '',
    app_id: vibeAppId.value ?? '',
  })
  hasVisitedMcp.value = true
  vibeStep.value = 'mcp'
}

function onCodeSyncRemoved() {
  codeSyncLoadGeneration++
  codeSyncStatus.value = null
}

async function skipGithubForNow() {
  if (codeSyncBusy.value || savingSkip.value)
    return
  savingSkip.value = true
  const persisted = await rememberMobileOnboarding(current => withMobileOnboardingState(current, { githubSkipped: true }))
  savingSkip.value = false
  if (!persisted) {
    retryMessage()
    return
  }
  savedState = readMobileOnboardingState(main.user?.onboarding)
  sendOnboardingEvent('onboarding_mobile_vibe_github_skipped', {
    org_id: vibeOrgId.value ?? '',
    app_id: vibeAppId.value ?? '',
  })
  hasVisitedMcp.value = true
  vibeStep.value = 'mcp'
}

async function copyPrompt() {
  try {
    await navigator.clipboard.writeText(vibePrompt.value)
    toast.success(t('onboarding-mobile-vibe-prompt-copied'))
    sendOnboardingEvent('onboarding_mobile_vibe_prompt_copied', {
      org_id: vibeOrgId.value ?? '',
      app_id: vibeAppId.value ?? '',
      github_connected: Boolean(codeSyncStatus.value?.configured),
    })
  }
  catch {
    toast.error(t('copy-fail'))
  }
}

async function openCreatedApp() {
  if (!vibeAppId.value || isOpeningApp.value)
    return
  isOpeningApp.value = true
  try {
    if (!await rememberMobileOnboarding(current => withMobileOnboardingState(current, {
      completedAt: new Date().toISOString(),
    }))) {
      retryMessage()
      return
    }
    await router.push(getAppGettingStartedPath(vibeAppId.value))
  }
  finally {
    isOpeningApp.value = false
  }
}
</script>

<template>
  <section ref="scrollSection" data-native-scroll class="onboarding-flow-shell onboarding-flow-app-creation h-full min-h-0 flex-1 overflow-y-auto bg-slate-50 px-4 py-6 sm:px-6 lg:px-8 dark:bg-slate-950" data-test="onboarding-mobile-path">
    <div class="onboarding-flow-content mx-auto w-full max-w-3xl space-y-6">
      <AppOnboardingHeader :title="t('onboarding-welcome-title')" :steps="steps" :current-step-id="currentHeaderStepId" />

      <div class="onboarding-intent-card rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 dark:border-white/15 dark:bg-slate-900/95">
        <div v-if="screen === 'choice'" class="onboarding-intent-card-content space-y-6">
          <div>
            <h2 class="text-2xl font-semibold text-slate-950 dark:text-white">
              {{ t('onboarding-mobile-title') }}
            </h2>
            <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ t('onboarding-mobile-subtitle') }}
            </p>
          </div>
          <div class="grid gap-3">
            <button type="button" :class="cardClass" :disabled="isChoiceBusy" data-test="onboarding-mobile-path-vibe-coded" @click="choose('vibe_coded')">
              <span class="flex items-center gap-2 text-base font-semibold text-slate-950 dark:text-white">
                <IconSparkles class="h-5 w-5 text-primary-500" aria-hidden="true" />
                {{ t('onboarding-mobile-vibe-label') }}
              </span>
              <span class="mt-1 block text-sm font-normal leading-6 text-slate-600 dark:text-slate-300">
                {{ t('onboarding-mobile-vibe-desc') }}
              </span>
            </button>
            <button type="button" :class="cardClass" :disabled="isChoiceBusy" data-test="onboarding-mobile-path-desktop" @click="choose('desktop_handoff')">
              <span class="flex items-center gap-2 text-base font-semibold text-slate-950 dark:text-white">
                <Spinner v-if="isSending" inline class="h-5 w-5 text-primary-500" aria-hidden="true" />
                <IconAppWindow v-else class="h-5 w-5 text-primary-500" aria-hidden="true" />
                {{ t('onboarding-mobile-desktop-label') }}
              </span>
              <span class="mt-1 block text-sm font-normal leading-6 text-slate-600 dark:text-slate-300">
                {{ t('onboarding-mobile-desktop-desc') }}
              </span>
            </button>
          </div>
          <button type="button" class="d-btn d-btn-ghost d-btn-sm px-0 text-sm font-medium text-slate-500 hover:bg-transparent hover:text-slate-950 dark:text-slate-400 dark:hover:text-white" :disabled="isChoiceBusy" data-test="onboarding-mobile-path-this-phone" @click="choose('this_phone')">
            <Spinner v-if="isSavingPhoneChoice" inline class="h-4 w-4" aria-hidden="true" />
            {{ t('onboarding-mobile-continue-here') }}
          </button>
        </div>

        <div v-else-if="screen === 'desktop_handoff'" class="onboarding-intent-card-content space-y-6" data-test="onboarding-mobile-desktop-sent">
          <div>
            <span class="flex h-11 w-11 items-center justify-center rounded-xl bg-primary-500/10 text-primary-500 dark:bg-primary-500/25 dark:text-slate-300">
              <IconMailCheck class="h-6 w-6" aria-hidden="true" />
            </span>
            <h2 class="mt-4 text-2xl font-semibold text-slate-950 dark:text-white">
              {{ t('onboarding-mobile-desktop-sent-title') }}
            </h2>
            <p class="mt-2 break-words text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ t('onboarding-mobile-desktop-sent-desc', { email }) }}
            </p>
            <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ t('onboarding-mobile-desktop-sent-hint') }}
            </p>
          </div>
          <div class="flex flex-col gap-3">
            <button type="button" class="d-btn min-h-12" :class="onboardingSecondaryButtonClass" :disabled="isSending" data-test="onboarding-mobile-desktop-resend" @click="sendDesktopLink().then(sent => sent && toast.success(t('onboarding-mobile-email-resent')))">
              <Spinner v-if="isSending" inline class="h-4 w-4" aria-hidden="true" />
              {{ t('onboarding-mobile-resend') }}
            </button>
            <button type="button" class="d-btn min-h-12" :class="onboardingSecondaryButtonClass" :disabled="isSending" data-test="onboarding-mobile-desktop-switch-vibe" @click="choose('vibe_coded')">
              <IconSparkles class="h-4 w-4 text-primary-500" aria-hidden="true" />
              {{ t('onboarding-mobile-desktop-switch-vibe') }}
            </button>
            <button type="button" class="d-btn d-btn-ghost d-btn-sm text-sm font-medium text-slate-500 dark:text-slate-400" @click="screen = 'choice'">
              <IconArrowLeft class="h-4 w-4" aria-hidden="true" />
              {{ t('button-back') }}
            </button>
          </div>
        </div>

        <!-- Step 1: Create organization + app so MCP OAuth and Cloud Terminal Code Sync work -->
        <form v-else-if="vibeStep === 'workspace'" class="onboarding-intent-card-content space-y-6" data-test="onboarding-mobile-vibe-workspace" @submit.prevent="setupWorkspaceAndApp">
          <div>
            <h2 class="text-2xl font-semibold text-slate-950 dark:text-white">
              {{ t('onboarding-mobile-vibe-workspace-title') }}
            </h2>
            <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ t('onboarding-mobile-vibe-workspace-subtitle') }}
            </p>
          </div>

          <div :inert="isProvisioning || pendingAppSave" class="space-y-4">
            <label class="grid gap-1.5 text-sm font-medium text-slate-900 dark:text-slate-100">
              <span>{{ t('onboarding-mobile-vibe-repo-or-name-label') }}</span>
              <input
                v-model="repoOrAppInput"
                type="text"
                required
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                :placeholder="t('onboarding-mobile-vibe-repo-or-name-placeholder')"
                class="d-input d-input-bordered w-full"
                data-test="onboarding-mobile-vibe-repo-input"
              >
              <span class="text-xs font-normal text-slate-500 dark:text-slate-400">
                {{ t('onboarding-mobile-vibe-repo-or-name-hint') }}
              </span>
            </label>

            <div v-if="derivedApp" class="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600 dark:border-white/10 dark:bg-slate-950/70 dark:text-slate-300">
              <div class="flex items-center justify-between gap-2">
                <span class="truncate">
                  {{ t('onboarding-mobile-vibe-derived-appid') }}
                  <code class="font-semibold text-slate-900 dark:text-white">{{ effectiveAppId }}</code>
                </span>
                <button
                  type="button"
                  class="shrink-0 font-medium text-primary-500 hover:underline dark:text-primary-400"
                  :aria-label="editingAppId ? t('onboarding-mobile-vibe-use-default-appid') : `${t('edit')} ${t('onboarding-mobile-vibe-derived-appid').replace(/:$/, '')}`"
                  data-test="onboarding-mobile-vibe-edit-appid"
                  @click="toggleCustomAppId"
                >
                  {{ editingAppId ? t('onboarding-mobile-vibe-use-default-appid') : t('edit') }}
                </button>
              </div>
              <div v-if="editingAppId" class="mt-2">
                <label for="onboarding-mobile-vibe-custom-appid" class="sr-only">
                  {{ t('onboarding-mobile-vibe-derived-appid') }}
                </label>
                <input
                  id="onboarding-mobile-vibe-custom-appid"
                  v-model="customAppIdInput"
                  type="text"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck="false"
                  placeholder="com.example.myapp"
                  class="d-input d-input-bordered d-input-sm w-full font-mono"
                  data-test="onboarding-mobile-vibe-custom-appid"
                >
                <p v-if="customAppIdInput && !isEffectiveAppIdValid" class="mt-1 text-rose-600 dark:text-rose-400">
                  {{ t('onboarding-mobile-vibe-appid-invalid') }}
                </p>
              </div>
            </div>

            <div v-if="!vibeOrgId && !showOrgNameInput" class="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600 dark:border-white/10 dark:bg-slate-950/70 dark:text-slate-300" data-test="onboarding-mobile-vibe-org-summary">
              <div class="flex items-center justify-between gap-2">
                <span class="truncate">
                  {{ t('onboarding-mobile-vibe-org-label') }}:
                  <strong class="font-semibold text-slate-900 dark:text-white">{{ orgName }}</strong>
                </span>
                <button
                  type="button"
                  class="shrink-0 font-medium text-primary-500 hover:underline dark:text-primary-400"
                  :aria-label="`${t('edit')} ${t('onboarding-mobile-vibe-org-label')}`"
                  data-test="onboarding-mobile-vibe-edit-org"
                  @click="openOrgNameEditor"
                >
                  {{ t('edit') }}
                </button>
              </div>
            </div>

            <div v-else-if="showOrgNameInput" class="grid gap-1.5 text-sm font-medium text-slate-900 dark:text-slate-100">
              <label for="onboarding-mobile-vibe-org-input">
                {{ t('onboarding-mobile-vibe-org-label') }}
              </label>
              <input
                id="onboarding-mobile-vibe-org-input"
                ref="orgNameInputEl"
                v-model="orgName"
                type="text"
                required
                minlength="3"
                :aria-invalid="Boolean(visibleOrgNameError) || undefined"
                :aria-describedby="visibleOrgNameError ? 'onboarding-mobile-vibe-org-error' : undefined"
                class="d-input d-input-bordered w-full"
                data-test="onboarding-mobile-vibe-org-input"
              >
              <p v-if="visibleOrgNameError" id="onboarding-mobile-vibe-org-error" class="text-xs font-normal text-rose-600 dark:text-rose-400" data-test="onboarding-mobile-vibe-org-error">
                {{ visibleOrgNameError }}
              </p>
              <p v-else class="text-xs font-normal text-slate-500 dark:text-slate-400">
                {{ t('onboarding-mobile-vibe-org-hint') }}
              </p>
            </div>
          </div>

          <div class="onboarding-details-actions flex flex-col gap-3 border-t border-slate-200 pt-4 max-sm:bg-white dark:border-white/15 max-sm:dark:bg-slate-900">
            <button
              type="submit"
              class="d-btn min-h-12 w-full"
              :class="onboardingPrimaryButtonClass"
              :disabled="!canCreateWorkspace"
              :formnovalidate="lookupFailed || pendingAppSave"
              data-test="onboarding-mobile-vibe-create-workspace"
            >
              <Spinner v-if="isProvisioning" inline class="h-4 w-4" aria-hidden="true" />
              {{ pendingAppSave || pendingOrgId || lookupFailed ? t('retry') : t('continue') }}
              <IconArrowRight v-if="!isProvisioning" class="h-4 w-4" aria-hidden="true" />
            </button>
            <button type="button" class="d-btn d-btn-ghost d-btn-sm text-sm font-medium text-slate-500 dark:text-slate-400" :disabled="isProvisioning || pendingAppSave" @click="backToChoice">
              <IconArrowLeft class="h-4 w-4" aria-hidden="true" />
              {{ t('button-back') }}
            </button>
          </div>
        </form>

        <!-- Step 2: Connect GitHub repository so the Cloud Terminal can pull and build without a computer -->
        <div v-else-if="vibeStep === 'github' && vibeAppId" class="onboarding-intent-card-content space-y-5" data-test="onboarding-mobile-vibe-github">
          <div>
            <div class="mb-2 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
              <IconCheck class="h-3.5 w-3.5" aria-hidden="true" />
              <span>{{ vibeAppName || vibeAppId }}</span>
            </div>
            <h2 class="text-2xl font-semibold text-slate-950 dark:text-white">
              {{ t('onboarding-mobile-vibe-github-title') }}
            </h2>
            <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ t('onboarding-mobile-vibe-github-subtitle') }}
            </p>
          </div>

          <div class="flex flex-col gap-2">
            <button
              v-if="codeSyncStatus?.configured"
              type="button"
              class="d-btn min-h-12 w-full"
              :class="onboardingPrimaryButtonClass"
              :disabled="codeSyncBusy || savingSkip"
              data-test="onboarding-mobile-vibe-github-next"
              @click="hasVisitedMcp = true; vibeStep = 'mcp'"
            >
              {{ t('continue') }}
              <IconArrowRight class="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              :class="codeSyncStatus?.configured ? 'd-btn d-btn-ghost d-btn-sm text-sm font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white' : ['d-btn min-h-11 w-full', onboardingSecondaryButtonClass]"
              :disabled="codeSyncBusy || savingSkip"
              data-test="onboarding-mobile-vibe-skip-github"
              @click="skipGithubForNow"
            >
              {{ t('onboarding-mobile-vibe-skip-github') }}
            </button>
          </div>

          <div :inert="savingSkip" class="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-white/10 dark:bg-slate-950/60">
            <CodeSyncSettings
              :app-id="vibeAppId"
              :initial-repository="vibeRepository"
              embedded
              hide-header
              :submit-label="t('onboarding-mobile-vibe-connect-github')"
              @busy="codeSyncBusy = $event"
              @loaded="onCodeSyncLoaded"
              @saved="onCodeSyncSaved"
              @removed="onCodeSyncRemoved"
            />
          </div>
        </div>

        <!-- Step 3: Connect hosted MCP (org already exists!) and hand off tailored Cloud Terminal prompt -->
        <div v-else class="onboarding-intent-card-content space-y-6" data-test="onboarding-mobile-vibe-coded">
          <div>
            <h2 class="text-2xl font-semibold text-slate-950 dark:text-white">
              {{ t('onboarding-mobile-vibe-title') }}
            </h2>
            <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ t('onboarding-mobile-vibe-subtitle') }}
            </p>
          </div>

          <div v-if="vibeAppId" class="flex flex-wrap gap-2 text-xs" data-test="onboarding-mobile-vibe-ready-summary">
            <span class="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-medium text-emerald-700 dark:text-emerald-300">
              <IconCheck class="h-3.5 w-3.5" aria-hidden="true" />
              {{ vibeAppId }}
            </span>
            <span
              v-if="codeSyncStatus?.configured && codeSyncStatus.repository"
              class="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-medium text-emerald-700 dark:text-emerald-300"
            >
              <IconGitBranch class="h-3.5 w-3.5" aria-hidden="true" />
              {{ codeSyncStatus.repository }}
            </span>
            <button
              v-else
              type="button"
              class="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 font-medium text-amber-700 hover:underline dark:text-amber-300"
              data-test="onboarding-mobile-vibe-connect-github-pill"
              @click="vibeStep = 'github'"
            >
              <IconGitBranch class="h-3.5 w-3.5" aria-hidden="true" />
              {{ t('onboarding-mobile-vibe-github-not-connected') }}
            </button>
          </div>

          <ol class="space-y-4 text-sm leading-6 text-slate-700 dark:text-slate-200">
            <li class="space-y-3">
              <span class="block">
                <span class="font-semibold text-slate-950 dark:text-white">1. {{ t('onboarding-mobile-vibe-step-connector') }}</span>
                <span class="block text-slate-600 dark:text-slate-300">{{ t('onboarding-mobile-vibe-step-connector-desc') }}</span>
                <span class="mt-1 block text-xs text-slate-500 dark:text-slate-400">{{ t('onboarding-mobile-vibe-connector-browser-note') }}</span>
              </span>
              <McpConnectCard />
            </li>
            <li class="space-y-3">
              <span class="block">
                <span class="font-semibold text-slate-950 dark:text-white">2. {{ t('onboarding-mobile-vibe-step-ask') }}</span>
                <span class="block text-slate-600 dark:text-slate-300">{{ t('onboarding-mobile-vibe-step-ask-desc') }}</span>
              </span>
              <blockquote class="rounded-xl border border-slate-200 bg-slate-50 p-4 text-slate-800 dark:border-white/15 dark:bg-slate-950 dark:text-slate-100" data-test="onboarding-mobile-vibe-prompt-text">
                {{ vibePrompt }}
              </blockquote>
              <button type="button" class="d-btn min-h-12 w-full" :class="onboardingPrimaryButtonClass" data-test="onboarding-mobile-vibe-copy-prompt" @click="copyPrompt">
                <IconClipboard class="h-4 w-4" aria-hidden="true" />
                {{ t('onboarding-mobile-vibe-copy-prompt') }}
              </button>
            </li>
          </ol>

          <div class="flex flex-col gap-2 border-t border-slate-200 pt-4 dark:border-white/15">
            <button
              v-if="vibeAppId"
              type="button"
              class="d-btn min-h-12 w-full"
              :class="onboardingSecondaryButtonClass"
              :disabled="isOpeningApp"
              data-test="onboarding-mobile-vibe-open-app"
              @click="openCreatedApp"
            >
              <Spinner v-if="isOpeningApp" inline class="h-4 w-4" aria-hidden="true" />
              {{ t('onboarding-mobile-vibe-open-app') }}
            </button>
            <button type="button" class="d-btn d-btn-ghost d-btn-sm text-sm font-medium text-slate-500 dark:text-slate-400" @click="vibeStep = 'github'">
              <IconArrowLeft class="h-4 w-4" aria-hidden="true" />
              {{ t('onboarding-mobile-vibe-edit-github') }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
