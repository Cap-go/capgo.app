import { z } from 'zod'

export const pluginRegions = [
  { region: 'eu', region_label: 'Europe (EU)', cf_target: 'plugin_eu' },
] as const

export const retiredDeploymentKeys = new Set([
  'plugins_as',
  'plugins_us',
  'plugins_sa',
  'plugins_oc',
  'plugins_af',
  'plugins_me',
  'plugins_hk',
  'plugins_jp',
])

export function pruneRetiredDeploymentKeys(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return raw
  const record = raw as Record<string, unknown>
  if (!record.entries || typeof record.entries !== 'object' || Array.isArray(record.entries))
    return raw
  const entries = Object.fromEntries(
    Object.entries(record.entries as Record<string, unknown>).filter(([key]) => !retiredDeploymentKeys.has(key)),
  )
  return { ...record, entries }
}
export const evidenceSchema = z.object({
  tag: z.string().regex(/^capgo-\d+\.\d+\.\d+$/),
  sha: z.string().regex(/^[a-f0-9]{40}$/),
  runId: z.string().regex(/^[1-9]\d*$/),
  attempt: z.number().int().positive(),
}).strict()
export type Evidence = z.infer<typeof evidenceSchema>
const entrySchema = z.object({ success: evidenceSchema.nullable(), pending: evidenceSchema.nullable() }).strict()
export const stateSchema = z.object({
  version: z.literal(1),
  // Only stable releases deploy. The field and the deployment-state-stable ref keep their names.
  environment: z.literal('stable'),
  entries: z.record(z.string(), entrySchema),
}).strict().superRefine((state, ctx) => {
  for (const key of Object.keys(state.entries)) {
    if (!keysForEnvironment(state.environment).includes(key))
      ctx.addIssue({ code: 'custom', message: `Unexpected deployment key: ${key}` })
  }
})
export type DeploymentState = z.infer<typeof stateSchema>
export type Environment = DeploymentState['environment']
export type IsAncestor = (base: string, head: string) => boolean

export function keysForEnvironment(_environment: Environment): string[] {
  return ['supabase', 'api', 'translation', 'files', 'gotrue', 'terminal', ...pluginRegions.map(({ region }) => `plugins_${region}`)]
}

export function pluginMatrix(_environment: Environment) {
  return { include: [...pluginRegions] }
}

export function emptyState(environment: Environment): DeploymentState {
  return { version: 1, environment, entries: {} }
}

export function sameAttempt(a: Evidence, b: Evidence): boolean {
  return a.sha === b.sha && a.tag === b.tag && a.runId === b.runId && a.attempt === b.attempt
}

export function beginDeployment(state: DeploymentState, evidence: Evidence, keys: string[], isAncestor: IsAncestor): DeploymentState {
  const next = stateSchema.parse(structuredClone(state))
  for (const key of keys) {
    if (!keysForEnvironment(state.environment).includes(key))
      throw new Error(`Invalid deployment key: ${key}`)
    const previous = next.entries[key]
    for (const prior of [previous?.success, previous?.pending]) {
      if (prior && (!isAncestor(prior.sha, evidence.sha) || (prior.runId === evidence.runId && prior.attempt > evidence.attempt)))
        throw new Error('Refusing a regressing deployment attempt')
    }
    next.entries[key] = { success: previous?.success ?? null, pending: evidence }
  }
  return stateSchema.parse(next)
}

export function completeDeployment(state: DeploymentState, evidence: Evidence, completedKeys: string[]): DeploymentState {
  const next = stateSchema.parse(structuredClone(state))
  for (const key of completedKeys) {
    const entry = next.entries[key]
    if (!entry?.pending || !sameAttempt(entry.pending, evidence))
      throw new Error('Completion does not match the immutable pending deployment attempt')
    next.entries[key] = { success: evidence, pending: null }
  }
  return stateSchema.parse(next)
}

const stepSchema = z.object({ name: z.string(), conclusion: z.string().nullable(), completed_at: z.string().nullable() })
export const jobSchema = z.object({
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  steps: z.array(stepSchema),
})
export type DeploymentJob = z.infer<typeof jobSchema>

// Require the operation itself, never overall workflow success or a skipped job.
export function completedDeploymentKeys(jobs: DeploymentJob[], environment: Environment): string[] {
  const succeeded = (jobName: string, stepName: string) => {
    const matches = jobs.filter(job => job.name === jobName)
    return matches.length === 1 && matches.every(job => job.status === 'completed' && job.conclusion !== 'skipped'
      && job.steps.some(step => step.name === stepName && step.conclusion === 'success' && step.completed_at !== null))
  }
  const keys: string[] = []
  if (succeeded('Apply database migrations', 'Apply Supabase Migrations'))
    keys.push('supabase')
  if (succeeded('deploy_api', 'Deploy CF Worker API') && succeeded('deploy_api', 'Retire removed CF Workers'))
    keys.push('api')
  for (const [key, name, step] of [
    ['translation', 'deploy_translation_worker', 'Deploy CF Worker Translation'],
    ['files', 'deploy_files', 'Deploy CF Worker Files'],
    ['gotrue', 'deploy_gotrue_worker', 'Deploy CF Worker GoTrue'],
    ['terminal', 'deploy_terminal_worker', 'Deploy CF Worker Terminal'],
  ]) {
    if (keysForEnvironment(environment).includes(key) && succeeded(name, step))
      keys.push(key)
  }
  for (const { region, region_label } of pluginRegions) {
    if (succeeded(`Deploy CF Worker Plugin (${region_label})`, 'Deploy CF Worker Plugin'))
      keys.push(`plugins_${region}`)
  }
  return keys
}
