import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { checkPermissions, permissionCacheVersion } from '~/services/permissions'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'

// Shared across Sidebar, Navbar breadcrumbs, and settings.vue so RBAC checks
// run once per organization / role invalidation instead of once per mounted nav surface.
export const useSettingsPermissionsStore = defineStore('settingsPermissions', () => {
  const mainStore = useMainStore()
  const organizationStore = useOrganizationStore()
  const resolvedOrgId = ref<string | null>(null)
  const canReadBilling = ref(false)
  const canReadAuditLogs = ref(false)
  const canManageSecurity = ref(false)
  const canCreateApp = ref(false)
  const evaluating = ref(false)
  let runSeq = 0

  async function refreshForOrg(orgId: string | undefined) {
    const seq = ++runSeq
    if (!orgId) {
      resolvedOrgId.value = null
      canReadBilling.value = false
      canReadAuditLogs.value = false
      canManageSecurity.value = false
      canCreateApp.value = false
      evaluating.value = false
      return
    }

    // Switching organizations drops the previous org's permission grants immediately
    // so permission-gated links never bleed across orgs while checks are in flight.
    // Refreshing the same org keeps settled grants/denials intact until the new result arrives.
    if (resolvedOrgId.value !== orgId) {
      resolvedOrgId.value = null
      canReadBilling.value = false
      canReadAuditLogs.value = false
      canManageSecurity.value = false
      canCreateApp.value = false
    }

    evaluating.value = true
    try {
      const [billing, audit, security, createApp] = await Promise.all([
        checkPermissions('org.read_billing', { orgId }).catch(() => false),
        checkPermissions('org.read_audit', { orgId }).catch(() => false),
        checkPermissions('org.update_settings', { orgId }).catch(() => false),
        checkPermissions('org.create_app', { orgId }).catch(() => false),
      ])
      if (seq !== runSeq)
        return
      canReadBilling.value = billing
      canReadAuditLogs.value = audit
      canManageSecurity.value = security
      canCreateApp.value = createApp
      resolvedOrgId.value = orgId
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
      () => mainStore.user?.id,
      () => permissionCacheVersion?.value,
    ],
    ([orgId]) => {
      void refreshForOrg(orgId)
    },
    { immediate: true },
  )

  return {
    resolvedOrgId,
    canReadBilling,
    canReadAuditLogs,
    canManageSecurity,
    canCreateApp,
    evaluating,
    refreshForOrg,
  }
})
