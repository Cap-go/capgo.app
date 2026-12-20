<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import VueTurnstile from '~/components/VueTurnstile.vue'
import { invokeCapgoApi } from '~/services/capgoApi'
import { useConsole } from '~/services/console'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { sendEvent } from '~/services/tracking'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useOrganizationStore } from '~/stores/organization'
import { resolveInviteNewUserErrorMessage } from '~/utils/invites'
import { safeResetTurnstile } from '~/utils/turnstile'

interface InviteSuccessPayload {
  email: string
  firstName: string
  lastName: string
}

const props = withDefaults(defineProps<{
  analyticsChannel?: string
  inviteKind?: 'generic' | 'technical'
  organizationId?: string
  trackingVersion?: number
}>(), {
  analyticsChannel: 'onboarding-v2',
  inviteKind: 'generic',
  trackingVersion: 2,
})

const emit = defineEmits<{
  success: [payload: InviteSuccessPayload]
}>()

const { t } = useI18n()
const capgo = useConsole()
const organizationStore = useOrganizationStore()
const dialogStore = useDialogV2Store()

const inviteEmail = ref('')
const inviteFirstName = ref('')
const inviteLastName = ref('')
const inviteCaptchaToken = ref('')
const inviteCaptchaElement = ref<InstanceType<typeof VueTurnstile> | null>(null)
const captchaKey = ref(getRuntimeConfig().captchaKey)
const shouldUseCaptcha = computed(() => Boolean(captchaKey.value))
const isInviting = ref(false)
const targetOrganizationId = computed(() => props.organizationId || organizationStore.currentOrganization?.gid || '')
const existingUserInviteRole = 'org_admin'
const newUserInviteRole = 'org_admin'
const emailDialogTitle = computed(() => props.inviteKind === 'technical'
  ? t('onboarding-invite-option-modal-title')
  : t('invite-teammate-modal-title'))
const emailDialogDescription = computed(() => props.inviteKind === 'technical'
  ? t('onboarding-invite-option-dialog-desc')
  : t('invite-teammate-modal-description'))

// Dialog state tracking
const isEmailDialogOpen = ref(false)
const isFullDetailsDialogOpen = ref(false)
let dialogSessionId = 0
let isUnmounted = false

onUnmounted(() => {
  isUnmounted = true
})

const INVITE_RPC_ERROR_KEYS: Record<string, string> = {
  ALREADY_INVITED: 'user-already-invited',
  TOO_RECENT_INVITATION_CANCELATION: 'too-recent-invitation-cancelation',
  CAN_NOT_INVITE_OWNER: 'cannot-invite-owner',
  RBAC_NOT_ENABLED: 'invitation-failed',
  ROLE_NOT_FOUND: 'invitation-failed',
  NO_RIGHTS: 'no-permission',
}

function registerDismissCleanup(sessionId: number) {
  dialogStore.onDialogDismiss().then(() => {
    if (sessionId !== dialogSessionId)
      return
    dialogSessionId += 1
    isEmailDialogOpen.value = false
    isFullDetailsDialogOpen.value = false
    isInviting.value = false
    resetInviteForm()
  })
}

function openDialog() {
  isInviting.value = false
  resetInviteForm()
  showEmailDialog()
}

function showEmailDialog() {
  const sessionId = ++dialogSessionId
  isEmailDialogOpen.value = true
  isFullDetailsDialogOpen.value = false

  dialogStore.openDialog({
    title: emailDialogTitle.value,
    description: emailDialogDescription.value,
    size: 'lg',
    preventAccidentalClose: true,
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        id: 'invite-email-next',
        text: t('button-next'),
        role: 'primary',
        preventClose: true,
        handler: () => handleEmailSubmit(),
      },
    ],
  })

  registerDismissCleanup(sessionId)
}

function showFullDetailsDialog() {
  const sessionId = ++dialogSessionId
  isEmailDialogOpen.value = false
  isFullDetailsDialogOpen.value = true

  dialogStore.openDialog({
    title: t('invite-new-user-dialog-header'),
    description: t('invite-new-user-dialog-description'),
    size: 'lg',
    preventAccidentalClose: true,
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        id: 'invite-full-send',
        text: t('send-invitation'),
        role: 'primary',
        preventClose: true,
        handler: () => handleFullDetailsSubmit(),
      },
    ],
  })

  // Disable button initially since captcha won't be ready
  updateFullDetailsButton()

  registerDismissCleanup(sessionId)
}

function updateEmailDialogButton(loading: boolean) {
  const buttons = dialogStore.dialogOptions?.buttons
  if (!buttons)
    return
  const submitButton = buttons.find(button => button.id === 'invite-email-next')
  if (!submitButton)
    return
  submitButton.disabled = loading
  submitButton.text = loading
    ? t('checking')
    : t('button-next')
}

