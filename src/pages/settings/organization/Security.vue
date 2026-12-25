<script setup lang="ts">
import type { Database } from '~/types/database.types'
import { computedAsync } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import SsoConfiguration from '~/components/organizations/SsoConfiguration.vue'
import PageHeader from '~/components/PageHeader.vue'
import RbacPermissionOnlyModal from '~/components/RbacPermissionOnlyModal.vue'
import { usePricingModularExperiment } from '~/composables/usePricingModularExperiment'
import IconWarning from '~/icons/alert-triangle.svg?component'
import IconCheck from '~/icons/check-circle.svg?component'
import { invokeCapgoApi } from '~/services/capgoApi'
import { getCurrentPlanNameOrg, useConsole } from '~/services/console'
import { FunctionsHttpError } from '~/services/consoleClient'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { organizationSecurityKey } from '~/services/organizationWatchKeys'
import { checkPermissions } from '~/services/permissions'
import { createSignedImageUrl, getImmediateImageUrl } from '~/services/storage'
import { openSupport } from '~/services/support'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { useOrganizationStore } from '~/stores/organization'
import { calculateModularAddonsQuote, getModularAddonByKey } from '~/utils/modularAddonsCatalog'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

interface MemberWithMfaStatus {
  uid: string
  email: string
  image_url: string
  role: string
  is_tmp: boolean
  has_2fa: boolean
}

interface MemberWithPasswordPolicyStatus {
  uid: string
  email: string
  first_name: string | null
  last_name: string | null
  image_url: string
  role: string
  is_tmp: boolean
  password_policy_compliant: boolean
}

const { t } = useI18n()
const displayStore = useDisplayStore()
const organizationStore = useOrganizationStore()
const dialogStore = useDialogV2Store()
const router = useRouter()
const capgo = useConsole()
const isLoading = ref(true)
const isSaving = ref(false)
const hideExternalPurchaseFlows = isNativeAppStoreContext()

displayStore.NavTitle = t('security')

const { currentOrganization } = storeToRefs(organizationStore)
const AUTH_MAX_PASSWORD_LENGTH = 72

// Hashed API keys enforcement state
const enforceHashedApiKeys = ref(false)

// Encrypted bundles enforcement state
const enforceEncryptedBundles = ref(false)
const requiredEncryptionKey = ref<string | null>(null)
const nonCompliantBundleCounts = ref<{ non_encrypted_count: number, wrong_key_count: number, total_non_compliant: number } | null>(null)

// 2FA enforcement state
const enforcing2fa = ref(false)
const membersWithMfaStatus = ref<MemberWithMfaStatus[]>([])
const impactedMembers = ref<MemberWithMfaStatus[]>([])

// Password policy state
const policyEnabled = ref(false)
const minLength = ref<number | ''>(10)
const requireUppercase = ref(true)
const requireNumber = ref(true)
const requireSpecial = ref(true)

// Members to be affected when enabling password policy
const affectedMembers = ref<Array<{ user_id: string, email: string, first_name: string | null, last_name: string | null }>>([])

// Password policy compliance tracking
const membersWithPasswordPolicyStatus = ref<MemberWithPasswordPolicyStatus[]>([])
const nonCompliantPasswordMembers = ref<MemberWithPasswordPolicyStatus[]>([])

// API key expiration policy state
const requireApikeyExpiration = ref(false)
const maxApikeyExpirationDays = ref<number | '' | null>(null)

// Current plan name for feature gating
const currentPlanName = ref<string | null>(null)
// Organization currentPlanName was successfully loaded for; unset while loading or when plan lookup failed.
const currentPlanOrgId = ref<string | null>(null)
const hasLoadedPlanForSelectedOrg = computed(() => {
  const orgId = currentOrganization.value?.gid
  return Boolean(orgId) && currentPlanOrgId.value === orgId
})
const isEnterprisePlan = computed(() => hasLoadedPlanForSelectedOrg.value && currentPlanName.value === 'Enterprise')

const {
  canShowModularAddons,
  flagsReady: modularFlagsReady,
  variant: modularVariant,
  trackExposure: trackModularExposure,
  trackEnableRequested: trackModularEnableRequested,
} = usePricingModularExperiment()
const showSsoModularAddon = computed(() => {
  return canShowModularAddons.value
    && !hideExternalPurchaseFlows
    && hasLoadedPlanForSelectedOrg.value
    && !isEnterprisePlan.value
})
const ssoAddon = getModularAddonByKey('sso_rbac')
const ssoAddonSubmitting = ref(false)
const ssoAddonRequested = ref(false)
const ssoAddonError = ref(false)
const showBillingAccessModal = ref(false)

async function requestSsoModularAddon() {
  const orgId = currentOrganization.value?.gid
  if (!orgId || !showSsoModularAddon.value || ssoAddonSubmitting.value)
    return

  ssoAddonSubmitting.value = true
  ssoAddonError.value = false

  try {
    const result = await trackModularEnableRequested({
      orgId,
      addons: ['sso_rbac'],
      quote: calculateModularAddonsQuote(['sso_rbac'], 'month'),
      billingInterval: 'month',
      currentPlan: currentPlanName.value || 'none',
      surface: 'security_sso_gate',
    })

    if (currentOrganization.value?.gid !== orgId)
      return

    if (result === 'delivered') {
      ssoAddonRequested.value = true
      ssoAddonError.value = false
      toast.success(t('modular-addons-request-toast'))
    }
    else if (result === 'denied') {
      showBillingAccessModal.value = true
    }
    else {
      ssoAddonRequested.value = false
      ssoAddonError.value = true
      toast.error(t('modular-addons-request-error-toast'))
    }
  }
  finally {
    if (currentOrganization.value?.gid === orgId)
      ssoAddonSubmitting.value = false
  }
}

const hasOrgPerm = computedAsync(async () => {
  const orgId = currentOrganization.value?.gid
  if (!orgId)
    return false
  return await checkPermissions('org.update_settings', { orgId })
}, false)

const compliantMembersCount = computed(() => {
  return membersWithMfaStatus.value.filter(m => m.has_2fa && !m.is_tmp).length
})

const nonCompliantMembersCount = computed(() => {
  return membersWithMfaStatus.value.filter(m => !m.has_2fa && !m.is_tmp).length
})

const totalMembersCount = computed(() => {
  return membersWithMfaStatus.value.filter(m => !m.is_tmp).length
})

// Password policy compliance computed properties
const passwordCompliantMembersCount = computed(() => {
  return membersWithPasswordPolicyStatus.value.filter(m => m.password_policy_compliant && !m.is_tmp).length
})

const passwordNonCompliantMembersCount = computed(() => {
  return membersWithPasswordPolicyStatus.value.filter(m => !m.password_policy_compliant && !m.is_tmp).length
})

const totalPasswordPolicyMembersCount = computed(() => {
  return membersWithPasswordPolicyStatus.value.filter(m => !m.is_tmp).length
})

interface MemberImageSource {
  key: string
  imageUrl?: string | null
}
let mfaMemberImageLoadRun = 0
let passwordMemberImageLoadRun = 0

async function loadSignedMemberImages(
  sources: MemberImageSource[],
  isCurrentRun: () => boolean,
  applySignedImages: (signedImages: Map<string, string>) => void,
) {
  const signedEntries = await Promise.all(sources.map(async (source) => {
    if (!source.key || !source.imageUrl || getImmediateImageUrl(source.imageUrl))
      return null

    try {
      const signedImage = await createSignedImageUrl(source.imageUrl)
      return signedImage ? [source.key, signedImage] as const : null
    }
    catch (error) {
      console.warn('Cannot load signed security member image', { memberKey: source.key, error })
      return null
    }
  }))

  if (!isCurrentRun())
    return

  const signedImages = new Map<string, string>()
  for (const entry of signedEntries) {
    if (entry)
      signedImages.set(entry[0], entry[1])
  }

  if (signedImages.size > 0)
    applySignedImages(signedImages)
}

