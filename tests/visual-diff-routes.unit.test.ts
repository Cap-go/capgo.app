import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { suppressLegacyChannelSelfNotice } from '../playwright/support/dismissSupportPrompt'
import { arrayElements } from '../scripts/visual-diff-plan'
import { installDefaultVisualDiffRoutes } from '../scripts/visual-diff-routes'

interface MockRouteRequest {
  request: () => { url: () => string }
  fulfill: (response: { json: unknown }) => Promise<void>
}

function createFakePage() {
  const registered: Array<{ pattern: string, handler: (route: MockRouteRequest) => Promise<void> | void }> = []
  const page = {
    async route(pattern: string, handler: (route: MockRouteRequest) => Promise<void> | void) {
      registered.push({ pattern, handler })
    },
  }
  return { page: page as unknown as Parameters<typeof installDefaultVisualDiffRoutes>[0], registered }
}

async function invokeHandler(
  handler: (route: MockRouteRequest) => Promise<void> | void,
  url: string,
) {
  let fulfilled: { json: unknown } | undefined
  await handler({
    request: () => ({ url: () => url }),
    fulfill: async (response) => {
      fulfilled = response
    },
  })
  return fulfilled
}

describe('visual diff default routes', () => {
  it('suppresses the legacy channel_self notice on normal routes alongside serving_policy', async () => {
    const { page, registered } = createFakePage()
    await installDefaultVisualDiffRoutes(page, {})

    expect(registered.map(entry => entry.pattern)).toEqual([
      '**/serving_policy/**',
      '**/private/legacy_channel_self',
    ])

    const servingPolicy = await invokeHandler(
      registered[0].handler,
      'http://127.0.0.1:8787/private/serving_policy/com.demo.app%20beta',
    )
    expect(servingPolicy).toEqual({
      json: { app_id: 'com.demo.app beta', active: false },
    })

    const legacyNotice = await invokeHandler(
      registered[1].handler,
      'http://127.0.0.1:8787/private/legacy_channel_self',
    )
    expect(legacyNotice).toEqual({ json: { apps: [] } })
  })

  it('keeps legacy_channel_self live when keepSupportPrompt is true so auth-flow no-popup checks stay strict', async () => {
    const { page, registered } = createFakePage()
    await installDefaultVisualDiffRoutes(page, { keepSupportPrompt: true })

    expect(registered.map(entry => entry.pattern)).toEqual(['**/serving_policy/**'])
  })

  it('suppressLegacyChannelSelfNotice fulfills with an empty apps array', async () => {
    const { page, registered } = createFakePage()
    await suppressLegacyChannelSelfNotice(page)

    expect(registered.map(entry => entry.pattern)).toEqual(['**/private/legacy_channel_self'])
    expect(await invokeHandler(registered[0].handler, 'http://127.0.0.1:8787/private/legacy_channel_self')).toEqual({
      json: { apps: [] },
    })
  })

  it('installs default routes before route.beforeNavigate in scripts/visual-diff.ts', () => {
    const source = readFileSync(join(import.meta.dirname, '../scripts/visual-diff.ts'), 'utf8')
    const installIndex = source.indexOf('await installDefaultVisualDiffRoutes(page, route)')
    const beforeNavigateIndex = source.indexOf('await route.beforeNavigate?.(page)')
    expect(installIndex).toBeGreaterThan(-1)
    expect(beforeNavigateIndex).toBeGreaterThan(installIndex)
  })

  it('keeps keepSupportPrompt enabled on every prepareAuthFlowWithoutPopups route', () => {
    const source = readFileSync(join(import.meta.dirname, '../playwright/visual-diff.config.ts'), 'utf8')
    const elements = arrayElements(source.slice(source.indexOf('export const visualDiffRoutes')))
    const noPopupRoutes = elements.filter(element => element.includes('prepareAuthFlowWithoutPopups'))
    expect(noPopupRoutes.length).toBeGreaterThan(0)
    for (const route of noPopupRoutes)
      expect(route).toMatch(/\bkeepSupportPrompt\s*:\s*true\b/)
  })
})
