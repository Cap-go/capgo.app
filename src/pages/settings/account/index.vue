<script setup lang="ts">
import type { Database } from '~/types/database.types'
import { Capacitor } from '@capacitor/core'
import { computed, onBeforeUnmount, onMounted, ref, unref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import GitHubProfileDialog from '~/components/dashboard/GitHubProfileDialog.vue'
import FormField from '~/components/forms/FormField.vue'
import PageHeader from '~/components/PageHeader.vue'
import VueTurnstile from '~/components/VueTurnstile.vue'
import IconFlag from '~/icons/flag.svg?component'
import IconEmail from '~/icons/mail.svg?component'
import IconVersion from '~/icons/refresh.svg?component'
import IconName from '~/icons/user.svg?component'
import { getCurrentPlanNameOrg, isPayingOrg, useConsole } from '~/services/console'
import { getRecentEmailOtpVerification } from '~/services/emailOtp'
import { getFormatLocaleOptions, resolveFormatLocale } from '~/services/formatLocale'
import { pickPhoto, takePhoto } from '~/services/photos'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { isSuperAdminRole, useOrganizationStore } from '~/stores/organization'
import { addMinutes } from '~/utils/dateMath'
import { rules, validateField } from '~/utils/formValidation'
import { allowsBlankAccountFirstName, allowsBlankAccountLastName } from '~/utils/onboardingProfile'
import { mapWithConcurrency } from '~/utils/promise'
import { safeResetTurnstile } from '~/utils/turnstile'
// tabs handled by settings layout

const version = import.meta.env.VITE_APP_VERSION
const { locale, t } = useI18n()
const capgo = useConsole()
const displayStore = useDisplayStore()
displayStore.NavTitle = t('account')
const router = useRouter()
const route = useRoute()
const main = useMainStore()
const dialogStore = useDialogV2Store()
const organizationStore = useOrganizationStore()
const isLoading = ref(false)
const isDeletingAccount = ref(false)
const deleteAccountPassword = ref('')
const deleteAccountCaptchaToken = ref('')
const deleteAccountCaptchaRef = ref<InstanceType<typeof VueTurnstile> | null>(null)
const captchaKey = ref(getRuntimeConfig().captchaKey)
const organizationsToDelete = ref<string[]>([])
const formatLocaleOptions = computed(() => getFormatLocaleOptions(locale.value))

// Account form values, seeded from the user profile.
const firstName = ref('')
const lastName = ref('')
const accountEmail = ref('')
const country = ref('')
const discordUsername = ref('')
const formatLocaleValue = ref('')
const accountSubmitted = ref(false)
const accountFormErrors = ref<string[]>([])

function seedAccountForm() {
  const user = main.user
  firstName.value = user?.first_name ?? ''
  lastName.value = user?.last_name ?? ''
  accountEmail.value = user?.email ?? ''
  country.value = user?.country ?? ''
  discordUsername.value = user?.discord_username ?? ''
  formatLocaleValue.value = resolveFormatLocale(user?.format_locale)
}
seedAccountForm()
// The profile can load after the page mounts.
watch(() => main.user?.id, seedAccountForm)

const allowsBlankFirstName = computed(() => allowsBlankAccountFirstName(main.user))
const firstNameErrors = computed(() => allowsBlankFirstName.value
  ? []
  : validateField(firstName.value, [rules.required(t('first-name'), { trim: true })]))
const allowsBlankLastName = computed(() => allowsBlankAccountLastName(main.user))
const lastNameErrors = computed(() => allowsBlankLastName.value
  ? []
  : validateField(lastName.value, [rules.required(t('last-name'), { trim: true })]))
const accountEmailErrors = computed(() => validateField(accountEmail.value, [rules.required(t('email'), { trim: true }), rules.email()]))
const countryErrors = computed(() => validateField(country.value, [rules.required(t('country'), { trim: true })]))
const discordUsernameErrors = computed(() => validateField(discordUsername.value, [rules.length(t('discord-username'), 0, 32)]))
const paidOrganizationsToDelete = ref<Array<{ name: string, planName: string }>>([])
const githubDialog = useTemplateRef('githubDialog')
const githubUsername = computed(() => unref(githubDialog.value?.githubUsername) ?? '')

function openGitHubProfileDialog() {
  githubDialog.value?.openGitHubProfileDialog()
}

async function redirectToEmailVerification() {
  await router.push({
    path: '/resend_email',
    query: {
      reason: 'email_not_verified',
      return_to: '/settings/account',
      purpose: 'delete_account',
    },
  })
}

async function ensureRecentEmailVerification() {
  if (!main.auth?.id)
    return false

  try {
    const { isVerified } = await getRecentEmailOtpVerification(capgo, main.auth.id)
    if (isVerified)
      return true
  }
  catch (error) {
    console.error('Cannot load email OTP verification state', error)
    toast.error(t('something-went-wrong-try-again-later'))
    return false
  }

  await redirectToEmailVerification()
  return false
}

const ORG_IMPACT_CHECK_CONCURRENCY = 12
const unmountController = new AbortController()
onBeforeUnmount(() => {
  unmountController.abort()
})

interface OrgImpactResult {
  orgName: string
  paidOrg?: { name: string, planName: string, orgId: string }
}

async function checkOrganizationImpact() {
  // Dashboard statistics never load for accounts without organizations.
  await organizationStore.awaitInitialLoad()
  if (unmountController.signal.aborted) {
    return { orgsToBeDeleted: [], paidOrgsToBeDeleted: [], canProceed: false }
  }

  // Get all organizations where user is super_admin
  const superAdminOrgs = organizationStore.organizations.filter(org => isSuperAdminRole(org.role))

  if (superAdminOrgs.length === 0) {
    return { orgsToBeDeleted: [], paidOrgsToBeDeleted: [], canProceed: true }
  }

  const plansByName = new Map(main.plans.map(plan => [plan.name, plan]))
  const signal = unmountController.signal

  // Check each organization with bounded concurrency while preserving deterministic org order.
  const impactResults = await mapWithConcurrency<typeof superAdminOrgs[number], OrgImpactResult | null>(
    superAdminOrgs,
    ORG_IMPACT_CHECK_CONCURRENCY,
    async (org) => {
      if (signal.aborted)
        return null

      try {
        const membersQuery = capgo.rpc('get_org_members_rbac', { p_org_id: org.gid })
        if (membersQuery && typeof (membersQuery as { abortSignal?: unknown }).abortSignal === 'function')
          (membersQuery as { abortSignal: (value: AbortSignal) => unknown }).abortSignal(signal)
        const { data: members, error } = await membersQuery

        if (signal.aborted)
          return null

        if (error) {
          console.error('Error getting RBAC org members:', error)
          return null
        }

        const superAdminCount = members.filter(member =>
          !member.is_invite && !member.is_tmp && isSuperAdminRole(member.role_name),
        ).length

        // If user is the only super_admin, this org will be deleted
        if (superAdminCount !== 1)
          return null

        const entry: OrgImpactResult = { orgName: org.name }

        // Check if this organization has a paid subscription
        try {
          const isPaying = await isPayingOrg(org.gid)
          if (signal.aborted)
            return null

          if (isPaying) {
            const planNameFromDb = await getCurrentPlanNameOrg(org.gid)
            if (signal.aborted)
              return null

            // Get the actual plan object to get the real plan name
            const actualPlan = plansByName.get(planNameFromDb)
            const planName = actualPlan?.name || planNameFromDb || t('unknown-plan')

            entry.paidOrg = {
              name: org.name,
              planName,
              orgId: org.gid,
            }
          }
        }
        catch (error) {
          if (!signal.aborted)
            console.error('Error checking payment status for org:', org.name, error)
        }

        return entry
      }
      catch (error) {
        if (!signal.aborted)
          console.error('Error checking organization:', org.name, error)
        return null
      }
    },
    signal,
  )

  if (signal.aborted) {
    return { orgsToBeDeleted: [], paidOrgsToBeDeleted: [], canProceed: false }
  }

  const orgsToBeDeleted: string[] = []
  const paidOrgsToBeDeleted: Array<{ name: string, planName: string, orgId: string }> = []
  for (const result of impactResults) {
    if (!result)
      continue
    orgsToBeDeleted.push(result.orgName)
    if (result.paidOrg)
      paidOrgsToBeDeleted.push(result.paidOrg)
  }

  return { orgsToBeDeleted, paidOrgsToBeDeleted, canProceed: true }
}

const isPreparingDelete = ref(false)

async function deleteAccount() {
  if (isPreparingDelete.value)
    return
  isPreparingDelete.value = true
  let orgsToBeDeleted: string[]
  let paidOrgsToBeDeleted: Array<{ name: string, planName: string, orgId: string }>
  let canProceed: boolean
  try {
    if (!await ensureRecentEmailVerification() || unmountController.signal.aborted) {
      return
    }

    // First, check organization impact
    ;({ orgsToBeDeleted, paidOrgsToBeDeleted, canProceed } = await checkOrganizationImpact())
    if (unmountController.signal.aborted) {
      return
    }
  }
  catch (error) {
    if (unmountController.signal.aborted)
      return
    console.error('Failed to prepare account deletion', error)
    toast.error(t('something-went-wrong-try-again-later'))
    return
  }
  finally {
    isPreparingDelete.value = false
  }

  if (!canProceed) {
    toast.error(t('something-went-wrong-try-again-later'))
    return
  }

  // Show warning if organizations will be deleted
  if (orgsToBeDeleted.length > 0) {
    // Store the organizations list for the teleport
    organizationsToDelete.value = orgsToBeDeleted

    dialogStore.openDialog({
      id: 'delete-account-warning-orgs',
      title: t('warning-organizations-will-be-deleted'),
      description: t('warning-organizations-will-be-deleted-message'),
      size: 'lg',
      buttons: [
        {
          text: t('button-cancel'),
          role: 'cancel',
        },
        {
          text: t('understand-and-continue'),
          role: 'danger',
        },
      ],
    })

    const cancelled = await dialogStore.onDialogDismiss()
    if (cancelled) {
      organizationsToDelete.value = []
      return
    }
    organizationsToDelete.value = []
  }

  // Show subscription cancellation warning if there are paid organizations
  if (paidOrgsToBeDeleted.length > 0) {
    // Store the paid organizations list for the teleport
    paidOrganizationsToDelete.value = paidOrgsToBeDeleted.map(org => ({
      name: org.name,
      planName: org.planName,
    }))

    dialogStore.openDialog({
      id: 'delete-account-warning-paid',
      title: t('warning-paid-subscriptions'),
      description: t('warning-paid-subscriptions-message'),
      size: 'lg',
      buttons: [
        {
          text: t('button-cancel'),
          role: 'cancel',
        },
        {
          text: t('cancel-subscriptions-and-continue'),
          role: 'danger',
        },
      ],
    })

    const cancelled = await dialogStore.onDialogDismiss()
    if (cancelled) {
      paidOrganizationsToDelete.value = []
      return
    }
    paidOrganizationsToDelete.value = []

    // TODO: Here we would implement subscription cancellation logic
    // For now, we just continue to the final confirmation
  }

  // Show final confirmation
  deleteAccountPassword.value = ''
  deleteAccountCaptchaToken.value = ''
  safeResetTurnstile(deleteAccountCaptchaRef.value)
  dialogStore.openDialog({
    id: 'delete-account-confirm',
    title: t('delete-account'),
    description: '', // We'll use Teleport for custom content
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('i-am-sure'),
        role: 'danger',
        preventClose: true,
        handler: async () => {
          const success = await performAccountDeletion(deleteAccountPassword.value)
          if (success) {
            deleteAccountPassword.value = ''
            dialogStore.closeDialog({ text: t('i-am-sure'), role: 'danger' })
          }
          return success
        },
      },
    ],
  })
  const dismissed = await dialogStore.onDialogDismiss()
  deleteAccountPassword.value = ''
  deleteAccountCaptchaToken.value = ''
  safeResetTurnstile(deleteAccountCaptchaRef.value)
  return dismissed
}

