import type { ComputedRef } from 'vue'
import { ref, watch } from 'vue'
import { useConsole } from '~/services/console'
import { checkPermissionsWithStatus } from '~/services/permissions'
import { isPendingOrganizationInvite, useOrganizationStore } from '~/stores/organization'
import { isValidAppId } from '~/utils/appId'
import { appTransferAvailableAt } from '~/utils/appTransfer'

interface AccessibleApp {
  appId: string
  organization: string
  transfer: 'same' | 'allowed' | 'denied' | 'error'
  availableAt: Date | null
}

async function transferStatus(appId: string, destination: string): Promise<AccessibleApp['transfer']> {
  const permissions = await Promise.all([
    checkPermissionsWithStatus('app.transfer', { appId }),
    checkPermissionsWithStatus('app.transfer', { orgId: destination }),
  ])
  if (permissions.includes('denied'))
    return 'denied'
  return permissions.includes('error') ? 'error' : 'allowed'
}

export function useAppIdConflict(appId: ComputedRef<string>, userId: ComputedRef<string | null>) {
  const client = useConsole()
  const organizations = useOrganizationStore()
  const conflictId = ref('')
  const accessibleApp = ref<AccessibleApp | null>(null)

  watch([appId, userId, () => organizations.currentOrganization?.gid], () => {
    conflictId.value = ''
  }, { flush: 'sync' })

  watch(conflictId, async (id, _, onCleanup) => {
    accessibleApp.value = null
    const destination = organizations.currentOrganization?.gid
    if (!id || id !== appId.value || !userId.value || !destination || !isValidAppId(id))
      return

    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })
    // A duplicate response alone says nothing about access. Only display details
    // returned under the caller's RLS and confirmed by the app permission check.
    try {
      const { data, error } = await client.from('apps')
        .select('app_id, owner_org, transfer_history')
        .eq('app_id', id)
        .maybeSingle()
      if (cancelled || error || data?.app_id !== id)
        return
      const owner = organizations.organizations.find(org => org.gid === data.owner_org)
      if (!owner || isPendingOrganizationInvite(owner) || await checkPermissionsWithStatus('app.read', { appId: id }) !== 'allowed' || cancelled)
        return

      const same = owner.gid === destination
      const availableAt = same ? null : appTransferAvailableAt(data.transfer_history)
      const transfer = same ? 'same' : await transferStatus(id, destination).catch(() => 'error' as const)
      if (cancelled)
        return
      accessibleApp.value = {
        appId: id,
        organization: owner.name,
        transfer,
        availableAt: availableAt && availableAt.getTime() > Date.now() ? availableAt : null,
      }
    }
    catch {
      // Keep the generic access instructions on a failed lookup.
    }
  }, { flush: 'sync' })

  return { conflictId, accessibleApp }
}
