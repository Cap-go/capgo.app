export type OnboardingChannelStage
  = | 'channel-routing'
    | 'channel-self-assign'
    | 'channel-console-assign'
    | 'channel-create'
    | 'channel-select'

export type OnboardingChannelEvent
  = | 'onboarding_channel_animation_completed'
    | 'onboarding_channel_animation_interrupted'
    | 'onboarding_channel_animation_replayed'
    | 'onboarding_channel_animation_skipped'
    | 'onboarding_channel_animation_started'
    | 'onboarding_channel_animation_unavailable'
    | 'onboarding_channel_create_blocked'
    | 'onboarding_channel_create_continued'
    | 'onboarding_channel_create_existing_detected'
    | 'onboarding_channel_create_failed'
    | 'onboarding_channel_create_initialization_started'
    | 'onboarding_channel_create_loaded'
    | 'onboarding_channel_create_submitted'
    | 'onboarding_channel_create_succeeded'
    | 'onboarding_channel_flow_closed'
    | 'onboarding_channel_flow_opened'
    | 'onboarding_channel_name_entered'
    | 'onboarding_channel_name_suggestion_selected'
    | 'onboarding_channel_name_validation_failed'
    | 'onboarding_channel_reduced_motion_shown'
    | 'onboarding_channel_select_changed'
    | 'onboarding_channel_select_continued'
    | 'onboarding_channel_select_failed'
    | 'onboarding_channel_select_submitted'
    | 'onboarding_channel_self_assign_toggled'
    | 'onboarding_channel_stage_backed'
    | 'onboarding_channel_stage_continued'
    | 'onboarding_channel_stage_viewed'

export interface OnboardingChannelEventProperties {
  allow_device_self_set?: boolean
  animation_duration_ms?: number
  animation_elapsed_ms?: number
  animation_progress_percent?: number
  animation_run_index?: number
  animation_trigger?: 'automatic' | 'replay'
  channel_count?: number
  channel_name_length?: number
  channel_name_source?: 'manual' | 'suggestion'
  channel_flow_origin?: 'onboarding' | 'todo_list'
  channel_stage: OnboardingChannelStage
  created_in_onboarding?: boolean
  exit_action?: 'back' | 'continue' | 'unmounted'
  failure_phase?: 'channel_insert' | 'existing_channel_lookup' | 'initialization'
  failure_reason?: 'initializing' | 'insert_failed' | 'load_failed' | 'missing_identity' | 'name_invalid' | 'name_required' | 'name_taken' | 'permission_denied' | 'request_failed' | 'submitting' | 'timeline_unavailable'
  found_existing_channel?: boolean
  flow_exit_action?: 'closed' | 'completed'
  had_completed_animation?: boolean
  kept_default_selection?: boolean
  navigation_direction?: 'backward' | 'forward'
  next_channel_stage?: OnboardingChannelStage | 'setup' | 'install'
  permission_state?: 'denied' | 'granted' | 'not_checked'
  reduced_motion?: boolean
  replay_count?: number
  selected_channel?: AnalyticsChannelName
  selected_suggestion?: 'beta' | 'development' | 'production'
  selection_change_count?: number
  watch_duration_ms?: number
}

const DEFAULT_CHANNEL_NAMES = ['production', 'beta', 'dev'] as const
type AnalyticsChannelName = typeof DEFAULT_CHANNEL_NAMES[number] | 'custom'

// Custom channel names are user content: only the default names reach analytics.
export function analyticsChannelName(name: string): AnalyticsChannelName {
  return (DEFAULT_CHANNEL_NAMES as readonly string[]).includes(name) ? name as AnalyticsChannelName : 'custom'
}

export function withOnboardingChannelOrigin(
  properties: OnboardingChannelEventProperties,
  origin = properties.channel_flow_origin ?? 'onboarding',
): OnboardingChannelEventProperties {
  return { ...properties, channel_flow_origin: origin }
}
