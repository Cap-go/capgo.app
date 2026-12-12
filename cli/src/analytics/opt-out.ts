const analyticsOptOutCommands = new Set(['init', 'build init', 'build onboarding'])

// Offline packers: they only read the project and write local archives (the
// agent uploads them through signed URLs), so they never call Capgo, not even
// for optional analytics or background onboarding checks.
const offlineCommands = new Set(['bundle zip', 'build zip'])

export function isOfflineCommand(commandPath: string, options: Record<string, unknown> = {}): boolean {
  if (offlineCommands.has(commandPath))
    return true
  // Migration dry-run previews inspect projects statically and never call Capgo.
  if (commandPath === 'migrate appflow' && (!options.apply || Boolean(options.dryRun)))
    return true
  return false
}

export function applyCommandAnalyticsOptOut(commandPath: string, options: Record<string, unknown>, targetEnv = process.env) {
  if (isOfflineCommand(commandPath, options)) {
    targetEnv.CAPGO_DISABLE_TELEMETRY = 'true'
    return true
  }
  if (!analyticsOptOutCommands.has(commandPath) || options.analytics !== false)
    return false

  targetEnv.CAPGO_DISABLE_TELEMETRY = 'true'
  return true
}

export function applyRawCommandAnalyticsOptOut(argv = process.argv, targetEnv = process.env) {
  if (!argv.includes('--no-analytics'))
    return false

  const args = argv.slice(2)
  const [command, subcommand] = args
  if (command === 'init' || command === 'i')
    return applyCommandAnalyticsOptOut('init', { analytics: false }, targetEnv)
  if (command === 'build' && (subcommand === 'init' || subcommand === 'onboarding'))
    return applyCommandAnalyticsOptOut(`build ${subcommand}`, { analytics: false }, targetEnv)

  return false
}
