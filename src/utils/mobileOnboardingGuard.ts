function hasNonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * Keeps a phone user who is mid-way through the zero-computer flow on `/onboarding/app`
 * across tab reloads (for example when switching to GitHub to generate a token), until they
 * explicitly open their app or finish the mobile onboarding flow.
 */
export function shouldKeepMobileVibeOnboardingOnAppPage(onboarding: unknown, path: string): boolean {
  if (path !== '/onboarding/app')
    return false
  if (!onboarding || typeof onboarding !== 'object' || Array.isArray(onboarding))
    return false
  const record = onboarding as Record<string, unknown>
  return record.mobile_path === 'vibe_coded' && !hasNonEmptyString(record.mobile_path_completed_at)
}
