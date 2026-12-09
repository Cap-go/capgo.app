import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { checkPermissions, permissionCacheVersion } from '~/services/permissions'
import { useOrganizationStore } from '~/stores/organization'

// Shared across Sidebar, Navbar breadcrumbs, and settings.vue so RBAC checks
// run once per organization / role invalidation instead of once per mounted nav surface.
export const useSettingsPermissionsStore = defineStore('settingsPermissions', () => {
  const organizationStore = useOrganizationStore()
  const canReadBilling = ref(false)
  const canReadAuditLogs = ref(false)
  const canManageSecurity = ref(false)
  const evaluating = ref(false)
  let runSeq = 0

  async function refreshForOrg(orgId: string | undefined) {
    const seq = ++runSeq
    if (!orgId) {
      canReadBilling.value = false
      canReadAuditLogs.value = false
      canManageSecurity.value = false
      evaluating.value = false
      return
    }

    evaluating.value = true
    try {
      const [billing, audit, security] = await Promise.all([
        checkPermissions('org.read_billing', { orgId }).catch(() => false),
        checkPermissions('org.read_audit', { orgId }).catch(() => false),
        checkPermissions('org.update_settings', { orgId }).catch(() => false),
      ])
      if (seq !== runSeq)
        return
      canReadBilling.value = billing
      canReadAuditLogs.value = audit
      canManageSecurity.value = security
    }
    finally {
      if (seq === runSeq)
        evaluating.value = false
    }
  }

  watch(
    [
      () => organizationStore.currentOrganization?.gid,
      () => organizationStore.currentOrganization?.role,
      () => organizationStore.currentRole,
      () => permissionCacheVersion?.value,
    ],
    ([orgId]) => {
      void refreshForOrg(orgId)
    },
    { immediate: true },
  )

  return {
    canReadBilling,
    canReadAuditLogs,
    canManageSecurity,
    evaluating,
    refreshForOrg,
  }
})
