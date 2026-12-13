import type { OnboardingChannelEvent, OnboardingChannelEventProperties, OnboardingChannelStage } from '~/utils/onboardingChannelAnalytics'
import { sendOnboardingEvent } from '~/services/onboardingTracking'

export const PROFILE_ONBOARDING_ANALYTICS_VERSION = 6
export const ONBOARDING_ANALYTICS_VERSION = 4
export const WEBNATIVE_PUBLISH_INTENT_ANALYTICS_VERSION = '5.A'
export const WEBNATIVE_DEVELOPMENT_ENVIRONMENT_ANALYTICS_VERSION = '5.C'
export const NEW_CHANNEL_ANALYTICS_VERSION = '5.E'
export const NEW_CHANNEL_DEVELOPMENT_ENVIRONMENT_ANALYTICS_VERSION = '5.F'
export const NEW_CHANNEL_PUBLISH_INTENT_ANALYTICS_VERSION = '5.G'
export type OnboardingAnalyticsVersion
  = | typeof PROFILE_ONBOARDING_ANALYTICS_VERSION
    | typeof ONBOARDING_ANALYTICS_VERSION
    | typeof WEBNATIVE_PUBLISH_INTENT_ANALYTICS_VERSION
    | typeof WEBNATIVE_DEVELOPMENT_ENVIRONMENT_ANALYTICS_VERSION
    | typeof NEW_CHANNEL_ANALYTICS_VERSION
    | typeof NEW_CHANNEL_DEVELOPMENT_ENVIRONMENT_ANALYTICS_VERSION
    | typeof NEW_CHANNEL_PUBLISH_INTENT_ANALYTICS_VERSION

export type OnboardingAnalyticsFlow = 'pre_org' | 'existing_org'
export type OnboardingAnalyticsStep = 'name' | 'welcome' | 'intent' | 'publish_app_question' | 'details' | 'app_name' | 'app_id' | 'app_icon' | 'organization' | 'choice' | 'channel' | 'install' | 'setup'
export type OnboardingCopyEvent = 'onboarding_ai_instructions_copied' | 'onboarding_cli_command_copied'
export type OnboardingDevelopmentEnvironment = 'hosted_builder' | 'ai_assistant' | 'hand_coded' | 'other' | 'local_project' | 'exploring' | 'skipped'
export type OnboardingIntent = 'ota' | 'builder' | 'both' | 'exploring' | 'publish'
export type OnboardingInteractionEvent
  = | OnboardingChannelEvent
    | 'onboarding_profile_saved'
    | 'onboarding_profile_save_failed'
    | 'onboarding_development_environment_selected'
    | 'onboarding_builder_method_selected'
    | 'onboarding_organization_import_opened'
    | 'onboarding_organization_import_submitted'
    | 'onboarding_organization_import_succeeded'
    | 'onboarding_organization_import_failed'
    | 'onboarding_organization_invite_viewed'
    | 'onboarding_organization_invite_opened'
    | 'onboarding_organization_invite_succeeded'
    | 'onboarding_organization_invite_continued'
    | 'onboarding_technical_invite_opened'
    | 'onboarding_technical_invite_succeeded'
    | 'onboarding_webnative_continue_with_capgo'
    | 'onboarding_webnative_recommendation_clicked'
export type OnboardingDetailsEvent
  = | 'onboarding_first_name_entered'
    | 'onboarding_last_name_entered'
    | 'onboarding_company_name_entered'
    | 'onboarding_app_creation_failed'
    | 'onboarding_app_creation_started'
    | 'onboarding_app_creation_succeeded'
    | 'onboarding_app_icon_import_selected'
    | 'onboarding_app_icon_removed'
    | 'onboarding_app_id_entered'
    | 'onboarding_app_id_help_opened'
    | 'onboarding_app_id_suggestion_selected'
    | 'onboarding_app_icon_picked'
    | 'onboarding_app_icon_picker_closed_without_selection'
    | 'onboarding_app_icon_picker_open_failed'
    | 'onboarding_app_icon_picker_opened'
    | 'onboarding_app_icon_upload_failed'
    | 'onboarding_app_icon_uploaded'
    | 'onboarding_app_id_advanced_hidden'
    | 'onboarding_app_id_advanced_shown'
    | 'onboarding_app_name_entered'
    | 'onboarding_store_import_failed'
    | 'onboarding_store_import_hidden'
    | 'onboarding_store_import_shown'
    | 'onboarding_store_import_submitted'
    | 'onboarding_store_import_succeeded'
    | 'onboarding_store_icon_import_failed'
    | 'onboarding_store_icon_import_hidden'
    | 'onboarding_store_icon_import_shown'
    | 'onboarding_store_icon_import_submitted'
    | 'onboarding_store_icon_import_succeeded'
    | 'onboarding_store_icon_url_entered'
    | 'onboarding_store_url_entered'