function updateFullDetailsButton() {
  const buttons = dialogStore.dialogOptions?.buttons
  if (!buttons)
    return
  const submitButton = buttons.find(button => button.id === 'invite-full-send')
  if (!submitButton)
    return
  const captchaNotReady = shouldUseCaptcha.value && !inviteCaptchaToken.value
  submitButton.disabled = isInviting.value || dialogStore.pendingDialogAction || captchaNotReady
  submitButton.text = isInviting.value
    ? t('sending-invitation')
    : t('send-invitation')
}

function validateEmail(email: string) {
  return /^[^\s@]+@[^\s@][^\s.@]*\.[^\s@]+$/.test(email.toLowerCase())
}

function resetInviteForm() {
  inviteEmail.value = ''
  inviteFirstName.value = ''
  inviteLastName.value = ''
  if (shouldUseCaptcha.value) {
    inviteCaptchaToken.value = ''
    safeResetTurnstile(inviteCaptchaElement.value)
  }
}

function recordCompletedInvite(payload: InviteSuccessPayload, orgId: string) {
  if (!isUnmounted && orgId === targetOrganizationId.value)
    emit('success', payload)
  if (orgId) {
    sendEvent({
      channel: props.analyticsChannel,
      event: `onboarding-step-invite-teammate`,
      org_id: orgId,
      tracking_version: props.trackingVersion,
    }).catch(() => {})
  }
}

function completeInviteSuccess(payload: InviteSuccessPayload, orgId: string, sessionId: number) {
  if (sessionId === dialogSessionId) {
    isInviting.value = false
    dialogSessionId += 1
    resetInviteForm()
    dialogStore.closeDialog()
    isEmailDialogOpen.value = false
    isFullDetailsDialogOpen.value = false
  }
  recordCompletedInvite(payload, orgId)
}

async function handleEmailSubmit() {
  if (isInviting.value)
    return

  const email = inviteEmail.value.trim().toLowerCase()

  if (!email) {
    toast.error(t('missing-email'))
    return
  }

  if (!validateEmail(email)) {
    toast.error(t('invalid-email'))
    return
  }

  const orgId = targetOrganizationId.value
  if (!orgId) {
    toast.error(t('organization-not-found'))
    return
  }

  const sessionId = dialogSessionId
  isInviting.value = true
  updateEmailDialogButton(true)

  try {
    let data: string | null = null
    let error: unknown = null

    const result = await capgo.rpc('invite_user_to_org_rbac', {
      email,
      org_id: orgId,
      role_name: existingUserInviteRole,
    })
    data = result.data
    error = result.error

    if (!error && data === 'OK') {
      toast.success(t('org-invited-user'))
      completeInviteSuccess({
        email,
        firstName: '',
        lastName: '',
      }, orgId, sessionId)
      return
    }

    if (sessionId !== dialogSessionId)
      return

    if (error) {
      console.error('Error inviting user:', error)
      toast.error(t('error-inviting-user'))
      return
    }

    if (!data) {
      toast.error(t('invitation-failed'))
      return
    }

    if (data === 'NO_EMAIL') {
      // User doesn't exist, show full details dialog
      if (!captchaKey.value) {
        toast.error(t('captcha-not-available'))
        return
      }
      showFullDetailsDialog()
      return
    }

    const errorKey = INVITE_RPC_ERROR_KEYS[data]
    toast.error(errorKey ? t(errorKey) : `${t('unexpected-invitation-response')}: ${data}`)
  }
  catch (err) {
    if (sessionId !== dialogSessionId)
      return
    console.error('Error inviting user:', err)
    toast.error(t('error-inviting-user'))
  }
  finally {
    if (sessionId === dialogSessionId) {
      isInviting.value = false
      updateEmailDialogButton(false)
    }
    else if (isFullDetailsDialogOpen.value) {
      isInviting.value = false
    }
  }
}

function validateFullDetailsInput() {
  const email = inviteEmail.value.trim().toLowerCase()
  const firstName = inviteFirstName.value.trim()
  const lastName = inviteLastName.value.trim()

  if (!firstName) {
    toast.error(t('first-name-required'))
    return null
  }
  if (!lastName) {
    toast.error(t('last-name-required'))
    return null
  }
  if (shouldUseCaptcha.value && !inviteCaptchaToken.value) {
    toast.error(t('captcha-required'))
    return null
  }

  const orgId = targetOrganizationId.value
  if (!orgId) {
    toast.error(t('organization-not-found'))
    return null
  }

  return { email, firstName, lastName, orgId }
}

function finalizeFullDetailsSubmit(sessionId: number) {
  if (sessionId !== dialogSessionId)
    return
  isInviting.value = false
  if (shouldUseCaptcha.value)
    safeResetTurnstile(inviteCaptchaElement.value)
  inviteCaptchaToken.value = ''
  if (isFullDetailsDialogOpen.value)
    updateFullDetailsButton()
}

