import type { Page } from '@playwright/test'
import type { VisualDiffRoute } from '../playwright/visual-diff.config'
import { suppressLegacyChannelSelfNotice } from '../playwright/support/dismissSupportPrompt'

export async function installDefaultVisualDiffRoutes(
  page: Pick<Page, 'route'>,
  route: Pick<VisualDiffRoute, 'keepSupportPrompt'>,
) {
  await page.route('**/serving_policy/**', req => req.fulfill({
    json: { app_id: decodeURIComponent(new URL(req.request().url()).pathname.split('/').pop() ?? ''), active: false },
  }))
  // Keep global popups eligible on routes that explicitly verify none open
  // (e.g. sign-in / OAuth authorization pages via prepareAuthFlowWithoutPopups).
  if (!route.keepSupportPrompt)
    await suppressLegacyChannelSelfNotice(page)
}
