import type { McpServer } from '@modelcontextprotocol/server'
import process from 'node:process'
import { hasMigrateAppflowApplyFailure, runMigrateAppflow } from '../migrate/appflow'
import type { MigrateAppflowResult } from '../migrate/types'
import { mcpMigrateAppflowInputSchema } from './tool-schemas'

function summarizeMigrateAppflowResult(result: MigrateAppflowResult, hasFailure: boolean): string {
  const { plan } = result
  const header = result.mode === 'dry-run'
    ? 'Ionic Appflow -> Capgo migration (dry-run preview; no files modified).'
    : hasFailure
      ? 'Ionic Appflow -> Capgo migration (apply) finished with errors.'
      : 'Ionic Appflow -> Capgo migration (apply) completed.'

  const lines: string[] = [header]

  if (result.applyError)
    lines.push(`Error: ${result.applyError}`)

  if (!plan.hasAppflowSignals) {
    lines.push(`No Ionic Appflow packages or Live Updates configuration detected in ${plan.detected.projectDir}.`)
  }
  else {
    if (plan.capgoAppId)
      lines.push(`Capgo App ID: ${plan.capgoAppId}`)
    if (plan.channels.length > 0)
      lines.push(`Channels: ${plan.channels.join(', ')}${plan.defaultChannel ? ` (default: ${plan.defaultChannel})` : ''}`)
  }

  if (result.configWritten && result.configWrittenPath) {
    lines.push(`Config updated: ${result.configWrittenPath}`)
  }
  else if (result.mode === 'dry-run' && plan.configPatch.diff) {
    lines.push('Config preview ready. Re-run with apply=true to write safe CapacitorUpdater changes.')
  }
  else if (plan.configPatch.reason) {
    lines.push(`Config: ${plan.configPatch.reason}`)
  }

  if (result.channelResults.length > 0) {
    const counts = { created: 0, exists: 0, skipped: 0, failed: 0 }
    for (const outcome of result.channelResults)
      counts[outcome.status] += 1
    lines.push(`Channels: ${counts.created} created, ${counts.exists} existing, ${counts.skipped} skipped, ${counts.failed} failed.`)
    for (const outcome of result.channelResults) {
      if (outcome.status === 'failed' || (result.mode === 'apply' && outcome.status === 'skipped')) {
        const reason = outcome.reason ?? outcome.status
        lines.push(`- Channel "${outcome.channel}" ${outcome.status}: ${reason}`)
      }
    }
  }

  if (plan.warnings.length > 0)
    lines.push(`Warnings: ${plan.warnings.length} (see JSON report for details).`)

  return lines.join('\n')
}

export function registerMigrateTools(server: McpServer) {
  server.registerTool(
    'capgo_migrate_appflow',
    {
      description: 'Inspect an Ionic Appflow project (and optional Appflow .zip/.json export) and migrate it to Capgo. Runs as a safe dry-run by default without modifying files or calling the Capgo API. Pass apply=true to write safe CapacitorUpdater config changes, and apply=true with createChannels=true to create missing channels in Capgo Cloud atomically (create_only mode preserves existing channels). Returns a concise summary and the redacted JSON migration plan.',
      inputSchema: mcpMigrateAppflowInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ exportPath, apply, createChannels, appId }) => {
      const shouldApply = Boolean(apply)
      const result = await runMigrateAppflow({
        dir: process.cwd(),
        export: exportPath,
        apply: shouldApply,
        dryRun: !shouldApply,
        createChannels: Boolean(createChannels),
        appId,
        json: true,
      })

      const hasFailure = hasMigrateAppflowApplyFailure(result)
      const summary = summarizeMigrateAppflowResult(result, hasFailure)

      return {
        content: [
          { type: 'text' as const, text: summary },
          { type: 'text' as const, text: JSON.stringify(result, null, 2) },
        ],
        ...(hasFailure ? { isError: true as const } : {}),
      }
    },
  )
}
