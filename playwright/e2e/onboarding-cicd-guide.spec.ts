import type { Page } from '@playwright/test'
import type { CiProduct } from '../../src/utils/cicdSetupGuide'
import { expect, test } from '@playwright/test'

const fixture = '/playwright/fixtures/onboarding-setup.html?view=cicd'
const appId = 'com.example.onboarding-preview'

async function openGuide(page: Page, product: CiProduct) {
  const url = new URL(page.url())
  url.searchParams.set('product', product)
  await page.goto(url.href)
  await expect(page.getByRole('heading', { name: product === 'ota' ? 'Automate live updates with CI/CD' : 'Automate native builds with CI/CD' })).toBeVisible()
}

async function selectManual(page: Page) {
  const manual = page.locator('[data-test="cicd-setup-manual"]')
  if (await manual.count() && await manual.getAttribute('aria-pressed') !== 'true')
    await manual.click()
}

function previewState(page: Page) {
  return page.evaluate(() => (window as any).onboardingSetupPreview.state)
}

async function useNavigationFixture(page: Page) {
  const response = await page.request.get(fixture)
  const html = (await response.text()).replace('src="./onboarding-setup.ts', 'src="/playwright/fixtures/onboarding-setup.ts')
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() === 'document' && new URL(route.request().url()).pathname.startsWith('/app/'))
      await route.fulfill({ body: html, contentType: 'text/html' })
    else
      await route.continue()
  })
}

