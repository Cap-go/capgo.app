import type { Page } from '@playwright/test'

// The demo identity from supabase/seed.sql; keep browser helpers free of stack startup.
export const DEMO_USER_ID = '6aa76066-55ef-4238-ade6-0b32334a4097'
export const DEMO_USER_EMAIL = 'test@capgo.app'

const LEGACY_CHANNEL_SELF_ROUTE = '**/private/legacy_channel_self'

/**
 * The API worker flags the seeded demo org for the legacy channel_self notice
 * (supabase/seed.sql includes a prod plugin_version 7.0.0 device on com.demo.app
 * with allow_device_self_set channels). Stub the check so its native <dialog>
 * top-layer modal does not cover specs/screenshots or intercept clicks.
 */
export async function suppressLegacyChannelSelfNotice(page: Pick<Page, 'route'>) {
  await page.route(LEGACY_CHANNEL_SELF_ROUTE, route => route.fulfill({ json: { apps: [] } }))
}

/** Same key as src/services/supportUsernamesPrompt.ts; a recent value hides the prompt for a week. */
export async function markSupportPromptShown(page: Page, userId = DEMO_USER_ID) {
  await page.evaluate((id) => {
    localStorage.setItem(`capgo.supportUsernames.lastShown.${id}`, new Date().toISOString())
  }, userId)
}

function isTimeoutError(error: unknown) {
  return error instanceof Error && error.name === 'TimeoutError'
}

export async function dismissSupportPrompt(page: Page) {
  const prompt = page.locator('[data-test="support-usernames-prompt"]')
  // page.login(DEMO_USER_EMAIL) already suppresses the prompt via localStorage.
  // Skip the 4s wait when suppression is active and the modal is not rendered.
  const suppressed = await page.evaluate((id) => {
    return Boolean(localStorage.getItem(`capgo.supportUsernames.lastShown.${id}`))
  }, DEMO_USER_ID).catch(() => false)
  if (suppressed && !(await prompt.isVisible()))
    return
  try {
    await prompt.waitFor({ state: 'visible', timeout: 4000 })
  }
  catch (error) {
    if (isTimeoutError(error))
      return
    throw error
  }
  await prompt.locator('[data-test="support-usernames-remind-later"]').click()
  await prompt.waitFor({ state: 'hidden' })
}