type AnalyticsPrimitive = string | number | boolean
type AnalyticsProperties = Record<string, AnalyticsPrimitive>
type CaptureEvent = (name: string, apiHost: string, properties?: AnalyticsProperties) => void

const captureOnboardingEvent: CaptureEvent = (name, _apiHost, properties) => {
  sendOnboardingEvent(name, properties)
}

interface OnboardingResumeCandidate {
  lastRunId?: string
  onboardingAttemptId?: string
  savedStep: OnboardingAnalyticsStep
  steps: readonly OnboardingAnalyticsStep[]
}

interface CreateOnboardingTelemetryIdentityOptions {
  capture?: CaptureEvent
  // A handoff retains the run; a resumed visit omits runId to start a new run
  // within the same saved attempt.
  continueFrom?: { attemptId: string, runId?: string } | null
  flow: OnboardingAnalyticsFlow
  idFactory?: () => string
  onboardingVersion?: () => OnboardingAnalyticsVersion
  apiHost: string
}

export interface OnboardingStepCompletionProperties {
  appId?: string
  appName?: string
  developmentEnvironment?: OnboardingDevelopmentEnvironment
  intent?: OnboardingIntent
  nextStep?: OnboardingAnalyticsStep
  storeImportUsed?: boolean
}

export interface CaptureStandaloneOnboardingEventOptions {
  apiHost: string
  capture?: CaptureEvent
  details?: OnboardingDetailsEventProperties | OnboardingInteractionProperties
  flow: OnboardingAnalyticsFlow
  name: OnboardingDetailsEvent | OnboardingInteractionEvent
  onboardingAttemptId: string
  onboardingRunId: string
  onboardingVersion?: OnboardingAnalyticsVersion
  resumed?: boolean
  step: OnboardingAnalyticsStep
  steps?: readonly OnboardingAnalyticsStep[]
}

export interface OnboardingDetailsEventProperties {
  app_id_source?: 'generated' | 'manual' | 'store'
  failure_reason?: 'conflict' | 'all_conflicts' | 'request_error'
  field_length?: number
  has_icon?: boolean
  icon_source?: 'file' | 'none' | 'store'
  used_fallback?: boolean
}

export function resolveOnboardingAppIconSource(options: {
  canUseStoreImportPreview: boolean
  hasSelectedIconFile: boolean
  localIconPreview: string
}): NonNullable<OnboardingDetailsEventProperties['icon_source']> {
  if (options.hasSelectedIconFile || options.localIconPreview.startsWith('data:image/'))
    return 'file'
  if (options.canUseStoreImportPreview)
    return 'store'
  return 'none'
}

export type OnboardingInteractionProperties = Partial<OnboardingChannelEventProperties> & {
  app_id?: string
  development_environment?: OnboardingDevelopmentEnvironment
  existing_app?: boolean
  invitation_count?: number
  intent?: OnboardingIntent
  method?: 'ai' | 'terminal'
  starting_out?: boolean
}

export interface OnboardingCopyEventProperties {
  app_id?: string
  existing_app?: boolean
  intent?: OnboardingIntent
  org_id?: string
  setup_command: 'builder' | 'ota'
  /**
   * Where the copy happened: the AI prompt's first-task buttons or the card shown on later tasks,
   * or the CLI command shown first on the manual setup.
   */
  placement?: 'start' | 'checklist' | 'manual_start'
}

