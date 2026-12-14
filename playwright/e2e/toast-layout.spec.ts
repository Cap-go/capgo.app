import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'

const fixture = '/playwright/fixtures/toast-layout.html'

type ScenarioName
  = | 'showUpdate'
    | 'showCliFeed'
    | 'showLongAction'
    | 'showDualButtons'
    | 'showSimpleSuccess'
    | 'showNoClose'
    | 'showReplication'

interface LayoutAuditResult {
  navbarBottom: number
  toastRect: { left: number, top: number, right: number, bottom: number, width: number, height: number }
  viewport: { width: number, height: number }
  items: Array<{
    key: string
    tag: string
    left: number
    top: number
    right: number
    bottom: number
    width: number
    height: number
  }>
  buttonHitTests: Array<{
    key: string
    hitMatchesSelf: boolean
    hitTag: string | null
  }>
  overlaps: Array<[string, string]>
  outOfToastBounds: string[]
  outOfViewport: boolean
  overlapsNavbar: boolean
}

async function waitForMountedToast(page: Page) {
  const toast = page.locator('[data-sonner-toast][data-mounted="true"]').first()
  await expect(toast).toBeVisible()
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-sonner-toast][data-mounted="true"]')
    return Boolean(el && Number(getComputedStyle(el).opacity) === 1)
  })
  return toast
}

async function showScenario(page: Page, scenario: ScenarioName) {
  await page.evaluate((fn) => {
    const preview = (window as any).toastLayoutPreview
    preview.dismissAll()
    preview[fn]()
  }, scenario)
  return await waitForMountedToast(page)
}

async function auditToastLayout(page: Page): Promise<LayoutAuditResult> {
  return await page.evaluate(() => {
    const navbar = document.querySelector('[data-test="preview-navbar"]')!
    const toast = document.querySelector('[data-sonner-toast][data-mounted="true"]')!
    const navbarRect = navbar.getBoundingClientRect()
    const tRect = toast.getBoundingClientRect()

    const selectors: Array<[string, string]> = [
      ['icon', '[data-icon]'],
      ['content', '[data-content]'],
      ['cancel', 'button[data-cancel]'],
      ['action', 'button[data-action]'],
      ['close', 'button[data-close-button]'],
    ]

    const items: LayoutAuditResult['items'] = []
    const buttonHitTests: LayoutAuditResult['buttonHitTests'] = []

    for (const [key, selector] of selectors) {
      const el = toast.querySelector(selector) as HTMLElement | null
      if (!el)
        continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0)
        continue
      items.push({
        key,
        tag: el.tagName,
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      })

      if (el.tagName === 'BUTTON') {
        const cx = r.left + r.width / 2
        const cy = r.top + r.height / 2
        const hit = document.elementFromPoint(cx, cy)
        buttonHitTests.push({
          key,
          hitMatchesSelf: hit === el,
          hitTag: hit?.tagName ?? null,
        })
      }
    }

    // Also ensure inner action button inside replication toast never collides with close button.
    const innerContentButton = toast.querySelector('[data-content] button') as HTMLElement | null
    if (innerContentButton) {
      const r = innerContentButton.getBoundingClientRect()
      const cx = r.left + r.width / 2
      const cy = r.top + r.height / 2
      const hit = document.elementFromPoint(cx, cy)
      buttonHitTests.push({
        key: 'innerAction',
        hitMatchesSelf: hit === innerContentButton,
        hitTag: hit?.tagName ?? null,
      })
    }

    const overlaps: Array<[string, string]> = []
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!
        const b = items[j]!
        const separated = a.right <= b.left + 0.5
          || b.right <= a.left + 0.5
          || a.bottom <= b.top + 0.5
          || b.bottom <= a.top + 0.5
        if (!separated)
          overlaps.push([a.key, b.key])
      }
    }

    const outOfToastBounds = items
      .filter(item =>
        item.left < tRect.left - 0.5
        || item.top < tRect.top - 0.5
        || item.right > tRect.right + 0.5
        || item.bottom > tRect.bottom + 0.5,
      )
      .map(item => item.key)

    return {
      navbarBottom: navbarRect.bottom,
      toastRect: {
        left: tRect.left,
        top: tRect.top,
        right: tRect.right,
        bottom: tRect.bottom,
        width: tRect.width,
        height: tRect.height,
      },
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
      },
      items,
      buttonHitTests,
      overlaps,
      outOfToastBounds,
      outOfViewport: tRect.left < -0.5 || tRect.top < -0.5 || tRect.right > window.innerWidth + 0.5 || tRect.bottom > window.innerHeight + 0.5,
      overlapsNavbar: tRect.top < navbarRect.bottom - 0.5,
    }
  })
}

