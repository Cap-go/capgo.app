import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'

const fixture = '/playwright/fixtures/onboarding-setup.html'
const instructions = '[data-test="setup-checklist-instructions"]'

async function openTask(page: Page, id: string) {
  const toggle = page.locator('[data-test="setup-checklist-toggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false')
    await toggle.click()
  await page.locator(`[data-test="app-onboarding-cli-step-${id}"] button`).click()
}

async function advanceProgressPolls(page: Page, count: number) {
  for (let i = 0; i < count; i++) {
    const requests = await page.evaluate(() => (window as any).onboardingSetupPreview.state.requests)
    await page.clock.runFor(2000)
    // Let response parsing finish between ticks, as it does with the real clock.
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.state.requests)).toBe(requests + 1)
  }
}

test.describe('Actionable onboarding setup checklist', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(fixture)
    await expect(page.getByRole('heading', { name: 'Set up your first live update' })).toBeVisible()
  })

  test('shows all steps by default, allows hiding them and distinguishes inspecting a task from completing it', async ({ page }) => {
    const toggle = page.locator('[data-test="setup-checklist-toggle"]')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(toggle).toHaveText('Hide steps')
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toBeVisible()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle).toHaveText('Show all 7 steps')
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toBeHidden()
    await expect(page.locator(instructions)).toContainText('Current task · 1 of 7')
    await toggle.click()
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toBeVisible()
    await expect(page.locator('[data-test^="app-onboarding-cli-step-"]')).toHaveCount(7)
    await expect(page.locator('[data-test^="app-onboarding-cli-step-"] button')).toContainText([
      'Start guided setup',
      'Create a channel',
      'Install Capgo Updater',
      'Add the app-ready code',
      'Run your app on a device',
      'Publish your first update',
      'Deliver an update to a device',
    ])
    await expect(page.getByRole('button', { name: 'Explore dashboard', exact: true })).toBeVisible()
    await expect(page.locator(instructions).getByRole('button', { name: 'Explore dashboard', exact: true })).toHaveCount(0)
    await expect(page.locator(instructions).getByRole('heading', { name: 'Start guided setup' })).toBeVisible()
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('0 of 7 complete')
    const aiButton = page.getByRole('button', { name: 'Copy AI prompt', exact: true })
    await expect(aiButton).toHaveCount(1)
    await expect(page.locator('[data-test="setup-checklist-task-actions"]').getByRole('button', { name: 'Copy AI prompt', exact: true })).toBeVisible()
    await expect(page.locator(instructions).getByRole('link', { name: 'Manual setup guide', exact: false })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Manual setup guide', exact: false })).toHaveCount(1)
    await expect(page.locator(instructions).getByRole('button', { name: 'Send setup instructions', exact: true })).toHaveCount(0)

    await openTask(page, 'run_device')
    await expect(page.locator(instructions).getByRole('heading', { name: 'Run your app on a device' })).toBeVisible()
    await expect(page.locator(instructions)).toContainText('Choose iOS or Android, build your app with Capgo installed')
    await expect(page.locator('[data-test="setup-checklist-start-actions"]')).toHaveCount(0)
    await expect(aiButton).toBeVisible()
    await expect(page.locator('[data-test="setup-checklist-task-actions"] button, [data-test="setup-checklist-task-actions"] a')).toHaveCount(3)
    await aiButton.click()
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.events.filter((event: string) => event === 'copy-ai').length)).toBe(1)
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.copyAiPlacements)).toEqual(['checklist'])
    await expect(page.locator('[data-test="app-onboarding-cli-step-run_device"]')).toHaveAttribute('data-status', 'pending')
    await page.getByRole('button', { name: 'Back to the current task' }).click()
    await expect(page.locator(instructions).getByRole('heading', { name: 'Start guided setup' })).toBeVisible()
    await expect(page.locator('[data-test="setup-checklist-ai-agent"]')).toHaveCount(0)

    await page.locator('[data-test="setup-checklist-copy-command"]').click()
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.events)).toContain('copy-command')
    await aiButton.click()
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.events.filter((event: string) => event === 'copy-ai').length)).toBe(2)
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.copyAiPlacements)).toEqual(['checklist', 'start'])
    await expect(page.getByText('They’ll need to complete the setup for you.', { exact: false })).toBeVisible()
    await page.getByRole('button', { name: 'Send setup instructions', exact: true }).click()
    await expect(page.locator('#invite-email')).toBeVisible()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: 'Explore dashboard', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.events)).toContain('explore')
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('0 of 7 complete')
    await page.getByRole('button', { name: 'Don\'t show this again' }).click()
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.events)).toContain('hide')
  })

  test('follows persisted progress, stops polling on completion, and keeps CI/CD optional', async ({ page }) => {
    const time = new Date('2026-09-16T12:00:00Z')
    await page.clock.install({ time: new Date(time.getTime() - 60_000) })
    await page.clock.pauseAt(time)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(fixture)
    // Narrow screens start with the list collapsed so the current task reads first.
    const listToggle = page.locator('[data-test="setup-checklist-toggle"]')
    await expect(listToggle).toHaveAttribute('aria-expanded', 'false')
    await listToggle.click()
    const optionalStep = page.locator('[data-test="setup-checklist-cicd-step"]')
    const cicdGuide = optionalStep.getByRole('link', { name: 'Set up CI/CD', exact: true })
    const cicdPath = '/app/com.example.onboarding-preview/ci-cd?product=ota'
    await expect(page.locator('[data-test="onboarding-setup-cli"] nav ol > li')).toHaveCount(7)
    await expect(page.locator('ol [data-test="setup-checklist-cicd-step"]')).toHaveCount(0)
    await expect(optionalStep).toContainText('Optional next step')
    await expect(optionalStep).toContainText('Automate updates with CI/CD')
    await expect(optionalStep.locator('button, input')).toHaveCount(0)
    // The guide opens in the console, next to the checklist, instead of the docs.
    await expect(cicdGuide).toHaveAttribute('href', cicdPath)
    await expect(cicdGuide).not.toHaveAttribute('target', '_blank')
    await cicdGuide.click()
    await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).search).toBe(cicdPath)
    expect(await page.evaluate(() => {
      const { appWrites, setupWrites, userWrites, skips, steps, outcome } = (window as any).onboardingSetupPreview.state
      return { appWrites, setupWrites, userWrites, skips, steps, outcome }
    })).toEqual({ appWrites: [], setupWrites: [], userWrites: [], skips: [], steps: {}, outcome: 'in_progress' })
    await expect(page.locator('[data-test^="app-onboarding-cli-step-"]')).toHaveCount(7)
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('0 of 7 complete')
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.steps = {
        login_cli_mcp: { status: 'done' },
        add_code: { status: 'skipped' },
        add_encryption: { status: 'skipped' },
        select_platform: { status: 'done' },
        build_project: { status: 'done' },
        add_code_change: { status: 'done' },
        completion: { status: 'done' },
      }
    })
    await advanceProgressPolls(page, 1)
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('2 of 7 complete')
    await expect(page.locator(instructions).getByRole('heading', { name: 'Create a channel' })).toBeVisible()
    await expect(page.locator('[data-test="setup-checklist-start-actions"]')).toHaveCount(0)
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_code"]')).toHaveAttribute('data-status', 'skipped')
    for (const id of ['add_encryption', 'select_platform', 'build_project', 'add_code_change', 'completion'])
      await expect(page.locator(`[data-test="app-onboarding-cli-step-${id}"]`)).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.version)).toBe(3)
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.steps.build_project)).toEqual({ status: 'done' })

    // Browsing a future task should survive background progress updates.
    await openTask(page, 'run_device')
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.steps.add_updater = { status: 'done' }
    })
    await advanceProgressPolls(page, 1)
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('3 of 7 complete')
    await expect(page.locator(instructions).getByRole('heading', { name: 'Run your app on a device' })).toBeVisible()

    await page.evaluate(() => {
      Object.assign((window as any).onboardingSetupPreview.state.steps, {
        run_device: { status: 'done' },
        upload_bundle: { status: 'done' },
        test_update: { status: 'done' },
      })
    })
    await advanceProgressPolls(page, 1)
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('6 of 7 complete')
    for (const id of ['run_device', 'upload_bundle', 'test_update'])
      await expect(page.locator(`[data-test="app-onboarding-cli-step-${id}"]`)).toHaveAttribute('data-status', 'done')

    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.outcome = 'completed'
    })
    await advanceProgressPolls(page, 1)
    await expect(page.getByRole('heading', { name: 'Guided setup complete' })).toBeVisible()
    await expect(page.locator('[data-test^="app-onboarding-cli-step-"]')).toHaveCount(7)
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('6 of 7 complete')
    const toggle = page.locator('[data-test="setup-checklist-toggle"]')
    if (await toggle.getAttribute('aria-expanded') === 'false')
      await toggle.click()
    await cicdGuide.scrollIntoViewIfNeeded()
    await expect(cicdGuide).toBeVisible()
    await expect(page.getByRole('button', { name: 'Explore dashboard', exact: true })).toHaveCount(0)
    const requests = await page.evaluate(() => (window as any).onboardingSetupPreview.state.requests)
    const channelRequests = await page.evaluate(() => (window as any).onboardingSetupPreview.state.channelRequests)
    await page.clock.runFor(10_000)
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.requests)).toBe(requests)
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.channelRequests)).toBe(channelRequests)
    await page.getByRole('button', { name: 'Open your app', exact: true }).click()
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.events)).toContain('complete')
  })

  test('polls one endpoint every two seconds with consecutive N and the app id on every request', async ({ page }) => {
    const time = new Date('2026-09-16T12:00:00Z')
    await page.clock.install({ time: new Date(time.getTime() - 60_000) })
    await page.clock.pauseAt(time)
    await page.goto(fixture)
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.state.polls.length)).toBe(1)
    await page.clock.runFor(10_000)
    const polls = await page.evaluate(() => (window as any).onboardingSetupPreview.state.polls)
    expect(polls.map((poll: any) => poll.N)).toEqual([0, 1, 2, 3, 4, 5])
    expect(polls.every((poll: any) => poll.appId === 'com.example.onboarding-preview')).toBe(true)
    expect(polls.map((poll: any) => poll.initial)).toEqual([true, false, false, false, false, false])
  })

  test('shows the same seven goals for every checklist version in the compact checklist', async ({ page }) => {
    for (const version of [1, 2, 3]) {
      await page.goto(`${fixture}?version=${version}&view=compact`)
      const checklist = page.locator('[data-test="app-onboarding-cli-steps"]')
      await checklist.getByRole('button').click()
      await expect(checklist.locator('li')).toHaveCount(7)
      await expect(checklist).toContainText('Publish your first update')
      await expect(checklist).toContainText('0 of 7 steps')
      expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.version)).toBe(version)
    }
  })

  test('shows a relevant guide for every selected task in both checklist versions', async ({ page, context }) => {
    const onboarding = 'https://capgo.app/docs/getting-started/onboarding/'
    const guides: Record<string, string> = {
      add_app: onboarding,
      login_cli_mcp: onboarding,
      add_channel: `${onboarding}#step-3-create-production-channel`,
      add_updater: `${onboarding}#step-4-install-updater-plugin`,
      add_code: 'https://capgo.app/docs/plugins/updater/notify-app-ready/',
      run_device: `${onboarding}#step-9-run-on-device`,
      upload_bundle: 'https://capgo.app/docs/getting-started/deploy/#uploading-a-bundle',
      test_update: 'https://capgo.app/docs/getting-started/deploy/#receiving-an-update-on-a-device',
    }
    await page.setViewportSize({ width: 1190, height: 1322 })
    for (const version of [1, 2]) {
      await page.goto(`${fixture}?version=${version}`)
      for (const [id, href] of Object.entries(guides)) {
        if (id === (version === 1 ? 'login_cli_mcp' : 'add_app'))
          continue
        await openTask(page, id)
        const title = await page.locator(instructions).getByRole('heading').textContent()
        const guide = page.locator('[data-test="setup-checklist-manual-guide"]')
        await expect(guide).toHaveAttribute('href', href)
        await expect(guide).toHaveText(id === 'add_app' || id === 'login_cli_mcp' ? 'Manual setup guide' : `Guide: ${title}`)
        await expect(guide).toHaveAttribute('target', '_blank')
        await expect(guide).toHaveAttribute('rel', 'noopener noreferrer')
      }
      await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('0 of 7 complete')
    }

    // Verify the link actually navigates without sending a request to production docs.
    await context.route('https://capgo.app/docs/**', route => route.fulfill({ contentType: 'text/html', body: 'Documentation preview' }))
    await openTask(page, 'upload_bundle')
    const popupPromise = page.waitForEvent('popup')
    await page.locator('[data-test="setup-checklist-manual-guide"]').click()
    const popup = await popupPromise
    await popup.waitForLoadState()
    expect(popup.url()).toBe(guides.upload_bundle)
    await popup.close()
    await expect(page.locator(instructions).getByRole('heading', { name: 'Publish your first update' })).toBeVisible()
    await page.screenshot({ path: '.context/onboarding-design/task-guides-desktop.png', fullPage: true })

    await page.setViewportSize({ width: 390, height: 844 })
    await openTask(page, 'test_update')
    const mobileGuide = page.locator('[data-test="setup-checklist-manual-guide"]')
    await expect(mobileGuide).toHaveAttribute('href', guides.test_update)
    await mobileGuide.scrollIntoViewIfNeeded()
    const panel = await page.locator(instructions).boundingBox()
    const guide = await mobileGuide.boundingBox()
    expect(guide!.x).toBeGreaterThanOrEqual(panel!.x)
    expect(guide!.x + guide!.width).toBeLessThanOrEqual(panel!.x + panel!.width)
    await page.screenshot({ path: '.context/onboarding-design/task-guides-mobile.png' })
  })

  test('creates a channel through the existing animated flow and tags every milestone as todo-list activity', async ({ page }) => {
    await page.setViewportSize({ width: 1190, height: 1322 })
    await openTask(page, 'add_channel')
    await expect(page.locator(instructions)).toContainText('Waiting for a channel to be created')
    await page.screenshot({ path: '.context/onboarding-design/setup-channel-action.png', fullPage: true })
    await page.locator('[data-test="setup-checklist-create-channel"]').click()
    const dialog = page.getByRole('dialog', { name: 'Create a channel', exact: true })
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('[data-test="channel-default-routing-animation"]')).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.channelEvents.map((event: any) => event.event))).toContain('onboarding_channel_animation_started')
    await dialog.getByRole('button', { name: /replay/i }).click()
    await page.screenshot({ path: '.context/onboarding-design/setup-channel-flow-routing.png', fullPage: true })
    await dialog.locator('[data-test="channel-default-routing-continue"]').click()
    await expect(dialog.locator('[data-test="channel-self-assign-stage"]')).toBeVisible()
    await dialog.locator('[data-test="channel-self-assign-back"]').click()
    await expect(dialog.locator('[data-test="channel-default-routing-animation"]')).toBeVisible()
    await dialog.locator('[data-test="channel-default-routing-continue"]').click()
    await dialog.locator('[data-test="channel-self-assign-continue"]').click()
    await expect(dialog.locator('[data-test="channel-console-assign-stage"]')).toBeVisible()
    await dialog.locator('[data-test="channel-console-assign-continue"]').click()
    await expect(dialog.locator('[data-test="channel-create-name"]')).toBeVisible()
    await expect(dialog.locator('[data-test="channel-create-submit"]')).toBeDisabled()
    await dialog.locator('[data-test="channel-create-name"]').fill('bad channel')
    await dialog.locator('[data-test="channel-create-name"]').blur()
    await expect(dialog).toContainText('Use only letters, numbers, dots, dashes, or underscores.')
    await dialog.getByRole('button', { name: /production.*recommended/i }).click()
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.channelInsertError = true
    })
    await dialog.locator('[data-test="channel-create-submit"]').click()
    await expect(dialog.getByRole('alert')).toContainText('We could not create this channel.')
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'pending')
    await page.evaluate(() => {
      const state = (window as any).onboardingSetupPreview.state
      state.channelInsertError = false
      state.channelInsertDelayMs = 1000
    })
    await page.screenshot({ path: '.context/onboarding-design/setup-channel-flow-create.png', fullPage: true })
    await dialog.locator('[data-test="channel-create-submit"]').click()
    await expect(dialog.locator('[data-test="setup-checklist-channel-close"]')).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('[data-test="channel-create-success"]')).toBeVisible()
    await dialog.locator('[data-test="channel-create-continue"]').click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'done')
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('1 of 7 complete')
    const result = await page.evaluate(() => {
      const preview = (window as any).onboardingSetupPreview
      return { events: preview.channelEvents, inserts: preview.state.channelInserts, steps: preview.state.steps }
    })
    expect(result.steps).toEqual({})
    expect(result.inserts.at(-1)).toMatchObject({
      app_id: 'com.example.onboarding-preview',
      name: 'production',
      public: true,
      allow_device_self_set: true,
      owner_org: '00000000-0000-4000-8000-000000000002',
      created_by: '00000000-0000-4000-8000-000000000001',
    })
    expect(result.events.every((event: any) => event.properties.channel_flow_origin === 'todo_list')).toBe(true)
    for (const event of ['onboarding_channel_flow_opened', 'onboarding_channel_animation_replayed', 'onboarding_channel_stage_backed', 'onboarding_channel_name_validation_failed', 'onboarding_channel_create_failed', 'onboarding_channel_create_submitted', 'onboarding_channel_create_succeeded', 'onboarding_channel_create_continued'])
      expect(result.events.map((entry: any) => entry.event)).toContain(event)
    expect(result.events.at(-1)).toMatchObject({ event: 'onboarding_channel_flow_closed', properties: { flow_exit_action: 'completed' } })
  })

  test('picks a default channel instead of creating one when the app starts with default channels', async ({ page }) => {
    await page.goto(`${fixture}?presetChannels=1&otaProgress=1`)
    await page.setViewportSize({ width: 1190, height: 1322 })
    await openTask(page, 'add_channel')
    // Bundle-less default channels do not complete the task by themselves.
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'pending')
    await expect(page.locator(instructions).getByRole('heading', { name: 'Pick your channel' })).toBeVisible()
    await expect(page.locator(instructions)).toContainText('Waiting for you to pick a channel')
    await page.screenshot({ path: '.context/onboarding-design/setup-channel-pick-action.png', fullPage: true })
    await page.locator('[data-test="setup-checklist-create-channel"]').click()
    const dialog = page.getByRole('dialog', { name: 'Pick your channel', exact: true })
    await expect(dialog).toBeVisible()
    await dialog.locator('[data-test="channel-default-routing-continue"]').click()
    await dialog.locator('[data-test="channel-self-assign-continue"]').click()
    await dialog.locator('[data-test="channel-console-assign-continue"]').click()
    const picker = dialog.locator('[data-test="channel-select-onboarding"]')
    await expect(picker).toBeVisible()
    await expect(dialog.locator('[data-test="channel-create-name"]')).toHaveCount(0)
    await expect(picker.getByRole('radio')).toHaveCount(3)
    await expect(picker.getByRole('radio', { name: /^production/ })).toBeChecked()
    await page.screenshot({ path: '.context/onboarding-design/setup-channel-pick.png', fullPage: true })
    await picker.getByRole('radio', { name: /^beta/ }).check()
    await picker.getByRole('radio', { name: /^production/ }).check()
    await dialog.locator('[data-test="channel-select-continue"]').click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'done')
    const result = await page.evaluate(() => {
      const preview = (window as any).onboardingSetupPreview
      return { events: preview.channelEvents, picks: preview.state.channelPicks, inserts: preview.state.channelInserts }
    })
    expect(result.picks).toEqual(['production'])
    expect(result.inserts).toEqual([])
    const events = result.events.map((entry: any) => entry.event)
    expect(events).toContain('onboarding_channel_select_changed')
    expect(result.events.find((entry: any) => entry.event === 'onboarding_channel_select_continued')?.properties).toMatchObject({
      channel_flow_origin: 'todo_list',
      channel_stage: 'channel-select',
      kept_default_selection: true,
      selected_channel: 'production',
      selection_change_count: 2,
    })
  })

  test('returns to the selected task on Escape and preserves origin on animation disposal', async ({ page }) => {
    await openTask(page, 'add_channel')
    const create = page.locator('[data-test="setup-checklist-create-channel"]')
    await create.click()
    await expect(page.locator('[data-test="setup-checklist-channel-dialog"]')).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.channelEvents.map((event: any) => event.event))).toContain('onboarding_channel_animation_started')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(create).toBeFocused()
    await expect(page.locator(instructions).getByRole('heading', { name: 'Create a channel' })).toBeVisible()
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('0 of 7 complete')
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.channelEvents.map((event: any) => event.event))).toContain('onboarding_channel_animation_interrupted')
    await create.click()
    await expect(page.locator('[data-test="channel-default-routing-animation"]')).toBeVisible()
    await page.locator('[data-test="setup-checklist-channel-close"]').click()
    const events = await page.evaluate(() => (window as any).onboardingSetupPreview.channelEvents)
    expect(events.filter((entry: any) => entry.event === 'onboarding_channel_flow_opened')).toHaveLength(2)
    expect(events.filter((entry: any) => entry.event === 'onboarding_channel_flow_closed').every((entry: any) => entry.properties.flow_exit_action === 'closed')).toBe(true)
    expect(events.every((entry: any) => entry.properties.channel_flow_origin === 'todo_list')).toBe(true)
  })

  test('supports reduced motion on mobile and respects channel creation permissions', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.channelPermissions = false
    })
    await openTask(page, 'add_channel')
    await page.locator('[data-test="setup-checklist-create-channel"]').click()
    await page.screenshot({ path: '.context/onboarding-design/setup-channel-flow-mobile.png', fullPage: true })
    const routingBounds = await page.locator('[data-test="channel-default-routing-animation"]').evaluate((stage) => {
      const bounds = stage.getBoundingClientRect()
      return Array.from(stage.querySelectorAll('.cr-channel-card, .cr-capgo-state')).every((element) => {
        const rect = element.getBoundingClientRect()
        return rect.left >= bounds.left && rect.right <= bounds.right
      })
    })
    expect(routingBounds).toBe(true)
    for (const stage of ['default-routing', 'self-assign', 'console-assign']) {
      if (stage !== 'default-routing') {
        await page.screenshot({ path: `.context/onboarding-design/setup-channel-flow-mobile-${stage}.png`, fullPage: true })
        if (stage === 'self-assign') {
          const bounds = await page.locator('[data-test="channel-self-assign-stage"]').evaluate((stage) => {
            const bounds = stage.getBoundingClientRect()
            return Array.from(stage.querySelectorAll('.csa-routing-channel-card, .csa-capgo-state')).every((element) => {
              const rect = element.getBoundingClientRect()
              return rect.left >= bounds.left && rect.right <= bounds.right
            })
          })
          expect(bounds).toBe(true)
          const spacing = await page.locator('[data-test="channel-self-assign-stage"]').evaluate((stage) => {
            const label = stage.querySelector('.csa-channels-label')!.getBoundingClientRect()
            const cards = Array.from(stage.querySelectorAll('.csa-routing-channel-card')).map(element => element.getBoundingClientRect())
            const validation = stage.querySelector('.csa-validation-check')!.getBoundingClientRect()
            return { labelTop: label.top, labelBottom: label.bottom, firstCardTop: Math.min(...cards.map(card => card.top)), validationBottom: validation.bottom }
          })
          expect(spacing.firstCardTop).toBeGreaterThanOrEqual(spacing.labelBottom)
          expect(spacing.labelTop).toBeGreaterThanOrEqual(spacing.validationBottom)
        }
      }
      await page.locator(`[data-test="channel-${stage}-continue"]`).click()
    }
    await expect(page.locator('[data-test="channel-create-name"]')).toBeVisible()
    await page.locator('[data-test="channel-create-name"]').fill('production')
    await expect(page.locator('[data-test="channel-create-submit"]')).toBeDisabled()
    const result = await page.evaluate(() => ({
      events: (window as any).onboardingSetupPreview.channelEvents,
      inserts: (window as any).onboardingSetupPreview.state.channelInserts,
      overflow: document.querySelector('dialog')!.scrollWidth > document.querySelector('dialog')!.clientWidth,
    }))
    expect(result.overflow).toBe(false)
    expect(result.inserts).toEqual([])
    expect(result.events.filter((entry: any) => entry.event === 'onboarding_channel_reduced_motion_shown')).toHaveLength(3)
    expect(result.events).toContainEqual(expect.objectContaining({ event: 'onboarding_channel_create_loaded', properties: expect.objectContaining({ permission_state: 'denied', channel_flow_origin: 'todo_list' }) }))
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.locator('[data-test="channel-create-submit"]').scrollIntoViewIfNeeded()
    await page.screenshot({ path: '.context/onboarding-design/setup-channel-flow-mobile-dark.png', fullPage: true })
  })

  test('reuses a channel created while explanations are open without inserting another one in either checklist version', async ({ page }) => {
    for (const version of [1, 2]) {
      await page.goto(`${fixture}?version=${version}`)
      await openTask(page, 'add_channel')
      await page.locator('[data-test="setup-checklist-create-channel"]').click()
      await page.evaluate(() => {
        const preview = (window as any).onboardingSetupPreview
        preview.state.channels = [{ id: 9, app_id: preview.appId.value, name: 'existing', public: true, allow_device_self_set: false }]
      })
      for (const stage of ['default-routing', 'self-assign', 'console-assign'])
        await page.locator(`[data-test="channel-${stage}-continue"]`).click()
      await expect(page.locator('[data-test="channel-create-success"]')).toBeVisible()
      await expect(page.locator('[data-test="channel-create-success"]')).toContainText('existing')
      await page.locator('[data-test="channel-create-continue"]').click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'done')
      const result = await page.evaluate(() => ({ events: (window as any).onboardingSetupPreview.channelEvents, inserts: (window as any).onboardingSetupPreview.state.channelInserts }))
      expect(result.inserts).toEqual([])
      expect(result.events).toContainEqual(expect.objectContaining({ event: 'onboarding_channel_create_existing_detected', properties: expect.objectContaining({ found_existing_channel: true, created_in_onboarding: false, channel_flow_origin: 'todo_list' }) }))
    }
  })

  test('retains last known progress when refresh fails and recovers', async ({ page }) => {
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.error = true
    })
    await expect(page.locator(instructions)).toContainText('Couldn’t refresh setup progress.')
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('0 of 7 complete')
    await page.evaluate(() => {
      const state = (window as any).onboardingSetupPreview.state
      state.error = false
      state.steps.login_cli_mcp = { status: 'done' }
    })
    await page.getByRole('button', { name: 'Refresh progress' }).click()
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('1 of 7 complete')
    await expect(page.locator(instructions).getByRole('heading', { name: 'Create a channel' })).toBeVisible()
    await expect(page.locator(instructions)).toContainText('Waiting for a channel to be created')
  })

  test('completes the channel task on load for any app channel in both checklist versions', async ({ page }) => {
    for (const version of [1, 2]) {
      await page.goto(`${fixture}?version=${version}&channel=1`)
      await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'done')
      await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('1 of 7 complete')
      await expect(page.locator(instructions).getByRole('heading', { name: 'Start guided setup' })).toBeVisible()
      expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.steps)).toEqual({})
      expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.channelQueries)).toEqual(['eq.com.example.onboarding-preview'])
      await openTask(page, 'add_channel')
      await expect(page.locator(instructions).getByRole('heading', { name: 'Create a channel' })).toBeVisible()
      await expect(page.locator(instructions)).not.toContainText('We check on page load and every 10 seconds.')
    }
    await page.screenshot({ path: '.context/onboarding-design/setup-channel-detected.png' })
  })

  test('confirmed channel absence overrides saved done and skipped statuses in both checklist versions', async ({ page }) => {
    for (const version of [1, 2]) {
      for (const status of ['done', 'skipped']) {
        await page.goto(`${fixture}?version=${version}&channelStatus=${status}`)
        await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.state.channelRequests)).toBe(1)
        await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'pending')
        await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('0 of 7 complete')
        expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.steps.add_channel.status)).toBe(status)
      }
    }
  })

  test('unchecks a deleted channel despite saved completion and rechecks a recreated channel', async ({ page }) => {
    const time = new Date('2026-09-16T12:00:00Z')
    await page.clock.install({ time: new Date(time.getTime() - 60_000) })
    await page.clock.pauseAt(time)
    await page.goto(`${fixture}?channel=1&channelStatus=done`)
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.state.channelRequests)).toBe(1)
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'done')
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.channels = []
    })
    await page.clock.runFor(9999)
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'done')
    await page.clock.runFor(1)
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'pending')
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('0 of 7 complete')
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.steps.add_channel.status)).toBe('done')

    // Subsequent saved progress must not restore the channel's old done state.
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.steps.login_cli_mcp = { status: 'done' }
    })
    await page.clock.runFor(2000)
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('1 of 7 complete')
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'pending')
    await expect(page.locator(instructions).getByRole('heading', { name: 'Create a channel' })).toBeVisible()
    await page.screenshot({ path: '.context/onboarding-design/setup-channel-removed.png' })

    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.channels.push({ id: 2, app_id: 'com.example.onboarding-preview', name: 'production' })
    })
    await advanceProgressPolls(page, 4)
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'done')
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('2 of 7 complete')
    await expect(page.locator(instructions).getByRole('heading', { name: 'Install Capgo Updater' })).toBeVisible()
  })

  test('detects a new channel at ten seconds and retains it through progress and channel refresh failures', async ({ page }) => {
    const time = new Date('2026-09-16T12:00:00Z')
    await page.clock.install({ time: new Date(time.getTime() - 60_000) })
    await page.clock.pauseAt(time)
    await page.goto(fixture)
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.state.channelRequests)).toBe(1)
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'pending')
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.channels.push({ id: 1, app_id: 'com.example.onboarding-preview', name: 'staging' })
    })
    await page.clock.runFor(9999)
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.channelRequests)).toBe(1)
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'pending')
    await page.clock.runFor(1)
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'done')
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('1 of 7 complete')

    await page.evaluate(() => {
      const state = (window as any).onboardingSetupPreview.state
      state.steps.login_cli_mcp = { status: 'done' }
      state.channelError = true
    })
    await advanceProgressPolls(page, 5)
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.state.channelRequests)).toBe(3)
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('2 of 7 complete')
    await expect(page.locator(instructions).getByRole('heading', { name: 'Install Capgo Updater' })).toBeVisible()
    // Let the client's retry backoff run while exercising failed requests.
    await page.clock.resume()
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.error = true
    })
    await expect(page.locator(instructions)).toContainText('Couldn’t refresh setup progress.')
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'done')

    await page.evaluate(() => {
      const state = (window as any).onboardingSetupPreview.state
      state.error = false
      state.channelError = false
    })
    await page.getByRole('button', { name: 'Refresh progress' }).click()
    await expect(page.locator(instructions)).not.toContainText('Couldn’t refresh setup progress.')
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('2 of 7 complete')

    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.outcome = 'completed'
    })
    await page.clock.runFor(2000)
    await expect(page.getByRole('heading', { name: 'Guided setup complete' })).toBeVisible()
    const requests = await page.evaluate(() => {
      const state = (window as any).onboardingSetupPreview.state
      return [state.requests, state.channelRequests]
    })
    await page.clock.runFor(10_000)
    expect(await page.evaluate(() => {
      const state = (window as any).onboardingSetupPreview.state
      return [state.requests, state.channelRequests]
    })).toEqual(requests)
  })

  test('ignores delayed channel results from the previous app and polls the new app', async ({ page }) => {
    const time = new Date('2026-09-16T12:00:00Z')
    await page.clock.install({ time: new Date(time.getTime() - 60_000) })
    await page.clock.pauseAt(time)
    await page.goto(`${fixture}?channel=1&channelDelay=4000`)
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.state.channelRequests)).toBe(1)
    await page.evaluate(() => {
      const preview = (window as any).onboardingSetupPreview
      preview.state.channelDelayMs = 0
      preview.appId.value = 'com.example.other-app'
    })
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.state.channelQueries)).toEqual([
      'eq.com.example.onboarding-preview',
      'eq.com.example.other-app',
    ])
    await page.clock.runFor(4000)
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'pending')
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('0 of 7 complete')
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.channels.push({ id: 2, app_id: 'com.example.other-app', name: 'production' })
    })
    await advanceProgressPolls(page, 3)
    await expect(page.locator('[data-test="app-onboarding-cli-step-add_channel"]')).toHaveAttribute('data-status', 'done')
    await expect(page.locator('[data-test="setup-checklist-progress"]')).toHaveText('1 of 7 complete')
  })

  test('supports legacy checklist data and a mobile task picker without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${fixture}?version=1`)
    await expect(page.locator(instructions).getByRole('heading', { name: 'Start guided setup' })).toBeVisible()
    const toggle = page.locator('[data-test="setup-checklist-toggle"]')
    // Narrow screens open on the current task; the full list is one tap away.
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.click()
    await expect(page.locator('[data-test="app-onboarding-cli-step-test_update"]')).toBeVisible()
    await page.locator('[data-test="app-onboarding-cli-step-run_device"] button').click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator(instructions).getByRole('heading', { name: 'Run your app on a device' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.setViewportSize({ width: 320, height: 844 })
    const returnButton = page.getByRole('button', { name: 'Back to the current task', exact: true })
    await returnButton.evaluate(element => element.style.fontSize = '28px')
    const actionsBox = await page.locator('[data-test="setup-checklist-task-actions"]').boundingBox()
    const returnBox = await returnButton.boundingBox()
    expect(returnBox!.x).toBeGreaterThanOrEqual(actionsBox!.x)
    expect(returnBox!.x + returnBox!.width).toBeLessThanOrEqual(actionsBox!.x + actionsBox!.width)
    expect(await returnButton.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    // Tablet width used to place the invite card and footer on one non-wrapping row.
    await page.setViewportSize({ width: 768, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(768)
  })

  test('renders desktop, mobile, dark and loading states without console errors', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error')
        errors.push(message.text())
    })
    await page.setViewportSize({ width: 1190, height: 1322 })
    await page.goto(fixture)
    await expect(page.locator('[data-test="setup-checklist-toggle"]')).toBeVisible()
    await expect(page.locator('[data-test="app-onboarding-cli-step-test_update"]')).toBeVisible()
    const commandButton = await page.locator('[data-test="setup-checklist-copy-command"]').boundingBox()
    const aiButton = await page.locator('[data-test="setup-checklist-copy-ai"]').boundingBox()
    expect(commandButton).not.toBeNull()
    expect(aiButton).not.toBeNull()
    const actions = page.locator('[data-test="setup-checklist-task-actions"]')
    await expect(actions.locator('button, a')).toHaveCount(2)
    const guideButton = await actions.getByRole('link').boundingBox()
    expect(guideButton).not.toBeNull()
    expect(Math.abs(aiButton!.y - guideButton!.y)).toBeLessThan(1)
    expect(aiButton!.height).toBeLessThanOrEqual(44)
    const panel = await page.locator(instructions).boundingBox()
    const manualGuide = await page.locator('[data-test="setup-checklist-manual-guide"]').boundingBox()
    expect(panel).not.toBeNull()
    expect(manualGuide).not.toBeNull()
    expect(panel!.y + panel!.height - manualGuide!.y - manualGuide!.height).toBeLessThanOrEqual(33)
    const dismissal = await page.getByRole('button', { name: 'Don\'t show this again' }).boundingBox()
    expect(dismissal).not.toBeNull()
    expect(dismissal!.y + dismissal!.height).toBeLessThanOrEqual(1322)
    await page.screenshot({ path: '.context/onboarding-design/setup-desktop.png' })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: '.context/onboarding-design/setup-mobile.png' })
    await page.locator('[data-test="setup-checklist-copy-command"]').scrollIntoViewIfNeeded()
    await page.screenshot({ path: '.context/onboarding-design/setup-mobile-action.png' })
    await page.getByRole('button', { name: 'Explore dashboard', exact: true }).scrollIntoViewIfNeeded()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.screenshot({ path: '.context/onboarding-design/setup-mobile-footer.png' })
    await page.setViewportSize({ width: 1190, height: 1322 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.evaluate(() => {
      document.documentElement.classList.add('dark')
      document.documentElement.dataset.theme = 'capgodark'
    })
    await page.screenshot({ path: '.context/onboarding-design/setup-dark.png' })
    expect(await page.locator(instructions).getByRole('heading', { name: 'Start guided setup' }).evaluate(element => getComputedStyle(element).color)).toBe('rgb(255, 255, 255)')
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.command.value = ''
    })
    await expect(page.locator('[data-test="setup-checklist-copy-command"]')).toBeDisabled()
    await expect(page.getByText('Creating your secure API key…')).toBeVisible()
    expect(errors).toEqual([])
  })
})

