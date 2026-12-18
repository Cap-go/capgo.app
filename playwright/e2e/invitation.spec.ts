import { expect, test } from '@playwright/test'

test('invitation explains a rejected password and allows a retry without exposing other errors', async ({ page }) => {
  await page.route('**/private/organization_invitation/magic-lookup', route => route.fulfill({
    json: { org_name: 'Example Team', role: 'org_member' },
  }))
  const message = 'This password appeared in a data breach. Choose a different one.'
  let attempts = 0
  await page.route('**/private/accept_invitation', route => route.fulfill({
    status: 400,
    json: ++attempts === 1
      ? { error: 'invalid_password', message }
      : { error: 'invalid_invitation', message: 'Internal details' },
  }))

  await page.goto('/invitation?invite_magic_string=example')
  const password = page.locator('#password')
  const submit = page.getByRole('button', { name: 'Accept invitation' })
  const alert = page.getByRole('alert')
  await password.fill('Example123!!')
  const terms = page.locator('label').filter({ has: page.getByRole('button', { name: 'Terms of service' }) })
  await terms.getByRole('checkbox').press('Space')
  await submit.click()
  await expect(alert).toHaveText(message)
  await expect(submit).toBeEnabled()

  await password.fill('Different123!!')
  await submit.click()
  await expect(alert).toHaveText('Capgo API returned an error')
  expect(attempts).toBe(2)
})
