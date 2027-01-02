import { expect, test } from '../support/commands'

const TEST_USER_ID = '6aa76066-55ef-4238-ade6-0b32334a4097'

test.describe('App overview', () => {
  test.beforeEach(async ({ page }) => {
    await page.login('test@capgo.app', 'testtest')
    await page.evaluate((userId) => {
      localStorage.setItem(`capgo.supportUsernames.dismissed.${userId}`, '1')
    }, TEST_USER_ID)
  })

  test('shows the one-screen Live release landing page', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/app/com.demo.app')

    await expect(page.locator('[data-testid="app-overview"]')).toBeVisible()
    // Live release is the landing sub-tab under the expanded Observe section.
    await expect(page.getByRole('link', { name: 'Observe', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Live release', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('[data-testid="overview-kpis"] a')).toHaveCount(3)
    await expect(page.locator('[data-testid="release-live"]')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Installs', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Installs', exact: true })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Active bundle', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Active bundle', exact: true })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Update offers by bundle' })).toBeVisible()

    // The whole summary fits above the fold.
    const lastPanel = page.locator('[data-testid="update-delivery-latency"]')
    await expect(lastPanel).toBeVisible()
    const box = await lastPanel.boundingBox()
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(900)

    await page.locator('[data-testid="overview-kpi-errors"]').click()
    await expect(page).toHaveURL(/\/app\/com\.demo\.app\/observe\/errors\?days=7/)
  })
})
