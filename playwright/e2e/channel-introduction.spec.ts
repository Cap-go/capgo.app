import { expect, test } from '@playwright/test'

const fixture = '/playwright/fixtures/onboarding-setup.html?view=channel-introduction'

test('explains channels inline, links to channel documentation, and creates only on request', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 })
  await page.goto(fixture)
  const intro = page.locator('[data-test="channel-introduction"]')
  await expect(intro).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
  await expect(intro.locator('[data-test="channel-intro-learn-more"]')).toHaveAttribute('href', 'https://capgo.app/docs/live-updates/channels/')

  const before = await page.evaluate(() => ({
    events: (window as any).onboardingSetupPreview.events,
    inserts: (window as any).onboardingSetupPreview.state.channelInserts,
    setupWrites: (window as any).onboardingSetupPreview.state.setupWrites,
    onboardingEvents: (window as any).onboardingSetupPreview.channelEvents,
  }))
  expect(before.events).toEqual([])
  expect(before.inserts).toEqual([])
  expect(before.setupWrites).toEqual([])
  expect(before.onboardingEvents).toEqual([])

  await intro.locator('[data-test="channel-intro-create"]').click()
  expect(await page.evaluate(() => (window as any).onboardingSetupPreview.events)).toEqual(['channel-create-requested'])
})

test('hides the create action and docs CTA stays accessible for read-only users without looping', async ({ page }) => {
  await page.goto(`${fixture}&readOnly=1`)
  const intro = page.locator('[data-test="channel-introduction"]')
  await expect(intro).toBeVisible()
  await expect(intro.locator('[data-test="channel-intro-create"]')).toHaveCount(0)
  await expect(intro.locator('[data-test="channel-intro-learn-more"]')).toHaveAttribute('href', 'https://capgo.app/docs/live-updates/channels/')
  await expect(page.getByRole('button', { name: 'Replay introduction' })).toHaveCount(0)
})

test('fits cleanly on narrow mobile viewports without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await page.goto(fixture)
  await expect(page.locator('[data-test="channel-intro-create"]')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
