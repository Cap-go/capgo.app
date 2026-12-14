<script setup lang="ts">
import { Toaster } from 'vue-sonner'
import { isNativeChromeEnabled } from '~/composables/useNativeChrome'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import IconAlertTriangle from '~/icons/alert-triangle.svg?component'
import IconCheckCircle from '~/icons/check-circle.svg?component'
import IconInfo from '~/icons/info.svg?component'
import IconX from '~/icons/x.svg?component'
import 'vue-sonner/style.css'

// Start toasts below the 56px top Navbar on both mobile web and Capacitor native.
// Sonner automatically adds max(env(safe-area-inset-top), 0px) to mobileOffset.top
// (<= 600px), but uses offset verbatim above 600px, so native tablets / landscape
// phones also clear the safe area + Navbar.
const mobileOffset = { top: '60px', left: '12px', right: '12px' }
const desktopOffset = isNativeChromeEnabled
  ? { top: 'calc(env(safe-area-inset-top, 0px) + 60px)', right: 'calc(env(safe-area-inset-right, 0px) + 16px)' }
  : undefined
</script>

<template>
  <Toaster
    rich-colors close-button close-button-position="top-right" position="top-right"
    data-test="toast"
    theme="light"
    :offset="desktopOffset"
    :mobile-offset="mobileOffset"
  >
    <template #success-icon>
      <IconCheckCircle class="size-5" />
    </template>
    <template #error-icon>
      <IconAlertCircle class="size-5" />
    </template>
    <template #warning-icon>
      <IconAlertTriangle class="size-5" />
    </template>
    <template #info-icon>
      <IconInfo class="size-5" />
    </template>
    <template #close-icon>
      <IconX class="size-4" />
    </template>
    <template #loading-icon>
      <Spinner inline class="size-5" />
    </template>
  </Toaster>
</template>