export type OnboardingDetailsField = 'first_name' | 'last_name' | 'company_name' | 'app_id' | 'app_name' | 'icon_store_url' | 'store_url'

export function createOnboardingDetailsFieldDebouncer(
  emit: (
    name: OnboardingDetailsEvent,
    step: OnboardingAnalyticsStep,
    properties: OnboardingDetailsEventProperties,
  ) => void,
  delayMs = 1_000,
) {
  const timers = new Map<OnboardingDetailsField, ReturnType<typeof setTimeout>>()
  const pending = new Map<OnboardingDetailsField, {
    name: OnboardingDetailsEvent
    properties: OnboardingDetailsEventProperties
    step: OnboardingAnalyticsStep
  }>()

  function schedule(
    name: OnboardingDetailsEvent,
    field: OnboardingDetailsField,
    step: OnboardingAnalyticsStep,
    value: string,
  ) {
    const activeTimer = timers.get(field)
    if (activeTimer)
      clearTimeout(activeTimer)

    const normalizedValue = value.trim()
    if (!normalizedValue) {
      timers.delete(field)
      pending.delete(field)
      return
    }

    const event = { name, step, properties: { field_length: normalizedValue.length } }
    pending.set(field, event)
    timers.set(field, setTimeout(() => {
      timers.delete(field)
      pending.delete(field)
      try {
        emit(event.name, event.step, event.properties)
      }
      catch {
        // Analytics must never interrupt onboarding.
      }
    }, delayMs))
  }

  function dispose() {
    const eventsToFlush = [...pending.values()]
    for (const timer of timers.values())
      clearTimeout(timer)
    timers.clear()
    pending.clear()
    for (const event of eventsToFlush) {
      try {
        emit(event.name, event.step, event.properties)
      }
      catch {
        // Analytics must never interrupt onboarding or unmount cleanup.
      }
    }
  }

  return { dispose, schedule }
}

function copyDefinedProperties(
  target: AnalyticsProperties,
  details: OnboardingDetailsEventProperties | OnboardingInteractionProperties | undefined,
) {
  if (!details)
    return
  for (const [key, value] of Object.entries(details)) {
    if (value !== undefined)
      target[key] = value
  }
}

/**
 * Emits an onboarding event even when funnel progression tracking is disabled
 * (e.g. `?showChecklist=1` or already-completed onboarding revisits).
 */
export function captureStandaloneOnboardingEvent(options: CaptureStandaloneOnboardingEventOptions): AnalyticsProperties {
  const capture = options.capture ?? captureOnboardingEvent
  const stepIndex = options.steps ? options.steps.indexOf(options.step) : -1
  const properties: AnalyticsProperties = {
    flow: options.flow,
    onboarding_attempt_id: options.onboardingAttemptId,
    onboarding_run_id: options.onboardingRunId,
    onboarding_version: options.onboardingVersion ?? ONBOARDING_ANALYTICS_VERSION,
    resumed: options.resumed ?? false,
    step: options.step,
  }
  if (options.steps && stepIndex >= 0) {
    properties.step_index = stepIndex
    properties.total_steps = options.steps.length
  }
  copyDefinedProperties(properties, options.details)

  try {
    capture(options.name, options.apiHost, properties)
  }
  catch {
    // Analytics must never interrupt onboarding.
  }
  return properties
}

