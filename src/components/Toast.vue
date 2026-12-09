<script setup lang="ts">
import { Toaster } from 'vue-sonner'
import { isNativeChromeEnabled } from '~/composables/useNativeChrome'
import 'vue-sonner/style.css'

// Start toasts below the top bar so their close button stays reachable on mobile.
// Sonner automatically adds max(env(safe-area-inset-top), 0px) to mobileOffset.top,
// so on mobile web 60px clears the 56px sticky Navbar cleanly without doubling the inset.
const mobileOffset = isNativeChromeEnabled
  ? { top: 'calc(var(--cap-native-navigation-top, 0px) - env(safe-area-inset-top, 0px) + 8px)', left: '12px', right: '12px' }
  : { top: '60px', left: '12px', right: '12px' }
</script>

<template>
  <Toaster
    rich-colors close-button close-button-position="top-right" position="top-right"
    data-test="toast"
    theme="light"
    :mobile-offset="mobileOffset"
  />
</template>