function applyMfaMemberImages(signedImages: Map<string, string>) {
  membersWithMfaStatus.value = membersWithMfaStatus.value.map((member) => {
    const signedImage = signedImages.get(member.uid)
    return signedImage ? { ...member, image_url: signedImage } : member
  })
  impactedMembers.value = membersWithMfaStatus.value.filter(m => !m.has_2fa && !m.is_tmp)
}

function applyPasswordMemberImages(signedImages: Map<string, string>) {
  membersWithPasswordPolicyStatus.value = membersWithPasswordPolicyStatus.value.map((member) => {
    const signedImage = signedImages.get(member.uid)
    return signedImage ? { ...member, image_url: signedImage } : member
  })
  nonCompliantPasswordMembers.value = membersWithPasswordPolicyStatus.value.filter(m => !m.password_policy_compliant && !m.is_tmp)
}

function acronym(email: string) {
  let res = 'NA'
  const prefix = email?.split('@')[0]
  if (!prefix)
    return res

  if (prefix.length > 2 && prefix.includes('.')) {
    const parts = prefix.split('.')
    const firstName = parts[0]
    const lastName = parts[1]
    if (firstName && lastName) {
      res = (firstName[0] + lastName[0]).toUpperCase()
    }
  }
  else if (prefix.length >= 2) {
    res = (prefix[0] + prefix[1]).toUpperCase()
  }
  else if (prefix.length === 1) {
    res = (`${prefix[0]}X`).toUpperCase()
  }
  return res
}

async function hasVerified2faFactor() {
  const { data: mfaFactors, error } = await capgo.auth.mfa.listFactors()
  if (error) {
    console.error('Error checking your 2FA status:', error)
    return null
  }
  const verifiedFactor = mfaFactors?.all.find(factor => factor.status === 'verified')
  return !!verifiedFactor
}

async function updateOrganizationSecuritySettings(body: Record<string, unknown>) {
  if (!currentOrganization.value?.gid)
    return { error: new Error('missing_organization') }

  return invokeCapgoApi('organization', {
    method: 'PUT',
    body: {
      orgId: currentOrganization.value.gid,
      ...body,
    },
  })
}

// Load current password policy settings
function loadPolicyFromOrg() {
  const config = currentOrganization.value?.password_policy_config
  if (config?.enabled) {
    policyEnabled.value = config.enabled
    minLength.value = Math.min(config.min_length ?? 10, AUTH_MAX_PASSWORD_LENGTH)
    requireUppercase.value = config.require_uppercase ?? true
    requireNumber.value = config.require_number ?? true
    requireSpecial.value = config.require_special ?? true
  }
  else {
    policyEnabled.value = false
    minLength.value = 10
    requireUppercase.value = true
    requireNumber.value = true
    requireSpecial.value = true
  }
}

// Load API key expiration policy settings
function loadApikeyPolicyFromOrg() {
  requireApikeyExpiration.value = currentOrganization.value?.require_apikey_expiration ?? false
  maxApikeyExpirationDays.value = currentOrganization.value?.max_apikey_expiration_days ?? null
}

async function goToMembersPage(closeDialog = false) {
  if (closeDialog)
    await dialogStore.closeDialog()
  await router.push('/settings/organization/members')
}

type OrgMembers = Database['public']['Functions']['get_org_members']['Returns']

// One get_org_members call shared by the 2FA and password policy member lists.
async function fetchOrgMembers(orgId: string): Promise<OrgMembers | null> {
  if (!hasOrgPerm.value)
    return null
  const { data: members, error: membersError } = await capgo
    .rpc('get_org_members', {
      guild_id: orgId,
    })

  if (membersError) {
    console.error('Error loading members:', membersError)
    return null
  }
  return members ?? []
}

async function loadData() {
  const orgId = currentOrganization.value?.gid
  if (!orgId)
    return

  isLoading.value = true

  try {
    // Independent reads, sent together instead of one after another.
    const [orgResult, planResult, members] = await Promise.all([
      // Load current org's security settings
      capgo
        .from('orgs')
        .select('enforcing_2fa, enforce_hashed_api_keys, enforce_encrypted_bundles, required_encryption_key')
        .eq('id', orgId)
        .single(),
      // Load current plan name for feature gating
      getCurrentPlanNameOrg(orgId).then(
        planName => ({ ok: true as const, planName: planName ?? null }),
        (planError) => {
          console.error('Error loading plan name:', planError)
          return { ok: false as const, planName: null }
        },
      ),
      fetchOrgMembers(orgId).catch((membersError) => {
        console.error('Error loading members:', membersError)
        return null
      }),
    ])
    const { data: orgData, error: orgError } = orgResult
    // Another organization was selected meanwhile: its own load applies.
    if (currentOrganization.value?.gid !== orgId)
      return

    if (orgError) {
      console.error('Error loading org settings:', orgError)
      toast.error(t('error-loading-settings'))
      return
    }

    enforcing2fa.value = orgData?.enforcing_2fa ?? false
    enforceHashedApiKeys.value = orgData?.enforce_hashed_api_keys ?? false
    enforceEncryptedBundles.value = orgData?.enforce_encrypted_bundles ?? false
    requiredEncryptionKey.value = orgData?.required_encryption_key ?? null

    // Load password policy settings
    loadPolicyFromOrg()

    // Load API key expiration policy settings
    loadApikeyPolicyFromOrg()

    currentPlanName.value = planResult.ok ? planResult.planName : null
    currentPlanOrgId.value = planResult.ok ? orgId : null

    // Members with their 2FA and password policy compliance status
    await Promise.all([
      loadMembersWithMfaStatus(members, orgId),
      loadMembersWithPasswordPolicyStatus(members, orgId),
    ])
  }
  catch (error) {
    console.error('Error loading security settings:', error)
    toast.error(t('error-loading-settings'))
  }
  finally {
    // A superseded load must not end the loading state of the organization selected since.
    if ((currentOrganization.value?.gid ?? orgId) === orgId)
      isLoading.value = false
  }
}

async function loadMembersWithMfaStatus(preloadedMembers?: OrgMembers | null, scopeOrgId?: string) {
  // Members preloaded by loadData belong to scopeOrgId: never mix them with
  // another organization's status, and drop results once the org changed.
  const orgId = scopeOrgId ?? currentOrganization.value?.gid
  if (!orgId || orgId !== currentOrganization.value?.gid || !hasOrgPerm.value)
    return
  const isCurrentOrg = () => currentOrganization.value?.gid === orgId

  try {
    // Get org members (reuse the list loadData already fetched)
    const members = preloadedMembers === undefined
      ? await fetchOrgMembers(orgId)
      : preloadedMembers
    if (!members || !isCurrentOrg())
      return

    // Get 2FA status for all members
    const { data: mfaStatus, error: mfaError } = await capgo
      .rpc('check_org_members_2fa_enabled', {
        org_id: orgId,
      })
    if (!isCurrentOrg())
      return

    if (mfaError) {
      console.error('Error loading MFA status:', mfaError)
      // Still continue with members, just mark 2FA as unknown
    }

    // Create a map of user_id to 2FA status
    const mfaMap = new Map<string, boolean>()
    if (mfaStatus) {
      for (const status of mfaStatus) {
        mfaMap.set(status.user_id, status['2fa_enabled'])
      }
    }

    const imageLoadRun = ++mfaMemberImageLoadRun
    const imageSources: MemberImageSource[] = []
    // Merge members with MFA status
    membersWithMfaStatus.value = (members || []).map((member) => {
      imageSources.push({ key: member.uid, imageUrl: member.image_url })
      return {
        uid: member.uid,
        email: member.email,
        image_url: getImmediateImageUrl(member.image_url) || '',
        role: member.role,
        is_tmp: member.is_tmp,
        has_2fa: mfaMap.get(member.uid) ?? false,
      }
    })

    // Calculate impacted members (those without 2FA, excluding pending invites)
    impactedMembers.value = membersWithMfaStatus.value.filter(m => !m.has_2fa && !m.is_tmp)
    void loadSignedMemberImages(
      imageSources,
      () => imageLoadRun === mfaMemberImageLoadRun,
      applyMfaMemberImages,
    )
  }
  catch (error) {
    console.error('Error loading members with MFA status:', error)
  }
}