export function createOnboardingTelemetryIdentity(options: CreateOnboardingTelemetryIdentityOptions) {
  const capture = options.capture ?? captureOnboardingEvent
  const idFactory = options.idFactory ?? (() => crypto.randomUUID())
  const initialAttemptId = options.continueFrom?.attemptId ?? idFactory()
  const onboardingRunId = options.continueFrom?.runId ?? `ir_${idFactory()}`
  let activeAttemptId = initialAttemptId
  let candidate: OnboardingResumeCandidate | undefined
  const recorded = { decision: false, dialog: false }

  function safelyCapture(name: string, properties: AnalyticsProperties) {
    try {
      capture(name, options.apiHost, properties)
    }
    catch {
      // Analytics must never interrupt onboarding.
    }
  }

  function resumeProperties(resumeCandidate: OnboardingResumeCandidate): AnalyticsProperties {
    return {
      flow: options.flow,
      onboarding_attempt_id: activeAttemptId,
      onboarding_run_id: onboardingRunId,
      onboarding_version: options.onboardingVersion?.() ?? ONBOARDING_ANALYTICS_VERSION,
      ...(resumeCandidate.onboardingAttemptId ? { resume_onboarding_attempt_id: resumeCandidate.onboardingAttemptId } : {}),
      ...(resumeCandidate.lastRunId ? { resumed_from_run_id: resumeCandidate.lastRunId } : {}),
      saved_step: resumeCandidate.savedStep,
      step_index: resumeCandidate.steps.indexOf(resumeCandidate.savedStep),
      total_steps: resumeCandidate.steps.length,
    }
  }

  function recordResumeDialogViewed() {
    if (recorded.dialog || recorded.decision || !candidate)
      return
    recorded.dialog = true
    safelyCapture('onboarding_resume_dialog_viewed', resumeProperties(candidate))
  }

  function recordDecision(name: string, continueSavedAttempt: boolean, details: AnalyticsProperties = {}) {
    if (recorded.decision || !candidate)
      return
    recorded.decision = true
    const previousAttemptId = activeAttemptId
    if (continueSavedAttempt && candidate.onboardingAttemptId)
      activeAttemptId = candidate.onboardingAttemptId

    const properties = { ...resumeProperties(candidate), ...details }
    if (activeAttemptId !== previousAttemptId)
      properties.initial_onboarding_attempt_id = initialAttemptId
    safelyCapture(name, properties)
  }

  return {
    get attemptId() { return activeAttemptId },
    get runId() { return onboardingRunId },
    getProgressMetadata: () => ({ onboardingAttemptId: activeAttemptId, lastRunId: onboardingRunId }),
    prepareResumeCandidate(next: OnboardingResumeCandidate) {
      candidate = next
    },
    recordResumeContinued: () => recordDecision('onboarding_resume_continued', true),
    recordResumeDialogSkipped: (channelStage: OnboardingChannelStage) => recordDecision('onboarding_resume_dialog_skipped', true, { channel_stage: channelStage }),
    recordResumeDialogViewed,
    recordResumeRestarted: () => recordDecision('onboarding_resume_restarted', false),
  }
}

interface CreateOnboardingProgressTrackerOptions {
  capture?: CaptureEvent
  flow: OnboardingAnalyticsFlow
  now?: () => number
  onboardingAttemptId: string
  onboardingRunId: string
  onboardingVersion?: () => OnboardingAnalyticsVersion
  resumed: boolean
  steps: readonly OnboardingAnalyticsStep[]
  apiHost: string
}

