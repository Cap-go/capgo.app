<script setup lang="ts">
import type { SsoRoleMapping } from './SsoRoleMappingDialog.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import IconPlus from '~/icons/plus.svg?component'
import IconXMark from '~/icons/x.svg?component'

type Assignments = SsoRoleMapping['rules'][number]['apps']

const props = defineProps<{
  apps: Array<{ id: string, name: string | null, app_id: string }>
  targetsLoading: boolean
  targetsError: boolean
  controlClass: string
  roleLabel: (role: string) => string
}>()

// Keep the option lists independent of edits to the rule's attribute and value.
const assignments = defineModel<Assignments>({ required: true })
const { t } = useI18n()
const APP_ROLES: Assignments[number]['role'][] = ['app_reader', 'app_uploader', 'app_developer', 'app_admin']
const assignedIds = computed(() => new Set(assignments.value.map(entry => entry.app_id)))

function addApp() {
  const unused = props.apps.find(app => !assignedIds.value.has(app.id))
  if (unused)
    assignments.value = [...assignments.value, { app_id: unused.id, role: 'app_developer' }]
}

function removeApp(index: number) {
  assignments.value = assignments.value.filter((_, i) => i !== index)
}
</script>

<template>
  <div class="space-y-2">
    <span class="text-sm text-slate-700 dark:text-slate-200">{{ t('sso-role-mapping-app-access') }}</span>
    <div v-for="(appEntry, appIndex) in assignments" :key="appIndex" class="flex items-center gap-2">
      <select v-model="appEntry.app_id" :aria-label="t('sso-role-mapping-app')" :class="controlClass">
        <option v-for="app in apps" :key="app.id" :value="app.id" :disabled="app.id !== appEntry.app_id && assignedIds.has(app.id)">
          {{ app.name || app.app_id }}
        </option>
      </select>
      <select v-model="appEntry.role" :aria-label="t('sso-role-mapping-app-role')" :class="controlClass">
        <option v-for="role in APP_ROLES" :key="role" :value="role">
          {{ roleLabel(role) }}
        </option>
      </select>
      <button type="button" class="d-btn d-btn-ghost d-btn-sm text-slate-500" :aria-label="t('sso-role-mapping-remove-app')" @click="removeApp(appIndex)">
        <IconXMark class="h-4 w-4" />
      </button>
    </div>
    <button
      v-if="assignments.length < apps.length"
      type="button"
      class="d-btn d-btn-ghost d-btn-sm text-primary"
      @click="addApp"
    >
      <IconPlus class="h-4 w-4" />
      {{ t('sso-role-mapping-add-app') }}
    </button>
    <p v-else-if="targetsLoading" class="text-xs text-slate-500 dark:text-slate-400">
      {{ t('loading') }}...
    </p>
    <p v-else-if="!targetsError" class="text-xs text-slate-500 dark:text-slate-400">
      {{ apps.length === 0 ? t('sso-role-mapping-no-apps') : t('sso-role-mapping-all-apps-added') }}
    </p>
  </div>
</template>