async function loadMembersWithPasswordPolicyStatus(preloadedMembers?: OrgMembers | null, scopeOrgId?: string) {
  // Members preloaded by loadData belong to scopeOrgId: never mix them with
  // another organization's status, and drop results once the org changed.
  const orgId = scopeOrgId ?? currentOrganization.value?.gid
  if (!orgId || orgId !== currentOrganization.value?.gid || !hasOrgPerm.value)
    return
  const isCurrentOrg = () => currentOrganization.value?.gid === orgId

  // Only load if password policy is enabled
  const config = currentOrganization.value?.password_policy_config
  if (!config?.enabled)
    return

  try {
    // Get org members (reuse the list loadData already fetched)
    const members = preloadedMembers === undefined
      ? await fetchOrgMembers(orgId)
      : preloadedMembers
    if (!members || !isCurrentOrg())
      return

    // Get password policy compliance status for all members
    const { data: complianceStatus, error: complianceError } = await capgo
      .rpc('check_org_members_password_policy', {
        org_id: orgId,
      })
    if (!isCurrentOrg())
      return

    if (complianceError) {
      console.error('Error loading password policy compliance status:', complianceError)
      membersWithPasswordPolicyStatus.value = []
      nonCompliantPasswordMembers.value = []
      return
    }

    const complianceMap = new Map<string, boolean>()
    if (complianceStatus) {
      for (const status of complianceStatus) {
        complianceMap.set(status.user_id, status.password_policy_compliant)
      }
    }

    const imageLoadRun = ++passwordMemberImageLoadRun
    const imageSources: MemberImageSource[] = []
    // Merge members with password policy compliance status
    membersWithPasswordPolicyStatus.value = (members || []).map((member) => {
      imageSources.push({ key: member.uid, imageUrl: member.image_url })
      return {
        uid: member.uid,
        email: member.email,
        first_name: null,
        last_name: null,
        image_url: getImmediateImageUrl(member.image_url) || '',
        role: member.role,
        is_tmp: member.is_tmp,
        password_policy_compliant: complianceMap.get(member.uid) ?? false,
      }
    })

    // Calculate non-compliant members (excluding pending invites)
    nonCompliantPasswordMembers.value = membersWithPasswordPolicyStatus.value.filter(m => !m.password_policy_compliant && !m.is_tmp)
    void loadSignedMemberImages(
      imageSources,
      () => imageLoadRun === passwordMemberImageLoadRun,
      applyPasswordMemberImages,
    )
  }
  catch (error) {
    console.error('Error loading members with password policy status:', error)
  }
}

async function toggle2faEnforcement() {
  if (!currentOrganization.value?.gid || !hasOrgPerm.value) {
    toast.error(t('no-permission'))
    return
  }

  const newValue = !enforcing2fa.value

  if (newValue) {
    const hasSelf2fa = await hasVerified2faFactor()
    if (hasSelf2fa === null) {
      toast.error(t('error-loading-settings'))
      return
    }
    if (!hasSelf2fa) {
      toast.error(t('2fa-enforcement-self-2fa-required'))
      return
    }
  }

  if (newValue && impactedMembers.value.length > 0) {
    // Show warning dialog with impacted members
    dialogStore.openDialog({
      id: 'enforce-2fa-warning',
      title: t('2fa-enforcement-warning-title'),
      description: t('2fa-enforcement-warning-description'),
      size: 'lg',
      buttons: [
        {
          text: t('button-cancel'),
          role: 'cancel',
        },
        {
          text: t('2fa-enforcement-enable-anyway'),
          role: 'danger',
          handler: async () => {
            await save2faEnforcement(true)
          },
        },
      ],
    })

    await dialogStore.onDialogDismiss()
    return
  }

  // No impacted members, proceed directly
  await save2faEnforcement(newValue)
}

async function save2faEnforcement(value: boolean) {
  if (!currentOrganization.value?.gid)
    return

  isSaving.value = true

  try {
    const { error } = await updateOrganizationSecuritySettings({
      enforcing_2fa: value,
    })

    if (error) {
      if (error instanceof FunctionsHttpError && error.context instanceof Response) {
        try {
          const payload = await error.context.clone().json<{ error?: string }>()
          if (payload.error === 'requires_2fa_to_enforce_2fa') {
            toast.error(t('2fa-enforcement-self-2fa-required'))
            return
          }
        }
        catch {
          console.warn('Could not parse org security function error payload')
        }
      }
      console.error('Error updating 2FA enforcement:', error)
      toast.error(t('error-saving-settings'))
      return
    }

    enforcing2fa.value = value
    toast.success(value ? t('2fa-enforcement-enabled') : t('2fa-enforcement-disabled'))
  }
  catch (error) {
    console.error('Error saving 2FA enforcement:', error)
    toast.error(t('error-saving-settings'))
  }
  finally {
    isSaving.value = false
  }
}

async function toggleEnforceHashedApiKeys() {
  if (!currentOrganization.value || !hasOrgPerm.value) {
    toast.error(t('no-permission'))
    return
  }

  const newValue = !enforceHashedApiKeys.value
  const previousValue = enforceHashedApiKeys.value

  // Optimistic update
  enforceHashedApiKeys.value = newValue

  isSaving.value = true

  try {
    const { error } = await updateOrganizationSecuritySettings({
      enforce_hashed_api_keys: newValue,
    })

    if (error) {
      console.error('Failed to update enforce_hashed_api_keys:', error)
      // Revert optimistic update
      enforceHashedApiKeys.value = previousValue
      toast.error(t('error-saving-settings'))
      return
    }

    await organizationStore.fetchOrganizations()
    toast.success(newValue ? t('hashed-api-keys-enforcement-enabled') : t('hashed-api-keys-enforcement-disabled'))
  }
  catch (error) {
    console.error('Error saving hashed API keys enforcement:', error)
    enforceHashedApiKeys.value = previousValue
    toast.error(t('error-saving-settings'))
  }
  finally {
    isSaving.value = false
  }
}

async function countNonCompliantBundles(): Promise<{ non_encrypted_count: number, wrong_key_count: number, total_non_compliant: number } | 'error'> {
  if (!currentOrganization.value)
    return 'error'

  const { data, error } = await capgo.rpc('count_non_compliant_bundles', {
    org_id: currentOrganization.value.gid,
    required_key: requiredEncryptionKey.value || undefined,
  })

  if (error) {
    console.error('Error counting non-compliant bundles:', error)
    toast.error(t('error-counting-non-compliant-bundles'))
    return 'error'
  }

  if (!data || !data[0]) {
    console.error('No data returned from count_non_compliant_bundles')
    toast.error(t('error-counting-non-compliant-bundles'))
    return 'error'
  }

  return data[0]
}

