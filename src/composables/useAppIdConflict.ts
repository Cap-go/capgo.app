import type { ComputedRef } from 'vue'
import { computed, ref, watch } from 'vue'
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
  const result = ref<AccessibleApp | 'pending' | 'denied' | 'error' | null>(null)
  const accessibleApp = computed(() => typeof result.value === 'object' ? result.value : null)
  const retries = ref(0)

  function retryLookup() {
    if (result.value === 'error')
      retries.value++
  }

  watch([appId, userId, () => organizations.currentOrganization?.gid], () => {
    conflictId.value = ''
  }, { flush: 'sync' })

  async function lookup(id: string, destination: string, cancelled: () => boolean): Promise<AccessibleApp | 'denied' | 'error'> {
    // A duplicate response alone says nothing about access. Verify both RLS and app.read.
    const { data, error } = await client.from('apps')
      .select('app_id, owner_org, transfer_history')
      .eq('app_id', id)
      .maybeSingle()
    if (error || cancelled())
      return 'error'
    if (data?.app_id !== id)
      return 'denied'
    const owner = organizations.organizations.find(org => org.gid === data.owner_org)
    if (!owner || isPendingOrganizationInvite(owner))
      return 'denied'
    const access = await checkPermissionsWithStatus('app.read', { appId: id })
    if (access !== 'allowed')
      return access
    if (cancelled())
      return 'error'

    const same = owner.gid === destination
    const availableAt = same ? null : appTransferAvailableAt(data.transfer_history)
    const transfer = same ? 'same' : await transferStatus(id, destination).catch(() => 'error' as const)
    return {
      appId: id,
      organization: owner.name,
      transfer,
      availableAt: availableAt && availableAt.getTime() > Date.now() ? availableAt : null,
    }
  }

  watch([conflictId, retries], async ([id], _, onCleanup) => {
    result.value = null
    const destination = organizations.currentOrganization?.gid
    if (!id || id !== appId.value || !userId.value || !destination || !isValidAppId(id))
      return

    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })
    result.value = 'pending'
    const next = await lookup(id, destination, () => cancelled).catch(() => 'error' as const)
    if (!cancelled)
      result.value = next
  }, { flush: 'sync' })

  return { conflictId, accessibleApp, lookupResult: result, retryLookup }
}
