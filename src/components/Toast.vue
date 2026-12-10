<script setup lang="ts">
import { Toaster } from 'vue-sonner'
import 'vue-sonner/style.css'

// Start toasts below the 56px top Navbar on both mobile web and Capacitor native.
// Sonner automatically adds max(env(safe-area-inset-top), 0px) to mobileOffset.top.
const mobileOffset = { top: '60px', left: '12px', right: '12px' }
</script>

<template>
  <Toaster
    rich-colors close-button close-button-position="top-right" position="top-right"
    data-test="toast"
    theme="light"
    :mobile-offset="mobileOffset"
  />
</template>