async function toggleEnforceEncryptedBundles() {
  if (!currentOrganization.value || !hasOrgPerm.value) {
    toast.error(t('no-permission'))
    return
  }

  const newValue = !enforceEncryptedBundles.value

  // If disabling, just disable without checks
  if (!newValue) {
    await saveEncryptedBundlesEnforcement(false, requiredEncryptionKey.value)
    return
  }

  // If enabling, count non-compliant bundles first
  isSaving.value = true
  const counts = await countNonCompliantBundles()
  isSaving.value = false

  // If counting failed, abort - don't proceed with potentially destructive operation
  if (counts === 'error') {
    return
  }

  if (counts.total_non_compliant > 0) {
    nonCompliantBundleCounts.value = counts

    // Show warning dialog
    dialogStore.openDialog({
      id: 'enforce-encrypted-bundles-warning',
      title: t('encrypted-bundles-enforcement-warning-title'),
      description: t('encrypted-bundles-enforcement-warning-description'),
      size: 'lg',
      buttons: [
        {
          text: t('button-cancel'),
          role: 'cancel',
        },
        {
          text: t('encrypted-bundles-enforcement-enable-anyway'),
          role: 'danger',
          handler: async () => {
            await saveEncryptedBundlesEnforcement(true, requiredEncryptionKey.value, true)
          },
        },
      ],
    })

    await dialogStore.onDialogDismiss()
    return
  }

  // No non-compliant bundles, proceed directly
  await saveEncryptedBundlesEnforcement(true, requiredEncryptionKey.value)
}

async function saveEncryptedBundlesEnforcement(enable: boolean, keyFingerprint: string | null, deleteNonCompliant: boolean = false) {
  if (!currentOrganization.value)
    return

  const previousEnforcement = enforceEncryptedBundles.value
  const previousKey = requiredEncryptionKey.value

  // Optimistic update
  enforceEncryptedBundles.value = enable
  requiredEncryptionKey.value = keyFingerprint

  isSaving.value = true

  try {
    // If enabling and we need to delete non-compliant bundles, do that first
    if (enable && deleteNonCompliant) {
      const { error: deleteError } = await capgo.rpc('delete_non_compliant_bundles', {
        org_id: currentOrganization.value.gid,
        required_key: keyFingerprint || undefined,
      })

      if (deleteError) {
        console.error('Failed to delete non-compliant bundles:', deleteError)
        enforceEncryptedBundles.value = previousEnforcement
        requiredEncryptionKey.value = previousKey
        toast.error(t('error-deleting-non-compliant-bundles'))
        return
      }
    }

    const { error } = await updateOrganizationSecuritySettings({
      enforce_encrypted_bundles: enable,
      required_encryption_key: keyFingerprint || null,
    })

    if (error) {
      console.error('Failed to update enforce_encrypted_bundles:', error)
      enforceEncryptedBundles.value = previousEnforcement
      requiredEncryptionKey.value = previousKey
      toast.error(t('error-saving-settings'))
      return
    }

    await organizationStore.fetchOrganizations()
    if (enable) {
      const deletedCount = nonCompliantBundleCounts.value?.total_non_compliant ?? 0
      if (deletedCount > 0) {
        toast.success(t('encrypted-bundles-enforcement-enabled-with-deletion', { count: deletedCount }))
      }
      else {
        toast.success(t('encrypted-bundles-enforcement-enabled'))
      }
    }
    else {
      toast.success(t('encrypted-bundles-enforcement-disabled'))
    }

    nonCompliantBundleCounts.value = null
  }
  catch (error) {
    console.error('Error saving encrypted bundles enforcement:', error)
    enforceEncryptedBundles.value = previousEnforcement
    requiredEncryptionKey.value = previousKey
    toast.error(t('error-saving-settings'))
  }
  finally {
    isSaving.value = false
  }
}

async function updateRequiredEncryptionKey() {
  if (!currentOrganization.value || !hasOrgPerm.value) {
    toast.error(t('no-permission'))
    return
  }

  // Validate key length (should be exactly 21 characters or empty)
  const key = requiredEncryptionKey.value?.trim() || null
  if (key && key.length !== 21) {
    toast.error(t('encryption-key-must-be-21-chars'))
    return
  }

  // If enforcement is already enabled and we're changing the key, check for impacts
  if (enforceEncryptedBundles.value && key !== null) {
    isSaving.value = true
    const oldKey = requiredEncryptionKey.value
    requiredEncryptionKey.value = key
    const counts = await countNonCompliantBundles()
    requiredEncryptionKey.value = oldKey
    isSaving.value = false

    // If counting failed, abort - don't proceed with potentially destructive operation
    if (counts === 'error') {
      return
    }

    if (counts.wrong_key_count > 0) {
      nonCompliantBundleCounts.value = counts

      // Show warning dialog for key change
      dialogStore.openDialog({
        id: 'change-encryption-key-warning',
        title: t('change-encryption-key-warning-title'),
        description: t('change-encryption-key-warning-description'),
        size: 'lg',
        buttons: [
          {
            text: t('button-cancel'),
            role: 'cancel',
          },
          {
            text: t('change-encryption-key-confirm'),
            role: 'danger',
            handler: async () => {
              await saveEncryptedBundlesEnforcement(true, key, true)
            },
          },
        ],
      })

      await dialogStore.onDialogDismiss()
      return
    }
  }

  // No impact or enforcement is disabled, just save
  await saveEncryptedBundlesEnforcement(enforceEncryptedBundles.value, key)
}

async function copyEmailList() {
  const emails = impactedMembers.value.map(m => m.email).join(', ')
  try {
    await navigator.clipboard.writeText(emails)
    toast.success(t('copied-to-clipboard'))
  }
  catch (err) {
    console.error('Failed to copy: ', err)
    dialogStore.openDialog({
      title: t('cannot-copy'),
      description: emails,
      buttons: [
        {
          text: t('button-cancel'),
          role: 'cancel',
        },
      ],
    })
    await dialogStore.onDialogDismiss()
  }
}

async function copyPasswordPolicyEmailList() {
  const emails = nonCompliantPasswordMembers.value.map(m => m.email).join(', ')
  try {
    await navigator.clipboard.writeText(emails)
    toast.success(t('copied-to-clipboard'))
  }
  catch (err) {
    console.error('Failed to copy: ', err)
    dialogStore.openDialog({
      title: t('cannot-copy'),
      description: emails,
      buttons: [
        {
          text: t('button-cancel'),
          role: 'cancel',
        },
      ],
    })
    await dialogStore.onDialogDismiss()
  }
}

// Check impact before enabling password policy
async function checkPasswordPolicyImpact(): Promise<boolean> {
  if (!currentOrganization.value)
    return false

  affectedMembers.value = []
  const impact = await organizationStore.checkPasswordPolicyImpact(currentOrganization.value.gid)
  if (!impact)
    return false

  const { data: members, error } = await capgo.rpc('get_org_members', {
    guild_id: currentOrganization.value.gid,
  })
  if (error) {
    console.error('Failed to load member identities:', error)
    toast.error(t('error-loading-settings'))
    return false
  }

  const membersById = new Map((members ?? []).map(member => [member.uid, member]))
  const resolvedMembers = impact.nonCompliantUsers
    .map((user) => {
      const member = membersById.get(user.user_id)
      if (!member)
        return null
      return {
        user_id: user.user_id,
        email: member.email,
        first_name: user.first_name,
        last_name: user.last_name,
      }
    })
    .filter((member): member is NonNullable<typeof member> => member !== null)

  if (resolvedMembers.length !== impact.nonCompliantUsers.length) {
    console.error('Impacted users missing from org member list')
    toast.error(t('error-loading-settings'))
    return false
  }

  affectedMembers.value = resolvedMembers
  return true
}

