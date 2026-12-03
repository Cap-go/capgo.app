import type { Organization } from '~/stores/organization'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useOrganizationStore } from '~/stores/organization'

const AUTH_MAX_PASSWORD_LENGTH = 72

type OrgPolicy = Pick<Organization, 'password_policy_config' | 'password_has_access'>

/** The org has a password policy and the user has not confirmed their password meets it yet. */
export function orgNeedsPasswordVerification(org: OrgPolicy | null | undefined): boolean {
  return !!org?.password_policy_config?.enabled && org.password_has_access === false
}

/** An org's password policy (the current org by default), with defaults when it has none. */
export function usePasswordPolicy(org?: () => OrgPolicy | null | undefined) {
  const { t } = useI18n()
  const organizationStore = useOrganizationStore()
  const target = computed(() => (org ? org() : organizationStore.currentOrganization))

  const passwordPolicy = computed(() => {
    const config = target.value?.password_policy_config
    if (config?.enabled) {
      return {
        ...config,
        min_length: Math.min(config.min_length, AUTH_MAX_PASSWORD_LENGTH),
      }
    }
    return {
      min_length: 6,
      require_uppercase: true,
      require_number: true,
      require_special: true,
    }
  })

  const requirements = computed(() => [
    `${passwordPolicy.value.min_length} ${t('characters-minimum')}`,
    ...(passwordPolicy.value.require_uppercase ? [t('one-uppercase')] : []),
    ...(passwordPolicy.value.require_number ? [t('one-number')] : []),
    ...(passwordPolicy.value.require_special ? [t('one-special-character')] : []),
  ])

  const helpText = computed(() => requirements.value.join(', '))

  return { passwordPolicy, requirements, helpText }
}
