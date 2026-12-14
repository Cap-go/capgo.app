<script setup lang="ts">
import IconAppWindow from '~/icons/app-window.svg?component'
import IconGlobe from '~/icons/globe.svg?component'
</script>

<template>
  <span class="relative inline-flex items-center justify-center" aria-hidden="true">
    <IconAppWindow class="size-full" />
    <IconGlobe class="absolute top-[48%] size-[33%]" />
  </span>
</template>