// Handle password policy toggle
async function handlePolicyToggle() {
  if (!hasOrgPerm.value || !currentOrganization.value) {
    toast.error(t('no-permission'))
    policyEnabled.value = !policyEnabled.value // Revert
    return
  }

  if (policyEnabled.value) {
    // Enabling policy - show impact warning
    const impactReady = await checkPasswordPolicyImpact()
    if (!impactReady) {
      policyEnabled.value = false
      return
    }

    if (affectedMembers.value.length > 0) {
      // Show warning dialog
      dialogStore.openDialog({
        id: 'password-policy-warning',
        title: t('enable-password-policy'),
        description: t('password-policy-impact-warning'),
        size: 'lg',
        buttons: [
          { text: t('button-cancel'), role: 'cancel' },
          { text: t('enable-policy'), role: 'danger', id: 'confirm' },
        ],
      })

      const cancelled = await dialogStore.onDialogDismiss()
      if (cancelled) {
        policyEnabled.value = false
        affectedMembers.value = []
        return
      }
    }
  }

  await updatePasswordPolicy()
}

// Update the organization password policy
async function updatePasswordPolicy() {
  if (!currentOrganization.value || !hasOrgPerm.value) {
    toast.error(t('no-permission'))
    return
  }

  const sanitizedMinLength = Math.min(Math.max(minLength.value === '' ? 6 : minLength.value, 6), AUTH_MAX_PASSWORD_LENGTH)
  minLength.value = sanitizedMinLength

  isSaving.value = true

  const policyConfig = {
    enabled: policyEnabled.value,
    min_length: sanitizedMinLength,
    require_uppercase: requireUppercase.value,
    require_number: requireNumber.value,
    require_special: requireSpecial.value,
  }

  const { error } = await capgo
    .from('orgs')
    .update({ password_policy_config: policyConfig })
    .eq('id', currentOrganization.value.gid)

  isSaving.value = false

  if (error) {
    toast.error(t('failed-to-update-policy'))
    console.error('Failed to update password policy:', error)
    // Reload to revert optimistic updates
    await organizationStore.fetchOrganizations()
    loadPolicyFromOrg()
    return
  }

  toast.success(t('password-policy-updated'))
  await organizationStore.fetchOrganizations()
  affectedMembers.value = []

  // Reload password policy compliance status after policy update
  await loadMembersWithPasswordPolicyStatus()
}

// Update policy when settings change (debounced save)
async function handleSettingChange() {
  if (policyEnabled.value) {
    await updatePasswordPolicy()
  }
}

// Save API key expiration policy
async function saveApikeyPolicy() {
  if (!currentOrganization.value || !hasOrgPerm.value) {
    toast.error(t('no-permission'))
    // The checkbox already flipped: put the saved value back.
    loadApikeyPolicyFromOrg()
    return
  }

  isSaving.value = true

  const { error } = await updateOrganizationSecuritySettings({
    require_apikey_expiration: requireApikeyExpiration.value,
    max_apikey_expiration_days: maxApikeyExpirationDays.value === '' ? null : maxApikeyExpirationDays.value,
  })

  isSaving.value = false

  if (error) {
    toast.error(t('error-saving-settings'))
    console.error('Failed to update API key policy:', error)
    // Reload to revert optimistic updates
    await organizationStore.fetchOrganizations()
    loadApikeyPolicyFromOrg()
    return
  }

  toast.success(t('api-key-policy-updated'))
  await organizationStore.fetchOrganizations()
}

watch(() => currentOrganization.value?.gid, () => {
  currentPlanName.value = null
  currentPlanOrgId.value = null
  ssoAddonSubmitting.value = false
  ssoAddonRequested.value = false
  ssoAddonError.value = false
  showBillingAccessModal.value = false
})
// Reload when the organization or a security setting it carries changes, not
// when the store swaps in a refreshed copy (logo load, unrelated settings save).
watch(() => organizationSecurityKey(currentOrganization.value), loadData)
watch(
  [
    () => currentOrganization.value?.gid,
    currentPlanName,
    hasLoadedPlanForSelectedOrg,
    hasOrgPerm,
    isLoading,
    modularFlagsReady,
    modularVariant,
  ],
  ([orgId, planName, planLoaded, allowed, loading, flagsReady]) => {
    if (hideExternalPurchaseFlows || loading || !planLoaded || !allowed || !flagsReady || !orgId || planName === 'Enterprise')
      return
    trackModularExposure({
      orgId,
      currentPlan: planName || 'none',
      surface: 'security_sso_gate',
    })
  },
  { immediate: true },
)
// loadData can run before the permission check resolves (members are skipped
// then): load them once access is granted.
watch(hasOrgPerm, (allowed, wasAllowed) => {
  if (allowed && !wasAllowed)
    void loadData()
})

onMounted(async () => {
  await organizationStore.dedupFetchOrganizations()
  await loadData()
})
</script>

