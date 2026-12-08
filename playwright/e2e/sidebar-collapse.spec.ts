import type { Page } from '@playwright/test'
import { expect, test } from '../support/commands'
import { dismissSupportPrompt } from '../support/dismissSupportPrompt'

test.use({ screenshot: 'off', trace: 'off', video: 'off' })

async function shellPadding(page: Page) {
  return page.locator('[data-test="dashboard-shell"]').evaluate((el) => {
    const style = getComputedStyle(el)
    return `${style.paddingTop} ${style.paddingRight} ${style.paddingBottom} ${style.paddingLeft}`
  })
}

async function sidebarWidth(page: Page) {
  const box = await page.locator('#sidebar').boundingBox()
  return box?.width ?? 0
}

async function orgSwitcherMenuIsOnTop(page: Page) {
  const trigger = page.locator('#sidebar [data-test="org-switcher"] summary')
  const menu = page.locator('[data-test="org-switcher-menu"]').filter({ visible: true })
  await expect(menu).toBeVisible()
  await expect.poll(async () => {
    return menu.evaluate((el) => {
      const style = getComputedStyle(el)
      return `${style.position}:${style.display}`
    })
  }).toMatch(/^(absolute|fixed):(?!none).+/)
  const triggerBox = await trigger.boundingBox()
  const railBox = await page.locator('#sidebar').boundingBox()
  const menuBox = await menu.boundingBox()
  expect(triggerBox).toBeTruthy()
  expect(railBox).toBeTruthy()
  expect(menuBox).toBeTruthy()
  expect(menuBox!.width).toBeGreaterThan(160)
  expect(menuBox!.height).toBeGreaterThan(40)
  expect(menuBox!.x).toBeGreaterThanOrEqual(railBox!.x + railBox!.width + 4)
  expect(menuBox!.x).toBeLessThanOrEqual(railBox!.x + railBox!.width + 16)
  expect(Math.abs(menuBox!.y - triggerBox!.y)).toBeLessThan(24)
  return page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y)
    return el?.closest('[data-test="org-switcher-menu"]') != null
  }, { x: menuBox!.x + Math.min(40, menuBox!.width / 2), y: menuBox!.y + 24 })
}

