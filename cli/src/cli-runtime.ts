import type { Command } from 'commander'
import process, { cwd, exit } from 'node:process'
import { log } from '@clack/prompts'
import { isCI } from 'ci-info'
import { enableApiInstrumentation } from './analytics/api-perf'
import { setCurrentCliCommand } from './analytics/cli-headers'
import { categorizeCliError } from './analytics/error-category'
import { applyCommandAnalyticsOptOut } from './analytics/opt-out'
import { deferCommandInvocation, extractCommandContext, flushAnalytics, trackCommandFailed, trackCommandInvoked, trackCommandSucceeded } from './analytics/track'
import { isCredentialsExportInvocation } from './build/credentials-export-command'
import { sanitizeCredentialsExportTerminalText, writeCredentialsExportStderr } from './build/credentials-export-terminal'
import { resolveCapacitorConfigTargetPath, setConfigWriteTarget } from './config'
import { finishActiveCliReplay } from './init/replay'
import { startOnboardingChecks } from './onboarding/background'
import { waitForOnboardingChecks } from './onboarding/background-shutdown'
import { finishOnboardingCommand } from './onboarding/background-workers'
import { setupDebug } from './onboarding/setup-diagnostics'
import { setNoticeOutputOptions } from './onboarding/setup-notice-policy'
import { capturePosthogException, getCommandPath, shouldCapturePosthogException } from './posthog'
import { CliUserError } from './shared/cli-user-error'
import { TwoFactorComplianceNetworkError } from './shared/two-factor-compliance'
import { formatError, setCapgoHostOverride } from './utils'

// Turn on client-side API perf tracking for the CLI. (Off by default so
// the SDK bundle, which transitively imports invokeCapgoCliApi, stays clean.)
enableApiInstrumentation()

function isDocsFeedbackArgv(argv: string[]): boolean {
  const args = argv.slice(2)
  const docs = args.indexOf('docs')
  return docs !== -1 && args[docs + 1] === 'feedback'
}

function isDocsFeedbackJsonArgv(argv: string[]): boolean {
  return argv.includes('--json') && isDocsFeedbackArgv(argv)
}

/**
 * Pin the process to the selected backend so every request (API, files, uploads,
 * remote config) uses it.
 */
function applyHostOptions(command: Command) {
  const { apiHost, filesHost } = command.opts()
  if (apiHost || filesHost)
    setCapgoHostOverride({ apiHost, filesHost })
}

export { flushAnalytics, getCommandPath }

export function prepareCommandExecution(actionCommand: Command, commandPath = getCommandPath(actionCommand)): string {
  applyHostOptions(actionCommand)
  setConfigWriteTarget(resolveCapacitorConfigTargetPath(actionCommand.optsWithGlobals().capacitorConfig, cwd(), {
    logError: commandPath !== 'docs feedback' || !process.argv.includes('--json'),
  }))
  setNoticeOutputOptions(actionCommand.optsWithGlobals())
  setCurrentCliCommand(commandPath)
  applyCommandAnalyticsOptOut(commandPath, actionCommand.opts())
  startOnboardingChecks(actionCommand, commandPath, isCI)
  const commandContext = extractCommandContext(actionCommand)
  if (commandPath === 'login' || commandPath === 'init' || commandPath === 'build init' || commandPath === 'build onboarding') {
    deferCommandInvocation(commandPath, commandContext)
  }
  else {
    const optionKey = actionCommand.optsWithGlobals().apikey
    trackCommandInvoked(commandPath, commandContext, typeof optionKey === 'string' ? optionKey : undefined)
  }
  return commandPath
}

export function finishCommandExecution(actionCommand: Command): void {
  try {
    finishOnboardingCommand()
    trackCommandSucceeded(getCommandPath(actionCommand))
  }
  finally {
    if (getCommandPath(actionCommand) !== 'mcp')
      setConfigWriteTarget()
  }
}

export async function finalizeAfterParse(actionCommand: Command | undefined, commandPath: string): Promise<void> {
  const analyticsStarted = Date.now()
  setupDebug('analytics before wait started')
  await flushAnalytics()
  setupDebug('analytics before wait finished', { duration_ms: Date.now() - analyticsStarted })
  if (actionCommand)
    await waitForOnboardingChecks(actionCommand, commandPath, analyticsStarted)
}

export async function handleCliError(error: unknown, currentCommandPath: string): Promise<never> {
  if (isDocsFeedbackJsonArgv(process.argv)) {
    console.log(JSON.stringify({ error: 'doc_feedback_failed', message: formatError(error) }, null, 2))
    trackCommandFailed(currentCommandPath, { errorCategory: categorizeCliError(error), exitCode: 1 })
    await Promise.all([flushAnalytics(), finishActiveCliReplay().catch(() => {})])
    exit(1)
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const commanderError = error as { code: string, exitCode?: number, message?: string }
    const capturePromise = shouldCapturePosthogException(error)
      ? capturePosthogException({
          error,
          functionName: currentCommandPath,
          kind: 'unhandled_error',
          status: commanderError.exitCode ?? 1,
        })
      : Promise.resolve(false)
    // For actual errors, show just the message without the full stack trace
    if (commanderError.message) {
      if (isDocsFeedbackJsonArgv(process.argv)) {
        console.log(JSON.stringify({ error: 'doc_feedback_failed', message: commanderError.message }, null, 2))
        trackCommandFailed('docs feedback', { errorCategory: categorizeCliError(error), exitCode: commanderError.exitCode ?? 1 })
        await Promise.all([flushAnalytics(), finishActiveCliReplay().catch(() => {})])
        exit(commanderError.exitCode ?? 1)
      }
      if (isCredentialsExportInvocation(process.argv))
        await writeCredentialsExportStderr(`${sanitizeCredentialsExportTerminalText(commanderError.message)}\n`).catch(() => {})
      else
        process.stdout.write(`${commanderError.message}\n`)
    }
    const exitCode = commanderError.exitCode ?? 1
    // Track the failure for usage analytics regardless of exception-capture
    // policy (commander usage errors are real failures, categorized 'commander').
    trackCommandFailed(currentCommandPath, { errorCategory: categorizeCliError(error), exitCode })
    await Promise.all([capturePromise, flushAnalytics(), finishActiveCliReplay().catch(() => {})])
    exit(exitCode)
  }
  const capturePromise = shouldCapturePosthogException(error)
    ? capturePosthogException({
        error,
        functionName: currentCommandPath,
        kind: 'unhandled_error',
        status: 1,
      })
    : Promise.resolve(false)
  // For non-Commander errors, show full error details. A CliUserError already
  // printed a clear message at the call site, so skip the redundant and
  // alarming `Error: …` line for it.
  if (!(error instanceof CliUserError) && !(error instanceof TwoFactorComplianceNetworkError))
    log.error(`Error: ${formatError(error)}`)
  trackCommandFailed(currentCommandPath, { errorCategory: categorizeCliError(error), exitCode: 1 })
  await Promise.all([capturePromise, flushAnalytics(), finishActiveCliReplay().catch(() => {})])
  exit(1)
}
