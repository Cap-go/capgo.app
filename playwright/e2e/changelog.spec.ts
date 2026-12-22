import { expect, test } from '../support/commands'
import { DEMO_USER_EMAIL } from '../support/dismissSupportPrompt'

for (const mode of ['tab', 'direct', 'catalog-only']) {
  test(`the plugin catalog can recover without a reload (${mode})`, async ({ page }) => {
    await page.login(DEMO_USER_EMAIL, 'testtest')
    let available = false
    await page.route('**/private/changelog/plugins', route => route.fulfill(available
      ? { json: { plugins: [{ name: '@capgo/example', repo: 'capacitor-example', date: '2026-01-01', version: '1.0.0', description: 'Example' }] } }
      : { status: 502, json: { error: 'changelog_plugins_failed' } }))
    let releaseRequests = 0
    await page.route('**/private/changelog?**', (route) => {
      releaseRequests++
      return route.fulfill(available || mode === 'catalog-only'
        ? { json: { releases: [], repo: 'capacitor-example', latest: '1.0.0', truncated: false } }
        : { status: 502, json: { error: 'changelog_plugins_failed' } })
    })
    await page.goto(mode === 'tab' ? '/changelog?product=plugin' : '/changelog?product=plugin&repo=capacitor-example')
    const error = page.locator('[data-test="changelog-catalog-error"]')
    await expect(error).toBeVisible()
    const empty = page.locator('[data-test="changelog-empty"]')
    await expect(empty).toBeVisible({ visible: mode === 'catalog-only' })
    await expect(page.locator('[data-test="changelog-plugin-picker"]')).toBeHidden()
    available = true
    const catalogGate = Promise.withResolvers<void>()
    await page.route('**/private/changelog/plugins', async (route) => {
      await catalogGate.promise
      await route.fallback()
    }, { times: 1 })
    await error.getByRole('button').click()
    try {
      if (mode === 'catalog-only') {
        await expect(page.locator('[data-test="changelog-catalog-loading"]')).toBeVisible()
        await expect(empty).toBeVisible()
      }
    }
    finally {
      catalogGate.resolve()
    }
    await expect(page).toHaveURL(/repo=capacitor-example/)
    await expect(error).toBeHidden()
    await expect(page.locator('[data-test="changelog-plugin-picker"]')).toContainText('example')
    await expect(empty).toBeVisible()
    expect(releaseRequests).toBe(mode === 'direct' ? 2 : 1)
  })
}

test('the dependency tab retains its empty state before a package is entered', async ({ page }) => {
  await page.login(DEMO_USER_EMAIL, 'testtest')
  await page.goto('/changelog?product=dependency')
  await expect(page.locator('[data-test="changelog-empty"]')).toBeVisible()
})
