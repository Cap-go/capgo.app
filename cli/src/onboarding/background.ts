import type { Command } from 'commander'
import { randomUUID } from 'node:crypto'
import { cwd } from 'node:process'
import { Worker } from 'node:worker_threads'
import { isOfflineCommand } from '../analytics/opt-out'
import { registerOnboardingCheck } from './background-workers'
import { setupDebug, setupError } from './setup-diagnostics'
import { shouldEvaluateSetupNotice } from './setup-notice-policy'

export interface OnboardingCheckOptions {
  cwd: string
  command: string
  attemptId?: string
  attemptIds?: string[]
  appId?: string
  apikey?: string
  capacitorConfig?: string
  packageJson?: string
  mainFile?: string
  apiHost?: string
  setupNotice?: boolean
}

export function startOnboardingCheck(command: Command, commandPath: string, workerUrl: URL, attemptIds?: string[], ci = false): void {
  // Migration and MCP commands must not spawn the background onboarding worker
  // (which runtime-loads capacitor.config.*).
  if (
    commandPath === 'migrate'
    || commandPath.startsWith('migrate ')
    || commandPath === 'mcp'
    || commandPath.startsWith('mcp ')
  )
    return
  try {
    const options = command.optsWithGlobals()
    // Offline packers and migration previews must not report onboarding progress to Capgo.
    if (isOfflineCommand(commandPath, options))
      return
    const argument = (name: string) => {
      const index = command.registeredArguments.findIndex(arg => arg.name() === name)
      return index < 0 ? undefined : command.args[index]
    }
    const text = (value: unknown) => typeof value === 'string' ? value : undefined
    const attemptId = attemptIds?.[0] ?? randomUUID()
    const workerData: OnboardingCheckOptions = {
      cwd: cwd(),
      command: commandPath,
      attemptId,
      attemptIds,
      appId: text(options.appId) ?? argument('appId'),
      apikey: text(options.apikey) ?? argument('apikey'),
      capacitorConfig: text(options.capacitorConfig),
      packageJson: text(options.packageJson),
      mainFile: text(options.mainFile),
      apiHost: text(options.apiHost),
      setupNotice: shouldEvaluateSetupNotice(commandPath, options),
    }
    setupDebug('worker starting', { command: commandPath, notice_enabled: workerData.setupNotice, ci })
    const worker = new Worker(workerUrl, { workerData, stdout: true, stderr: true })
    // Discovery/config loading must not write into terminal UIs or MCP stdout.
    // Discard captured streams so incoming output cannot reference the worker's IPC port.
    worker.stdout?.destroy()
    worker.stderr?.destroy()
    worker.on('online', () => setupDebug('worker online'))
    worker.on('error', error => setupDebug('worker failed', { error: setupError(error) }))
    registerOnboardingCheck(worker, attemptIds ?? [attemptId])
    // Both detection and reporting can be abandoned when the command exits.
    worker.unref()
  }
  catch (error) {
    setupDebug('worker start failed', { error: setupError(error) })
    // Optional onboarding detection must never affect the requested command.
  }
}

export function startOnboardingChecks(command: Command, commandPath: string, ci = false): void {
  startOnboardingCheck(command, commandPath, new URL('./onboarding-worker.js', import.meta.url), [randomUUID(), randomUUID()], ci)
}