<template>
  <div>
    <div class="flex flex-col h-full pb-8 md:pb-0 max-h-fit grow">
      <div class="px-4 py-4 space-y-6 sm:px-0 md:py-0">
        <PageHeader
          :title="t('security-settings')"
          :help="t('security-settings-description')"
          docs-url="https://capgo.app/docs/webapp/organization-security/"
        />

        <!-- Loading state -->
        <div v-if="isLoading" class="flex items-center justify-center py-12">
          <Spinner size="w-8 h-8" color="fill-blue-500 text-gray-200 dark:text-gray-600" />
        </div>

        <!-- Content -->
        <template v-else>
          <!-- Permission notice for non-super-admins -->
          <div v-if="!hasOrgPerm" class="flex items-center gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">
            <IconWarning class="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <p>{{ t('security-settings-super-admin-only') }}</p>
          </div>

          <!-- Unified Security Policies Card -->
          <section class="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm divide-y divide-slate-200 dark:border-white/10 dark:bg-slate-800/60 dark:divide-white/10">
            <!-- Two-Factor Authentication -->
            <div class="p-5 space-y-4">
              <div class="flex items-start justify-between gap-4">
                <div class="min-w-0">
                  <h2 class="text-sm font-semibold text-slate-900 dark:text-white">
                    {{ t('2fa-enforcement-title') }}
                  </h2>
                  <p class="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
                    {{ t('2fa-enforcement-description') }}
                  </p>
                </div>
                <input
                  id="enforce-2fa-toggle"
                  type="checkbox"
                  class="d-toggle shrink-0"
                  :checked="enforcing2fa"
                  :disabled="!hasOrgPerm || isSaving"
                  :aria-label="t('2fa-enforcement-title')"
                  @click.prevent="toggle2faEnforcement"
                >
              </div>

              <!-- Compact 2FA Compliance Status -->
              <div v-if="hasOrgPerm && totalMembersCount > 0" class="space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-slate-300">
                    <span class="inline-flex items-center gap-1.5 font-medium" :class="nonCompliantMembersCount === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'">
                      <IconCheck v-if="nonCompliantMembersCount === 0" class="h-4 w-4" aria-hidden="true" />
                      <IconWarning v-else class="h-4 w-4" aria-hidden="true" />
                      <span class="tabular-nums">{{ compliantMembersCount }} / {{ totalMembersCount }}</span>
                      <span>{{ t('2fa-enabled') }}</span>
                    </span>
                    <span v-if="nonCompliantMembersCount > 0" class="text-slate-400" aria-hidden="true">·</span>
                    <span v-if="nonCompliantMembersCount > 0" class="tabular-nums text-amber-600 dark:text-amber-400">
                      {{ nonCompliantMembersCount }} {{ t('2fa-not-enabled') }}
                    </span>
                    <span v-else class="text-slate-500 dark:text-slate-400">
                      {{ t('2fa-all-members-compliant') }}
                    </span>
                  </div>
                  <div v-if="impactedMembers.length > 0" class="flex items-center gap-2">
                    <a
                      :href="resolveRouterHref(router, '/settings/organization/members')"
                      class="d-btn d-btn-xs d-btn-outline"
                      @click="handleNavigationClick($event, () => goToMembersPage())"
                    >
                      {{ t('view-members') }}
                    </a>
                    <button
                      type="button"
                      class="d-btn d-btn-xs d-btn-outline"
                      @click="copyEmailList"
                    >
                      {{ t('copy-email-list') }}
                    </button>
                  </div>
                </div>

                <div v-if="impactedMembers.length > 0" class="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-2.5 dark:bg-amber-500/10">
                  <p class="text-xs text-amber-800 dark:text-amber-200">
                    {{ t('2fa-impacted-members-description') }}
                  </p>
                  <ul class="divide-y divide-amber-500/15">
                    <li v-for="member in impactedMembers" :key="member.uid" class="flex items-center gap-2.5 py-2 first:pt-0 last:pb-0">
                      <img
                        v-if="member.image_url"
                        :src="member.image_url"
                        :alt="`Profile picture for ${member.email}`"
                        class="h-7 w-7 rounded-full shrink-0"
                      >
                      <div v-else class="flex h-7 w-7 items-center justify-center rounded-full bg-slate-700 text-xs font-medium text-slate-200 shrink-0">
                        {{ acronym(member.email) }}
                      </div>
                      <span class="min-w-0 flex-1 truncate text-sm text-slate-900 dark:text-white">{{ member.email }}</span>
                      <span class="shrink-0 text-xs text-slate-500 dark:text-slate-400">{{ member.role.replace('_', ' ') }}</span>
                    </li>
                  </ul>
                </div>
              </div>
            </div>

            <!-- Encrypted Bundles -->
            <div class="p-5 space-y-4">
              <div class="flex items-start justify-between gap-4">
                <div class="min-w-0">
                  <h2 class="text-sm font-semibold text-slate-900 dark:text-white">
                    {{ t('enforce-encrypted-bundles') }}
                  </h2>
                  <p class="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
                    {{ t('enforce-encrypted-bundles-description') }}
                  </p>
                </div>
                <input
                  id="enforce-encrypted-bundles-toggle"
                  type="checkbox"
                  class="d-toggle shrink-0"
                  :checked="enforceEncryptedBundles"
                  :disabled="!hasOrgPerm || isSaving"
                  :aria-label="t('enforce-encrypted-bundles')"
                  @click.prevent="toggleEnforceEncryptedBundles"
                >
              </div>

              <div v-if="enforceEncryptedBundles && hasOrgPerm" class="max-w-xl space-y-2 border-t border-slate-100 pt-4 dark:border-white/5">
                <label for="required-encryption-key" class="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  {{ t('required-encryption-key') }}
                </label>
                <p class="text-xs text-slate-500 dark:text-slate-400">
                  {{ t('required-encryption-key-description') }}
                </p>
                <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    id="required-encryption-key"
                    v-model="requiredEncryptionKey"
                    type="text"
                    maxlength="21"
                    :placeholder="t('required-encryption-key-placeholder')"
                    :aria-label="t('required-encryption-key')"
                    :disabled="isSaving"
                    class="d-input d-input-sm flex-1 font-mono"
                  >
                  <button
                    type="button"
                    :disabled="isSaving"
                    class="d-btn d-btn-primary d-btn-sm shrink-0"
                    @click="updateRequiredEncryptionKey"
                  >
                    {{ t('save-encryption-key') }}
                  </button>
                </div>
                <p class="text-xs text-slate-500 dark:text-slate-400">
                  {{ t('required-encryption-key-help') }}
                </p>
              </div>
            </div>

            <!-- Password Policy -->
            <div class="p-5 space-y-4">
              <div class="flex items-start justify-between gap-4">
                <div class="min-w-0">
                  <h2 class="text-sm font-semibold text-slate-900 dark:text-white">
                    {{ t('password-policy') }}
                  </h2>
                  <p class="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
                    {{ t('password-policy-description') }}
                  </p>
                </div>
                <input
                  id="password-policy-enabled"
                  v-model="policyEnabled"
                  type="checkbox"
                  class="d-toggle shrink-0"
                  :aria-label="t('enforce-password-policy')"
                  :disabled="!hasOrgPerm || isSaving"
                  @change="handlePolicyToggle"
                >
              </div>

              <div v-if="policyEnabled" class="space-y-4 border-t border-slate-100 pt-4 dark:border-white/5">
                <div class="grid max-w-2xl grid-cols-1 gap-3 sm:grid-cols-2">
                  <div class="flex items-center justify-between gap-3 rounded-lg border border-slate-200/80 px-3 py-2 dark:border-white/10">
                    <label for="password-policy-min-length" class="text-sm text-slate-700 dark:text-slate-200">{{ t('minimum-length') }}</label>
                    <div class="flex items-center gap-1.5">
                      <input
                        id="password-policy-min-length"
                        v-model.number="minLength"
                        type="number"
                        min="6"
                        max="72"
                        :aria-label="t('minimum-length')"
                        :disabled="!hasOrgPerm || isSaving"
                        class="d-input d-input-xs w-16 text-right tabular-nums"
                        @change="handleSettingChange"
                      >
                      <span class="text-xs text-slate-500 dark:text-slate-400">{{ t('characters') }}</span>
                    </div>
                  </div>

                  <label for="password-policy-require-uppercase" class="flex items-center justify-between gap-3 rounded-lg border border-slate-200/80 px-3 py-2 text-sm text-slate-700 cursor-pointer dark:border-white/10 dark:text-slate-200">
                    <span>{{ t('require-uppercase') }}</span>
                    <input
                      id="password-policy-require-uppercase"
                      v-model="requireUppercase"
                      type="checkbox"
                      :aria-label="t('require-uppercase')"
                      :disabled="!hasOrgPerm || isSaving"
                      class="d-checkbox d-checkbox-sm d-checkbox-primary"
                      @change="handleSettingChange"
                    >
                  </label>

                  <label for="password-policy-require-number" class="flex items-center justify-between gap-3 rounded-lg border border-slate-200/80 px-3 py-2 text-sm text-slate-700 cursor-pointer dark:border-white/10 dark:text-slate-200">
                    <span>{{ t('require-number') }}</span>
                    <input
                      id="password-policy-require-number"
                      v-model="requireNumber"
                      type="checkbox"
                      :aria-label="t('require-number')"
                      :disabled="!hasOrgPerm || isSaving"
                      class="d-checkbox d-checkbox-sm d-checkbox-primary"
                      @change="handleSettingChange"
                    >
                  </label>

                  <label for="password-policy-require-special" class="flex items-center justify-between gap-3 rounded-lg border border-slate-200/80 px-3 py-2 text-sm text-slate-700 cursor-pointer dark:border-white/10 dark:text-slate-200">
                    <span>{{ t('require-special-character') }}</span>
                    <input
                      id="password-policy-require-special"
                      v-model="requireSpecial"
                      type="checkbox"
                      :aria-label="t('require-special-character')"
                      :disabled="!hasOrgPerm || isSaving"
                      class="d-checkbox d-checkbox-sm d-checkbox-primary"
                      @change="handleSettingChange"
                    >
                  </label>
                </div>

                <!-- Compact Password Policy Compliance Status -->
                <div v-if="hasOrgPerm && totalPasswordPolicyMembersCount > 0" class="space-y-3">
                  <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-slate-300">
                      <span class="inline-flex items-center gap-1.5 font-medium" :class="passwordNonCompliantMembersCount === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'">
                        <IconCheck v-if="passwordNonCompliantMembersCount === 0" class="h-4 w-4" aria-hidden="true" />
                        <IconWarning v-else class="h-4 w-4" aria-hidden="true" />
                        <span class="tabular-nums">{{ passwordCompliantMembersCount }} / {{ totalPasswordPolicyMembersCount }}</span>
                        <span>{{ t('password-policy-compliant') }}</span>
                      </span>
                      <span v-if="passwordNonCompliantMembersCount > 0" class="text-slate-400" aria-hidden="true">·</span>
                      <span v-if="passwordNonCompliantMembersCount > 0" class="tabular-nums text-amber-600 dark:text-amber-400">
                        {{ passwordNonCompliantMembersCount }} {{ t('password-policy-non-compliant') }}
                      </span>
                      <span v-else class="text-slate-500 dark:text-slate-400">
                        {{ t('password-policy-all-members-compliant') }}
                      </span>
                    </div>
                    <div v-if="nonCompliantPasswordMembers.length > 0" class="flex items-center gap-2">
                      <a
                        :href="resolveRouterHref(router, '/settings/organization/members')"
                        class="d-btn d-btn-xs d-btn-outline"
                        @click="handleNavigationClick($event, () => goToMembersPage())"
                      >
                        {{ t('view-members') }}
                      </a>
                      <button
                        type="button"
                        class="d-btn d-btn-xs d-btn-outline"
                        @click="copyPasswordPolicyEmailList"
                      >
                        {{ t('copy-email-list') }}
                      </button>
                    </div>
                  </div>

                  <div v-if="nonCompliantPasswordMembers.length > 0" class="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-2.5 dark:bg-amber-500/10">
                    <p class="text-xs text-amber-800 dark:text-amber-200">
                      {{ t('password-policy-impacted-members-description') }}
                    </p>
                    <ul class="divide-y divide-amber-500/15">
                      <li v-for="member in nonCompliantPasswordMembers" :key="member.uid" class="flex items-center gap-2.5 py-2 first:pt-0 last:pb-0">
                        <img
                          v-if="member.image_url"
                          :src="member.image_url"
                          :alt="`Profile picture for ${member.email}`"
                          class="h-7 w-7 rounded-full shrink-0"
                        >
                        <div v-else class="flex h-7 w-7 items-center justify-center rounded-full bg-slate-700 text-xs font-medium text-slate-200 shrink-0">
                          {{ acronym(member.email) }}
                        </div>
                        <span class="min-w-0 flex-1 truncate text-sm text-slate-900 dark:text-white">
                          <span v-if="member.first_name || member.last_name">{{ member.first_name }} {{ member.last_name }} — </span>{{ member.email }}
                        </span>
                        <span class="shrink-0 text-xs text-slate-500 dark:text-slate-400">{{ member.role.replace('_', ' ') }}</span>
                      </li>
                    </ul>
                  </div>
                </div>
              </div>
            </div>

            <!-- API Key Policy -->
            <template v-if="hasOrgPerm">
              <div class="p-5">
                <div class="flex items-start justify-between gap-4">
                  <div class="min-w-0">
                    <h2 class="text-sm font-semibold text-slate-900 dark:text-white">
                      {{ t('enforce-hashed-api-keys') }}
                    </h2>
                    <p class="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
                      {{ t('enforce-hashed-api-keys-description') }}
                    </p>
                  </div>
                  <input
                    id="enforce-hashed-api-keys"
                    type="checkbox"
                    class="d-toggle shrink-0"
                    :checked="enforceHashedApiKeys"
                    :aria-label="t('enforce-hashed-api-keys')"
                    :disabled="isSaving"
                    @click.prevent="toggleEnforceHashedApiKeys"
                  >
                </div>
              </div>

              <div class="p-5 space-y-4">
                <div class="flex items-start justify-between gap-4">
                  <div class="min-w-0">
                    <h2 class="text-sm font-semibold text-slate-900 dark:text-white">
                      {{ t('require-apikey-expiration') }}
                    </h2>
                    <p class="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
                      {{ t('require-apikey-expiration-description') }}
                    </p>
                  </div>
                  <input
                    id="require-apikey-expiration"
                    v-model="requireApikeyExpiration"
                    type="checkbox"
                    class="d-toggle shrink-0"
                    :aria-label="t('require-apikey-expiration')"
                    :disabled="isSaving"
                    @change="saveApikeyPolicy"
                  >
                </div>

                <div v-if="requireApikeyExpiration" class="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-4 dark:border-white/5">
                  <div class="min-w-0">
                    <label for="max-apikey-expiration-days" class="text-sm font-medium text-slate-900 dark:text-white">{{ t('max-apikey-expiration-days') }}</label>
                    <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {{ t('max-apikey-expiration-days-help') }}
                    </p>
                  </div>
                  <input
                    id="max-apikey-expiration-days"
                    v-model.number="maxApikeyExpirationDays"
                    type="number"
                    min="1"
                    max="365"
                    :placeholder="t('max-apikey-expiration-days-placeholder')"
                    :aria-label="t('max-apikey-expiration-days')"
                    :disabled="isSaving"
                    class="d-input d-input-sm w-24 text-right tabular-nums"
                    @change="saveApikeyPolicy"
                  >
                </div>
              </div>
            </template>
          </section>

          <!-- SSO Configuration Section -->
          <section v-if="hasOrgPerm && (isEnterprisePlan || !hideExternalPurchaseFlows)" class="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-slate-800/60">
            <template v-if="isEnterprisePlan">
              <div class="mb-5">
                <h2 class="text-sm font-semibold text-slate-900 dark:text-white">
                  {{ t('sso-configuration') }}
                </h2>
                <p class="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
                  {{ t('sso-configuration-description') }}
                </p>
              </div>
              <SsoConfiguration v-if="currentOrganization?.gid" :org-id="currentOrganization.gid" />
            </template>

            <div v-else class="space-y-4">
              <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div class="min-w-0">
                  <h2 class="text-sm font-semibold text-slate-900 dark:text-white">
                    {{ t('sso-configuration') }}
                  </h2>
                  <p class="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
                    {{ t('sso-enterprise-upgrade-description') }}
                  </p>
                </div>
                <a
                  :href="resolveRouterHref(router, '/settings/organization/plans')"
                  class="d-btn d-btn-primary d-btn-sm shrink-0"
                  @click="handleNavigationClick($event, () => router.push('/settings/organization/plans'))"
                >
                  {{ t('sso-upgrade-to-enterprise') }}
                </a>
              </div>

              <div
                v-if="showSsoModularAddon"
                data-test="security-sso-modular-addon"
                class="rounded-lg border p-4"
                :class="ssoAddonRequested
                  ? 'border-emerald-200 bg-emerald-50/80 dark:border-emerald-800/60 dark:bg-emerald-950/30'
                  : ssoAddonError
                    ? 'border-red-200 bg-red-50/80 dark:border-red-800/60 dark:bg-red-950/30'
                    : 'border-blue-200 bg-blue-50/50 dark:border-blue-500/30 dark:bg-blue-950/30'"
              >
                <div v-if="ssoAddonRequested" data-test="security-sso-modular-addon-confirmation" role="status" aria-live="polite" class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div class="flex items-start gap-2.5 min-w-0">
                    <IconCheck class="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    <p class="text-sm font-medium text-emerald-950 dark:text-emerald-100">
                      {{ t('modular-addons-request-toast') }}
                    </p>
                  </div>
                  <button
                    type="button"
                    data-test="security-sso-modular-addon-support"
                    class="d-btn d-btn-sm d-btn-outline shrink-0"
                    @click="openSupport()"
                  >
                    {{ t('modular-addons-chat-support') }}
                  </button>
                </div>

                <div v-else class="space-y-3">
                  <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div class="min-w-0">
                      <div class="flex flex-wrap items-center gap-2">
                        <span class="inline-flex items-center rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-900/60 dark:text-blue-200">
                          {{ t('modular-addons-early-access-badge') }}
                        </span>
                        <p class="text-sm font-medium text-slate-900 dark:text-white">
                          {{ t('modular-addons-security-sso-alt-prompt', { addon: t(ssoAddon.nameKey), price: `+$${ssoAddon.monthlyUsd}/mo` }) }}
                        </p>
                      </div>
                      <p class="mt-1 text-xs text-slate-600 dark:text-slate-300">
                        {{ t(ssoAddon.descriptionKey) }}
                      </p>
                    </div>
                    <button
                      v-if="!ssoAddonError"
                      type="button"
                      data-test="security-sso-modular-addon-cta"
                      class="d-btn d-btn-sm d-btn-outline shrink-0 gap-2"
                      :disabled="ssoAddonSubmitting"
                      @click="requestSsoModularAddon"
                    >
                      <Spinner v-if="ssoAddonSubmitting" inline class="size-4" />
                      {{ t('modular-addons-security-sso-cta', { price: `+$${ssoAddon.monthlyUsd}/mo` }) }}
                    </button>
                  </div>

                  <div
                    v-if="ssoAddonError"
                    data-test="security-sso-modular-addon-error"
                    role="alert"
                    class="flex flex-col gap-3 border-t border-red-200 pt-3 dark:border-red-800/60 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div class="flex items-start gap-2.5 min-w-0">
                      <IconWarning class="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                      <div class="min-w-0">
                        <p class="text-sm font-medium text-red-950 dark:text-red-100">
                          {{ t('modular-addons-request-error-toast') }}
                        </p>
                        <p class="mt-0.5 text-xs text-red-800 dark:text-red-200">
                          {{ t('modular-addons-request-error-detail') }}
                        </p>
                      </div>
                    </div>
                    <div class="flex shrink-0 flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-test="security-sso-modular-addon-retry"
                        class="d-btn d-btn-sm d-btn-primary"
                        :disabled="ssoAddonSubmitting"
                        @click="requestSsoModularAddon"
                      >
                        <Spinner v-if="ssoAddonSubmitting" inline class="size-4" />
                        {{ t('retry') }}
                      </button>
                      <button
                        type="button"
                        data-test="security-sso-modular-addon-error-support"
                        class="d-btn d-btn-sm d-btn-outline"
                        @click="openSupport()"
                      >
                        {{ t('contact-support') }}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </template>
      </div>
    </div>

    <!-- Teleport for 2FA enforcement warning dialog -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === 'enforce-2fa-warning'" to="#dialog-v2-content" defer>
      <div class="p-4 mt-4 border rounded-lg border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20">
        <h4 class="mb-3 font-semibold text-amber-800 dark:text-amber-200">
          {{ t('2fa-members-will-be-impacted', { count: impactedMembers.length }) }}
        </h4>
        <p class="mb-4 text-sm text-amber-700 dark:text-amber-300">
          {{ t('2fa-contact-members-before-enabling') }}
        </p>
        <ul class="mb-4 space-y-2">
          <li v-for="member in impactedMembers" :key="member.uid" class="flex items-center gap-2 text-amber-700 dark:text-amber-300">
            <span class="w-2 h-2 rounded-full bg-amber-500" />
            <span class="font-medium">{{ member.email }}</span>
            <span class="text-xs text-amber-600 dark:text-amber-400">({{ member.role.replace('_', ' ') }})</span>
          </li>
        </ul>
        <div class="flex items-center gap-2">
          <a
            :href="resolveRouterHref(router, '/settings/organization/members')"
            class="d-btn d-btn-xs d-btn-outline"
            @click="handleNavigationClick($event, () => goToMembersPage(true))"
          >
            {{ t('view-members') }}
          </a>
          <button
            type="button"
            class="d-btn d-btn-xs d-btn-outline"
            @click="copyEmailList"
          >
            {{ t('copy-email-list') }}
          </button>
        </div>
      </div>
    </Teleport>

    <!-- Teleport for Password Policy Warning -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === 'password-policy-warning'" to="#dialog-v2-content" defer>
      <div v-if="affectedMembers.length > 0" class="p-4 mt-4 border border-red-200 rounded-lg bg-red-50 dark:border-red-800 dark:bg-red-900/20">
        <h4 class="mb-3 font-semibold text-red-800 dark:text-red-200">
          {{ t('users-will-be-locked-out') }} ({{ affectedMembers.length }}):
        </h4>
        <ul class="space-y-2 overflow-y-auto max-h-48">
          <li v-for="member in affectedMembers" :key="member.user_id" class="flex items-center text-red-700 dark:text-red-300">
            <span class="w-2 h-2 mr-3 bg-red-500 rounded-full" />
            <div>
              <span v-if="member.first_name || member.last_name" class="font-medium">
                {{ member.first_name }} {{ member.last_name }}
              </span>
              <span class="text-sm">{{ member.email }}</span>
            </div>
          </li>
        </ul>
        <a
          :href="resolveRouterHref(router, '/settings/organization/members')"
          class="d-btn d-btn-xs d-btn-outline mt-4"
          @click="handleNavigationClick($event, () => goToMembersPage(true))"
        >
          {{ t('view-members') }}
        </a>
        <p class="mt-3 text-sm text-red-600 dark:text-red-400">
          {{ t('users-must-change-password') }}
        </p>
      </div>
    </Teleport>

    <!-- Teleport for Encrypted Bundles Enforcement Warning -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === 'enforce-encrypted-bundles-warning'" to="#dialog-v2-content" defer>
      <div v-if="nonCompliantBundleCounts" class="p-4 mt-4 border border-red-200 rounded-lg bg-red-50 dark:border-red-800 dark:bg-red-900/20">
        <h4 class="mb-3 font-semibold text-red-800 dark:text-red-200">
          {{ t('bundles-will-be-deleted', { count: nonCompliantBundleCounts.total_non_compliant }) }}
        </h4>
        <ul class="mb-4 space-y-2">
          <li v-if="nonCompliantBundleCounts.non_encrypted_count > 0" class="flex items-center gap-2 text-red-700 dark:text-red-300">
            <span class="w-2 h-2 rounded-full bg-red-500" />
            <span>{{ t('non-encrypted-bundles-count', { count: nonCompliantBundleCounts.non_encrypted_count }) }}</span>
          </li>
          <li v-if="nonCompliantBundleCounts.wrong_key_count > 0" class="flex items-center gap-2 text-red-700 dark:text-red-300">
            <span class="w-2 h-2 rounded-full bg-red-500" />
            <span>{{ t('wrong-key-bundles-count', { count: nonCompliantBundleCounts.wrong_key_count }) }}</span>
          </li>
        </ul>
        <p class="text-sm text-red-600 dark:text-red-400">
          {{ t('bundles-deletion-warning') }}
        </p>
      </div>
    </Teleport>

    <!-- Teleport for Change Encryption Key Warning -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === 'change-encryption-key-warning'" to="#dialog-v2-content" defer>
      <div v-if="nonCompliantBundleCounts" class="p-4 mt-4 border border-red-200 rounded-lg bg-red-50 dark:border-red-800 dark:bg-red-900/20">
        <h4 class="mb-3 font-semibold text-red-800 dark:text-red-200">
          {{ t('bundles-will-be-deleted-key-change', { count: nonCompliantBundleCounts.wrong_key_count }) }}
        </h4>
        <p class="text-sm text-red-600 dark:text-red-400">
          {{ t('bundles-deletion-key-change-warning') }}
        </p>
      </div>
    </Teleport>

    <!-- Shown when a settings admin without billing access requests a paid add-on -->
    <RbacPermissionOnlyModal
      v-if="showBillingAccessModal"
      :title="t('billing-access-required')"
      permission="org.update_billing"
      @close="showBillingAccessModal = false"
    />
  </div>
</template>

<route lang="yaml">
path: /settings/organization/security
meta:
  layout: settings
</route>