function assertCleanToastLayout(audit: LayoutAuditResult, opts: { minCloseSize: number, minActionHeight: number }) {
  expect(audit.overlapsNavbar, 'toast must clear the top navbar').toBe(false)
  expect(audit.outOfViewport, 'toast must remain inside the viewport').toBe(false)
  expect(audit.outOfToastBounds, 'all toast elements must stay inside toast bounds').toEqual([])
  expect(audit.overlaps, 'toast elements must never overlap each other').toEqual([])

  for (const hit of audit.buttonHitTests) {
    expect(hit.hitMatchesSelf, `button ${hit.key} center hit target (got ${hit.hitTag})`).toBe(true)
  }

  const closeItem = audit.items.find(item => item.key === 'close')
  if (closeItem) {
    expect(closeItem.width).toBeGreaterThanOrEqual(opts.minCloseSize - 0.5)
    expect(closeItem.height).toBeGreaterThanOrEqual(opts.minCloseSize - 0.5)
  }

  for (const key of ['cancel', 'action'] as const) {
    const button = audit.items.find(item => item.key === key)
    if (button) {
      expect(button.width).toBeGreaterThan(0)
      expect(button.height).toBeGreaterThanOrEqual(opts.minActionHeight - 0.5)
    }
  }
}

const allScenarios: ScenarioName[] = [
  'showUpdate',
  'showCliFeed',
  'showLongAction',
  'showDualButtons',
  'showSimpleSuccess',
  'showNoClose',
  'showReplication',
]

