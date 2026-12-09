import { expect, test } from '../support/commands'
import { dismissSupportPrompt } from '../support/dismissSupportPrompt'

test.use({ screenshot: 'off', trace: 'off', video: 'off' })

// The "More" tab of the Capacitor app. It is a plain console page, so the web build exercises it too.
test.describe('More page', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.login('test@capgo.app', 'testtest')
    await page.goto('/more')
    await dismissSupportPrompt(page)
    await expect(page.locator('[data-test="more-page"]')).toBeVisible()
  })

  test('lists account, workspace and help destinations', async ({ page }) => {
    const more = page.locator('[data-test="more-page"]')
    await expect(more.locator('[data-test="more-account"]')).toBeVisible()
    await expect(more.locator('[data-test="more-item-apikeys"]')).toBeVisible()
    await expect(more.locator('[data-test="more-item-mcp"]')).toBeVisible()
    await expect(more.locator('[data-test="more-item-settings-organization"]')).toHaveText(/organization/i)
    await expect(more.locator('[data-test="more-item-documentation"]')).toBeVisible()
    await expect(more.locator('[data-test="more-sign-out"]')).toBeVisible()
  })

  test('opens account settings in one tap', async ({ page }) => {
    await page.locator('[data-test="more-account"]').click()
    await expect(page).toHaveURL(/\/settings\/account\/?$/)
  })

  test('opens organization settings in one tap', async ({ page }) => {
    await page.locator('[data-test="more-item-settings-organization"]').click()
    await expect(page).toHaveURL(/\/settings\/organization\/?$/)
  })

  test('asks before signing out', async ({ page }) => {
    await page.locator('[data-test="more-sign-out"]').click()
    await expect(page.locator('[data-test="confirm-button"]')).toBeVisible()
    await page.getByRole('button', { name: /cancel/i }).click()
    await expect(page).toHaveURL(/\/more\/?$/)
  })
})