async function performAccountDeletion(password: string) {
  if (!main.auth || main.auth?.email == null)
    return false
  const capgoClient = useConsole()

  if (!password) {
    toast.error(t('password-placeholder'))
    return false
  }

  if (captchaKey.value && !deleteAccountCaptchaToken.value) {
    toast.error(t('captcha-required'))
    return false
  }

  if (isDeletingAccount.value)
    return false

  isDeletingAccount.value = true
  try {
    const { error: signInError } = await capgo.auth.signInWithPassword({
      email: main.auth.email,
      password,
      options: captchaKey.value ? { captchaToken: deleteAccountCaptchaToken.value } : undefined,
    })
    if (signInError) {
      deleteAccountCaptchaToken.value = ''
      safeResetTurnstile(deleteAccountCaptchaRef.value)
      if (signInError.message.includes('captcha')) {
        toast.error(t('captcha-fail'))
        return false
      }
      toast.error(t('invalid-auth'))
      return false
    }

    const { data: claimsData, error: claimsError } = await capgo.auth.getClaims()
    const userId = claimsData?.claims?.sub
    if (claimsError || !userId) {
      toast.error(t('something-went-wrong-try-again-later'))
      return false
    }

    const { data: user } = await capgoClient
      .from('users')
      .select()
      .eq('id', userId)
      .single()
    if (!user) {
      toast.error(t('something-went-wrong-try-again-later'))
      return false
    }

    if (user.email.endsWith('review@capgo.app') && Capacitor.isNativePlatform()) {
      const { error: banErr } = await capgo
        .from('users')
        .update({ ban_time: addMinutes(new Date(), 5).toISOString() })
        .eq('id', user.id)

      if (banErr) {
        console.error('Cannot set ban duration', banErr)
        toast.error(t('something-went-wrong-try-again-later'))
        return false
      }

      await main.logout()
      router.replace('/login')
      return true
    }

    // Delete user using RPC function
    const { error: deleteError } = await capgo.rpc('delete_user')

    if (deleteError) {
      console.error('Delete error:', deleteError)
      if (deleteError.message?.includes('email_not_verified')) {
        await redirectToEmailVerification()
        return false
      }
      if (deleteError.message?.includes('reauth_required')) {
        deleteAccountCaptchaToken.value = ''
        safeResetTurnstile(deleteAccountCaptchaRef.value)
        toast.error(t('invalid-auth'))
        return false
      }
      toast.error(t('something-went-wrong-try-again-later'))
      return false
    }

    // Ensure the deleted account session is cleared to avoid being stuck on /accountDisabled
    await main.logout()
    toast.success(t('account-deleted-successfully'))
    router.replace('/login')
    return true
  }
  catch (error) {
    console.error(error)
    toast.error(t('something-went-wrong-try-again-later'))
    return false
  }
  finally {
    isDeletingAccount.value = false
  }
}

