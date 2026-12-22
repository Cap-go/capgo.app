import { expect, test } from '../support/commands'
import { DEMO_USER_EMAIL } from '../support/dismissSupportPrompt'

test('the plugin catalog can recover from an outage without reloading the page', async ({ page }) => {
  await page.login(DEMO_USER_EMAIL, 'testtest')
  let available = false
  await page.route('**/private/changelog/plugins', route => route.fulfill(available
    ? { json: { plugins: [{ name: '@capgo/example', repo: 'capacitor-example', date: '2026-01-01', version: '1.0.0', description: 'Example' }] } }
    : { status: 502, json: { error: 'changelog_plugins_failed' } }))
  await page.route('**/private/changelog?**', route => route.fulfill({ json: { releases: [], repo: 'capacitor-example', latest: null, truncated: false } }))
  await page.goto('/changelog?product=plugin')
  const error = page.locator('[data-test="changelog-catalog-error"]')
  await expect(error).toBeVisible()
  await expect(page.locator('[data-test="changelog-empty"]')).toBeHidden()
  await expect(page.locator('[data-test="changelog-plugin-picker"]')).toBeHidden()
  available = true
  await error.getByRole('button').click()
  await expect(page).toHaveURL(/repo=capacitor-example/)
  await expect(error).toBeHidden()
  await expect(page.locator('[data-test="changelog-plugin-picker"]')).toContainText('example')
})
