import { z } from 'zod'

// ============================================================================
// Migrate Command Options Schemas
// ============================================================================

export const migrateAppflowOptionsSchema = z.object({
  dir: z.string().trim().min(1).optional().describe('Project directory to inspect (defaults to current working directory)'),
  export: z.string().trim().min(1).optional().describe('Optional path to an Ionic Appflow export .zip archive or .json file'),
  dryRun: z.boolean().optional().describe('Preview detected changes without modifying files or creating channels (default)'),
  apply: z.boolean().optional().describe('Write safe CapacitorUpdater configuration changes (default false = dry-run preview without modifying files)'),
  createChannels: z.boolean().optional().describe('Create discovered Appflow channels in Capgo Cloud using atomic create_only mode so existing channels are preserved (requires apply: true)'),
  appId: z.string().trim().min(1).optional().describe('Override the Capgo appId (defaults to capacitor.config appId or Appflow export bundleId)'),
  apikey: z.string().optional(),
  apiHost: z.string().optional(),
  json: z.boolean().optional(),
})

export type MigrateAppflowOptions = z.infer<typeof migrateAppflowOptionsSchema>
