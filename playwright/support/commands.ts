import { test as base, expect } from '@playwright/test'
import { DEMO_USER_EMAIL, DEMO_USER_ID, markSupportPromptShown } from './dismissSupportPrompt'

const CONSOLE_AUTH_STORAGE_KEY = 'capgo.console.auth'
// Cache the seeded demo user's console auth localStorage entry per Playwright worker
// so subsequent tests skip the full /login/ form round-trip (~3s saved per login × 67).
// auth.spec.ts always uses the real UI login form to test login behavior end-to-end.
let cachedDemoAuthPayload: string | null = null

// Extend basic test fixture
export const test = base.extend({
  // Add custom commands here
  page: async ({ page }, use, testInfo) => {
    const forceUiLogin = testInfo.file.endsWith('auth.spec.ts')
    // The API worker flags the seeded demo org for the legacy channel_self
    // notice, so its dialog would open on top of every spec. No spec covers that
    // dialog; keep it closed like the support prompt.
    await page.route('**/private/legacy_channel_self', route => route.fulfill({ json: { apps: [] } }))

    // Add custom commands to page
    page.login = async (email: string, password: string, targetUrl = /\/(apps|dashboard)(\/|$)/) => {
      if (!forceUiLogin && email === DEMO_USER_EMAIL && cachedDemoAuthPayload) {
        // Restore cached demo session directly into localStorage before loading /apps.
        if (page.url() === 'about:blank')
          await page.goto('/login/', { waitUntil: 'domcontentloaded' })
        await page.evaluate(({ authKey, authValue, userId }) => {
          localStorage.setItem(authKey, authValue)
          localStorage.setItem(`capgo.supportUsernames.lastShown.${userId}`, new Date().toISOString())
        }, { authKey: CONSOLE_AUTH_STORAGE_KEY, authValue: cachedDemoAuthPayload, userId: DEMO_USER_ID })
        await page.goto('/apps', { waitUntil: 'domcontentloaded' })
        try {
          // Wait for both the target URL and an authenticated shell element so
          // an async auth-guard redirect to /login/ cannot slip past waitForURL.
          await Promise.all([
            page.waitForURL(targetUrl, { timeout: 10000 }),
            page.locator('[data-test="dashboard-shell"], [data-test="sidebar-account"]').first().waitFor({ state: 'visible', timeout: 10000 }),
          ])
          if (!/\/login\/?$/.test(new URL(page.url()).pathname))
            return
          cachedDemoAuthPayload = null
        }
        catch {
          // Cached token expired or rejected; fall through to real UI login.
          cachedDemoAuthPayload = null
        }
      }

      // Reuse the login page after logout instead of interrupting its navigation.
      if (!/\/login\/?$/.test(new URL(page.url()).pathname))
        await page.goto('/login/')
      // The support-usernames prompt opens once organizations load, which now goes
      // through the API and can land after a spec's first click. Mark it as recently
      // shown for the seeded demo user so it never interrupts a test.
      if (email === DEMO_USER_EMAIL)
        await markSupportPromptShown(page, DEMO_USER_ID)
      await page.fill('[data-test="email"]', email)
      await page.locator('[data-test="submit"]').waitFor({ state: 'visible', timeout: 10000 })
      await page.fill('[data-test="password"]', password)
      const submit = page.locator('[data-test="submit"]')
      for (let attempt = 0; attempt < 3; attempt++) {
        if (await submit.isEnabled()) {
          await submit.click()
        }
        else {
          // Some environments keep captcha-gated login buttons disabled in UI automation.
          // Fall back to a direct form submit if available.
          const form = page.locator('form')
          const formCount = await form.count()
          if (formCount > 0)
            await form.first().evaluate((el: HTMLFormElement) => el.requestSubmit())
          else
            await page.keyboard.press('Enter')
        }

        try {
          await page.waitForURL(targetUrl, { timeout: attempt === 2 ? 30000 : 10000 })
          if (email === DEMO_USER_EMAIL) {
            const payload = await page.evaluate(key => localStorage.getItem(key), CONSOLE_AUTH_STORAGE_KEY).catch(() => null)
            if (payload)
              cachedDemoAuthPayload = payload
          }
          return
        }
        catch (error) {
          const formError = await page.locator('[data-test="form-error"]').textContent({ timeout: 1000 }).catch(() => '')
          if (!formError?.includes('schema cache') || attempt === 2)
            throw error
          await page.waitForTimeout(1000)
        }
      }
    }

    await use(page)
    // The console keeps refetching in the background. A route handler forwarding one of
    // those requests (route.fetch) when the test ends threw "Test ended" and failed a
    // test whose assertions had all passed.
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  },
})

export { expect }
