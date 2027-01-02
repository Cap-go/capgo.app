import { useDocumentVisibility, useIntervalFn } from '@vueuse/core'
import { onBeforeUnmount, watch } from 'vue'
import { getConsoleApiHost, useConsole } from '~/services/console'
import { forgetSimulator, sessionRemainsAfterLookup } from '~/services/simulatorSessions'
import { dismissSimulatorViewer, simulatorViewer, simulatorVisible } from '~/services/simulatorViewer'

// The dashboard viewer can outlive the session list or launch from a saved build without it.
export function useSimulatorViewerStatus() {
  const visibility = useDocumentVisibility()
  const capgo = useConsole()
  let pending: AbortController | undefined

  async function check() {
    const viewer = simulatorViewer.value
    if (!viewer || pending || visibility.value !== 'visible')
      return
    const controller = new AbortController()
    pending = controller
    const timeout = setTimeout(() => controller.abort(), 10_000)
    try {
      const remains = await sessionRemainsAfterLookup(async () => {
        const { data } = await capgo.auth.getSession()
        const token = data.session?.access_token
        if (!token || controller.signal.aborted || simulatorViewer.value !== viewer)
          return { httpStatus: 401 }
        const response = await fetch(`${getConsoleApiHost()}/private/simulator/${encodeURIComponent(viewer.id)}?app_id=${encodeURIComponent(viewer.appId)}`, {
          headers: { authorization: `Bearer ${token}` },
          signal: controller.signal,
        })
        // Billing can block detail reads while the session is still running and stoppable.
        if (response.status === 402 && !controller.signal.aborted && simulatorViewer.value === viewer)
          dismissSimulatorViewer(viewer.id)
        if (!response.ok)
          return { httpStatus: response.status }
        const payload = await response.json() as { data?: { status?: string } }
        return { httpStatus: response.status, sessionStatus: payload.data?.status }
      })
      if (!remains && !controller.signal.aborted && simulatorViewer.value === viewer)
        forgetSimulator(viewer.appId, viewer.id)
    }
    finally {
      clearTimeout(timeout)
      pending = undefined
    }
  }

  useIntervalFn(check, 30_000, { immediateCallback: true })
  watch([visibility, simulatorVisible], ([state, open], [previous]) => {
    if (state === 'visible' && (open || previous !== state))
      void check()
  })
  onBeforeUnmount(() => pending?.abort())
}