test.describe('Sonner toast layout and button accessibility', () => {
  test('clears desktop navbar and prevents element overlap across all toast variants', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto(fixture)
    await page.waitForFunction(() => Boolean((window as any).toastLayoutPreview?.mounted))

    for (const scenario of allScenarios) {
      await showScenario(page, scenario)
      const audit = await auditToastLayout(page)
      assertCleanToastLayout(audit, { minCloseSize: 32, minActionHeight: 28 })
      if (scenario === 'showLongAction')
        expect(audit.toastRect.height).toBeLessThan(160)
      if (scenario === 'showUpdate') {
        const action = audit.items.find(item => item.key === 'action')!
        expect(action.height).toBeLessThan(36)
      }
    }
  })

  test('prevents clicking invisible buttons below collapsed dual-button toast stack on desktop', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto(fixture)
    await page.waitForFunction(() => Boolean((window as any).toastLayoutPreview?.mounted))

    await page.evaluate(() => {
      const preview = (window as any).toastLayoutPreview
      preview.dismissAll()
      preview.showDualButtons()
    })
    await waitForMountedToast(page)

    await page.evaluate(() => (window as any).toastLayoutPreview.showSimpleSuccess())
    await page.waitForFunction(() => {
      const front = document.querySelector('[data-sonner-toast][data-mounted="true"][data-front="true"]')
      const back = document.querySelector('[data-sonner-toast][data-mounted="true"][data-expanded="false"][data-front="false"]')
      return Boolean(front && back && Number(getComputedStyle(front).opacity) === 1)
    })
    await page.waitForTimeout(450)

    const probe = await page.evaluate(() => {
      const front = document.querySelector('[data-sonner-toast][data-front="true"]')!
      const back = document.querySelector('[data-sonner-toast][data-expanded="false"][data-front="false"]')!
      const backAction = back.querySelector('button[data-action]')!
      const frontRect = front.getBoundingClientRect()
      const backBtnRect = backAction.getBoundingClientRect()
      const x = backBtnRect.left + backBtnRect.width / 2
      const y = Math.max(frontRect.bottom + 12, backBtnRect.bottom - 4)
      const hit = document.elementFromPoint(x, y)
      return {
        x,
        y,
        backHeight: back.getBoundingClientRect().height,
        frontHeight: frontRect.height,
        hitInsideToast: Boolean(hit?.closest('[data-sonner-toast]')),
      }
    })

    expect(probe.backHeight).toBeLessThanOrEqual(probe.frontHeight + 1)
    expect(probe.hitInsideToast).toBe(false)
    await page.mouse.click(probe.x, probe.y)
    expect(await page.evaluate(() => (window as any).toastLayoutPreview.actions)).toEqual([])
    expect(await page.evaluate(() => (window as any).toastLayoutPreview.cancels)).toEqual([])
  })

  test('supports LTR and RTL layout without overlap on desktop', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto(fixture)
    await page.waitForFunction(() => Boolean((window as any).toastLayoutPreview?.mounted))
    await page.evaluate(() => (window as any).toastLayoutPreview.setDir('rtl'))

    for (const scenario of ['showUpdate', 'showDualButtons', 'showReplication'] as const) {
      await showScenario(page, scenario)
      const audit = await auditToastLayout(page)
      assertCleanToastLayout(audit, { minCloseSize: 32, minActionHeight: 28 })
    }
  })

  test('executes action, cancel, close click, and keyboard activation on desktop', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.goto(fixture)
    await page.waitForFunction(() => Boolean((window as any).toastLayoutPreview?.mounted))

    let toast = await showScenario(page, 'showUpdate')
    await toast.locator('button[data-action]').click()
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).toastLayoutPreview.actions)).toEqual(['update'])

    toast = await showScenario(page, 'showDualButtons')
    await toast.locator('button[data-cancel]').click()
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).toastLayoutPreview.cancels)).toEqual(['dualButtons'])

    toast = await showScenario(page, 'showUpdate')
    await toast.locator('button[data-close-button]').click()
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)

    toast = await showScenario(page, 'showUpdate')
    const action = toast.locator('button[data-action]')
    await action.focus()
    await action.press('Enter')
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)

    toast = await showScenario(page, 'showCliFeed')
    const close = toast.locator('button[data-close-button]')
    await close.focus()
    await close.press('Enter')
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
  })

  test.describe('mobile touch viewports', () => {
    test.use({ hasTouch: true, isMobile: true })

    for (const viewport of [
      { label: 'standard 375x667', width: 375, height: 667 },
      { label: 'narrow 320x568', width: 320, height: 568 },
    ]) {
      test(`stacks action buttons cleanly with 36px touch targets on ${viewport.label}`, async ({ page }) => {
        await page.setViewportSize({ width: viewport.width, height: viewport.height })
        await page.goto(fixture)
        await page.waitForFunction(() => Boolean((window as any).toastLayoutPreview?.mounted))

        for (const scenario of allScenarios) {
          await showScenario(page, scenario)
          const audit = await auditToastLayout(page)
          assertCleanToastLayout(audit, { minCloseSize: 36, minActionHeight: 36 })
        }

        await page.evaluate(() => (window as any).toastLayoutPreview.setDir('rtl'))
        for (const scenario of ['showUpdate', 'showDualButtons'] as const) {
          await showScenario(page, scenario)
          const audit = await auditToastLayout(page)
          assertCleanToastLayout(audit, { minCloseSize: 36, minActionHeight: 36 })
        }
      })
    }

    test('responds reliably to touch taps on action, cancel, and close buttons', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 })
      await page.goto(fixture)
      await page.waitForFunction(() => Boolean((window as any).toastLayoutPreview?.mounted))

      let toast = await showScenario(page, 'showUpdate')
      await toast.locator('button[data-close-button]').tap()
      await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
      expect(await page.evaluate(() => (window as any).toastLayoutPreview.actions)).toEqual([])

      toast = await showScenario(page, 'showUpdate')
      await toast.locator('button[data-action]').tap()
      await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
      expect(await page.evaluate(() => (window as any).toastLayoutPreview.actions)).toEqual(['update'])

      toast = await showScenario(page, 'showDualButtons')
      await toast.locator('button[data-cancel]').tap()
      await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
      expect(await page.evaluate(() => (window as any).toastLayoutPreview.cancels)).toEqual(['dualButtons'])

      toast = await showScenario(page, 'showDualButtons')
      await toast.locator('button[data-action]').tap()
      await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
      expect(await page.evaluate(() => (window as any).toastLayoutPreview.actions)).toEqual(['dualButtons'])
    })

    test('prevents tapping invisible action buttons below a collapsed toast stack on mobile', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 })
      await page.goto(fixture)
      await page.waitForFunction(() => Boolean((window as any).toastLayoutPreview?.mounted))

      await page.evaluate(() => {
        const preview = (window as any).toastLayoutPreview
        preview.dismissAll()
        preview.showCliFeed()
      })
      await waitForMountedToast(page)

      await page.evaluate(() => (window as any).toastLayoutPreview.showSimpleSuccess())
      await page.waitForFunction(() => {
        const front = document.querySelector('[data-sonner-toast][data-mounted="true"][data-front="true"]')
        const back = document.querySelector('[data-sonner-toast][data-mounted="true"][data-expanded="false"][data-front="false"]')
        return Boolean(front && back && Number(getComputedStyle(front).opacity) === 1)
      })
      await page.waitForTimeout(450)

      const tapPoint = await page.evaluate(() => {
        const front = document.querySelector('[data-sonner-toast][data-front="true"]')!
        const stackBottom = front.getBoundingClientRect().bottom
        const background = document.querySelector('[data-sonner-toast][data-expanded="false"][data-front="false"]')!
        const hiddenAction = background.querySelector('button[data-action]') as HTMLElement
        const actionRect = hiddenAction.getBoundingClientRect()
        return {
          x: actionRect.left + actionRect.width / 2,
          y: actionRect.top + actionRect.height / 2,
          stackBottom,
          actionBottom: actionRect.bottom,
          backHeight: background.getBoundingClientRect().height,
          frontHeight: front.getBoundingClientRect().height,
        }
      })

      expect(tapPoint.backHeight).toBeLessThanOrEqual(tapPoint.frontHeight + 1)
      expect(tapPoint.actionBottom).toBeGreaterThan(tapPoint.stackBottom + 0.5)
      expect(tapPoint.y).toBeGreaterThan(tapPoint.stackBottom + 0.5)

      await page.touchscreen.tap(tapPoint.x, tapPoint.y)
      expect(await page.evaluate(() => (window as any).toastLayoutPreview.actions)).toEqual([])
    })
  })
})