async function copyAccountId() {
  try {
    await navigator.clipboard.writeText(main!.user!.id)
    console.log('displayStore.messageToast', displayStore.messageToast)
    toast.success(t('copied-to-clipboard'))
  }
  catch (err) {
    console.error('Failed to copy: ', err)
    // Display a modal with the copied key
    dialogStore.openDialog({
      title: t('cannot-copy'),
      description: main!.user!.id,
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

const acronym = computed(() => {
  let res = 'MD'
  if (main.user?.first_name && main.user.last_name)
    res = main.user?.first_name[0] + main.user?.last_name[0]
  else if (main.user?.first_name)
    res = main.user?.first_name[0]
  else if (main.user?.last_name)
    res = main.user?.last_name[0]
  else if (main.user?.email?.trim())
    res = main.user.email.trim()[0]
  return res.toUpperCase()
})

async function presentActionSheet() {
  dialogStore.openDialog({
    title: t('change-your-picture'),
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
        handler: () => {
          console.log('Cancel clicked')
        },
      },
      {
        text: t('button-camera'),
        role: 'primary',
        handler: () => {
          takePhoto('update-account', isLoading, 'user', t('something-went-wrong-try-again-later'))
        },
      },
      {
        text: t('button-browse'),
        role: 'secondary',
        handler: () => {
          pickPhoto('update-account', isLoading, 'user', t('something-went-wrong-try-again-later'))
        },
      },
    ],
  })
  return dialogStore.onDialogDismiss()
}

async function onSubmit() {
  accountSubmitted.value = true
  const hasErrors = [firstNameErrors, lastNameErrors, accountEmailErrors, countryErrors, discordUsernameErrors]
    .some(errors => errors.value.length > 0)
  if (hasErrors)
    return
  accountFormErrors.value = []
  await submit({
    first_name: firstName.value.trim(),
    last_name: lastName.value.trim(),
    email: accountEmail.value.trim(),
    country: country.value.trim(),
    discord_username: discordUsername.value.trim(),
    format_locale: formatLocaleValue.value,
  })
}

async function submit(form: { first_name: string, last_name: string, email: string, country: string, discord_username: string, format_locale: string }) {
  if (isLoading.value || !main.user?.id)
    return

  const formatLocale = resolveFormatLocale(form.format_locale)
  const currentFormatLocale = resolveFormatLocale(main.user?.format_locale)
  if (form.first_name === main.user?.first_name
    && form.last_name === main.user?.last_name
    && form.email === main.user?.email
    && form.country === main.user?.country
    && (form.discord_username || null) === main.user?.discord_username
    && formatLocale === currentFormatLocale) {
    return
  }
  isLoading.value = true
  try {
    const updateData: Database['public']['Tables']['users']['Insert'] = {
      id: main.user?.id,
      first_name: form.first_name,
      last_name: form.last_name,
      email: main.user.email,
      country: form.country,
      discord_username: form.discord_username || null,
      // Keep "follow UI language" (null) unless the user picked a different format.
      format_locale: !main.user.format_locale && formatLocale === currentFormatLocale ? null : formatLocale,
    }

    if (main.user?.email !== form.email) {
      const data = await capgo.auth.updateUser({ email: form.email })
      // The new address only applies once confirmed; keep showing the current one. The other
      // fields keep the user's edits until the profile save below returns.
      accountEmail.value = main.user.email ?? ''
      accountSubmitted.value = false
      if (data.error && data.error.name === 'AuthApiError') {
        return toast.error(t('email-already-taken'))
      }
      if (data.error) {
        return toast.error(t('something-went-wrong-try-again-later'))
      }
      toast.success(t('confirm-new-email-sent'), {
        duration: 10000,
      })
      // public.users.email follows the auth email; it syncs once the change is confirmed.
    }

    const { data: usr, error: dbError } = await capgo
      .from('users')
      .upsert(updateData, { onConflict: 'id' })
      .select()
      .single()

    if (dbError || !usr) {
      accountFormErrors.value = [t('account-error')]
      return
    }
    else {
      toast.success(t('account-updated-succ'))
    }
    main.user = usr
    // Show what was actually saved (e.g. trimmed or normalized values).
    seedAccountForm()
  }
  catch (error) {
    console.error('Account update failed', error)
    toast.error(t('something-went-wrong-try-again-later'))
  }
  finally {
    isLoading.value = false
  }
}

// Native shells have no sidebar profile menu, so sign out stays on this page there.
const isNativeApp = Capacitor.isNativePlatform()

async function logOut() {
  dialogStore.openDialog({
    title: t('are-u-sure'),
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('logout'),
        role: 'danger',
        id: 'confirm-button',
        handler: async () => {
          await main.logout()
          await router.replace('/login')
        },
      },
    ],
  })
  await dialogStore.onDialogDismiss()
}

