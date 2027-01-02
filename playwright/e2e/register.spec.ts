import type { Page } from '@playwright/test'
import { expect, test } from '../support/commands'

async function continuePastProfileWelcome(page: Page) {
  const welcome = page.locator('[data-test="onboarding-welcome-continue"]')
  const name = page.locator('[data-test="onboarding-name-step"]')
  const resume = page.locator('[data-test="onboarding-resume-continue"]')
  await expect(welcome.or(name).or(resume)).toBeVisible()
  if (await resume.isVisible())
    await resume.click()
  await expect(welcome.or(name)).toBeVisible()
  if (await welcome.isVisible()) {
    await expect(name).toHaveCount(0)
    await welcome.click()
  }
  await expect(name).toBeVisible()
  await expect(page.locator('[data-test="onboarding-name-restart"]')).toHaveCount(0)
}

async function completeName(page: Page) {
  await continuePastProfileWelcome(page)
  await page.fill('[data-test="onboarding-first-name"]', 'Example')
  await page.fill('[data-test="onboarding-last-name"]', 'User')
  await page.fill('[data-test="onboarding-company-name"]', 'Example Company')
  await page.click('[data-test="onboarding-name-continue"]')
  await page.waitForURL(/\/onboarding\/app/)
}

async function expectOnboardingGoal(page: Page) {
  await expect(page.locator('[data-test="onboarding-intent-ota"]')).toBeVisible()
  await expect(page.locator('[data-test="onboarding-welcome-continue"]')).toHaveCount(0)
  await expect(page.locator('nav[aria-label="Onboarding progress"] [aria-current="step"]')).toContainText('Your goal')
}

async function continuePastDevelopmentEnvironmentIfShown(page: Page) {
  const assistantOption = page.locator('[data-test="onboarding-development-environment-ai_assistant"]')
  const appNameInput = page.locator('[data-test="app-onboarding-name"]')
  await expect(assistantOption.or(appNameInput)).toBeVisible()
  if (await assistantOption.isVisible()) {
    await assistantOption.click()
    await page.click('[data-test="app-onboarding-continue-development-environment"]')
  }
}

async function expectProtectedRouteRedirect(page: Page, targetPath: string, expectedUrl: RegExp, expectedSelector: string) {
  const redirectedPage = await page.context().newPage()

  try {
    await redirectedPage.goto(targetPath, { waitUntil: 'commit' })
    await redirectedPage.waitForURL(expectedUrl)
    if (new URL(redirectedPage.url()).pathname === '/onboarding/name')
      await continuePastProfileWelcome(redirectedPage)
    await expect(redirectedPage.locator(expectedSelector)).toBeVisible()
  }
  finally {
    await redirectedPage.close()
  }
}

async function continueFromAppNameToIcon(page: Page) {
  await page.click('[data-test="app-onboarding-continue"]')
  await expect(page.locator('[data-test="app-onboarding-toggle-icon-store-import"]')).toBeVisible()
  await expect(page.locator('#app-onboarding-app-id')).toHaveCount(0)
}

async function continueFromAppNameToOrganization(page: Page) {
  await continueFromAppNameToIcon(page)
  await page.click('[data-test="app-onboarding-continue"]')
}

test.describe('Registration', () => {
  test.beforeEach(async ({ page }) => {
    // These tests cover the manual wizard. New users first choose AI or manual setup.
    await page.addLocatorHandler(page.locator('[data-test="onboarding-setup-mode"]'), async () => {
      await page.locator('[data-test="onboarding-setup-mode-manual"]').click()
      await expect(page.locator('[data-test="onboarding-setup-mode"]')).toHaveCount(0)
    })
    await page.goto('/register/')
  })

  test('should redirect new users through app-first onboarding until the org is created', async ({ page }) => {
    const uniqueSuffix = Date.now()
    await page.fill('[data-test="email"]', `no-org-e2e-${uniqueSuffix}@example.com`)
    await page.fill('[data-test="password"]', 'Password123!')
    await page.click('[data-test="submit"]')

    await page.waitForURL(/\/onboarding\/name/)
    await continuePastProfileWelcome(page)
    await expectProtectedRouteRedirect(page, '/dashboard', /\/onboarding\/name/, '[data-test="onboarding-name-step"]')
    await completeName(page)
    await expectOnboardingGoal(page)
    await page.click('[data-test="onboarding-intent-ota"]')
    await page.click('[data-test="app-onboarding-continue-intent"]')
    await continuePastDevelopmentEnvironmentIfShown(page)

    await page.fill('[data-test="app-onboarding-name"]', `No Org App ${uniqueSuffix}`)
    await continueFromAppNameToOrganization(page)
    await expect(page.locator('[data-test="onboarding-company-name-summary"]')).toHaveText('Example Company')
    await page.locator('[data-test="onboarding-estimated-users-option"]').nth(1).click()
    await page.click('[data-test="onboarding-create-org"]')

    await expect(page.locator('[data-test="onboarding-invite-users"]')).toBeVisible({ timeout: 60000 })
    await page.click('[data-test="onboarding-finish"]')
    await expect(page.locator('[data-test="onboarding-setup-cli"]')).toBeVisible({ timeout: 60000 })
    await expect(page).toHaveURL(/\/app\/[^/]+\/getting-started$/)
  })

  test('should show error for existing email', async ({ page }) => {
    await page.fill('[data-test="email"]', 'test@capgo.app')
    await page.fill('[data-test="password"]', 'Password123!')
    await page.click('[data-test="submit"]')
    await expect(page.locator('[data-test="form-error"]')).toContainText('An account already exists for this email. Log in or reset your password.')
  })
})
