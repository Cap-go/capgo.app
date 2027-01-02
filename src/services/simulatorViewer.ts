import { Capacitor } from '@capacitor/core'
import { computed, ref, shallowRef } from 'vue'

interface Viewer {
  appId: string
  id: string
  url: string
  allowMissingUntil: number
}

export const simulatorViewer = shallowRef<Viewer>()
const expanded = ref(false)
export const simulatorCompact = ref(false)
export const simulatorVisible = computed(() => !!simulatorViewer.value && expanded.value)

export function collapseSimulatorViewer() {
  expanded.value = false
}

export function toggleSimulatorViewer() {
  expanded.value = !expanded.value
}

export function dismissSimulatorViewer(id?: string) {
  if (id === undefined || simulatorViewer.value?.id === id)
    simulatorViewer.value = undefined
}

export function openNativeSimulator(appId: string, id: string, url: string) {
  if (!Capacitor.isNativePlatform())
    return false
  try {
    const target = new URL(url)
    if (target.protocol !== 'https:' || target.origin === window.location.origin)
      return false
  }
  catch {
    return false
  }
  // Keep the replica grace deadline across dashboard remounts and repeated opens.
  const current = simulatorViewer.value
  const allowMissingUntil = current?.id === id ? current.allowMissingUntil : Date.now() + 60_000
  simulatorViewer.value = { appId, id, url, allowMissingUntil }
  simulatorCompact.value = false
  expanded.value = true
  return true
}

export function openSimulator(appId: string, id: string, url: string | null) {
  if (url && !openNativeSimulator(appId, id, url))
    window.open(url, '_blank', 'noopener,noreferrer')
}
