<script setup lang="ts">
import { computedAsync } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import GroupsRbacManager from '~/components/organization/GroupsRbacManager.vue'
import PageHeader from '~/components/PageHeader.vue'
import { checkPermissions } from '~/services/permissions'
import { useDisplayStore } from '~/stores/display'
import { useOrganizationStore } from '~/stores/organization'

const { t } = useI18n()
const organizationStore = useOrganizationStore()
const { currentOrganization } = storeToRefs(organizationStore)
const displayStore = useDisplayStore()
displayStore.NavTitle = t('groups')

const isPermissionLoading = ref(false)
const canManage = computedAsync(async () => {
  if (!currentOrganization.value?.gid)
    return false
  return await checkPermissions('org.update_user_roles', { orgId: currentOrganization.value.gid })
}, false, { evaluating: isPermissionLoading })

const canShow = computed(() =>
  !!currentOrganization.value?.gid,
)
</script>

<template>
  <div>
    <GroupsRbacManager
      v-if="canShow && (isPermissionLoading || canManage)"
      :org-id="currentOrganization!.gid"
      :can-manage="canManage"
    />

    <div
      v-else-if="!isPermissionLoading"
      class="flex flex-col px-4 py-4 sm:px-0 md:py-0"
    >
      <PageHeader
        :title="t('groups')"
        :description="t('groups-unavailable')"
      />
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
</route>