test.describe('CI/CD setup guide', () => {
  for (const product of ['ota', 'builder'] as const) {
    test(`offers AI first for ${product} after the provider is selected`, async ({ page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await page.goto(`${fixture}&product=${product}&platform=android&defaultChannels=stable-ios|stable-android`)
      await expect(page.locator('[data-test="cicd-setup-method"]')).toHaveCount(0)
      await expect(page.locator('[data-test="cicd-copy-ai"]')).toHaveCount(0)
      await page.locator('[data-test="cicd-strategy-main_preprod"]').click()
      await page.locator('[data-test="cicd-production-branch"]').fill('release')
      await page.locator('[data-test="cicd-preprod-branch"]').fill('staging')
      if (product === 'ota')
        await page.locator('[data-test="cicd-preprod-channel"]').fill('ci-testers')
      const provider = product === 'ota' ? 'gitlab' : 'azure'
      await page.locator(`[data-test="cicd-provider-${provider}"]`).click()
      await expect(page.locator('[data-test="cicd-setup-method"]')).toBeVisible()
      await expect(page.locator('[data-test="cicd-copy-ai"]')).toBeEnabled()
      await expect(page.locator('[data-test="cicd-setup-manual"]')).toHaveAttribute('aria-pressed', 'false')
      await expect(page.locator('[data-test="cicd-steps"]')).toHaveCount(0)
      await expect(page.locator('[data-test="cicd-detection"]')).toContainText('Waiting for the first')
      expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls)).toEqual([])

      await page.locator('[data-test="cicd-copy-ai"]').click()
      await expect(page.locator('[data-test="cicd-ai-next"]')).toBeVisible()
      const prompt = await page.evaluate(() => navigator.clipboard.readText())
      expect(prompt).toBe(await page.locator('[data-test="cicd-ai-prompt"]').textContent())
      expect(prompt).toContain(`App ID: "${appId}"`)
      expect(prompt).toContain('Production branch: "release"')
      expect(prompt).toContain('Preproduction branch: "staging"')
      if (product === 'ota') {
        expect(prompt).toContain('Set up automated releases with GitLab CI/CD')
        expect(prompt).toContain('Capgo live updates (OTA)')
        expect(prompt).toContain('Production channels: "stable-android", "stable-ios"')
        expect(prompt).toContain('Tester channel: "ci-testers"')
        expect(prompt).toContain(`bundle upload ${appId} --channel stable-android,stable-ios`)
        expect(prompt).not.toContain('build request')
      }
      else {
        expect(prompt).toContain('Set up automated releases with Azure Pipelines')
        expect(prompt).toContain('Capgo Builder (native builds)')
        expect(prompt).toContain('Native platforms: android')
        expect(prompt).toContain(`build request ${appId} --platform android`)
        expect(prompt).not.toContain('--platform ios')
        expect(prompt).not.toContain('bundle upload')
      }
      expect(prompt).not.toContain('cap_ci_preview_key_')
      expect((await previewState(page)).apikeyCreates).toEqual([])
      await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls)).toEqual([{
        p_app_id: appId,
        p_event: 'ai_prompt_copied',
        p_selection: { product, strategy: 'main_preprod', provider, setup_method: 'ai' },
      }])
      const ledger = await page.evaluate(() => (window as any).onboardingSetupPreview.cicdLedger.value)
      expect(ledger.setup_methods[product]).toEqual({ method: 'ai', selected_at: expect.any(String), ai_prompt_copied_at: expect.any(String) })
      for (const property of ['keys', 'key_created_at', 'marked_done_at', 'ota_detected_at', 'builder_detected_at'])
        expect(ledger).not.toHaveProperty(property)
      await expect(page.locator('[data-test="cicd-detection"]')).toContainText('Waiting for the first')
      await expect(page.locator('[data-test="cicd-status-detected"]')).toHaveCount(0)
      await expect(page.locator('[data-test="cicd-status-marked-done"]')).toHaveCount(0)
    })
  }

  test('remembers manual setup and switches back to AI without copying a created key', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto(fixture)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-steps"]')).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.cicdLedger.value?.setup_methods?.ota?.method)).toBe('manual')
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls)).toEqual([{
      p_app_id: appId,
      p_event: 'method_selected',
      p_selection: { product: 'ota', strategy: 'main', provider: 'github', setup_method: 'manual' },
    }])
    const manualLedger = await page.evaluate(() => (window as any).onboardingSetupPreview.cicdLedger.value)
    for (const property of ['keys', 'marked_done_at', 'ota_detected_at', 'builder_detected_at'])
      expect(manualLedger).not.toHaveProperty(property)
    await page.reload()
    await expect(page.locator('[data-test="cicd-setup-manual"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('[data-test="cicd-steps"]')).toBeVisible()
    await page.locator('[data-test="cicd-create-key-CAPGO_TOKEN"]').click()
    await expect(page.locator('[data-test="cicd-key-value-CAPGO_TOKEN"]')).toHaveText('cap_ci_preview_key_1')
    await page.locator('[data-test="cicd-copy-ai"]').click()
    await expect(page.locator('[data-test="cicd-setup-manual"]')).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('[data-test="cicd-steps"]')).toHaveCount(0)
    const prompt = await page.evaluate(() => navigator.clipboard.readText())
    expect(prompt).not.toContain('cap_ci_preview_key_1')
    expect((await previewState(page)).apikeyCreates).toHaveLength(1)
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.cicdLedger.value?.setup_methods?.ota?.method)).toBe('ai')
    await page.reload()
    await expect(page.locator('[data-test="cicd-setup-manual"]')).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('[data-test="cicd-steps"]')).toHaveCount(0)
  })

  test('does not save AI copying when the clipboard rejects it', async ({ page }) => {
    await page.goto(fixture)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls.length)).toBe(1)
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', { value: () => Promise.reject(new Error('Clipboard denied')), configurable: true })
    })
    await page.locator('[data-test="cicd-copy-ai"]').click()
    await expect(page.getByText('Cannot copy in your clipboard, please copy yourself from the modal', { exact: true })).toBeVisible()
    await expect(page.locator('[data-test="cicd-ai-next"]')).toHaveCount(0)
    await expect(page.locator('[data-test="cicd-steps"]')).toBeVisible()
    const calls = await page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls)
    expect(calls.map((call: { p_event: string }) => call.p_event)).toEqual(['method_selected'])
    const ledger = await page.evaluate(() => (window as any).onboardingSetupPreview.cicdLedger.value)
    expect(ledger.setup_methods.ota.method).toBe('manual')
    expect(ledger.setup_methods.ota).not.toHaveProperty('ai_prompt_copied_at')
    expect(ledger).not.toHaveProperty('marked_done_at')
    expect((await previewState(page)).apikeyCreates).toEqual([])
  })

  for (const method of ['manual', 'ai'] as const) {
    test(`retries the failed ${method} event with its original selection`, async ({ page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await page.goto(`${fixture}&methodError=1`)
      await page.locator('[data-test="cicd-provider-github"]').click()
      if (method === 'manual')
        await selectManual(page)
      else
        await page.locator('[data-test="cicd-copy-ai"]').click()
      await expect(page.locator('[data-test="cicd-method-save-error"]')).toBeVisible()
      const originalClipboard = method === 'ai' ? await page.evaluate(() => navigator.clipboard.readText()) : ''
      // Changing the form must not change the event the retry saves.
      await page.locator('[data-test="cicd-provider-gitlab"]').click()
      await page.locator('[data-test="cicd-strategy-pull_request"]').click()
      await page.evaluate(() => {
        (window as any).onboardingSetupPreview.state.cicdMethodError = false
        Object.defineProperty(navigator.clipboard, 'writeText', { value: () => Promise.reject(new Error('Retry must not copy again')), configurable: true })
      })
      await page.locator('[data-test="cicd-method-retry"]').click()
      await expect(page.locator('[data-test="cicd-method-save-error"]')).toHaveCount(0)
      const calls = await page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls)
      expect(calls).toEqual(Array.from({ length: 2 }, () => ({
        p_app_id: appId,
        p_event: method === 'ai' ? 'ai_prompt_copied' : 'method_selected',
        p_selection: { product: 'ota', strategy: 'main', provider: 'github', setup_method: method },
      })))
      if (method === 'ai')
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(originalClipboard)
      expect((await previewState(page)).apikeyCreates).toEqual([])
    })
  }

  test('serializes fast method changes and keeps them when an older poll returns', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.clock.install()
    await page.goto(fixture)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await expect(page.locator('[data-test="cicd-detection-refresh"]')).toBeEnabled()
    const before = await previewState(page)
    await page.evaluate(() => {
      const state = (window as any).onboardingSetupPreview.state
      state.cicdStatusDelayMs = 3000
      state.cicdMethodDelayMs = 1000
    })
    await page.locator('[data-test="cicd-detection-refresh"]').click()
    await expect.poll(async () => (await previewState(page)).cicdStatusRequests).toBe(before.cicdStatusRequests + 1)
    await selectManual(page)
    await page.locator('[data-test="cicd-copy-ai"]').click()
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls.map((call: { p_event: string }) => call.p_event))).toEqual(['method_selected'])
    await page.clock.fastForward(1000)
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls.length)).toBe(2)
    await page.clock.fastForward(1000)
    await expect.poll(async () => (await previewState(page)).cicdMethodResponses).toBe(2)
    await page.clock.fastForward(1000)
    await expect.poll(async () => (await previewState(page)).cicdStatusResponses).toBe(before.cicdStatusResponses + 1)
    const ledger = await page.evaluate(() => (window as any).onboardingSetupPreview.cicdLedger.value)
    expect(ledger.setup_methods.ota.method).toBe('ai')
    expect(ledger.setup_methods.ota.ai_prompt_copied_at).toBeTruthy()
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls.map((call: { p_event: string }) => call.p_event))).toEqual(['method_selected', 'ai_prompt_copied'])
    expect(ledger).not.toHaveProperty('marked_done_at')
    await expect(page.locator('[data-test="cicd-detection"]')).toContainText('Waiting for the first')
  })

  test('keeps the AI handoff within a mobile viewport', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(fixture)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await page.locator('[data-test="cicd-ai-preview"] summary').click()
    await expect(page.locator('[data-test="cicd-ai-prompt"]')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  })

  test('keeps newer Builder method state when a previous OTA guide save finishes', async ({ page }) => {
    await page.clock.install()
    await useNavigationFixture(page)
    await page.goto(`/app/${appId}/ci-cd?product=ota`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await page.evaluate(() => { (window as any).onboardingSetupPreview.state.cicdMethodDelayMs = 2500 })
    await selectManual(page)
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls.length)).toBe(1)
    await page.evaluate((appId) => {
      const preview = (window as any).onboardingSetupPreview
      preview.state.cicdMethodDelayMs = 0
      return preview.navigate(`/app/${appId}/ci-cd?product=builder`)
    }, appId)
    await expect(page.getByRole('heading', { name: 'Automate native builds with CI/CD' })).toBeVisible()
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect.poll(async () => (await previewState(page)).cicdMethodResponses).toBe(1)
    const expectedLedger = {
      setup_methods: { ota: { method: 'manual' }, builder: { method: 'manual' } },
      selection: { product: 'builder', strategy: 'main', provider: 'github', setup_method: 'manual' },
    }
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdLedger.value)).toMatchObject(expectedLedger)
    await page.clock.fastForward(2500)
    await expect.poll(async () => (await previewState(page)).cicdMethodResponses).toBe(2)
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdLedger.value)).toMatchObject(expectedLedger)
    await expect(page.locator('[data-test="cicd-setup-manual"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(page).toHaveURL(`/app/${appId}/ci-cd?product=builder`)
  })

  for (const product of ['ota', 'builder'] as const) {
    test(`skips the ${product} guide without claiming CI/CD is configured`, async ({ page }) => {
      await useNavigationFixture(page)
      await page.goto(`/app/${appId}/ci-cd?version=3&otaInstalled=1&product=${product}`)
      await expect(page.locator('[data-test="cicd-nav-link"]')).toBeVisible()
      await page.locator('[data-test="cicd-guide-skip"]').click()
      await expect(page.locator('[data-test="preview-app-dashboard"]')).toBeVisible()
      await expect(page).toHaveURL(`/app/${appId}`)
      await expect(page.locator('[data-test="cicd-nav-link"]')).toHaveCount(0)
      expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls)).toEqual([{ p_app_id: appId, p_event: 'dismissed' }])
      const ledger = await page.evaluate(() => (window as any).onboardingSetupPreview.cicdLedger.value)
      expect(ledger.dismissed_at).toBeTruthy()
      expect(ledger).not.toHaveProperty('marked_done_at')
      expect(ledger).not.toHaveProperty('ota_detected_at')
      expect(ledger).not.toHaveProperty('builder_detected_at')
      await page.goto(`/app/${appId}?version=3&otaInstalled=1`)
      await expect(page.locator('[data-test="cicd-nav-link"]')).toHaveCount(0)
    })
  }

  test('keeps the guide open and allows retrying when Skip cannot be saved', async ({ page }) => {
    await useNavigationFixture(page)
    await page.goto(`/app/${appId}/ci-cd?version=3&otaInstalled=1`)
    await page.evaluate(() => { (window as any).onboardingSetupPreview.state.cicdDismissError = true })
    const skip = page.locator('[data-test="cicd-guide-skip"]')
    await skip.click()
    await expect(page.getByText('Could not hide the CI/CD reminder. Please try again.', { exact: true })).toBeVisible()
    await expect(skip).toBeEnabled()
    await expect(page.getByRole('heading', { name: 'Automate live updates with CI/CD' })).toBeVisible()
    await expect(page.locator('[data-test="cicd-nav-link"]')).toBeVisible()
    await page.evaluate(() => { (window as any).onboardingSetupPreview.state.cicdDismissError = false })
    await skip.click()
    await expect(page.locator('[data-test="preview-app-dashboard"]')).toBeVisible()
  })

  test('does not navigate away from settings when a delayed Skip finishes', async ({ page }) => {
    await useNavigationFixture(page)
    await page.goto(`/app/${appId}/ci-cd?version=3&otaInstalled=1`)
    await page.evaluate(() => { (window as any).onboardingSetupPreview.state.cicdReminderDelayMs = 1000 })
    await page.locator('[data-test="cicd-guide-skip"]').click()
    await page.evaluate(appId => (window as any).onboardingSetupPreview.navigate(`/app/${appId}/settings`), appId)
    await expect(page.getByRole('heading', { name: 'App settings', exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.state.cicdReminderResponses)).toBe(1)
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(page).toHaveURL(`/app/${appId}/settings`)
    await expect(page.getByRole('heading', { name: 'App settings', exact: true })).toBeVisible()
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdLedger.value.dismissed_at)).toBeTruthy()
  })

  test('guides live updates from main through GitHub Actions step by step', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto(fixture)
    await expect(page.getByRole('heading', { name: 'Automate live updates with CI/CD' })).toBeVisible()
    await expect(page.locator('[data-test^="cicd-product-"]')).toHaveCount(0)
    await expect(page.getByText('What should CI ship?', { exact: true })).toHaveCount(0)
    await expect(page.locator('[data-test="cicd-strategy-main"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('[data-test="cicd-strategy-main"]')).toContainText('Every merge to main ships a live update to the production channel.')
    await expect(page.locator('[data-test="cicd-steps"]')).toHaveCount(0)
    await expect(page.locator('[data-test="cicd-choose-provider"]')).toBeVisible()

    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    const steps = page.locator('[data-test="cicd-steps"]')
    await expect(steps.getByRole('heading', { name: 'Set up GitHub Actions' })).toBeVisible()
    await expect(steps.locator('[data-test^="cicd-step-"]')).toHaveCount(4)
    await expect(page.locator('[data-test="cicd-pipeline-file"]')).toHaveText('.github/workflows/capgo.yml')
    const content = page.locator('[data-test="cicd-pipeline-content"]')
    await expect(content).toContainText("branches: ['main']")
    await expect(content).toContainText(`npx @capgo/cli@latest bundle upload ${appId} --channel production --auto-bump patch --fail-on-incompatible`)
    await expect(content).toContainText('CAPGO_TOKEN: ${{ secrets.CAPGO_TOKEN }}')
    await expect(page.locator('[data-test="cicd-step-secret"]')).toContainText('In capgo-release, add CAPGO_TOKEN as an environment secret')
    await expect(page.locator('[data-test="cicd-step-secret"]')).toContainText('gh secret set CAPGO_TOKEN')
    await expect(page.locator('[data-test="cicd-detection"]')).toContainText('Waiting for the first bundle uploaded from CI…')

    const keyCard = page.locator('[data-test="cicd-key-CAPGO_TOKEN"]')
    await expect(keyCard).toContainText('Role: App uploader')
    await keyCard.locator('[data-test="cicd-create-key-CAPGO_TOKEN"]').click()
    await expect(keyCard.locator('[data-test="cicd-key-value-CAPGO_TOKEN"]')).toHaveText('cap_ci_preview_key_1')
    await expect(keyCard).toContainText('Copy this key now. Capgo won\'t show it again.')
    // The key is tracked on the app so its first use from CI completes the step.
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls.filter((call: { p_event: string }) => call.p_event === 'key_created'))).toEqual([{
      p_app_id: appId,
      p_event: 'key_created',
      p_apikey_rbac_id: '00000000-0000-4000-8000-000000000001',
      p_selection: { product: 'ota', strategy: 'main', provider: 'github', setup_method: 'manual' },
    }])
    const [create] = (await previewState(page)).apikeyCreates
    expect(create).toEqual({
      name: `GitHub Actions CI (${appId})`,
      hashed: true,
      bindings: [
        { role_name: 'org_member', scope_type: 'org', org_id: '00000000-0000-4000-8000-000000000002' },
        { role_name: 'app_uploader', scope_type: 'app', org_id: '00000000-0000-4000-8000-000000000002', app_id: '00000000-0000-4000-8000-000000000003' },
      ],
    })

    await page.locator('[data-test="cicd-copy-pipeline"]').click()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('name: Capgo live updates')

    // The Builder entry uses its own role despite the saved live-update selection.
    await openGuide(page, 'builder')
    await selectManual(page)
    await expect(keyCard).toContainText('Role: App admin')
    await expect(keyCard.locator('[data-test="cicd-key-value-CAPGO_TOKEN"]')).toHaveCount(0)
    await keyCard.locator('[data-test="cicd-create-key-CAPGO_TOKEN"]').click()
    await expect(keyCard.locator('[data-test="cicd-key-value-CAPGO_TOKEN"]')).toHaveText('cap_ci_preview_key_1')
    expect((await previewState(page)).apikeyCreates[0].bindings[1].role_name).toBe('app_admin')
    // Save a Builder selection, then follow the Live Updates entry again.
    await page.locator('[data-test="cicd-platform-ios"]').uncheck()
    await openGuide(page, 'ota')
    await selectManual(page)
    await expect(keyCard).toContainText('Role: App uploader')
    await expect(keyCard.locator('[data-test="cicd-key-value-CAPGO_TOKEN"]')).toHaveCount(0)
  })

  test('creates a release key and a preview key for pull requests', async ({ page }) => {
    await page.goto(fixture)
    await page.locator('[data-test="cicd-strategy-pull_request"]').click()
    await page.locator('[data-test="cicd-provider-gitlab"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-file"]')).toHaveText('.gitlab-ci.yml')
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('on_stop: capgo-preview-cleanup')
    await expect(page.locator('[data-test="cicd-step-key"]').getByRole('heading')).toHaveText('Create the keys for CI')
    await expect(page.locator('[data-test="cicd-key-CAPGO_PREVIEW_TOKEN"]')).toContainText('Role: App preview')
    await expect(page.locator('[data-test="cicd-step-secret"]')).toContainText('Turn Protect variable off for CAPGO_PREVIEW_TOKEN')
    await expect(page.locator('[data-test="cicd-notes"]')).toContainText('its pr-<number> channel and bundle are deleted')
    await page.locator('[data-test="cicd-create-key-CAPGO_PREVIEW_TOKEN"]').click()
    await expect(page.locator('[data-test="cicd-key-value-CAPGO_PREVIEW_TOKEN"]')).toBeVisible()
    expect((await previewState(page)).apikeyCreates[0].bindings[1].role_name).toBe('app_preview')

    // Azure has no pull-request-closed event, so the guide explains manual cleanup.
    await page.locator('[data-test="cicd-provider-azure"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-note-cleanup-manual"]')).toContainText(`npx @capgo/cli@latest channel delete pr-<number> ${appId} --delete-bundle`)
    await expect(page.locator('[data-test="cicd-notes"]')).toContainText('Build validation')
    // A created key stays visible while the user switches providers.
    await expect(page.locator('[data-test="cicd-key-value-CAPGO_PREVIEW_TOKEN"]')).toBeVisible()
  })

  test('uses custom branches for main and preprod', async ({ page }) => {
    await page.goto(fixture)
    await page.locator('[data-test="cicd-strategy-main_preprod"]').click()
    await page.locator('[data-test="cicd-production-branch"]').fill('master')
    await page.locator('[data-test="cicd-preprod-branch"]').fill('staging')
    await page.locator('[data-test="cicd-provider-bitbucket"]').click()
    await selectManual(page)
    const content = page.locator('[data-test="cicd-pipeline-content"]')
    await expect(content).toContainText("'master':")
    await expect(content).toContainText("'staging':")
    await expect(content).toContainText('--channel preprod')
    await expect(page.locator('[data-test="cicd-key-CAPGO_TOKEN"]')).toContainText('Role: App developer')
    await page.locator('[data-test="cicd-preprod-branch"]').fill('bad branch')
    await expect(page.getByText('The pipeline uses preprod until then.')).toBeVisible()
    await expect(content).toContainText("'preprod':")
  })

  test('requires a separate tester channel when preprod is a production default', async ({ page }) => {
    await page.goto(`${fixture}&defaultChannel=preprod`)
    await page.locator('[data-test="cicd-strategy-main_preprod"]').click()
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    const channel = page.locator('[data-test="cicd-preprod-channel"]')
    const content = page.locator('[data-test="cicd-pipeline-content"]')
    await expect(page.locator('[data-test="cicd-tester-channel-collision"]')).toBeVisible()
    await expect(content).toHaveCount(0)
    await channel.fill('ci-testers')
    await expect(content).toContainText('--channel preprod --auto-bump')
    await expect(content).toContainText('--channel ci-testers --auto-bump')
    await expect(page.locator('[data-test="cicd-key-CAPGO_TOKEN"]')).toContainText('creates the ci-testers tester channel')
    await page.reload()
    await expect(channel).toHaveValue('ci-testers')
    await expect(content).toContainText('--channel ci-testers --auto-bump')
    await channel.fill('preprod,production')
    await expect(channel).toHaveAttribute('aria-invalid', 'true')
    await expect(content).toHaveCount(0)
  })

  test('starts native builds with stored credentials for the platform from the checklist', async ({ page }) => {
    await page.goto(`${fixture}&product=builder&platform=android`)
    await expect(page.getByRole('heading', { name: 'Automate native builds with CI/CD' })).toBeVisible()
    await expect(page.locator('[data-test^="cicd-product-"]')).toHaveCount(0)
    await expect(page.locator('[data-test="cicd-platform-android"]')).toBeChecked()
    await expect(page.locator('[data-test="cicd-platform-ios"]')).not.toBeChecked()
    await page.locator('[data-test="cicd-provider-circleci"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-steps"] [data-test^="cicd-step-"]')).toHaveCount(5)
    await expect(page.locator('[data-test="cicd-step-credentials"]')).toContainText(`npx @capgo/cli@latest build credentials push ${appId} --platform android`)
    await expect(page.locator('[data-test="cicd-key-CAPGO_TOKEN"]')).toContainText('Role: App admin')
    const content = page.locator('[data-test="cicd-pipeline-content"]')
    await expect(content).toContainText('npx cap sync android')
    await expect(content).toContainText(`npx @capgo/cli@latest build request ${appId} --platform android --use-stored-credentials`)
    await expect(content).not.toContainText('--platform ios')
    // The last platform cannot be unchecked: the pipeline must build something.
    await page.locator('[data-test="cicd-platform-android"]').click()
    await expect(page.locator('[data-test="cicd-platform-android"]')).toBeChecked()
    await page.locator('[data-test="cicd-platform-ios"]').click()
    await expect(content).toContainText('--platform ios')
    await expect(page.locator('[data-test="cicd-detection"]')).toContainText('Waiting for the first build requested from CI…')

    // Native preview credentials are available only to trusted, approved code.
    await page.locator('[data-test="cicd-strategy-pull_request"]').click()
    await expect(page.locator('[data-test="cicd-key-CAPGO_PREVIEW_TOKEN"]')).toContainText('Role: App admin')
    await expect(page.locator('[data-test="cicd-key-CAPGO_PREVIEW_TOKEN"]')).toContainText('Store it behind the approval restrictions below')
    await expect(content).toContainText('CAPGO_TOKEN="$CAPGO_PREVIEW_TOKEN" npx @capgo/cli@latest build request')
  })

  test('guides native previews through provider-enforced trust restrictions', async ({ page }) => {
    await page.goto(fixture)
    await openGuide(page, 'builder')
    await selectManual(page)
    await page.locator('[data-test="cicd-strategy-pull_request"]').click()
    await page.locator('[data-test="cicd-provider-gitlab"]').click()
    await selectManual(page)
    const trust = page.locator('[data-test="cicd-builder-preview-trust"]')
    await expect(trust).toContainText('Keep CAPGO_PREVIEW_TOKEN Protected and Masked')
    await expect(trust).toContainText('Both branches must be protected')
    await expect(page.locator('[data-test="cicd-step-secret"]')).not.toContainText('Turn Protect variable off')
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('CI_MERGE_REQUEST_SOURCE_BRANCH_PROTECTED')
    for (const [provider, instruction] of [
      ['github', 'Required reviewers'],
      ['azure', 'Approvals and checks'],
      ['bitbucket', 'only admins to deploy'],
      ['circleci', 'remove All members'],
      ['other', 'manual step in editable pipeline code alone is insufficient'],
    ]) {
      await page.locator(`[data-test="cicd-provider-${provider}"]`).click()
      await selectManual(page)
      await expect(trust).toContainText(instruction)
    }
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-step-secret"]')).toContainText('gh secret set CAPGO_PREVIEW_TOKEN --env capgo-builder-preview')
    await openGuide(page, 'ota')
    await selectManual(page)
    await expect(trust).toHaveCount(0)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).not.toContainText('capgo-builder-preview')
  })

  test('protects encrypted preview keys behind trusted provider approvals', async ({ page }) => {
    await page.goto(`${fixture}&encrypted=1`)
    await page.locator('[data-test="cicd-strategy-pull_request"]').click()
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    const trust = page.locator('[data-test="cicd-encrypted-preview-trust"]')
    const secrets = page.locator('[data-test="cicd-step-secret"]')
    const content = page.locator('[data-test="cicd-pipeline-content"]')
    await expect(trust).toContainText('authenticates bundles for your app, including production')
    await expect(trust).toContainText('Required reviewers')
    await expect(secrets).toContainText('gh secret set CAPGO_PRIVATE_KEY_BASE64 --env capgo-encrypted-preview')
    await expect(secrets).toContainText('gh secret set CAPGO_PREVIEW_TOKEN --env capgo-encrypted-preview')
    await expect(content).toContainText('environment: capgo-encrypted-preview')
    await expect(page.locator('[data-test="cicd-notes"]')).toContainText('Pull request previews get a unique version name for each run.')
    await expect(page.locator('[data-test="cicd-note-cleanup"]')).toContainText('approve its cleanup job in capgo-encrypted-preview')

    await page.locator('[data-test="cicd-provider-gitlab"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-notes"]')).toContainText('--auto-bump patch gives each upload the next free version number')
    await expect(trust).toContainText('Keep CAPGO_PREVIEW_TOKEN and CAPGO_PRIVATE_KEY_BASE64 Protected and Masked')
    await expect(trust).toContainText('Environment scope set to capgo/pr-*')
    await expect(trust).toContainText('Both branches must be protected')
    await expect(secrets).not.toContainText('Turn Protect variable off')
    await expect(content).toContainText('CI_MERGE_REQUEST_SOURCE_BRANCH_PROTECTED')

    for (const [provider, instruction] of [
      ['azure', 'Approvals and checks'],
      ['bitbucket', 'Build approved encrypted previews'],
      ['circleci', 'approve-encrypted-preview'],
      ['other', 'manual step in editable pipeline code alone is insufficient'],
    ]) {
      await page.locator(`[data-test="cicd-provider-${provider}"]`).click()
      await selectManual(page)
      await expect(trust).toContainText(instruction)
    }
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await page.locator('[data-test="cicd-encrypted"]').uncheck()
    await expect(page.locator('[data-test="cicd-note-cleanup"]')).toContainText('channel and bundle are deleted')
    await expect(trust).toHaveCount(0)
    await expect(content).not.toContainText('capgo-encrypted-preview')
  })

  test('requires an existing release target before generating a pipeline', async ({ page }) => {
    await page.goto(`${fixture}&defaultChannel=0`)
    await page.locator('[data-test="cicd-provider-other"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-no-default-channel"]')).toBeVisible()
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toHaveCount(0)
    await expect(page.locator('[data-test="cicd-step-key"]')).toHaveCount(0)
    await expect(page.locator('[data-test="cicd-no-default-channel"]')).toContainText('Create a channel with at least one platform enabled')
    await expect(page.locator('[data-test="cicd-no-default-channel"] a')).toHaveAttribute('href', `/app/${appId}/channels`)
    await page.locator('[data-test="cicd-strategy-pull_request"]').click()
    await expect(page.locator('[data-test="cicd-steps"]')).toHaveCount(0)
    await page.reload()
    await expect(page.locator('[data-test="cicd-provider-other"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('[data-test="cicd-steps"]')).toHaveCount(0)
    await openGuide(page, 'builder')
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-steps"]')).toBeVisible()
  })

  test('selects and remembers an existing private target without widening the key role', async ({ page }) => {
    await page.goto(`${fixture}&defaultChannel=0&privateChannel=internal-release`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-steps"]')).toHaveCount(0)
    await page.locator('[data-test="cicd-production-target"]').selectOption('internal-release')
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('--channel internal-release --auto-bump patch')
    await expect(page.locator('[data-test="cicd-key-CAPGO_TOKEN"]')).toContainText('Role: App uploader')
    await page.reload()
    await expect(page.locator('[data-test="cicd-production-target"]')).toHaveValue('internal-release')
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('--channel internal-release --auto-bump patch')
    await page.goto(`${fixture}&defaultChannel=0&privateChannel=another-release`)
    await expect(page.locator('[data-test="cicd-production-target"]')).toHaveValue('')
    await expect(page.locator('[data-test="cicd-steps"]')).toHaveCount(0)
  })

  test('refreshes created or deleted production targets before generating jobs', async ({ page }) => {
    await page.goto(`${fixture}&defaultChannel=0`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-steps"]')).toHaveCount(0)
    await page.evaluate((appId) => {
      (window as any).onboardingSetupPreview.state.channels.push({ id: 1, app_id: appId, name: 'internal-release', public: false, ios: true })
    }, appId)
    await page.locator('[data-test="cicd-targets-refresh"]').click()
    await page.locator('[data-test="cicd-production-target"]').selectOption('internal-release')
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('--channel internal-release --auto-bump patch')
    await page.evaluate(() => { (window as any).onboardingSetupPreview.state.channels = [] })
    await page.locator('[data-test="cicd-targets-refresh"]').click()
    await expect(page.locator('[data-test="cicd-steps"]')).toHaveCount(0)
    await page.evaluate((appId) => {
      (window as any).onboardingSetupPreview.state.channels.push({ id: 2, app_id: appId, name: 'stable', public: true, ios: true })
    }, appId)
    await page.locator('[data-test="cicd-targets-refresh"]').click()
    await expect(page.locator('[data-test="cicd-no-default-channel"]')).toHaveCount(0)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('--channel stable --auto-bump patch')
  })

  test('keeps the real default channel and blocks one the CLI cannot target', async ({ page }) => {
    await page.goto(`${fixture}&defaultChannel=${encodeURIComponent('Live app')}`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText(`--channel 'Live app' --auto-bump patch`)
    for (const channel of ['beta,stable', '${{ github.event.head_commit.message }}', '$(releaseChannel)', '$[[ inputs.channel ]]', '<< pipeline.git.branch >>']) {
      await page.goto(`${fixture}&defaultChannel=${encodeURIComponent(channel)}`)
      await expect(page.locator('[data-test="cicd-channel-unsupported"]')).toContainText(`"${channel}"`)
      await expect(page.locator('[data-test="cicd-steps"]')).toHaveCount(0)
    }
    // Native builds don't upload to a channel, so they stay available.
    await openGuide(page, 'builder')
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-channel-unsupported"]')).toHaveCount(0)
    await expect(page.locator('[data-test="cicd-steps"]')).toBeVisible()
  })

  test('shows when CI already shipped this app', async ({ page }) => {
    await page.goto(`${fixture}&cicd=detected`)
    await expect(page.locator('[data-test="cicd-status-detected"]')).toContainText('CI/CD is connected: Capgo received a bundle from GitHub Actions on')
    await expect(page.locator('[data-test="cicd-mark-done"]')).toHaveCount(0)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-detection"]')).toContainText('CI/CD is connected')
    await expect(page.locator('[data-test="cicd-detection-refresh"]')).toHaveCount(0)
  })

  test('lets users who already deploy from CI mark it as set up', async ({ page }) => {
    await page.goto(fixture)
    await page.locator('[data-test="cicd-mark-done"]').click()
    await expect(page.locator('[data-test="cicd-status-marked-done"]')).toContainText('Marked as set up on')
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls)).toEqual([{ p_app_id: appId, p_event: 'marked_done' }])
    await page.goto(`${fixture}&cicd=marked`)
    await expect(page.locator('[data-test="cicd-status-marked-done"]')).toBeVisible()
    await expect(page.locator('[data-test="cicd-mark-done"]')).toHaveCount(0)
  })

  test('ships to every default channel when each platform has its own', async ({ page }) => {
    await page.goto(`${fixture}&defaultChannels=production-ios|production-android`)
    await page.locator('[data-test="cicd-provider-gitlab"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText(`bundle upload ${appId} --channel production-android,production-ios --auto-bump patch`)
    await expect(page.locator('[data-test="cicd-strategy-main"]')).toContainText('ships a live update to the production-android, production-ios channel')
  })

  test('restores the encryption key in CI when the app encrypts its bundles', async ({ page }) => {
    await page.goto(`${fixture}&encrypted=1`)
    await expect(page.locator('[data-test="cicd-encrypted"]')).toBeChecked()
    await expect(page.locator('[data-test="cicd-encryption"]')).toContainText('A production channel has an encrypted bundle')
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-encryption-secret"]')).toContainText(`base64 < .capgo_key_v2 | tr -d '\\n' | gh secret set CAPGO_PRIVATE_KEY_BASE64`)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('echo "$CAPGO_PRIVATE_KEY_BASE64" | base64 -d > .capgo_key_v2')
    await expect(page.locator('[data-test="cicd-note-encryption"]')).toBeVisible()
    await page.locator('[data-test="cicd-encrypted"]').uncheck()
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).not.toContainText('base64 -d > .capgo_key_v2')
    await expect(page.locator('[data-test="cicd-encryption-secret"]')).toHaveCount(0)
  })

  for (const source of ['encrypted', 'rolloutEncrypted']) {
    test(`restores encryption from ${source} session metadata without a key identifier`, async ({ page }) => {
      await page.goto(`${fixture}&${source}=1&sessionKeyOnly=1`)
      await expect(page.locator('[data-test="cicd-encrypted"]')).toBeChecked()
      await page.locator('[data-test="cicd-provider-github"]').click()
      await selectManual(page)
      await expect(page.locator('[data-test="cicd-encryption-secret"]')).toBeVisible()
      await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('echo "$CAPGO_PRIVATE_KEY_BASE64" | base64 -d > .capgo_key_v2')
      const select = (await previewState(page)).channelSelects.join('\n')
      expect(select).toMatch(/current_version:app_versions!channels_version_fkey\([^)]*\bsession_key\b/)
      expect(select).toMatch(/rollout_bundle:app_versions!channels_rollout_version_fkey\([^)]*\bsession_key\b/)
    })
  }

  test('explains when only an admin can create the CI key', async ({ page }) => {
    await page.goto(`${fixture}&apikeyError=forbidden_binding`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await page.locator('[data-test="cicd-create-key-CAPGO_TOKEN"]').click()
    await expect(page.getByRole('alert')).toHaveText('Only organization admins can create this key. Ask an admin, or create it on the API keys page.')
  })
  test('ignores public channels without an enabled platform', async ({ page }) => {
    await page.goto(`${fixture}&defaultChannel=stable&disabledPublicChannel=1`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    const content = page.locator('[data-test="cicd-pipeline-content"]')
    await expect(content).toContainText('--channel stable --auto-bump patch')
    await expect(content).not.toContainText('disabled-public')
  })

  for (const setting of ['channels', 'encryption'] as const) {
    test(`blocks pipeline generation until ${setting} can be read`, async ({ page }) => {
      await page.goto(`${fixture}&defaultChannel=stable&${setting === 'channels' ? 'channelError' : 'encryptionError'}=1`)
      await page.locator('[data-test="cicd-provider-github"]').click()
      await selectManual(page)
      await expect(page.locator(`[data-test="cicd-${setting}-retry"]`)).toBeVisible()
      await expect(page.locator('[data-test="cicd-pipeline-content"]')).toHaveCount(0)
      await page.evaluate((key) => {
        (window as any).onboardingSetupPreview.state[key] = false
      }, setting === 'channels' ? 'channelError' : 'encryptionError')
      await page.locator(`[data-test="cicd-${setting}-retry"]`).click()
      await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('--channel stable --auto-bump patch')
    })
  }

  test('waits for encryption detection before showing a pipeline', async ({ page }) => {
    await page.clock.install()
    await page.goto(`${fixture}&encrypted=1&encryptionDelay=2000`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toHaveCount(0)
    await page.clock.fastForward(2000)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('CAPGO_PRIVATE_KEY_BASE64')
  })

  test('waits for the app owner encryption policy on a direct visit', async ({ page }) => {
    await page.clock.install()
    await page.goto(`${fixture}&wrongOrg=1&policyRequired=1&policyDelay=2000`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toHaveCount(0)
    await page.clock.fastForward(2000)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('CAPGO_PRIVATE_KEY_BASE64')
    await expect(page.locator('[data-test="cicd-encrypted"]')).toBeChecked()
    await expect(page.locator('[data-test="cicd-encrypted"]')).toBeDisabled()
    expect((await previewState(page)).policyQueries).toEqual([{ appId, ownerOrgId: '00000000-0000-4000-8000-000000000002' }])
  })

  test('retries failed organization policy reads and keeps Builder available', async ({ page }) => {
    await page.goto(`${fixture}&policyError=1&policyRequired=1`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-encryption-retry"]')).toBeVisible()
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toHaveCount(0)
    await openGuide(page, 'builder')
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('build request')
    await openGuide(page, 'ota')
    await selectManual(page)
    await page.evaluate(() => { (window as any).onboardingSetupPreview.state.policyError = false })
    await page.locator('[data-test="cicd-encryption-retry"]').click()
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('CAPGO_PRIVATE_KEY_BASE64')
  })

  test('reads required encryption with app-scoped access and no organization read', async ({ page }) => {
    await page.goto(`${fixture}&orgReadDenied=1&policyRequired=1`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('CAPGO_PRIVATE_KEY_BASE64')
    expect((await previewState(page)).orgPolicyReads).toBe(0)
  })

  test('uses encrypted production targets despite newer plaintext tester bundles', async ({ page }) => {
    await page.goto(`${fixture}&bundle=2.0.0&productionEncrypted=1`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('CAPGO_PRIVATE_KEY_BASE64')
    await expect(page.locator('[data-test="cicd-encrypted"]')).toBeChecked()
    expect((await previewState(page)).encryptionQueries).toEqual([])
  })

  test('keeps plaintext production independent from encrypted tester bundles', async ({ page }) => {
    await page.goto(`${fixture}&encrypted=1&productionEncrypted=0`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toBeVisible()
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).not.toContainText('CAPGO_PRIVATE_KEY_BASE64')
    await expect(page.locator('[data-test="cicd-encrypted"]')).not.toBeChecked()
  })

  test('covers encrypted defaults and enabled rollout targets', async ({ page }) => {
    for (const query of ['defaultChannels=ios-release|android-release&encryptedChannel=android-release', 'rolloutEncrypted=1']) {
      await page.goto(`${fixture}&${query}`)
      await page.locator('[data-test="cicd-provider-github"]').click()
      await selectManual(page)
      await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('CAPGO_PRIVATE_KEY_BASE64')
    }
  })

  test('resets an encryption override when selecting another private target', async ({ page }) => {
    await page.goto(`${fixture}&defaultChannel=0&privateChannels=plain|secure&encryptedChannel=secure`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await page.locator('[data-test="cicd-production-target"]').selectOption('secure')
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('CAPGO_PRIVATE_KEY_BASE64')
    await page.locator('[data-test="cicd-encrypted"]').uncheck()
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).not.toContainText('CAPGO_PRIVATE_KEY_BASE64')
    await page.locator('[data-test="cicd-production-target"]').selectOption('plain')
    await page.locator('[data-test="cicd-production-target"]').selectOption('secure')
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('CAPGO_PRIVATE_KEY_BASE64')
  })

  test('requires an explicit encryption choice for unreadable production metadata', async ({ page }) => {
    await page.goto(`${fixture}&productionUnknown=1`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-encryption-choice"]')).toBeVisible()
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toHaveCount(0)
    await openGuide(page, 'builder')
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('build request')
    await openGuide(page, 'ota')
    await selectManual(page)
    await page.locator('[data-test="cicd-encryption-choice-plaintext"]').check()
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toBeVisible()
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).not.toContainText('CAPGO_PRIVATE_KEY_BASE64')
    await page.locator('[data-test="cicd-encryption-choice-encrypted"]').check()
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('CAPGO_PRIVATE_KEY_BASE64')
  })

  test('honors required encryption even without readable production metadata', async ({ page }) => {
    await page.goto(`${fixture}&productionUnknown=1&policyRequired=1`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('CAPGO_PRIVATE_KEY_BASE64')
    await expect(page.locator('[data-test="cicd-encrypted"]')).toBeDisabled()
    await expect(page.locator('[data-test="cicd-encryption-choice"]')).toHaveCount(0)
  })

  test('ignores stale policy responses after an owner change', async ({ page }) => {
    await page.clock.install()
    await page.goto(`${fixture}&policyDelay=3000`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await page.evaluate(() => {
      const preview = (window as any).onboardingSetupPreview
      preview.state.policyDelayMs = 0
      preview.state.policyRequired = true
      preview.ownerOrgId.value = '00000000-0000-4000-8000-000000000003'
    })
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toContainText('CAPGO_PRIVATE_KEY_BASE64')
    await page.clock.fastForward(3000)
    await expect(page.locator('[data-test="cicd-encrypted"]')).toBeChecked()
    await expect(page.locator('[data-test="cicd-encrypted"]')).toBeDisabled()
    expect((await previewState(page)).policyQueries.map((query: { ownerOrgId: string }) => query.ownerOrgId)).toEqual([
      '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003',
    ])
  })

  test('ignores stale channel responses after an owner change', async ({ page }) => {
    await page.clock.install()
    await page.goto(`${fixture}&encrypted=1&channelDelay=3000`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await page.evaluate(() => {
      const preview = (window as any).onboardingSetupPreview
      preview.state.channelDelayMs = 0
      preview.state.channels[0].current_version = { name: '2.0.0', key_id: null, deleted: false, deleted_at: null }
      preview.ownerOrgId.value = '00000000-0000-4000-8000-000000000003'
    })
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toBeVisible()
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).not.toContainText('CAPGO_PRIVATE_KEY_BASE64')
    await page.clock.fastForward(3000)
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).not.toContainText('CAPGO_PRIVATE_KEY_BASE64')
  })

  test('retries key registration without replacing the one-time key', async ({ page }) => {
    await page.goto(`${fixture}&registrationError=1`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await page.locator('[data-test="cicd-create-key-CAPGO_TOKEN"]').click()
    await expect(page.locator('[data-test="cicd-key-value-CAPGO_TOKEN"]')).toHaveText('cap_ci_preview_key_1')
    await expect(page.locator('[data-test="cicd-key-registration-error-CAPGO_TOKEN"]')).toBeVisible()
    await page.evaluate(() => { (window as any).onboardingSetupPreview.state.cicdRegistrationError = false })
    await page.locator('[data-test="cicd-key-registration-retry-CAPGO_TOKEN"]').click()
    await expect(page.locator('[data-test="cicd-key-registration-error-CAPGO_TOKEN"]')).toHaveCount(0)
    await expect(page.locator('[data-test="cicd-key-value-CAPGO_TOKEN"]')).toHaveText('cap_ci_preview_key_1')
    expect((await previewState(page)).apikeyCreates).toHaveLength(1)
    const calls = await page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls.filter((call: { p_event: string }) => call.p_event === 'key_created'))
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual(calls[0])
  })

  for (const source of ['ci', 'key'] as const) {
    test(`keeps polling for Builder ${source} evidence when only live updates are connected`, async ({ page }) => {
      await page.clock.install()
      await page.goto(`${fixture}&cicd=detected`)
      await page.locator('[data-test="cicd-provider-github"]').click()
      await selectManual(page)
      await expect(page.locator('[data-test="cicd-detection"]')).toContainText('received a bundle')
      await openGuide(page, 'builder')
      await selectManual(page)
      await expect(page.locator('[data-test="cicd-detection"]')).toContainText('Waiting for the first build requested from CI')
      await expect(page.locator('[data-test="cicd-status-detected"]')).toHaveCount(0)
      await page.evaluate((source) => {
        (window as any).onboardingSetupPreview.state.cicdRemoteLedger = {
          ota_detected_at: '2026-11-06T10:00:00.000Z',
          builder_detected_at: '2026-11-06T12:00:00.000Z',
          builder_detected_via: source,
          builder_ci_provider: source === 'ci' ? 'Azure Pipelines' : null,
          detected_via: 'ci',
          ci_provider: 'GitHub Actions',
        }
      }, source)
      // Let the setup-method write settle before the poll checks for pending writes.
      await page.clock.runFor(15000)
      await expect(page.locator('[data-test="cicd-detection"]')).toContainText(source === 'ci' ? 'received a build request from Azure Pipelines' : 'received a build request from the CI key created here')
    })
  }

  test('checks overdue CI status on return and spaces subsequent polls from that check', async ({ page }) => {
    const time = new Date('2026-11-06T12:00:00Z')
    await page.clock.install({ time: new Date(time.getTime() - 60_000) })
    await page.clock.pauseAt(time)
    await page.goto(fixture)
    const setVisibility = (state: DocumentVisibilityState) => page.evaluate((value) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value })
      document.dispatchEvent(new Event('visibilitychange'))
    }, state)
    const reads = async () => (await previewState(page)).cicdStatusRequests
    await expect.poll(reads).toBe(1)

    await setVisibility('hidden')
    await page.clock.fastForward(3000)
    await setVisibility('visible')
    expect(await reads()).toBe(1)
    await page.clock.fastForward(12000)
    await expect.poll(reads).toBe(2)

    await setVisibility('hidden')
    await page.clock.fastForward(29000)
    expect(await reads()).toBe(2)
    await setVisibility('visible')
    await expect.poll(reads).toBe(3)
    await setVisibility('hidden')
    await setVisibility('visible')
    await page.clock.fastForward(1000)
    expect(await reads()).toBe(3)

    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.cicdRemoteLedger = { ota_detected_at: '2026-11-06T12:00:50Z' }
    })
    await page.clock.fastForward(14000)
    await expect(page.locator('[data-test="cicd-status-detected"]')).toBeVisible()
    await setVisibility('hidden')
    await page.clock.fastForward(16000)
    await setVisibility('visible')
    expect(await reads()).toBe(4)
  })

  test('keeps a saved completion when an older status read finishes', async ({ page }) => {
    await page.goto(fixture)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await expect(page.locator('[data-test="cicd-detection-refresh"]')).toBeEnabled()
    const before = await previewState(page)
    await page.evaluate(() => { (window as any).onboardingSetupPreview.state.cicdStatusDelayMs = 800 })
    await page.locator('[data-test="cicd-detection-refresh"]').click()
    await expect.poll(async () => (await previewState(page)).cicdStatusRequests).toBe(before.cicdStatusRequests + 1)
    await page.locator('[data-test="cicd-mark-done"]').click()
    await expect(page.locator('[data-test="cicd-status-marked-done"]')).toBeVisible()
    await expect.poll(async () => (await previewState(page)).cicdStatusResponses).toBe(before.cicdStatusResponses + 1)
    await expect(page.locator('[data-test="cicd-status-marked-done"]')).toBeVisible()
  })

  test('saves manual completion after an in-flight key registration', async ({ page }) => {
    await page.clock.install()
    await page.goto(`${fixture}&registrationDelay=2500`)
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await page.locator('[data-test="cicd-create-key-CAPGO_TOKEN"]').click()
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls.filter((call: { p_event: string }) => call.p_event === 'key_created').length)).toBe(1)
    await page.locator('[data-test="cicd-mark-done"]').click()
    await expect(page.locator('[data-test="cicd-mark-done"]')).toBeDisabled()
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls.map((call: { p_event: string }) => call.p_event))).toEqual(['method_selected', 'key_created'])
    await page.clock.fastForward(2500)
    await expect(page.locator('[data-test="cicd-status-marked-done"]')).toBeVisible()
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls.map((call: { p_event: string }) => call.p_event))).toEqual(['method_selected', 'key_created', 'marked_done'])
    await expect(page.locator('[data-test="cicd-key-value-CAPGO_TOKEN"]')).toHaveText('cap_ci_preview_key_1')
    await expect(page.locator('[data-test="cicd-mark-done"]')).toHaveCount(0)
  })

  test('requires separate production and preproduction branches', async ({ page }) => {
    await page.goto(fixture)
    await page.locator('[data-test="cicd-strategy-main_preprod"]').click()
    await page.locator('[data-test="cicd-provider-github"]').click()
    await selectManual(page)
    await page.locator('[data-test="cicd-preprod-branch"]').fill('main')
    await expect(page.locator('[data-test="cicd-branches-equal"]')).toBeVisible()
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toHaveCount(0)
    await page.locator('[data-test="cicd-preprod-branch"]').fill('preprod')
    await expect(page.locator('[data-test="cicd-pipeline-content"]')).toBeVisible()
  })

})