export function createOnboardingProgressTracker(options: CreateOnboardingProgressTrackerOptions) {
  const capture = options.capture ?? captureOnboardingEvent
  const now = options.now ?? Date.now
  let activeStep: OnboardingAnalyticsStep | null = null
  let activePreviousStep: OnboardingAnalyticsStep | null = null
  let activeStepViewedAt = 0
  let activeStepCompleted = false
  let hiddenAt: number | null = null

  function sharedProperties(step: OnboardingAnalyticsStep): AnalyticsProperties | null {
    const stepIndex = options.steps.indexOf(step)
    if (stepIndex < 0)
      return null

    return {
      flow: options.flow,
      onboarding_attempt_id: options.onboardingAttemptId,
      onboarding_run_id: options.onboardingRunId,
      onboarding_version: options.onboardingVersion?.() ?? ONBOARDING_ANALYTICS_VERSION,
      resumed: options.resumed,
      step,
      step_index: stepIndex,
      total_steps: options.steps.length,
    }
  }

  function safelyCapture(name: string, properties: AnalyticsProperties) {
    try {
      capture(name, options.apiHost, properties)
    }
    catch {
      // Analytics must never interrupt onboarding.
    }
  }

  function viewStep(step: OnboardingAnalyticsStep, previousStep?: OnboardingAnalyticsStep) {
    const properties = sharedProperties(step)
    if (!properties)
      return

    activeStep = step
    activePreviousStep = previousStep ?? null
    activeStepViewedAt = now()
    activeStepCompleted = false
    hiddenAt = null

    if (previousStep)
      properties.previous_step = previousStep

    safelyCapture('onboarding_step_viewed', properties)
  }

  function trackVisibilityChange(visibilityState: 'hidden' | 'visible', occurredAt = now()) {
    if (!activeStep || activeStep === 'setup') {
      hiddenAt = null
      return
    }

    let hiddenDurationMs: number | null = null
    if (visibilityState === 'hidden') {
      if (hiddenAt !== null)
        return
      hiddenAt = occurredAt
    }
    else {
      if (hiddenAt === null)
        return
      hiddenDurationMs = Math.max(0, Math.floor(occurredAt - hiddenAt))
      hiddenAt = null
    }

    const properties = sharedProperties(activeStep)
    if (!properties)
      return

    properties.visibility_state = visibilityState
    if (hiddenDurationMs !== null)
      properties.hidden_duration_ms = hiddenDurationMs

    safelyCapture('onboarding_visibility_changed', properties)
  }

  function completeStep(step: OnboardingAnalyticsStep, completion: OnboardingStepCompletionProperties = {}) {
    if (activeStep !== step || activeStepCompleted)
      return

    const properties = sharedProperties(step)
    if (!properties)
      return

    activeStepCompleted = true
    properties.duration_ms = Math.max(0, Math.floor(now() - activeStepViewedAt))

    if (activePreviousStep)
      properties.previous_step = activePreviousStep
    if (completion.nextStep)
      properties.next_step = completion.nextStep
    if (completion.appId)
      properties.app_id = completion.appId
    if (completion.appName)
      properties.app_name = completion.appName
    if (completion.developmentEnvironment)
      properties.development_environment = completion.developmentEnvironment
    if (completion.intent)
      properties.intent = completion.intent
    if (completion.storeImportUsed !== undefined)
      properties.store_import_used = completion.storeImportUsed

    safelyCapture('onboarding_step_completed', properties)
  }

  function trackEvent(
    name: OnboardingDetailsEvent | OnboardingInteractionEvent,
    step: OnboardingAnalyticsStep,
    details: OnboardingDetailsEventProperties | OnboardingInteractionProperties,
  ) {
    const properties = sharedProperties(step)
    if (!properties)
      return

    safelyCapture(name, { ...properties, ...details })
  }

  function trackDetailsEvent(
    name: OnboardingDetailsEvent,
    step: OnboardingAnalyticsStep,
    details: OnboardingDetailsEventProperties = {},
  ) {
    trackEvent(name, step, details)
  }

  function trackStepEvent(
    name: OnboardingInteractionEvent,
    step: OnboardingAnalyticsStep,
    details: OnboardingInteractionProperties = {},
  ) {
    trackEvent(name, step, details)
  }

  function trackCopyEvent(name: OnboardingCopyEvent, details: OnboardingCopyEventProperties) {
    if (!activeStep)
      return null

    const properties = sharedProperties(activeStep)
    if (!properties)
      return null

    const eventProperties: AnalyticsProperties = {
      ...properties,
      setup_command: details.setup_command,
    }
    if (details.app_id)
      eventProperties.app_id = details.app_id
    if (details.existing_app !== undefined)
      eventProperties.existing_app = details.existing_app
    if (details.intent)
      eventProperties.intent = details.intent
    if (details.org_id)
      eventProperties.org_id = details.org_id
    if (details.placement)
      eventProperties.placement = details.placement

    safelyCapture(name, eventProperties)
    return eventProperties
  }

  function trackDashboardExplored(appId?: string) {
    if (!activeStep)
      return

    const properties = sharedProperties(activeStep)
    if (!properties)
      return
    if (appId)
      properties.app_id = appId

    safelyCapture('onboarding_dashboard_explored', properties)
  }

  return {
    completeStep,
    trackCopyEvent,
    trackDashboardExplored,
    trackDetailsEvent,
    trackStepEvent,
    trackVisibilityChange,
    viewStep,
  }
}
