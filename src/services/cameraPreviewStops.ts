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
