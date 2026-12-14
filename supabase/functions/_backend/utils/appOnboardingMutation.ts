import type { Context } from 'hono'
import type { JsonInput } from 'reylo'
import type { PgExecutor, PgTransaction } from '../plugin_runtime/utils/pg_executor.ts'
import type { AppOnboardingPatch, AppOnboardingState, AppOnboardingStepHistoryChange } from './appOnboarding.ts'
import type { AuthInfo, MiddlewareKeyVariables } from './hono.ts'
import type { Permission } from './rbac.ts'
import { appendAppOnboardingStepHistory, applyAppOnboardingPatch, getAppOnboardingStepHistoryChanges, parseAppOnboarding } from './appOnboarding.ts'
import { lockAppOnboardingForWrite, retryAppOnboardingWrite } from './appOnboardingWriteLock.ts'
import { updateAppOnboarding } from './billing_queries.generated.ts'
import { closeClient, getPgExecutor, getPgClient } from './pg.ts'
import { checkPermissionPg } from './rbac.ts'

type WriteTransaction = PgExecutor | PgTransaction
type LogicalStepId = `${string}.${string}`

export interface AppOnboardingMutationResult {
  appId: string
  orgId: string
  onboarding: Record<string, unknown>
  historyChanges: AppOnboardingStepHistoryChange[]
}

interface AuthorizedOnboardingMutation {
  requestedSteps: readonly LogicalStepId[]
  stepOverrides?: Partial<Record<LogicalStepId, { permission: Permission, authType: AuthInfo['authType'] }>>
  // This trusted adapter builds a patch only for allowedSteps; logical step IDs
  // and their stored representation belong to the caller, not authorization.
  buildPatch: (input: { current: AppOnboardingState, currentValue: unknown, allowedSteps: ReadonlySet<LogicalStepId>, at: string }) => AppOnboardingPatch | null
  afterPersist?: (tx: WriteTransaction, result: AppOnboardingMutationResult) => Promise<unknown>
}

interface AppOnboardingMutation {
  buildPatch: (input: { current: AppOnboardingState, currentValue: unknown, at: string }) => AppOnboardingPatch | null
  afterPersist?: (tx: WriteTransaction, result: AppOnboardingMutationResult) => Promise<unknown>
}

async function persistLockedAppOnboardingMutation(
  tx: WriteTransaction,
  appId: string,
  row: { onboarding: unknown, owner_org: string },
  mutation: AppOnboardingMutation,
): Promise<AppOnboardingMutationResult | null> {
  const at = new Date().toISOString()
  const patch = mutation.buildPatch({ current: parseAppOnboarding(row.onboarding), currentValue: row.onboarding, at })
  if (!patch)
    return null
  const merged = applyAppOnboardingPatch(row.onboarding, patch, () => at)
  const onboarding = appendAppOnboardingStepHistory(row.onboarding, merged, patch, () => at)
  const result = { appId, orgId: row.owner_org, onboarding, historyChanges: getAppOnboardingStepHistoryChanges(row.onboarding, onboarding, patch) }
  await updateAppOnboarding.run(tx, { onboarding: onboarding as unknown as JsonInput, appId })
  await mutation.afterPersist?.(tx, result)
  return result
}

// The caller must already hold the row lock for the supplied snapshot. Results
// from this variant are committed only when the caller's outer transaction ends.
export async function persistLockedAuthorizedOnboardingMutation(
  c: Context<MiddlewareKeyVariables>,
  tx: WriteTransaction,
  appId: string,
  row: { onboarding: unknown, owner_org: string },
  mutation: AuthorizedOnboardingMutation,
): Promise<AppOnboardingMutationResult | null> {
  const auth = c.get('auth')!
  const key = auth.apikey?.key ?? c.get('capgkey') ?? null
  const canWrite = await checkPermissionPg(c, 'app.update_settings', { appId }, tx, auth.userId, key)
    || await checkPermissionPg(c, 'org.create_app', { orgId: row.owner_org }, tx, auth.userId, key)
  const allowedSteps = new Set<LogicalStepId>()
  for (const stepId of new Set(mutation.requestedSteps)) {
    const override = mutation.stepOverrides?.[stepId]
    if (canWrite || (override?.authType === auth.authType
      && await checkPermissionPg(c, override.permission, { appId }, tx, auth.userId, key))) {
      allowedSteps.add(stepId)
    }
  }
  if (!allowedSteps.size)
    return null
  return persistLockedAppOnboardingMutation(tx, appId, row, {
    buildPatch: ({ current, currentValue, at }) => mutation.buildPatch({ current, currentValue, allowedSteps, at }),
    afterPersist: mutation.afterPersist,
  })
}

async function persistWithAppOnboardingLock<T>(
  c: Context<MiddlewareKeyVariables>,
  appId: string,
  operation: (tx: WriteTransaction, row: { onboarding: unknown, owner_org: string }) => Promise<T>,
  client?: Parameters<typeof getPgExecutor>[0],
): Promise<T | null> {
  const pool = client ? null : await getPgClient(c)
  try {
    return await retryAppOnboardingWrite(getPgExecutor(client ?? pool!, { logger: false }), async (tx) => {
      const row = await lockAppOnboardingForWrite(tx, appId)
      return row ? operation(tx, row) : null
    })
  }
  finally {
    if (pool)
      await closeClient(c, pool)
  }
}

export async function persistAppOnboardingMutation(
  c: Context<MiddlewareKeyVariables>,
  appId: string,
  mutation: AppOnboardingMutation,
  client?: Parameters<typeof getPgExecutor>[0],
): Promise<AppOnboardingMutationResult | null> {
  return persistWithAppOnboardingLock(c, appId, (tx, row) => persistLockedAppOnboardingMutation(tx, appId, row, mutation), client)
}

export async function persistAuthorizedOnboardingMutation(
  c: Context<MiddlewareKeyVariables>,
  appId: string,
  mutation: AuthorizedOnboardingMutation,
  client?: Parameters<typeof getPgExecutor>[0],
): Promise<AppOnboardingMutationResult | null> {
  return persistWithAppOnboardingLock(c, appId, (tx, row) => persistLockedAuthorizedOnboardingMutation(c, tx, appId, row, mutation), client)
}
