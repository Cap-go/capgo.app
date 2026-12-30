import { expect, test } from '../support/commands'

for (const colorScheme of ['light', 'dark'] as const) {
  test(`startup loader matches ${colorScheme} mode before app scripts load`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    await page.addInitScript(theme => localStorage.setItem('theme', theme), colorScheme)
    await page.route('**/*', (route) => {
      if (route.request().resourceType() === 'script' && new URL(route.request().url()).pathname !== '/theme-bootstrap.js')
        return route.abort()
      return route.continue()
    })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const expectedBackground = colorScheme === 'light' ? 'rgb(248, 250, 252)' : 'rgb(15, 23, 42)'
    await expect(page.locator('#app-loader')).toBeVisible()
    await expect(page.locator('#app-loader')).toHaveCSS('background-color', expectedBackground)
    await expect(page.locator('body')).toHaveCSS('background-color', expectedBackground)
    await expect(page.locator('#app-loader svg')).toBeVisible()
    await expect(page.locator('#app-loader svg')).toHaveCSS('color', colorScheme === 'light' ? 'rgb(15, 23, 42)' : 'rgb(255, 255, 255)')
  })
}

test('hidden startup loader stops animating and restarts when shown again', async ({ page }) => {
  const loaderAnimations = () => page.evaluate(() => document.getAnimations()
    .filter(animation => animation.playState === 'running'
      && ((animation.effect as KeyframeEffect).target)?.closest('#app-loader')).length)

  await page.goto('/login/')
  const loader = page.locator('#app-loader')
  await expect(loader).toHaveCSS('visibility', 'hidden')
  expect(await loaderAnimations()).toBe(0)

  // The style showLoader() writes (tests/startup-loader.unit.test.ts): only native builds call it.
  await loader.evaluate(element => element.setAttribute('style', 'visibility: visible;'))
  await expect(loader).toBeVisible()
  await expect(loader).toHaveCSS('display', 'flex')
  expect(await loaderAnimations()).toBe(3)
})
