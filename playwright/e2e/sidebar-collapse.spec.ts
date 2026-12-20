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
  const trigger = page.locator('[data-test="org-switcher"]')
  const menu = page.locator('[data-test="org-switcher-menu"]').filter({ visible: true })
  await expect(menu).toBeVisible()
  await expect.poll(async () => {
    return menu.evaluate((el) => {
      const style = getComputedStyle(el)
      return `${style.position}:${style.display}`
    })
  }).toMatch(/^(absolute|fixed):(?!none).+/)
  const triggerBox = await trigger.boundingBox()
  const menuBox = await menu.boundingBox()
  expect(triggerBox).toBeTruthy()
  expect(menuBox).toBeTruthy()
  expect(menuBox!.width).toBeGreaterThan(160)
  expect(menuBox!.height).toBeGreaterThan(40)
  expect(menuBox!.y).toBeGreaterThanOrEqual(triggerBox!.y + triggerBox!.height - 2)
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
    await expect.poll(() => shellPadding(page)).toBe('12px 12px 12px 0px')
    await expect.poll(() => sidebarWidth(page)).toBeGreaterThan(200)

    const settings = page.locator('#sidebar').getByRole('link', { name: 'Settings', exact: true })
    await expect(settings).toBeVisible()
    await expect(settings).toHaveAttribute('href', '/settings/organization')
    await settings.click()
    await expect(page).toHaveURL(/\/settings\/organization\/?$/)
    await expect(page.locator('#sidebar [data-test="settings-navigation"] [aria-current="page"]')).toHaveText('General')
    // One entry covers organization and account settings.
    await page.locator('[data-test="settings-navigation"] [data-test="settings-switch-section"]').click()
    await expect(page).toHaveURL(/\/settings\/account\/?$/)
    await expect(page.locator('#sidebar [data-test="settings-navigation"] [aria-current="page"]')).toHaveText('General')

    await page.locator('[data-test="sidebar-collapse-toggle"]').click()
    await expect(settings).toHaveAttribute('title', 'Settings')
    await expect(settings).toHaveAttribute('aria-current', 'page')

    await expect(page.locator('#sidebar')).toBeVisible()
    await expect.poll(() => sidebarWidth(page)).toBeGreaterThan(40)
    await expect.poll(() => sidebarWidth(page)).toBeLessThan(56)
    await expect(page.locator('[data-test="org-switcher"]')).toBeVisible()
    await expect(page.locator('#sidebar').getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/dashboard')
    await expect(page.locator('#sidebar').getByRole('link', { name: 'Apps', exact: true })).toHaveAttribute('href', '/apps')
    await expect.poll(() => shellPadding(page)).toBe('0px 0px 0px 0px')

    await page.locator('[data-test="org-switcher"]').click()
    await expect(page.locator('[data-test="org-switcher-menu"]').filter({ visible: true })).toContainText(/add organization/i)
    expect(await orgSwitcherMenuIsOnTop(page)).toBe(true)
    await page.keyboard.press('Escape')

    await page.locator('#sidebar').getByRole('link', { name: 'Dashboard' }).click()
    await expect(page).toHaveURL(/\/dashboard/)

    await page.reload()
    await dismissSupportPrompt(page)
    await expect(page.locator('#sidebar')).toBeVisible()
    await expect.poll(() => sidebarWidth(page)).toBeLessThan(56)

    await page.locator('[data-test="sidebar-collapse-toggle"]').click()
    await expect.poll(() => sidebarWidth(page)).toBeGreaterThan(200)
    await expect.poll(() => shellPadding(page)).toBe('12px 12px 12px 0px')
  })

  test('uses the floating bottom tabbar instead of a mobile hamburger drawer', async ({ page }) => {
    await page.locator('[data-test="sidebar-collapse-toggle"]').click()
    await expect(page.locator('#sidebar')).toBeVisible()

    await page.setViewportSize({ width: 375, height: 667 })
    await dismissSupportPrompt(page)

    await expect(page.locator('[data-test="sidebar-collapse-toggle"]')).toBeHidden()
    await expect(page.locator('[data-test="sidebar-mobile-toggle"]')).toHaveCount(0)
    await expect(page.locator('#sidebar')).toHaveCount(0)

    const tabbar = page.locator('#cap-native-navigation-tabbar')
    await expect(tabbar).toBeVisible()
    await expect(page.locator('html')).toHaveClass(/cap-web-tabbar/)
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).toBe('visible')

    await tabbar.getByRole('tab', { name: 'More' }).click()
    await expect(page).toHaveURL(/\/more\/?$/)
    await expect(page.locator('[data-test="more-page"]')).toBeVisible()

    await page.locator('[data-test="more-item-settings-organization"]').click()
    await expect(page).toHaveURL(/\/settings\/organization\/?$/)

    // Mobile settings uses the interactive breadcrumb dropdown instead of an overflowing tab strip.
    await expect(page.locator('[data-test="org-switcher"]')).toBeVisible()
    const settingsPicker = page.locator('[data-test="breadcrumb-settings-page"]')
    await expect(settingsPicker).toBeVisible()
    await expect(settingsPicker).toContainText('General')
    await settingsPicker.click()
    const settingsMenu = page.locator('[data-test="breadcrumb-dropdown-menu"]')
    await expect(settingsMenu.getByRole('menuitem', { name: 'Members', exact: true })).toBeVisible()
    const settingsOrigin = new URL(page.url()).origin
    await settingsMenu.getByRole('menuitem', { name: 'Members', exact: true }).click()
    // DataTable can write pagination and sorting into the query before Playwright observes navigation.
    await expect(page).toHaveURL(url => url.origin === settingsOrigin && /^\/settings\/organization\/members\/?$/.test(url.pathname))
    await expect(settingsPicker).toContainText('Members')

    // Keyboard users can open the teleported breadcrumb picker with Enter, move through items, and Escape back to the trigger.
    await settingsPicker.focus()
    await page.keyboard.press('Enter')
    await expect(settingsMenu).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await expect(settingsMenu).toBeVisible()
    await expect(settingsMenu.getByRole('menuitem').first()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(settingsMenu).toBeHidden()
    await expect(settingsPicker).toBeFocused()
  })

  test('keeps the breadcrumb org switcher above app dashboard content', async ({ page }) => {
    await page.locator('[data-test="sidebar-collapse-toggle"]').click()
    await page.goto('/app/com.demo.app')
    await dismissSupportPrompt(page)
    await expect(page.locator('[data-test="org-switcher"]')).toBeVisible()
    await page.locator('[data-test="org-switcher"]').click()
    await expect(page.locator('[data-test="org-switcher-menu"]').filter({ visible: true })).toHaveCSS('position', 'fixed')
    expect(await orgSwitcherMenuIsOnTop(page)).toBe(true)
  })

  test('keeps help and community links in the account menu', async ({ page }) => {
    await expect(page.locator('#sidebar').getByRole('link', { name: /refer & earn/i })).toHaveCount(0)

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

  test('keeps every More destination reachable on a short landscape phone', async ({ page }) => {
    await page.setViewportSize({ width: 667, height: 375 })
    await dismissSupportPrompt(page)
    await expect(page.locator('[data-test="sidebar-mobile-toggle"]')).toHaveCount(0)

    const tabbar = page.locator('#cap-native-navigation-tabbar')
    await expect(tabbar).toBeVisible()
    await tabbar.getByRole('tab', { name: 'More' }).click()
    await expect(page).toHaveURL(/\/more\/?$/)

    const more = page.locator('[data-test="more-page"]')
    await expect(more).toBeVisible()

    // Natural document scrolling keeps both the first account row and the bottom sign-out button reachable.
    for (const item of [more.locator('[data-test="more-account"]'), more.locator('[data-test="more-sign-out"]')]) {
      await item.scrollIntoViewIfNeeded()
      await expect(item).toBeInViewport()
    }

    const changelog = more.locator('[data-test="more-item-changelog"]')
    await changelog.scrollIntoViewIfNeeded()
    await changelog.click()
    await expect(page).toHaveURL(/\/changelog\/?$/)
  })
})
