<script setup lang="ts">
import type { Json } from '~/types/database.types'
import { computed, onBeforeUnmount, ref, toRaw, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { getLocalConfig } from '~/services/console'
import { setUser } from '~/services/posthog'
import { replaceUserOnboardingWithRetry, serializeUserOnboardingWrite } from '~/services/userOnboardingWriteQueue'
import { useMainStore } from '~/stores/main'
import { allowsBlankOnboardingLastName, readOnboardingCompanyName } from '~/utils/onboardingProfile'

const props = defineProps<{ disabled?: boolean, initial?: boolean, fastMode?: boolean }>()
const emit = defineEmits<{
  fieldInput: [field: 'first_name' | 'last_name' | 'company_name', value: string]
  saved: []
  saveFailed: []
}>()

const main = useMainStore()
const { t } = useI18n()
const inputId = useId()
const firstName = ref(main.user?.first_name ?? '')
const lastName = ref(main.user?.last_name ?? '')
const companyName = ref(readOnboardingCompanyName(main.user?.onboarding))
const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'qq.com',
  '163.com',
  '126.com',
])

const fastProfileMode = computed(() => Boolean(props.initial && (props.fastMode || allowsBlankOnboardingLastName(main.user)) && !main.user?.last_name?.trim()))
const needsProfileName = computed(() => props.initial || !main.user?.first_name?.trim() || (!fastProfileMode.value && !main.user?.last_name?.trim()))
const companyNameTooShort = computed(() => props.initial && companyName.value.trim().length > 0 && companyName.value.trim().length < 3)
const isValid = computed(() => {
  if (!main.user?.id)
    return false
  if (fastProfileMode.value) {
    const trimmedCompany = companyName.value.trim()
    return !!firstName.value.trim() && (trimmedCompany.length === 0 || (trimmedCompany.length >= 3 && trimmedCompany.length <= 80))
  }
  return (!needsProfileName.value || (!!firstName.value.trim() && !!lastName.value.trim()))
    && (!props.initial || (companyName.value.trim().length >= 3 && companyName.value.trim().length <= 80))
})

function deriveWorkspaceName(resolvedFirst: string): string {
  const email = main.user?.email?.trim().toLowerCase() ?? ''
  const atIndex = email.indexOf('@')
  if (atIndex > 0) {
    const domain = email.slice(atIndex + 1)
    if (domain && !FREE_EMAIL_DOMAINS.has(domain)) {
      const stem = domain.split('.')[0]?.replace(/[-_]+/g, ' ').trim() ?? ''
      if (stem.length >= 3) {
        const titled = stem.replace(/\b\w/g, ch => ch.toUpperCase())
        return titled.slice(0, 80)
      }
    }
  }
  const base = resolvedFirst.trim() || 'My'
  const candidate = `${base}'s Workspace`
  return candidate.length >= 3 ? candidate.slice(0, 80) : 'My Workspace'
}
let draftGeneration = 0
let draftTimer: ReturnType<typeof setTimeout> | undefined
let draftUserId = main.user?.id
let draftAuthGeneration = main.authGeneration
const edited = { first_name: false, last_name: false, company_name: false }

