<script setup lang="ts">
import { Toaster } from 'vue-sonner'
import { isNativeChromeEnabled } from '~/composables/useNativeChrome'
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
  />
</template>
