import type { Json } from '~/types/database.types'
import { replaceUserOnboardingWithRetry, serializeUserOnboardingWrite } from '~/services/userOnboardingWriteQueue'
import {
  applyProfileSkippedNameGateOnboarding,
  hasSkippedInitialOnboardingNameGate,
  shouldRecordProfileSkippedNameGate,
} from '~/utils/onboardingProfile'

interface OnboardingProfileUserStore {
  user?: {
    id?: string | null
    first_name?: string | null
    last_name?: string | null
    created_via_invite?: boolean
    onboarding?: Json
  } | null
}

/**
 * Persists `profile_skipped_name_gate: true` on `users.onboarding` for pre-org
 * phone signups who bypassed `/onboarding/name` (wizard or pending-invite path),
 * so Account Settings later allows saving unrelated changes without forcing names.
 */
export async function recordProfileSkippedNameGateIfNeeded(
  main: OnboardingProfileUserStore,
  hasOrganizations: boolean,
  phoneSkipsNameStep: boolean,
): Promise<void> {
  if (!shouldRecordProfileSkippedNameGate(main.user, hasOrganizations, { phoneSkipsNameStep }))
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
        main.user.onboarding ?? null,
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