async function handleFullDetailsSubmit() {
  if (isInviting.value)
    return

  const input = validateFullDetailsInput()
  if (!input)
    return

  const sessionId = dialogSessionId
  isInviting.value = true

  try {
    const { error } = await invokeCapgoApi('private/invite_new_user_to_org', {
      body: {
        email: input.email,
        org_id: input.orgId,
        invite_type: newUserInviteRole,
        captcha_token: shouldUseCaptcha.value ? inviteCaptchaToken.value : undefined,
        first_name: input.firstName,
        last_name: input.lastName,
      },
    })

    if (!error) {
      toast.success(t('org-invited-user'))
      completeInviteSuccess({
        email: input.email,
        firstName: input.firstName,
        lastName: input.lastName,
      }, input.orgId, sessionId)
      return
    }

    if (sessionId !== dialogSessionId)
      return

    console.error('Invite new user failed', error)
    const errorMessage = await resolveInviteNewUserErrorMessage(error, t, {
      cancelledFallback: 'An invitation was cancelled recently. Please wait a bit longer.',
    })
    if (sessionId === dialogSessionId)
      toast.error(errorMessage ?? t('invitation-failed'))
  }
  catch (err) {
    if (sessionId === dialogSessionId) {
      console.error('Invite new user failed', err)
      toast.error(t('invitation-failed'))
    }
  }
  finally {
    finalizeFullDetailsSubmit(sessionId)
  }
}

watch([isInviting, isFullDetailsDialogOpen, inviteCaptchaToken], ([_loading, open]) => {
  if (!open)
    return
  updateFullDetailsButton()
}, { immediate: true })

watch(() => dialogStore.pendingDialogAction, (pending) => {
  if (!pending && isFullDetailsDialogOpen.value && dialogStore.showDialog)
    updateFullDetailsButton()
}, { flush: 'sync' })

defineExpose({
  openDialog,
})
</script>

<template>
  <!-- Step 1: Email input dialog -->
  <Teleport v-if="dialogStore.showDialog && isEmailDialogOpen" to="#dialog-v2-content" defer>
    <form @submit.prevent="handleEmailSubmit">
      <div>
        <label for="invite-email" class="block mb-1 text-sm font-medium text-gray-700 dark:text-gray-200">
          {{ t('email') }}
        </label>
        <input
          id="invite-email"
          v-model="inviteEmail"
          type="email"
          autocomplete="email"
          class="block py-2 px-3 w-full text-sm rounded-md border border-gray-300 shadow-sm dark:text-gray-100 dark:border-gray-700 dark:bg-slate-900 focus:ring-muted-blue-500 focus:border-muted-blue-500"
          placeholder="teammate@email.com"
          required
        >
      </div>
      <button type="submit" class="hidden" tabindex="-1" aria-hidden="true" />
    </form>
  </Teleport>

  <!-- Step 2: Full details dialog (name + captcha) -->
  <Teleport v-if="dialogStore.showDialog && isFullDetailsDialogOpen" to="#dialog-v2-content" defer>
    <form class="grid gap-4" @submit.prevent="handleFullDetailsSubmit">
      <!-- Email (not editable) -->
      <div>
        <label for="invite-email-readonly" class="block mb-1 text-sm font-medium text-gray-700 dark:text-gray-200">
          {{ t('email') }}
        </label>
        <input
          id="invite-email-readonly"
          v-model="inviteEmail"
          type="email"
          disabled
          class="block py-2 px-3 w-full text-sm rounded-md border border-gray-300 shadow-sm cursor-not-allowed bg-gray-100 dark:text-gray-100 dark:border-gray-700 dark:bg-gray-700"
        >
      </div>
      <div class="grid gap-4 sm:grid-cols-2">
        <div>
          <label for="invite-first-name" class="block mb-1 text-sm font-medium text-gray-700 dark:text-gray-200">
            {{ t('first-name') }}
          </label>
          <input
            id="invite-first-name"
            v-model="inviteFirstName"
            type="text"
            autocomplete="given-name"
            class="block py-2 px-3 w-full text-sm rounded-md border border-gray-300 shadow-sm dark:text-gray-100 dark:border-gray-700 dark:bg-slate-900 focus:ring-muted-blue-500 focus:border-muted-blue-500"
            placeholder="Jane"
            required
          >
        </div>
        <div>
          <label for="invite-last-name" class="block mb-1 text-sm font-medium text-gray-700 dark:text-gray-200">
            {{ t('last-name') }}
          </label>
          <input
            id="invite-last-name"
            v-model="inviteLastName"
            type="text"
            autocomplete="family-name"
            class="block py-2 px-3 w-full text-sm rounded-md border border-gray-300 shadow-sm dark:text-gray-100 dark:border-gray-700 dark:bg-slate-900 focus:ring-muted-blue-500 focus:border-muted-blue-500"
            placeholder="Doe"
            required
          >
        </div>
      </div>
      <template v-if="shouldUseCaptcha">
        <div>
          <VueTurnstile
            id="invite-captcha"
            ref="inviteCaptchaElement"
            v-model="inviteCaptchaToken"
            size="flexible"
            :site-key="captchaKey!"
          />
        </div>
      </template>
      <p class="text-sm text-gray-500 dark:text-gray-400">
        {{ t('invite-new-user-dialog-helper') }}
      </p>
      <button type="submit" class="hidden" tabindex="-1" aria-hidden="true" />
    </form>
  </Teleport>
</template>
