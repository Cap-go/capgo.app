// The native camera preview is one shared resource, but each Preview page
// instance drives it on its own. Stops run through this queue, and a start waits
// for them, so a page that is leaving cannot stop the camera of the page that
// replaced it.
let pendingStops: Promise<void> = Promise.resolve()

export function queueCameraStop(task: () => Promise<void>): Promise<void> {
  const run = pendingStops.then(task, task)
  pendingStops = run.catch(() => {})
  return run
}

export function cameraStopsSettled(): Promise<void> {
  return pendingStops
}

// `camera-preview-active` makes the app shell transparent over the native
// preview. Several page instances can overlap during a remount, so the class
// stays while any of them holds the camera.
const previewOwners = new Set<symbol>()

export function setCameraPreviewOwner(owner: symbol, active: boolean) {
  if (active)
    previewOwners.add(owner)
  else
    previewOwners.delete(owner)
  const on = previewOwners.size > 0
  document.documentElement.classList.toggle('camera-preview-active', on)
  document.body.classList.toggle('camera-preview-active', on)
}