test.describe('Desktop sidebar collapse', () => {
  test.beforeEach(async ({ page }) => {
    await page.login('test@capgo.app', 'testtest')
    await page.goto('/apps')
    await dismissSupportPrompt(page)
    await expect(page.locator('#sidebar')).toBeVisible()
  })

  test('collapses to an icon rail that stays usable', async ({ page }) => {
    await expect(page.locator('[data-test="sidebar-collapse-toggle"]')).toBeVisible()
    await expect(page.locator('[data-test="sidebar-mobile-toggle"]')).toBeHidden()
    await expect.poll(() => shellPadding(page)).toBe('12px 12px 12px 12px')
    await expect.poll(() => sidebarWidth(page)).toBeGreaterThan(200)

    const settings = page.locator('#sidebar').getByRole('button', { name: 'Settings', exact: true })
    await expect(settings).toBeVisible()
    await settings.click()
    await expect(page).toHaveURL(/\/settings\/organization\/?$/)
    await expect(settings).toHaveAttribute('aria-current', 'page')
    // One entry covers organization and account settings.
    await page.locator('[data-test="settings-navigation"] [data-test="settings-switch-section"]').click()
    await expect(page).toHaveURL(/\/settings\/account\/?$/)
    await expect(settings).toHaveAttribute('aria-current', 'page')

    await page.locator('[data-test="sidebar-collapse-toggle"]').click()
    await expect(settings).toHaveAttribute('title', 'Settings')

    await expect(page.locator('#sidebar')).toBeVisible()
    await expect.poll(() => sidebarWidth(page)).toBeGreaterThan(40)
    await expect.poll(() => sidebarWidth(page)).toBeLessThan(56)
    await expect(page.locator('#sidebar [data-test="org-switcher"]')).toBeVisible()
    await expect(page.locator('#sidebar').getByRole('button', { name: 'Dashboard' })).toBeVisible()
    await expect(page.locator('#sidebar').getByRole('button', { name: 'Apps', exact: true })).toBeVisible()
    await expect.poll(() => shellPadding(page)).toBe('0px 0px 0px 0px')

    await page.locator('#sidebar [data-test="org-switcher"] summary').click()
    await expect(page.locator('[data-test="org-switcher-menu"]').filter({ visible: true })).toContainText(/add organization/i)
    expect(await orgSwitcherMenuIsOnTop(page)).toBe(true)
    await page.keyboard.press('Escape')

    await page.locator('#sidebar').getByRole('button', { name: 'Dashboard' }).click()
    await expect(page).toHaveURL(/\/dashboard/)

    await page.reload()
    await dismissSupportPrompt(page)
    await expect(page.locator('#sidebar')).toBeVisible()
    await expect.poll(() => sidebarWidth(page)).toBeLessThan(56)

    await page.locator('[data-test="sidebar-collapse-toggle"]').click()
    await expect.poll(() => sidebarWidth(page)).toBeGreaterThan(200)
    await expect.poll(() => shellPadding(page)).toBe('12px 12px 12px 12px')
  })

  test('keeps the mobile overlay sidebar when the viewport is small', async ({ page }) => {
    await page.locator('[data-test="sidebar-collapse-toggle"]').click()
    await expect(page.locator('#sidebar')).toBeVisible()

    await page.setViewportSize({ width: 375, height: 667 })
    await dismissSupportPrompt(page)

    await expect(page.locator('[data-test="sidebar-collapse-toggle"]')).toBeHidden()
    await expect(page.locator('[data-test="sidebar-mobile-toggle"]')).toBeVisible()
    await expect(page.locator('#sidebar')).not.toBeInViewport()

    await page.locator('[data-test="sidebar-mobile-toggle"]').click()
    await expect(page.locator('#sidebar')).toBeInViewport()
    await expect(page.locator('#sidebar [data-test="sidebar-nav"]')).toBeVisible()
    await expect(page.locator('#sidebar [data-test="org-switcher"]')).toBeVisible()
    await page.locator('#sidebar').getByRole('button', { name: 'Settings', exact: true }).click()
    await expect(page).toHaveURL(/\/settings\/organization\/?$/)
    await expect(page.locator('#sidebar')).not.toBeInViewport()

    // Mobile settings uses a grouped section picker instead of an overflowing tab strip.
    const settingsPicker = page.locator('[data-test="settings-navigation"] [data-test="section-subnav-trigger"]')
    await expect(settingsPicker).toBeVisible()
    await expect(settingsPicker).toContainText('General')
    await settingsPicker.click()
    const settingsMenu = page.locator('[data-test="section-subnav-menu"]')
    await expect(settingsMenu.getByRole('button', { name: 'Members', exact: true })).toBeVisible()
    await settingsMenu.getByRole('button', { name: 'Members', exact: true }).click()
    await expect(page).toHaveURL(/\/settings\/organization\/members\/?$/)
    await expect(settingsPicker).toContainText('Members')

    // Keyboard users can open the teleported picker with Enter, Tab to the next item, and Escape back to the trigger.
    await settingsPicker.focus()
    await page.keyboard.press('Enter')
    await expect(settingsMenu).toBeVisible()
    await expect(settingsMenu.getByRole('button', { name: 'Members', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(settingsMenu).toBeVisible()
    await expect(settingsMenu.getByRole('button', { name: 'Groups', exact: true })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(settingsMenu).toBeHidden()
    await expect(settingsPicker).toBeFocused()
  })

  test('keeps the collapsed org switcher above app dashboard tabs', async ({ page }) => {
    await page.locator('[data-test="sidebar-collapse-toggle"]').click()
    await page.goto('/app/com.demo.app')
    await dismissSupportPrompt(page)
    await expect(page.locator('#sidebar [data-test="org-switcher"]')).toBeVisible()
    await page.locator('#sidebar [data-test="org-switcher"] summary').click()
    await expect(page.locator('[data-test="org-switcher-menu"]').filter({ visible: true })).toHaveCSS('position', 'fixed')
    expect(await orgSwitcherMenuIsOnTop(page)).toBe(true)
  })

  test('keeps help and community links in the account menu', async ({ page }) => {
    await expect(page.locator('#sidebar').getByRole('button', { name: /refer & earn/i })).toHaveCount(0)

    await page.context().route(/https:\/\/capgo\.affonso\.io/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<html><title>Capgo Affiliate</title></html>',
      })
    })

    await page.locator('[data-test="sidebar-account"]').click()
    const menu = page.locator('[data-test="sidebar-account-menu"]')
    await expect(menu.getByRole('menuitem', { name: /documentation/i })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /what's new/i })).toBeVisible()
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      menu.getByRole('menuitem', { name: /refer & earn/i }).click(),
    ])
    await expect(popup).toHaveURL(/https:\/\/capgo\.affonso\.io\/?/)
    await popup.close()

    // The rail opens the same menu beside the sidebar.
    await page.locator('[data-test="sidebar-collapse-toggle"]').click()
    await expect.poll(() => sidebarWidth(page)).toBeLessThan(56)
    await page.locator('[data-test="sidebar-account"]').click()
    await expect(page.locator('[data-test="sidebar-account-menu"]').getByRole('menuitem', { name: /refer & earn/i })).toBeVisible()
  })

  test('keeps every account menu item reachable on a short landscape phone', async ({ page }) => {
    await page.setViewportSize({ width: 667, height: 375 })
    await dismissSupportPrompt(page)
    await page.locator('[data-test="sidebar-mobile-toggle"]').click()
    await expect(page.locator('#sidebar')).toBeInViewport()

    await page.locator('[data-test="sidebar-account"]').click()
    const menu = page.locator('[data-test="sidebar-account-menu"]')
    await expect(menu).toBeVisible()
    const menuBox = await menu.boundingBox()
    expect(menuBox).toBeTruthy()
    expect(menuBox!.y).toBeGreaterThanOrEqual(0)
    expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(375)

    // The menu scrolls inside itself, so its first and last items can both be reached.
    for (const item of [menu.locator('[data-test="sidebar-account-settings"]'), menu.locator('[data-test="sidebar-sign-out"]')]) {
      await item.scrollIntoViewIfNeeded()
      await expect(item).toBeInViewport()
    }

    // The menu is teleported out of the drawer; clicking it must not count as an outside click.
    await menu.getByRole('menuitem', { name: /what's new/i }).click()
    await expect(page).toHaveURL(/\/changelog\/?$/)
    await expect(page.locator('#sidebar')).not.toBeInViewport()
  })
})
