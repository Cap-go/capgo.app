import { expect, test } from '../support/commands'
import { dismissSupportPrompt } from '../support/dismissSupportPrompt'

test.describe('Observe sections', () => {
  test.beforeEach(async ({ page }) => {
    await page.login('test@capgo.app', 'testtest')
  })

  test('keeps Observe subtabs reachable on desktop and mobile', async ({ page }) => {
    await page.goto('/app/com.demo.app/observe/errors')
    // Dismiss support prompt so mobile tab clicks are not intercepted.
    await dismissSupportPrompt(page)

    const liveReleaseTab = page.getByRole('link', { name: 'Live release', exact: true })
    const errorsTab = page.getByRole('link', { name: 'Update health', exact: true })
    const nativeTab = page.getByRole('link', { name: 'Native', exact: true })
    const compatibilityTab = page.getByRole('link', { name: 'Compatibility', exact: true })
    const logsTab = page.getByRole('link', { name: 'Logs', exact: true })
    const securityTab = page.getByRole('link', { name: 'Security updates', exact: true })

    await expect(liveReleaseTab).toBeVisible()
    await expect(errorsTab).toBeVisible()
    await expect(nativeTab).toBeVisible()
    await expect(compatibilityTab).toBeVisible()
    await expect(logsTab).toBeVisible()
    await expect(page.getByRole('link', { name: 'Plugins', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Plugins', exact: true })).toHaveCount(0)
    await expect(errorsTab).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('[data-test="observe-updater-version-filter"]')).toBeVisible()

    const exampleAdvisory = {
      id: 'GHSA-example-0000',
      ghsa_id: 'GHSA-example-0000',
      title: 'EXAMPLE: demonstration advisory only (not a real CVE)',
      severity: 'high',
      affected: [
        {
          package: '@capacitor/core',
          affected_range: '>= 6.0.0, < 6.2.0',
          patched_version: '6.2.0',
        },
        {
          package: '@capgo/cli',
          affected_range: '< 2.0.0',
          patched_version: '2.0.0',
        },
      ],
      fix_steps: 'Upgrade to the patched version for your major line.',
      published_at: '2026-01-15T00:00:00.000Z',
      url: 'https://capgo.app/security/',
    }
    await page.route('**/private/security_updates/feed**', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        app_id: 'com.demo.app',
        feed: { generated_at: '2026-01-15T00:00:00.000Z', advisories: [exampleAdvisory] },
        items: [
          {
            package: '@capacitor/core',
            current_version: '6.1.0',
            status: 'affected',
            advisory: exampleAdvisory,
            affected: exampleAdvisory.affected[0],
          },
          {
            package: '@capgo/cli',
            current_version: '',
            status: 'unknown',
            advisory: exampleAdvisory,
            affected: exampleAdvisory.affected[1],
          },
        ],
      }),
    }))

    await securityTab.scrollIntoViewIfNeeded()
    await expect(securityTab).toBeVisible()
    await securityTab.click()
    await expect(page).toHaveURL(/\/app\/com\.demo\.app\/observe\/security(?:\?|$)/)
    await expect(securityTab).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('security-updates-feed')).toBeVisible()
    await expect(page.getByTestId('security-advisory-match-card').first()).toBeVisible()

    await logsTab.click()
    await expect(page).toHaveURL(/\/app\/com\.demo\.app\/observe\/logs(?:\?|$)/)
    await expect(logsTab).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('#custom_table thead')).toContainText(/action/i)
    await expect(page.locator('#custom_table thead')).not.toContainText(/metadata/i)

    // Plugin adoption now lives under Compatibility.
    await compatibilityTab.click()
    await expect(page).toHaveURL(/\/app\/com\.demo\.app\/observe\/compatibility(?:\?|$)/)
    await expect(compatibilityTab).toHaveAttribute('aria-current', 'page')
    // Plugin adoption is a third-level view of Compatibility.
    await page.getByRole('link', { name: 'Plugins', exact: true }).click()
    await expect(page).toHaveURL(/[?&]view=plugins(?:&|$)/)
    await expect(page.locator('[data-test="observe-plugin-insights"]')).toBeVisible()
    await expect(page.locator('[data-test="observe-plugin-insights"] table').getByText('4.15.3', { exact: true })).toBeVisible()

    await page.goto('/app/com.demo.app/observe/plugins')
    await expect(page).toHaveURL(/\/app\/com\.demo\.app\/observe\/compatibility\?view=plugins$/)
    await expect(page.locator('[data-test="observe-plugin-insights"]')).toBeVisible()

    await page.goto('/app/com.demo.app/observe/updater')
    await expect(page).toHaveURL(/\/app\/com\.demo\.app\/observe\/errors(?:\?|$)/)

    await page.setViewportSize({ width: 375, height: 667 })
    // Dismiss support prompt so mobile clicks are not intercepted.
    await dismissSupportPrompt(page)

    const mobileTrigger = page.locator('[data-test="breadcrumb-app-subpage"]')
    await expect(mobileTrigger).toBeVisible()
    await expect(mobileTrigger).toContainText('Update health')

    await mobileTrigger.click()
    const mobileMenu = page.locator('[data-test="breadcrumb-dropdown-menu"]')
    await expect(mobileMenu).toBeVisible()
    const mobileLiveRelease = mobileMenu.getByRole('menuitem', { name: 'Live release', exact: true })
    const mobileLogs = mobileMenu.getByRole('menuitem', { name: 'Logs', exact: true })
    const mobileNative = mobileMenu.getByRole('menuitem', { name: 'Native', exact: true })
    await expect(mobileLiveRelease).toBeVisible()
    await expect(mobileLogs).toBeVisible()

    const releasesBox = await mobileLiveRelease.boundingBox()
    expect(releasesBox?.x).toBeGreaterThanOrEqual(0)

    await mobileNative.click()
    await expect(page).toHaveURL(/\/app\/com\.demo\.app\/observe\/native(?:\?|$)/)
    await expect(mobileMenu).toBeHidden()
    await expect(mobileTrigger).toContainText('Native')
    await mobileTrigger.click()
    await expect(mobileNative).toHaveAttribute('aria-current', 'page')
  })

  test('one Observe period defaults to 7 days and follows the user across tabs', async ({ page }) => {
    const periodButton = (name: string) => page.locator('[data-testid="period-day-selector"]').getByRole('button', { name, exact: true })

    await page.goto('/app/com.demo.app/observe/errors')
    await expect(periodButton('7 days')).toHaveAttribute('aria-pressed', 'true')

    await periodButton('3 days').click()
    await expect(page).toHaveURL(/[?&]days=3(?:&|$)/)
    await expect(periodButton('3 days')).toHaveAttribute('aria-pressed', 'true')

    await page.getByRole('link', { name: 'Native', exact: true }).click()
    await expect(page).toHaveURL(/\/observe\/native\?days=3$/)
    await expect(periodButton('3 days')).toHaveAttribute('aria-pressed', 'true')

    // Tabs without a time scope hide the selector.
    await page.getByRole('link', { name: 'Compatibility', exact: true }).click()
    await expect(page.locator('[data-testid="period-day-selector"]')).toHaveCount(0)

    await page.goto('/app/com.demo.app/observe/native?days=1')
    await expect(periodButton('1 day')).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(async () => Number(await page.locator('[data-testid="observe-period-labels"]').getAttribute('data-count'))).toBe(2)
  })

  test('shows a metadata info icon only on log rows that have metadata', async ({ page }) => {
    const now = new Date().toISOString()
    await page.route('**/private/stats', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            app_id: 'com.demo.app',
            device_id: '11111111-1111-1111-1111-111111111111',
            action: 'get',
            version_name: '1.0.0',
            created_at: now,
          },
          {
            app_id: 'com.demo.app',
            device_id: '22222222-2222-2222-2222-222222222222',
            action: 'set',
            version_name: '1.0.0',
            created_at: now,
            metadata: { source: 'notify_app_ready' },
          },
        ]),
      })
    })

    await page.goto('/app/com.demo.app/observe/logs')
    await expect(page.locator('#custom_table thead')).toContainText(/action/i)
    await expect(page.locator('#custom_table thead')).not.toContainText(/metadata/i)
    await expect(page.locator('#custom_table tbody tr')).toHaveCount(2)
    const rowWithMetadata = page.locator('#custom_table tbody tr', { hasText: '22222222' })
    const rowWithoutMetadata = page.locator('#custom_table tbody tr', { hasText: '11111111' })
    await expect(rowWithMetadata.locator('[data-test="log-row-metadata"]')).toHaveCount(1)
    await expect(rowWithoutMetadata.locator('[data-test="log-row-metadata"]')).toHaveCount(0)

    await rowWithMetadata.locator('[data-test="log-row-metadata"]').click()
    const popover = page.locator('[data-test="log-row-metadata-popover"]')
    await expect(popover).toBeVisible()
    await expect(popover).toContainText(/"source"/)
    await expect(popover).toContainText('notify_app_ready')
    await expect(popover.locator('[data-test="log-row-metadata-copy"]')).toBeVisible()

    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            document.body.dataset.copiedLogMetadata = text
          },
        },
      })
    })
    await popover.locator('[data-test="log-row-metadata-copy"]').click()
    await expect.poll(() => page.locator('body').getAttribute('data-copied-log-metadata')).toContain('notify_app_ready')
  })

  test('shows a failed manifest filename in metadata instead of the version column', async ({ page }) => {
    const now = new Date().toISOString()
    await page.route('**/private/stats', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            app_id: 'com.demo.app',
            device_id: 'b3e532e8-256c-4509-b1d4-beec93a71edb',
            action: 'update_fail',
            version_name: '2.36.2+8ebc69-intentionally-long-bundle-version-that-would-overlap-the-action-column',
            created_at: now,
          },
          {
            app_id: 'com.demo.app',
            device_id: '33333333-3333-3333-3333-333333333333',
            action: 'download_manifest_file_fail',
            version_name: '2.36.2+8ebc69:assets/index-8ebc69aabbcc.js',
            created_at: now,
          },
        ]),
      })
    })

    await page.goto('/app/com.demo.app/observe/logs')
    await expect(page.locator('#custom_table tbody tr')).toHaveCount(2)

    const longVersionRow = page.locator('#custom_table tbody tr', { hasText: 'b3e532e8' })
    const manifestFailRow = page.locator('#custom_table tbody tr', { hasText: '33333333' })

    const longVersion = '2.36.2+8ebc69-intentionally-long-bundle-version-that-would-overlap-the-action-column'
    const compositeVersion = '2.36.2+8ebc69:assets/index-8ebc69aabbcc.js'
    await expect(longVersionRow.locator('[data-test="log-row-version"]')).toHaveText(longVersion)
    await expect(longVersionRow.locator('[data-test="log-row-version"]')).toHaveAttribute('title', longVersion)
    await expect(longVersionRow.locator('[data-test="log-row-action-name"]')).toHaveText('Update process failed')
    await expect(longVersionRow.locator('[data-test="log-row-action-key"]')).toBeHidden()
    await expect(longVersionRow.locator('[data-test="log-row-metadata"]')).toHaveCount(0)
    await longVersionRow.locator('[data-test="log-row-action"]').hover()
    await expect(longVersionRow.locator('[data-test="log-row-action-name"]')).toBeHidden()
    await expect(longVersionRow.locator('[data-test="log-row-action-key"]')).toHaveText('update_fail')

    const versionBox = await longVersionRow.locator('[data-test="log-row-version"]').boundingBox()
    const actionBox = await longVersionRow.locator('[data-test="log-row-action"]').boundingBox()
    expect(versionBox).toBeTruthy()
    expect(actionBox).toBeTruthy()
    expect((versionBox?.x ?? 0) + (versionBox?.width ?? 0)).toBeLessThanOrEqual((actionBox?.x ?? 0) + 1)

    await expect(manifestFailRow.locator('[data-test="log-row-version"]')).toHaveText('2.36.2+8ebc69')
    await expect(manifestFailRow.locator('[data-test="log-row-version"]')).toHaveAttribute('title', compositeVersion)
    await expect(manifestFailRow).not.toContainText('assets/index-8ebc69aabbcc.js')
    await expect(manifestFailRow.locator('[data-test="log-row-metadata"]')).toHaveCount(1)

    const manifestVersionBox = await manifestFailRow.locator('[data-test="log-row-version"]').boundingBox()
    const manifestActionBox = await manifestFailRow.locator('[data-test="log-row-action"]').boundingBox()
    expect(manifestVersionBox).toBeTruthy()
    expect(manifestActionBox).toBeTruthy()
    expect((manifestVersionBox?.x ?? 0) + (manifestVersionBox?.width ?? 0)).toBeLessThanOrEqual((manifestActionBox?.x ?? 0) + 1)

    await manifestFailRow.locator('[data-test="log-row-metadata"]').click()
    const popover = page.locator('[data-test="log-row-metadata-popover"]')
    await expect(popover).toBeVisible()
    await expect(popover).toContainText(/"filename"/)
    await expect(popover).toContainText('assets/index-8ebc69aabbcc.js')
  })

  test('shows original error text under the translated action label', async ({ page }) => {
    const now = new Date().toISOString()
    const originalError = 'Uncaught ReferenceError: foo is not defined'
    await page.route('**/private/stats', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            app_id: 'com.demo.app',
            device_id: '44444444-4444-4444-4444-444444444444',
            action: 'webview_javascript_error',
            version_name: '1.0.0',
            created_at: now,
            metadata: {
              error_type: 'javascript_error',
              message: originalError,
              href: 'capacitor://localhost/index.html',
            },
          },
        ]),
      })
    })

    await page.goto('/app/com.demo.app/observe/logs')
    const row = page.locator('#custom_table tbody tr', { hasText: '44444444' })
    const action = row.locator('[data-test="log-row-action"]')
    await expect(action.locator('[data-test="log-row-action-name"]')).toHaveText('WebView JavaScript error')
    await expect(action.locator('[data-test="log-row-action-key"]')).toBeHidden()
    await expect(action).toHaveAttribute('title', 'webview_javascript_error')
    await expect(row.locator('[data-test="log-row-original-error"]')).toHaveText(originalError)
    await expect(row.locator('[data-test="log-row-metadata"]')).toHaveCount(1)

    await action.hover()
    await expect(action.locator('[data-test="log-row-action-name"]')).toBeHidden()
    await expect(action.locator('[data-test="log-row-action-key"]')).toHaveText('webview_javascript_error')
    await expect(row.locator('[data-test="log-row-original-error"]')).toHaveText(originalError)
  })
})