test.describe('Dashboard exploration and returning to v3 setup', () => {
  test.beforeEach(async ({ page }) => {
    const response = await page.request.get(fixture)
    const html = (await response.text()).replace('src="./onboarding-setup.ts', 'src="/playwright/fixtures/onboarding-setup.ts')
    await page.route('**/*', async (route) => {
      const path = new URL(route.request().url()).pathname
      if (route.request().resourceType() === 'document' && (path.startsWith('/app/') || path === '/onboarding/app'))
        await route.fulfill({ body: html, contentType: 'text/html' })
      else
        await route.continue()
    })
  })

  const appId = 'com.example.onboarding-preview'
  const setup = `${fixture}?view=navigation&resume=${appId}&step=setup`

  test('routes legacy saved setup through channel creation when the channel treatment is enabled', async ({ page }) => {
    await page.goto(`${setup}&legacyChannel=1&channelTreatment=1`)
    await expect(page.locator('[data-test="channel-default-routing-animation"]')).toBeVisible()
    await expect(page.locator('[data-test="onboarding-setup-cli"]')).toHaveCount(0)
  })

  test('lets the new todo list override the channel treatment for legacy saved setup', async ({ page }) => {
    await page.goto(`${setup}&legacyChannel=1&channelTreatment=1&todoListTreatment=1`)
    await expect(page.locator('[data-test="onboarding-setup-cli"]')).toBeVisible()
    await expect(page.locator('[data-test="channel-default-routing-animation"]')).toHaveCount(0)
  })

  test('lands on the app dashboard, prompts on refresh, and returns to fullscreen setup', async ({ page }) => {
    await page.goto(setup)
    await expect(page.locator('[data-test="onboarding-setup-cli"]')).toBeVisible()
    await page.getByRole('button', { name: 'Explore dashboard', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/app/${appId}$`))
    await expect(page.getByRole('heading', { name: 'App dashboard', exact: true })).toBeVisible()
    await expect(page.getByText('Continue exploring or return to setup?', { exact: true })).toHaveCount(0)
    await page.reload()
    await expect(page.getByText('It looks like you have been exploring the dashboard.', { exact: false })).toBeVisible()
    await page.getByRole('button', { name: 'Continue exploring', exact: true }).click()
    await expect(page.getByText('Continue exploring or return to setup?', { exact: true })).toHaveCount(0)
    await page.reload()
    await page.getByRole('button', { name: 'Come back to the setup', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/app/${appId}/getting-started$`))
    await expect(page.locator('[data-test="onboarding-setup-cli"]')).toBeVisible()
    await expect(page.locator('[data-test="getting-started-page"]')).toHaveCount(0)
  })

  test('resumes the app in its owning organization after exploring another organization', async ({ page }) => {
    await page.goto(`${setup}&wrongOrg=1`)
    await expect(page.locator('[data-test="onboarding-setup-cli"]')).toBeVisible()
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.selectedOrgId.value)).toBe('00000000-0000-4000-8000-000000000002')
    await expect(page.locator('[data-test^="app-onboarding-cli-step-"]')).toHaveCount(7)
  })

  test('stores permanent browser dismissal without hiding onboarding or removing the return button', async ({ page }) => {
    await page.goto(setup)
    await page.getByRole('button', { name: 'Explore dashboard', exact: true }).click()
    await expect(page.locator('[data-test="preview-app-dashboard"]')).toBeVisible()
    await page.reload()
    await page.getByRole('button', { name: 'Don\'t show this again', exact: true }).click()
    expect(await page.evaluate(() => localStorage.getItem('capgo:onboarding-exploration-reminder-dismissed:00000000-0000-4000-8000-000000000001'))).toBe('true')
    await page.reload()
    await expect(page.locator('[data-test="preview-app-dashboard"]')).toBeVisible()
    await expect(page.getByText('Continue exploring or return to setup?', { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Continue with setup', exact: true }).click()
    await expect(page.locator('[data-test="onboarding-setup-cli"]')).toBeVisible()
  })

  test('renders the onboarding setup on Getting started for every checklist version', async ({ page }) => {
    for (const version of [2, 3]) {
      await page.goto(`/app/${appId}/getting-started?version=${version}`)
      await expect(page.locator('[data-test="onboarding-setup-cli"]')).toBeVisible()
      await expect(page).toHaveURL(new RegExp(`/app/${appId}/getting-started\\?version=${version}$`))
      await expect(page.locator('[data-test="getting-started-page"]')).toHaveCount(0)
      expect(await page.evaluate(() => (window as any).onboardingSetupPreview.events)).toContain('getting-started-mounted')
    }
  })

  test('links Getting started to the in-shell setup for every checklist version', async ({ page }) => {
    const link = page.locator('[data-test="getting-started-nav-link"]')
    for (const version of [2, 3]) {
      await page.goto(`/app/${appId}?version=${version}`)
      await expect(link).toHaveAttribute('href', `/app/${appId}/getting-started?showChecklist=1`)
      await link.click()
      await expect(page.locator('[data-test="onboarding-setup-cli"]')).toBeVisible()
      expect(await page.evaluate(() => (window as any).onboardingSetupPreview.events)).toContain('getting-started-mounted')
    }
  })

  // An OTA install proves every OTA step, so OTA-only setups are done.
  for (const query of ['version=3', 'version=4&assignment=ota-only']) {
    test(`hides Getting started for ${query} after an OTA install`, async ({ page }) => {
      await page.goto(`/app/${appId}?${query}&otaInstalled=1`)
      await expect(page.locator('[data-test="preview-app-dashboard"]')).toBeVisible()
      await expect(page.locator('[data-test="getting-started-nav-link"]')).toHaveCount(0)
    })
  }

  for (const [product, query] of [
    ['ota', 'version=3&otaInstalled=1'],
    ['builder', 'assignment=both-builder&checklistState=completed&platform=android'],
  ] as const) {
    test(`resumes ${product} setup from the CI/CD sidebar entry`, async ({ page }) => {
      await page.goto(`/app/${appId}?${query}`)
      const link = page.locator('[data-test="cicd-nav-link"]')
      await expect(link).toHaveAccessibleName('Set up CI/CD — My Capacitor app')
      await expect(page.locator('[data-test="getting-started-nav-dismiss"]')).toHaveCount(0)
      await link.click()
      await expect(page).toHaveURL(`/app/${appId}/ci-cd?product=${product}${product === 'builder' ? '&platform=android' : ''}`)
      await expect(page.getByRole('heading', { name: product === 'ota' ? 'Automate live updates with CI/CD' : 'Automate native builds with CI/CD' })).toBeVisible()
      await expect(page.locator('[data-test^="cicd-product-"]')).toHaveCount(0)
      await expect(link).toHaveAttribute('aria-current', 'page')
      await page.locator('[data-test="cicd-mark-done"]').click()
      await expect(page.locator('[data-test="cicd-status-marked-done"]')).toBeVisible()
      await expect(link).toHaveCount(0)

      // Apps whose CI already uploaded, or that never shipped, get no entry.
      await page.goto(`/app/${appId}?version=3&otaInstalled=1&cicd=detected`)
      await expect(page.locator('[data-test="preview-app-dashboard"]')).toBeVisible()
      await expect(link).toHaveCount(0)
      await page.goto(`/app/${appId}?version=3&checklistState=dismissed`)
      await expect(page.locator('[data-test="preview-app-dashboard"]')).toBeVisible()
      await expect(link).toHaveCount(0)
    })
  }

  test('dismisses the CI/CD reminder per app, persists it after reload and restores it from settings', async ({ page }) => {
    const dashboard = `/app/${appId}?version=3&otaInstalled=1`
    await page.goto(dashboard)
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.sidebarApps.value = [{
        app_id: 'com.example.other-ci-app',
        owner_org: '00000000-0000-4000-8000-000000000002',
        name: 'Other app',
        icon_url: '',
        need_onboarding: false,
        onboarding: { getting_started_dismissed_at: '2026-11-01T00:00:00.000Z', features: { ota: { succeeded_at: '2026-11-01T00:00:00.000Z' } } },
      }]
    })
    const primary = page.getByRole('link', { name: 'Set up CI/CD — My Capacitor app', exact: true })
    await expect(page.locator('[data-test="cicd-nav-link"]')).toHaveCount(2)
    await page.getByRole('button', { name: /My Capacitor app$/ }).click()
    await expect(page.locator('[data-test="cicd-nav-link"]')).toHaveCount(1)
    await expect(page.locator('[data-test="cicd-nav-link"]')).toHaveAccessibleName('Set up CI/CD — Other app')
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdLedger.value)).not.toHaveProperty('marked_done_at')
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdSetupCalls)).toEqual([{ p_app_id: appId, p_event: 'dismissed' }])

    await page.reload()
    await expect(primary).toHaveCount(0)
    await page.goto(`/app/${appId}/settings?version=3&otaInstalled=1`)
    const restore = page.locator('[data-test="cicd-reminder-restore"]')
    await expect(restore).toBeVisible()
    await expect(page.locator('[data-test="getting-started-guide-open"]')).toHaveAttribute('href', `/app/${appId}/getting-started?showChecklist=1`)
    await restore.click()
    await expect(page.locator('[data-test="cicd-nav-link"]')).toHaveAccessibleName('Set up CI/CD — My Capacitor app')
    await page.reload()
    await expect(page.locator('[data-test="cicd-nav-link"]')).toBeVisible()
    await page.locator('[data-test="cicd-guide-open"]').click()
    await expect(page.getByRole('heading', { name: 'Automate live updates with CI/CD' })).toBeVisible()
  })

  test('keeps a newly opened CI/CD guide visible when an earlier sidebar dismissal finishes', async ({ page }) => {
    await page.goto(`/app/${appId}?version=3&otaInstalled=1`)
    await page.evaluate(() => { (window as any).onboardingSetupPreview.state.cicdReminderDelayMs = 1000 })
    await page.locator('[data-test="cicd-nav-dismiss"]').click()
    await page.evaluate(appId => (window as any).onboardingSetupPreview.navigate(`/app/${appId}/ci-cd?product=ota`), appId)
    await expect(page.locator('[data-test="cicd-guide"]')).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.state.cicdReminderResponses)).toBe(1)
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(page).toHaveURL(`/app/${appId}/ci-cd?product=ota`)
    await expect(page.locator('[data-test="cicd-guide"]')).toBeVisible()
  })

  test('keeps the CI/CD reminder available when dismissal fails', async ({ page }) => {
    await page.goto(`/app/${appId}?version=3&otaInstalled=1`)
    await page.evaluate(() => { (window as any).onboardingSetupPreview.state.cicdDismissError = true })
    await page.locator('[data-test="cicd-nav-dismiss"]').click()
    await expect(page.locator('[data-test="cicd-nav-link"]')).toBeVisible()
    await expect(page.getByText('Could not hide the CI/CD reminder. Please try again.', { exact: true })).toBeVisible()
    await expect(page.locator('[data-test="cicd-nav-dismiss"]')).toBeEnabled()
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.cicdLedger.value)).toBeUndefined()
  })

  test('keeps the CI/CD reminder dismissed when restoring fails', async ({ page }) => {
    await page.goto(`/app/${appId}?version=3&otaInstalled=1`)
    await page.locator('[data-test="cicd-nav-dismiss"]').click()
    await expect(page.locator('[data-test="cicd-nav-link"]')).toHaveCount(0)
    await page.goto(`/app/${appId}/settings?version=3&otaInstalled=1`)
    await page.evaluate(() => { (window as any).onboardingSetupPreview.state.cicdRestoreError = true })
    const restore = page.locator('[data-test="cicd-reminder-restore"]')
    await restore.click()
    await expect(page.getByText('Could not restore the CI/CD reminder. Please try again.', { exact: true })).toBeVisible()
    await expect(restore).toBeEnabled()
    await expect(page.locator('[data-test="cicd-nav-link"]')).toHaveCount(0)
  })

  test('refreshes the sidebar after CI connects while outside the guide', async ({ page }) => {
    await page.clock.install()
    await page.goto(`/app/${appId}?version=3&otaInstalled=1`)
    const link = page.locator('[data-test="cicd-nav-link"]')
    await expect(link).toBeVisible()
    await page.evaluate(() => {
      (window as any).onboardingSetupPreview.state.cicdRemoteLedger = {
        ota_detected_at: '2026-11-06T12:00:00.000Z',
        detected_via: 'ci',
        ci_provider: 'GitHub Actions',
      }
    })
    await expect(link).toBeVisible()
    await page.clock.fastForward(30000)
    await expect(link).toHaveCount(0)
  })

  test('limits periodic sidebar reads and refreshes the next apps as entries complete', async ({ page }) => {
    await page.clock.install()
    await page.goto(`/app/${appId}?version=3&otaInstalled=1`)
    await page.evaluate(() => {
      const preview = (window as any).onboardingSetupPreview
      preview.sidebarApps.value = Array.from({ length: 4 }, (_, index) => ({
        app_id: `com.example.sidebar-${index + 1}`,
        owner_org: '00000000-0000-4000-8000-000000000002',
        name: `Sidebar app ${index + 1}`,
        icon_url: '',
        need_onboarding: false,
        onboarding: {
          getting_started_dismissed_at: '2026-08-01T00:00:00.000Z',
          features: { ota: { succeeded_at: '2026-08-01T00:00:00.000Z' } },
        },
      }))
      preview.state.cicdRemoteLedger = { ota_detected_at: '2026-11-06T12:00:00.000Z', detected_via: 'ci' }
    })
    await expect(page.locator('[data-test="cicd-nav-link"]')).toHaveCount(3)
    await page.clock.fastForward(30000)
    await expect(page.locator('[data-test="cicd-nav-link"]')).toHaveCount(2)
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.cicdSidebarRefreshes.at(-1))).toEqual([
      appId, 'com.example.sidebar-1', 'com.example.sidebar-2',
    ])
    await page.clock.fastForward(30000)
    await expect(page.locator('[data-test="cicd-nav-link"]')).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.cicdSidebarRefreshes.at(-1))).toEqual([
      'com.example.sidebar-3', 'com.example.sidebar-4',
    ])
  })

  for (const scenario of [
    { name: 'v4 Builder', query: 'version=4&assignment=builder-only', checklist: '[data-test="builder-checklist"]', pollsProgress: false },
  ]) {
    test(`keeps pending ${scenario.name} setup open after an OTA install`, async ({ page }) => {
      await page.goto(`/app/${appId}?${scenario.query}&otaInstalled=1`)
      const link = page.locator('[data-test="getting-started-nav-link"]')
      await expect(link).toBeVisible()
      await link.click()
      if (scenario.pollsProgress)
        await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.state.polls.length)).toBeGreaterThan(1)
      await expect(page.locator(scenario.checklist)).toBeVisible()
      await expect(page).toHaveURL(`/app/${appId}/getting-started?showChecklist=1`)
      expect(await page.evaluate(() => (window as any).onboardingSetupPreview.events)).not.toContain('getting-started-verified')
      await expect(page.locator('[data-test="preview-app-dashboard"]')).toHaveCount(0)
    })
  }
})

