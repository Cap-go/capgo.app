<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { authSecondaryButtonClass } from '~/components/auth/pageStyles'
import IconGitHub from '~/icons/brands/github.svg?component'

defineProps<{
  disabled?: boolean
  dataTest: string
}>()

defineEmits<{
  click: []
}>()

const { t } = useI18n()
</script>

<template>
  <button
    type="button"
    :data-test="dataTest"
    :disabled="disabled"
    :class="authSecondaryButtonClass"
    class="gap-2"
    @click="$emit('click')"
  >
    <IconGitHub class="h-5 w-5 shrink-0" aria-hidden="true" />
    <span>{{ t('continue-with-github') }}</span>
  </button>
</template>
