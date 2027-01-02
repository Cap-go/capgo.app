import type { Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { getSupabaseClient, resetAndSeedAppData, resetAppData } from '../../tests/test-utils'
import { expect, test } from '../support/commands'
import { dismissSupportPrompt } from '../support/dismissSupportPrompt'

test.describe('channel bundle actions (change, pause, revert)', () => {
})

async function closeDialogIfOpen(page: Page, title: string) {
  const heading = page.locator('h3').filter({ hasText: title })
  if (await heading.waitFor({ state: 'visible', timeout: 2000 }).then(() => true, () => false)) {
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    await expect(heading).toHaveCount(0, { timeout: 15000 })
  }
}

async function confirmAndSkipNotification(page: Page, confirmTitle: string, confirmLabel: string) {
  const confirmHeading = page.locator('h3').filter({ hasText: confirmTitle })
  await expect(confirmHeading).toBeVisible({ timeout: 15000 })
  await page.getByRole('button', { name: confirmLabel, exact: true }).last().click()
  // The confirm stays open (buttons disabled) while it saves; wait until it is gone.
  await expect(confirmHeading).toHaveCount(0, { timeout: 15000 })
}

test.describe('channel pause and revert are saved (isolated app)', () => {
  const appId = `com.pause.e2e.${randomUUID().slice(0, 8)}`

  test.beforeAll(async () => {
    await resetAndSeedAppData(appId)
  })

  test.afterAll(async () => {
    await resetAppData(appId)
  })

  test('pause, resume, revert with rollout, then reassign a bundle', async ({ page }) => {
    const capgo = getSupabaseClient()
    const { data: channelRow } = await capgo.from('channels').select('id').eq('app_id', appId).eq('name', 'beta').single().throwOnError()
    const { data: rolloutVersion } = await capgo.from('app_versions').select('id').eq('app_id', appId).eq('name', '1.360.0').single().throwOnError()
    // An active rollout must be cleared by the full revert.
    await capgo.from('channels').update({ rollout_version: rolloutVersion.id, rollout_enabled: true, rollout_percentage_bps: 1000 }).eq('id', channelRow.id).throwOnError()
    const readChannel = async () => (await capgo.from('channels').select('version, paused_at, rollout_version, rollout_enabled').eq('id', channelRow.id).single().throwOnError()).data

    await page.route('**/private/sso/check-enforcement', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ allowed: true }),
      })
    })
    // No push provider: bundle changes must not open the optional "send update notification" dialog.
    await page.route('**/notifications/settings?**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ pushUpdateEnabled: false }) }))
    await page.route('**/notifications/providers?**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [] }) }))
    await page.login('test@capgo.app', 'testtest')
    await page.goto(`/app/${appId}/channel/${channelRow.id}`)
    await dismissSupportPrompt(page)

    const bundleRow = page.locator('[data-test="channel-bundle-row"]')
    const pauseButton = bundleRow.locator('[data-test="channel-pause-toggle"]')
    const pausedBanner = page.locator('[data-test="channel-paused-banner"]')
    await expect(pauseButton).toBeEnabled({ timeout: 60000 })

    // Pause is saved and survives a reload.
    await pauseButton.click()
    await confirmAndSkipNotification(page, 'Pause updates on this channel?', 'Pause updates')
    await expect(pausedBanner).toBeVisible({ timeout: 15000 })
    await page.reload()
    await expect(pausedBanner).toBeVisible({ timeout: 30000 })
    await expect(pauseButton).toHaveText('Resume')
    expect((await readChannel()).paused_at).not.toBeNull()

    // Resume clears the pause.
    await pauseButton.click()
    await confirmAndSkipNotification(page, 'Resume updates on this channel?', 'Resume updates')
    await expect(pausedBanner).toHaveCount(0, { timeout: 15000 })
    await expect.poll(async () => (await readChannel()).paused_at).toBeNull()

    // Revert sends devices to the store version and stops the rollout.
    await bundleRow.locator('[data-test="channel-revert-builtin"]').click()
    await expect(page.locator('[data-test="channel-change-rollout-note"]')).toHaveText('Cancels the progressive rollout of 1.360.0.', { timeout: 15000 })
    await page.locator('[data-test="channel-revert-choice-builtin"]').click()
    await confirmAndSkipNotification(page, 'Revert this channel?', 'Revert to store version')
    await expect(bundleRow).toContainText('Store version (embedded in the app)', { timeout: 15000 })
    await page.reload()
    await expect(bundleRow).toContainText('Store version (embedded in the app)', { timeout: 30000 })
    const reverted = await readChannel()
    expect(reverted.version).toBeNull()
    expect(reverted.rollout_version).toBeNull()
    expect(reverted.rollout_enabled).toBe(false)

    // Reassigning a bundle serves it again.
    await bundleRow.locator('[data-test="channel-change-bundle"]').click()
    await page.getByRole('button', { name: /^1\.361\.0/ }).click()
    // Picking a bundle opens the impact confirm before anything is saved.
    await confirmAndSkipNotification(page, 'Set 1.361.0 on beta?', 'Set bundle to channel')
    await expect.poll(async () => (await readChannel()).version, { timeout: 15000 }).not.toBeNull()
    await closeDialogIfOpen(page, 'Bundle management')
    await expect(bundleRow.getByRole('link', { name: '1.361.0', exact: true })).toBeVisible({ timeout: 15000 })
  })
})
