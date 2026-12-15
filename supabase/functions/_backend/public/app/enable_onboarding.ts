import type { Context } from 'hono'
import type { JsonInput } from 'reylo'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import { lockAppOnboardingForWrite, retryAppOnboardingWrite } from '../../utils/appOnboardingWriteLock.ts'
import { enableBuilderChecklist, enableOtaChecklist, UnsupportedOnboardingVersion } from '../../utils/enableAppOnboarding.ts'
import { quickError } from '../../utils/hono.ts'
import { closeClient, getPgExecutor, getPgClient } from '../../utils/pg.ts'
import { checkPermission, checkPermissionPg } from '../../utils/rbac.ts'
import { isValidAppIdFormat } from '../../utils/utils.ts'
import { updateAppOnboardingIfChanged } from '../app_queries.generated.ts'

export async function getBuilderOnboardingAccess(c: Context<MiddlewareKeyVariables>, appId: string) {
  if (!isValidAppIdFormat(appId))
    throw quickError(400, 'invalid_app_id', 'Invalid app ID')
  if (!(await checkPermission(c, 'app.read', { appId })))
    throw quickError(403, 'cannot_access_app', 'You cannot access this app')
  const canEnable = await checkPermission(c, 'app.update_settings', { appId })
  c.header('Cache-Control', 'no-store')
  return c.json({ canEnable })
}

export async function enableAppOnboarding(c: Context<MiddlewareKeyVariables>, appId: string, path: 'builder' | 'ota') {
  if (!isValidAppIdFormat(appId))
    throw quickError(400, 'invalid_app_id', 'Invalid app ID')
  if (!(await checkPermission(c, 'app.update_settings', { appId })))
    throw quickError(403, 'cannot_access_app', 'You cannot update this app')

  const pool = await getPgClient(c)
  try {
    const onboarding = await retryAppOnboardingWrite(getPgExecutor(pool, { logger: false }), async (tx) => {
      const current = await lockAppOnboardingForWrite(tx, appId)
      if (!current)
        throw quickError(404, 'app_not_found', 'App not found')
      const auth = c.get('auth')!
      // Serialize with RBAC revocation and concurrent CLI progress writes, then
      // recheck permission against the locked app's current organization.
      if (!(await checkPermissionPg(c, 'app.update_settings', { appId }, tx, auth.userId, auth.apikey?.key ?? c.get('capgkey') ?? null)))
        throw quickError(403, 'cannot_access_app', 'You cannot update this app')
      const next = path === 'ota' ? enableOtaChecklist(current.onboarding) : enableBuilderChecklist(current.onboarding)
      await updateAppOnboardingIfChanged.run(tx, {
        onboarding: next as unknown as JsonInput,
        appId,
      })
      return next
    })
    c.header('Cache-Control', 'no-store')
    return c.json({ onboarding })
  }
  catch (error) {
    if (error instanceof UnsupportedOnboardingVersion)
      throw quickError(409, 'unsupported_onboarding_version', 'This checklist version is not supported')
    throw error
  }
  finally {
    closeClient(c, pool)
  }
}