onMounted(async () => {
  // Auto-redirect to Manage 2FA page if setup2fa query param is present
  if (route.query.setup2fa === 'true') {
    router.replace('/settings/account/manage-2fa?setup2fa=true')
  }
})
</script>

<template>
  <div>
    <div class="flex flex-col h-full pb-8 md:pb-0 max-h-fit grow">
      <form id="update-account" novalidate @submit.prevent="onSubmit">
        <!-- Panel body -->
        <div class="px-4 py-4 space-y-6 sm:px-0 md:py-0">
          <PageHeader
            :title="t('personal-information')"
            :help="t('you-can-change-your-')"
            docs-url="https://capgo.app/docs/webapp/settings/"
          />
          <!-- Picture -->
          <section>
            <div class="flex items-center">
              <div class="mr-4">
                <img
                  v-if="main.user?.image_url" class="object-cover w-20 h-20 d-mask d-mask-squircle" :src="main.user?.image_url"
                  width="80" height="80" alt="User upload"
                >
                <div v-else class="p-6 text-xl bg-gray-700 d-mask d-mask-squircle">
                  <span class="font-medium text-gray-300">
                    {{ acronym }}
                  </span>
                </div>
              </div>
              <button id="change-org-pic" type="button" class="d-btn d-btn-outline" @click="presentActionSheet">
                {{ t('change') }}
              </button>
            </div>
          </section>

          <!-- Personal Info -->
          <section>
            <div class="mt-5 space-y-4 sm:flex sm:items-center sm:space-y-0 sm:space-x-4">
              <div class="sm:w-1/2">
                <FormField
                  v-model="firstName"
                  type="text"
                  name="first_name"
                  autocomplete="given-name"
                  :prefix-icon="IconName"
                  :disabled="isLoading"
                  :errors="firstNameErrors"
                  :submitted="accountSubmitted"
                  enterkeyhint="next"
                  :autofocus="!isNativeApp"
                  :label="t('first-name')"
                />
              </div>
              <div class="sm:w-1/2">
                <FormField
                  v-model="lastName"
                  type="text"
                  name="last_name"
                  autocomplete="family-name"
                  :prefix-icon="IconName"
                  :disabled="isLoading"
                  enterkeyhint="next"
                  :errors="lastNameErrors"
                  :submitted="accountSubmitted"
                  :label="t('last-name')"
                />
              </div>
            </div>
            <div class="mt-5 space-y-4 sm:flex sm:items-center sm:space-y-0 sm:space-x-4">
              <div class="sm:w-1/2">
                <FormField
                  v-model="accountEmail"
                  type="email"
                  name="email"
                  :prefix-icon="IconEmail"
                  :disabled="isLoading"
                  enterkeyhint="next"
                  :errors="accountEmailErrors"
                  :submitted="accountSubmitted"
                  :label="t('email')"
                />
              </div>
              <div class="sm:w-1/2">
                <FormField
                  v-model="country"
                  type="text"
                  name="country"
                  :prefix-icon="IconFlag"
                  :disabled="isLoading"
                  enterkeyhint="send"
                  :errors="countryErrors"
                  :submitted="accountSubmitted"
                  :label="t('country')"
                />
              </div>
            </div>
            <div class="mt-5 space-y-4 sm:flex sm:items-center sm:space-y-0 sm:space-x-4">
              <div class="sm:w-1/2">
                <FormField
                  v-model="discordUsername"
                  type="text"
                  name="discord_username"
                  autocomplete="off"
                  :disabled="isLoading"
                  :errors="discordUsernameErrors"
                  :submitted="accountSubmitted"
                  enterkeyhint="next"
                  :label="t('discord-username')"
                  :help="t('discord-username-help')"
                />
              </div>
              <div class="sm:w-1/2">
                <FormField
                  type="text"
                  name="github_username"
                  :model-value="githubUsername"
                  autocomplete="off"
                  :disabled="isLoading"
                  readonly
                  enterkeyhint="send"
                  :label="t('github-username')"
                  :help="t('github-username-help')"
                  :placeholder="t('github-username-select')"
                  @click="openGitHubProfileDialog"
                  @keydown.enter.prevent="openGitHubProfileDialog"
                />
              </div>
            </div>
            <ul v-if="accountFormErrors.length" role="alert" class="mb-1.5">
              <li v-for="e in accountFormErrors" :key="e" class="text-xs text-red-600 dark:text-red-400">
                {{ e }}
              </li>
            </ul>
          </section>
          <h3 class="mt-2 mb-5 text-2xl font-bold dark:text-white text-slate-800">
            {{ t('settings') }}
          </h3>
          <!-- Language Info -->
          <section class="flex flex-col md:flex-row md:items-center items-left">
            <p class="">
              {{ t('language') }}:
            </p>
            <div class="md:ml-6">
              <LangSelector placement="bottom" />
            </div>
          </section>

          <section class="flex flex-col gap-2 md:flex-row md:items-start items-left">
            <div class="md:w-48">
              <p class="dark:text-white text-slate-800">
                {{ t('date-number-format') }}:
              </p>
              <p class="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {{ t('date-number-format-help') }}
              </p>
            </div>
            <div class="md:ml-6 md:min-w-96">
              <select
                id="account-format-locale"
                v-model="formatLocaleValue"
                name="format_locale"
                class="d-select w-full"
                :disabled="isLoading"
                :aria-label="t('date-number-format')"
              >
                <option v-for="option in formatLocaleOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
            </div>
          </section>

          <div class="flex flex-col md:flex-row md:items-center items-left">
            <p class="dark:text-white text-slate-800">
              {{ t('account-id') }}:
            </p>
            <div class="md:ml-6">
              <button type="button" class="d-btn d-btn-outline" @click.prevent="copyAccountId()">
                {{ t('copy-account-id') }}
              </button>
            </div>
          </div>
          <div class="flex mb-3 text-xs font-semibold uppercase dark:text-white text-slate-400">
            <IconVersion /> <span class="pl-2"> {{ version }}</span>
          </div>
          <!-- Panel footer -->
          <footer class="flex flex-wrap gap-3">
            <button type="submit" class="d-btn d-btn-primary min-w-20" :disabled="isLoading">
              <Spinner v-if="isLoading" size="w-4 h-4" color="fill-gray-100 text-gray-200 dark:text-gray-600" />
              <span v-else>{{ t('save') }}</span>
            </button>
            <button v-if="isNativeApp" type="button" class="d-btn d-btn-outline" data-test="account-sign-out" :disabled="isLoading" @click="logOut()">
              {{ t('sign-out') }}
            </button>
          </footer>
        </div>
      </form>
    </div>

    <!-- Danger zone -->
    <section
      data-test="account-danger-zone"
      class="mt-6 bg-white border border-red-300 shadow-sm md:rounded-xl dark:bg-slate-800/60 dark:border-red-500/40"
      aria-labelledby="account-danger-zone-title"
    >
      <header class="px-6 pt-5 pb-4 border-b border-red-200 dark:border-red-500/30">
        <h3 id="account-danger-zone-title" class="text-lg font-semibold text-red-600 dark:text-red-400">
          {{ t('danger-zone') }}
        </h3>
        <p class="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {{ t('danger-zone-description') }}
        </p>
      </header>
      <div class="flex flex-col gap-4 px-6 py-5 md:flex-row md:items-center md:justify-between">
        <div class="min-w-0">
          <p class="font-medium text-slate-800 dark:text-white">
            {{ t('delete-account') }}
          </p>
          <p class="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {{ t('delete-account-danger-description') }}
          </p>
        </div>
        <button
          type="button"
          class="d-btn d-btn-error shrink-0"
          :disabled="isPreparingDelete"
          :aria-busy="isPreparingDelete ? 'true' : 'false'"
          @click="deleteAccount()"
        >
          <Spinner v-if="isPreparingDelete" inline class="size-4" aria-hidden="true" />
          {{ t('delete-account') }}
        </button>
      </div>
    </section>

    <!-- Teleport for Organization Deletion Warning -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === 'delete-account-warning-orgs'" to="#dialog-v2-content" defer>
      <div class="p-4 mt-4 border border-red-200 rounded-lg bg-red-50 dark:border-red-800 dark:bg-red-900/20">
        <h4 class="mb-3 font-semibold text-red-800 dark:text-red-200">
          {{ t('organizations-to-be-deleted') }}:
        </h4>
        <ul class="space-y-2">
          <li v-for="orgName in organizationsToDelete" :key="orgName" class="flex items-center text-red-700 dark:text-red-300">
            <span class="w-2 h-2 mr-3 bg-red-500 rounded-full" />
            <span class="font-medium">{{ orgName }}</span>
          </li>
        </ul>
      </div>
    </Teleport>

    <!-- Teleport for Paid Subscriptions Warning -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === 'delete-account-warning-paid'" to="#dialog-v2-content" defer>
      <div class="p-4 mt-4 border border-orange-200 rounded-lg bg-orange-50 dark:border-orange-800 dark:bg-orange-900/20">
        <h4 class="mb-3 font-semibold text-orange-800 dark:text-orange-200">
          {{ t('paid-subscriptions-to-cancel') }}:
        </h4>
        <ul class="space-y-3">
          <li v-for="org in paidOrganizationsToDelete" :key="org.name" class="flex items-center justify-between text-orange-700 dark:text-orange-300">
            <div class="flex items-center">
              <span class="w-2 h-2 mr-3 bg-orange-500 rounded-full" />
              <span class="font-medium">{{ org.name }}</span>
            </div>
            <span class="px-2 py-1 text-sm bg-orange-100 rounded-full dark:bg-orange-800">
              {{ org.planName }}
            </span>
          </li>
        </ul>
      </div>
    </Teleport>

    <!-- Teleport for Final Account Deletion Warning -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === 'delete-account-confirm'" to="#dialog-v2-content" defer>
      <div class="text-base text-gray-500 dark:text-gray-400">
        <p class="mb-4">
          {{ t('delete-account-irreversible') }}
        </p>
        <p class="font-medium text-gray-700 dark:text-gray-300">
          {{ t('delete-account-after-30-days') }}
        </p>
        <div class="mt-6">
          <label for="delete-account-password" class="block mb-2 text-sm font-medium text-gray-700 dark:text-gray-300">
            {{ t('current-password') }}
          </label>
          <input
            id="delete-account-password"
            v-model="deleteAccountPassword"
            type="password"
            :placeholder="t('password-placeholder')"
            :aria-label="t('current-password')"
            class="w-full p-3 border border-gray-300 rounded-lg dark:text-white dark:bg-gray-800 dark:border-gray-600"
            autocomplete="current-password"
            @keydown.enter="$event.preventDefault()"
          >
        </div>
        <div v-if="captchaKey" class="mt-4">
          <label class="block mb-2 text-sm font-medium text-gray-700 dark:text-gray-300">
            {{ t('captcha') }}
          </label>
          <VueTurnstile
            ref="deleteAccountCaptchaRef"
            v-model="deleteAccountCaptchaToken"
            size="flexible"
            :site-key="captchaKey"
          />
        </div>
      </div>
    </Teleport>

    <GitHubProfileDialog ref="githubDialog" dialog-id="github-profile" />
  </div>
</template>

<route lang="yaml">
  meta:
    layout: settings
      </route>
