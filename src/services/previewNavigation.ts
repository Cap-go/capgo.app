import type { Router } from 'vue-router'
import { setPendingNativePreviewNavigation } from '~/services/previewConfirmation'

export function routePreviewScan(router: Router, previewUrl: string) {
  setPendingNativePreviewNavigation(previewUrl)
  return router.push({
    path: '/scan',
    query: { preview: previewUrl },
  })
}