function onboardingObject(value: Json): { [key: string]: Json | undefined } {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function resolveFastDraftFullName(
  draftFirst: string | undefined,
  draftLast: string | undefined,
  fallbackFirst: string,
): string {
  if (draftFirst === undefined)
    return fallbackFirst
  const trimmedLast = draftLast?.trim() ?? ''
  if (trimmedLast)
    return `${draftFirst.trim()} ${trimmedLast}`.trim()
  return draftFirst
}

let lastReconciledOnboarding: Json | undefined

watch(() => [main.user, main.authGeneration] as const, ([user, authGeneration]) => {
  if (draftUserId !== user?.id || draftAuthGeneration !== authGeneration) {
    clearTimeout(draftTimer)
    draftTimer = undefined
    edited.first_name = edited.last_name = edited.company_name = false
    lastReconciledOnboarding = undefined
    draftUserId = user?.id
    draftAuthGeneration = authGeneration
  }
  else if (
    fastProfileMode.value
    && lastReconciledOnboarding !== undefined
    && toRaw(user?.onboarding) === toRaw(lastReconciledOnboarding)
  ) {
    lastReconciledOnboarding = undefined
    return
  }
  lastReconciledOnboarding = undefined
  const draft = onboardingObject(onboardingObject(user?.onboarding ?? {}).profile_draft ?? {})
  const draftFirst = typeof draft.first_name === 'string' ? draft.first_name : undefined
  const draftLast = typeof draft.last_name === 'string' ? draft.last_name : undefined
  if (fastProfileMode.value) {
    if (!edited.first_name)
      firstName.value = resolveFastDraftFullName(draftFirst, draftLast, user?.first_name ?? '')
    if (!edited.last_name)
      lastName.value = ''
  }
  else {
    if (!edited.first_name)
      firstName.value = draftFirst ?? user?.first_name ?? ''
    if (!edited.last_name)
      lastName.value = draftLast ?? user?.last_name ?? ''
  }
  if (!edited.company_name)
    companyName.value = typeof draft.company_name === 'string' ? draft.company_name : readOnboardingCompanyName(user?.onboarding)
}, { immediate: true })

async function persistDraft() {
  const userId = draftUserId
  const authGeneration = draftAuthGeneration
  if (!userId || main.user?.id !== userId || main.authGeneration !== authGeneration || !needsProfileName.value)
    return
  const generation = draftGeneration
  const profileDraft = {
    first_name: firstName.value,
    last_name: lastName.value,
    ...(props.initial ? { company_name: companyName.value } : {}),
  }
  const isCurrentUser = () => generation === draftGeneration && main.user?.id === userId && main.authGeneration === authGeneration
  try {
    await serializeUserOnboardingWrite(userId, async () => {
      if (!isCurrentUser() || !needsProfileName.value)
        return
      const result = await replaceUserOnboardingWithRetry(
        userId,
        main.user!.onboarding,
        current => ({ ...onboardingObject(current), profile_draft: profileDraft }),
        () => isCurrentUser() && needsProfileName.value,
      )
      if (result.status === 'persisted' && isCurrentUser())
        main.user = { ...main.user!, onboarding: result.onboarding }
      if (result.status === 'error')
        throw result.error
      if (result.status === 'conflict')
        throw new Error('onboarding_profile_draft_conflict')
    })
  }
  catch {
    console.warn('Cannot persist onboarding profile draft')
  }
}

function fieldInput(field: 'first_name' | 'last_name' | 'company_name', value: string) {
  edited[field] = true
  if (field === 'first_name')
    firstName.value = value
  else if (field === 'last_name')
    lastName.value = value
  else
    companyName.value = value
  emit('fieldInput', field, value)
  clearTimeout(draftTimer)
  draftTimer = setTimeout(() => {
    draftTimer = undefined
    void persistDraft()
  }, 500)
}

onBeforeUnmount(() => {
  if (draftTimer !== undefined) {
    clearTimeout(draftTimer)
    void persistDraft()
  }
})

/**
 * Clears the unfinished draft. A finished profile passes its `names` and `complete`, so the names,
 * the cleared draft and the completion are saved in one write. If it fails, nothing is saved and
 * the form keeps what the user typed.
 */
async function resetDraft(savedCompanyName?: string, options?: { fastMode?: boolean, names?: { first_name: string, last_name: string }, complete?: (onboarding: Json) => Json }) {
  const userId = main.user?.id
  const authGeneration = main.authGeneration
  if (!userId)
    return false
  try {
    return await serializeUserOnboardingWrite(userId, async () => {
      const isCurrentUser = () => main.user?.id === userId && main.authGeneration === authGeneration
      if (!isCurrentUser())
        return false
      const result = await replaceUserOnboardingWithRetry(userId, main.user!.onboarding, (current) => {
        const onboarding = { ...onboardingObject(current) }
        delete onboarding.profile_draft
        delete onboarding.profile_completed_at
        if (options?.fastMode)
          onboarding.profile_fast_mode = true
        else
          delete onboarding.profile_fast_mode
        if (savedCompanyName !== undefined)
          onboarding.org_name = savedCompanyName
        return options?.complete ? options.complete(onboarding) : onboarding
      }, isCurrentUser, undefined, options?.names)
      if (result.status === 'error')
        throw result.error
      if (result.status !== 'persisted' || !isCurrentUser())
        return false
      // Before the next queued write, so a draft autosave waiting behind this one is dropped.
      draftGeneration++
      lastReconciledOnboarding = undefined
      clearTimeout(draftTimer)
      draftTimer = undefined
      edited.first_name = edited.last_name = edited.company_name = false
      main.user = { ...main.user!, ...(options?.names ? result.names : {}), onboarding: result.onboarding }
      firstName.value = main.user.first_name ?? ''
      lastName.value = main.user.last_name ?? ''
      companyName.value = savedCompanyName ?? readOnboardingCompanyName(result.onboarding)
      return true
    })
  }
  catch (error) {
    console.warn('Cannot reset onboarding profile draft', error)
    return false
  }
}

async function persistResolvedDraft(
  userId: string,
  authGeneration: number,
  profileDraft: { first_name: string, last_name: string, company_name?: string },
): Promise<boolean> {
  try {
    return await serializeUserOnboardingWrite(userId, async () => {
      const isCurrentUser = () => main.user?.id === userId && main.authGeneration === authGeneration
      if (!isCurrentUser())
        return false
      const result = await replaceUserOnboardingWithRetry(
        userId,
        main.user!.onboarding,
        current => ({ ...onboardingObject(current), profile_draft: profileDraft }),
        isCurrentUser,
      )
      if (result.status !== 'persisted' || !isCurrentUser())
        return false
      const keepFirst = firstName.value
      const keepLast = lastName.value
      const keepCompany = companyName.value
      lastReconciledOnboarding = toRaw(result.onboarding)
      main.user = { ...main.user!, onboarding: result.onboarding }
      firstName.value = keepFirst
      lastName.value = keepLast
      companyName.value = keepCompany
      return true
    })
  }
  catch (error) {
    console.warn('Cannot reconcile onboarding profile draft', error)
    return false
  }
}

/** `complete` adds the caller's own marks to the saved onboarding, in the same write. */
async function save(complete?: (onboarding: Json) => Json) {
  if (!isValid.value || !main.user)
    return false
  if (!needsProfileName.value)
    return true

  try {
    const userId = main.user.id
    const authGeneration = main.authGeneration
    const wasFastProfile = fastProfileMode.value
    let resolvedFirst = firstName.value.trim()
    let resolvedLast = wasFastProfile ? '' : lastName.value.trim()
    if (wasFastProfile && !resolvedLast) {
      const parts = resolvedFirst.split(/\s+/).filter(Boolean)
      if (parts.length > 1) {
        resolvedFirst = parts[0]!
        resolvedLast = parts.slice(1).join(' ')
      }
    }
    let resolvedCompany: string | undefined
    if (props.initial) {
      const fallbackCompany = wasFastProfile ? deriveWorkspaceName(resolvedFirst) : ''
      resolvedCompany = companyName.value.trim() || fallbackCompany
    }
    const needsDraftReconcile = wasFastProfile && (
      resolvedFirst !== firstName.value.trim()
      || resolvedLast !== lastName.value.trim()
      || (props.initial && (resolvedCompany ?? '') !== companyName.value.trim())
    )
    if (needsDraftReconcile) {
      clearTimeout(draftTimer)
      draftTimer = undefined
      draftGeneration++
      const reconciled = await persistResolvedDraft(userId, authGeneration, {
        first_name: resolvedFirst,
        last_name: resolvedLast,
        ...(props.initial ? { company_name: resolvedCompany ?? '' } : {}),
      })
      if (!reconciled)
        throw new Error('onboarding_profile_draft_reconcile_failed')
    }
    const saved = await resetDraft(resolvedCompany, {
      fastMode: wasFastProfile,
      names: { first_name: resolvedFirst, last_name: resolvedLast },
      complete,
    })
    if (!saved || main.user?.id !== userId || main.authGeneration !== authGeneration)
      throw new Error('onboarding_profile_save_failed')
    try {
      setUser(userId, {
        email: main.user.email,
        first_name: main.user.first_name ?? undefined,
        last_name: main.user.last_name ?? undefined,
        nickname: [main.user.first_name, main.user.last_name].join(' '),
        avatar: main.user.image_url ?? undefined,
      }, getLocalConfig().apiHost)
    }
    catch {
      console.warn('Cannot update onboarding profile analytics')
    }
    emit('saved')
    return true
  }
  catch (error) {
    console.error('Failed to save profile name during onboarding', error)
    emit('saveFailed')
    toast.error(t('account-error'))
    return false
  }
}

defineExpose({ isFastProfileMode: fastProfileMode, isValid, resetDraft, save })
</script>

<template>
  <div v-if="needsProfileName" class="grid gap-4 sm:grid-cols-2">
    <div :class="{ 'sm:col-span-2': fastProfileMode }">
      <label :for="`${inputId}-first-name`" class="text-sm font-medium text-slate-800 dark:text-slate-200">
        {{ fastProfileMode ? t('your-name') : t('first-name') }} <span class="text-red-500" aria-hidden="true">*</span>
      </label>
      <input
        :id="`${inputId}-first-name`"
        :value="firstName"
        type="text"
        :autocomplete="fastProfileMode ? 'name' : 'given-name'"
        required
        :disabled="disabled"
        data-test="onboarding-first-name"
        class="d-input mt-2 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-950 dark:border-white/20 dark:bg-slate-950/90 dark:text-white"
        @input="fieldInput('first_name', ($event.target as HTMLInputElement).value)"
      >
    </div>
    <div v-if="!fastProfileMode">
      <label :for="`${inputId}-last-name`" class="text-sm font-medium text-slate-800 dark:text-slate-200">
        {{ t('last-name') }} <span class="text-red-500" aria-hidden="true">*</span>
      </label>
      <input
        :id="`${inputId}-last-name`"
        :value="lastName"
        type="text"
        autocomplete="family-name"
        required
        :disabled="disabled"
        data-test="onboarding-last-name"
        class="d-input mt-2 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-950 dark:border-white/20 dark:bg-slate-950/90 dark:text-white"
        @input="fieldInput('last_name', ($event.target as HTMLInputElement).value)"
      >
    </div>
    <div v-if="initial" class="sm:col-span-2">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <label :for="`${inputId}-company-name`" class="text-sm font-medium text-slate-800 dark:text-slate-200">
          {{ t('company-name') }} <span v-if="!fastProfileMode" class="text-red-500" aria-hidden="true">*</span>
        </label>
        <span v-if="fastProfileMode" class="text-xs font-normal text-slate-500 dark:text-slate-400">{{ t('optional-field-hint') }}</span>
      </div>
      <input
        :id="`${inputId}-company-name`"
        :value="companyName"
        name="organization"
        type="text"
        autocomplete="organization"
        :minlength="fastProfileMode ? undefined : 3"
        maxlength="80"
        :required="!fastProfileMode"
        :placeholder="fastProfileMode ? t('company-name-auto-placeholder') : undefined"
        :disabled="disabled"
        data-test="onboarding-company-name"
        :aria-invalid="companyNameTooShort || undefined"
        :aria-describedby="companyNameTooShort ? `${inputId}-company-name-hint` : undefined"
        class="d-input mt-2 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-950 dark:border-white/20 dark:bg-slate-950/90 dark:text-white"
        @input="fieldInput('company_name', ($event.target as HTMLInputElement).value)"
      >
      <p v-if="companyNameTooShort" :id="`${inputId}-company-name-hint`" class="mt-1 text-xs text-red-600 dark:text-red-400" data-test="onboarding-company-name-hint">
        {{ t('onboarding-company-name-min-length') }}
      </p>
    </div>
  </div>
</template>