test('asks to finish or explicitly skip a step passed over by out-of-order setup', async ({ page }) => {
  // The AI (or the user) created a channel before running `npx @capgo/cli init`.
  await page.goto(`${fixture}?channel=1`)
  await expect(page.locator('[data-test="setup-checklist-toggle"]')).toHaveAttribute('aria-expanded', 'true')
  // The first unfinished step stays the current task — no orange alarm banner.
  await expect(page.locator(instructions)).toContainText('Current task · 1 of 7')
  await expect(page.locator('[data-test="app-onboarding-command-copy"]')).toBeVisible()
  await expect(page.getByText('Already handled this another way?')).toBeVisible()
  // Reason form stays closed until the user chooses Skip.
  await expect(page.locator('[data-test="setup-checklist-skip-reason"]')).toHaveCount(0)
  await expect(page.getByLabel('Why are you skipping this step?')).toHaveCount(0)

  await page.locator('[data-test="setup-checklist-skip-step"]').click()
  const confirm = page.locator('[data-test="setup-checklist-skip-confirm"]')
  await expect(page.getByLabel('Why are you skipping this step?')).toBeFocused()
  await expect(confirm).toBeDisabled()
  await page.locator('[data-test="setup-checklist-skip-reason"]').fill('  My AI agent set it up  ')
  await confirm.click()
  await expect.poll(() => page.evaluate(() => (window as any).onboardingSetupPreview.state.skips)).toEqual(['ota.login_cli_mcp'])
  expect(await page.evaluate(() => (window as any).onboardingSetupPreview.state.skipReasons)).toEqual(['My AI agent set it up'])
  await expect(page.locator(instructions)).toContainText('Current task · 3 of 7')
  await expect(page.locator('[data-test="setup-checklist-progress"]')).toContainText('2 of 7 complete')
  await expect(page.locator('[data-test="app-onboarding-cli-step-login_cli_mcp"]')).toHaveAttribute('data-status', 'skipped')
})
