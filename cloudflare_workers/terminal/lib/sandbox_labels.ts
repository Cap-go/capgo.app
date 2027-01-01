/**
 * Labels written on every terminal Boat VM at create time. Ops lists VMs by these labels before a
 * worker rollback: see docs/terminal-git-sync-deploy-gates.md.
 */

/**
 * On-disk layout of the git sync metadata (lib/git_sync.ts). Change it when a new layout cannot be
 * served by older workers, so ops can tell the VMs apart.
 */
const TERMINAL_GIT_LAYOUT = 'scope-v2'
const UNKNOWN_WORKER_VERSION = 'unknown'

/** Which worker version created a VM. Stored in the session next to the VM id. */
export interface SandboxOrigin {
  workerVersionId: string
  gitLayout: string
}

/** Never throws: a missing version binding must not stop a session from starting. */
export function currentSandboxOrigin(version: { id?: string } | undefined): SandboxOrigin {
  return { workerVersionId: version?.id?.trim() || UNKNOWN_WORKER_VERSION, gitLayout: TERMINAL_GIT_LAYOUT }
}

/** Origin of a VM whose create was accepted from a worker that did not send version labels yet. */
export const UNLABELLED_SANDBOX_ORIGIN: SandboxOrigin = { workerVersionId: UNKNOWN_WORKER_VERSION, gitLayout: 'unknown' }

/** The labels every worker has sent, from before the version labels existed. */
export function baseSandboxLabels(sessionHash: string): Record<string, string> {
  return { app: 'capgo-terminal', session: sessionHash }
}

/** `sessionHash` is a hash of the session key; the raw key never leaves the worker. */
export function sandboxLabels(sessionHash: string, origin: SandboxOrigin): Record<string, string> {
  return {
    ...baseSandboxLabels(sessionHash),
    worker_version: origin.workerVersionId,
    git_layout: origin.gitLayout,
  }
}
