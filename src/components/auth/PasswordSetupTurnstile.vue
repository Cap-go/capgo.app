<script setup lang="ts">
import type { PasswordSetupRecovery } from '~/composables/usePasswordSetupRecovery'
import VueTurnstile from '~/components/VueTurnstile.vue'

withDefaults(defineProps<{
  recovery: PasswordSetupRecovery
  show?: boolean
}>(), {
  show: true,
})
</script>

<template>
  <div v-if="show && recovery.captchaKey.value && !recovery.useCaptchaFallback()" class="overflow-hidden">
    <VueTurnstile
      :ref="recovery.bindCaptchaComponent"
      :model-value="recovery.turnstileToken.value"
      size="flexible"
      :site-key="recovery.captchaKey.value"
      @update:model-value="recovery.setTurnstileToken"
      @expired="recovery.resetCaptchaWidget()"
      @error="recovery.handleCaptchaUnavailable('Turnstile error', $event)"
      @unsupported="recovery.handleCaptchaUnavailable('Turnstile unsupported')"
    />
  </div>
</template>
