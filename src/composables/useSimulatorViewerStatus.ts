import { useDocumentVisibility, useIntervalFn } from '@vueuse/core'
import { onBeforeUnmount, watch } from 'vue'
import { invokeCapgoApi } from '~/services/capgoApi'
import { FunctionsHttpError } from '~/services/consoleClient'
import { forgetSimulator } from '~/services/simulatorSessions'
import { dismissSimulatorViewer, simulatorViewer, simulatorVisible } from '~/services/simulatorViewer'

// The dashboard viewer can outlive the session list or launch from a saved build without it.
export function useSimulatorViewerStatus() {
  const visibility = useDocumentVisibility()
  let pending: AbortController | undefined

  async function check() {
    const viewer = simulatorViewer.value
    if (!viewer || pending || visibility.value !== 'visible')
      return
    const controller = new AbortController()
    pending = controller
    // Allow the host its 30-second lookup plus time for settlement and transport.
    const timeout = setTimeout(() => controller.abort(), 45_000)
    try {
      const path = `private/simulator/${encodeURIComponent(viewer.id)}?app_id=${encodeURIComponent(viewer.appId)}`
      const { data, error } = await invokeCapgoApi<{ data?: { status?: string } }>(path, {
        method: 'GET',
        signal: controller.signal,
      })
      if (controller.signal.aborted || simulatorViewer.value !== viewer)
        return
      const status = error instanceof FunctionsHttpError ? error.context.status : undefined
      // Billing can block detail reads while the session is still running and stoppable.
      if (status === 402) {
        dismissSimulatorViewer(viewer.id)
        return
      }
      // Session creation writes to the primary. A replica can initially return
      // not_found or the reservation made before the device started.
      const missing = status === 400 || status === 404
      const state = data?.data?.status
      if (state === 'stopped' || state === 'errored' || (missing && Date.now() >= viewer.allowMissingUntil))
        forgetSimulator(viewer.appId, viewer.id)
    }
    catch {
      // A transient auth or transport failure leaves the viewer for the next check.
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
