<script setup lang="ts">
import IconApps from '~/icons/apps.svg?component'
import IconSmartphone from '~/icons/smartphone.svg?component'
</script>

<template>
  <span class="relative inline-flex items-center justify-center" aria-hidden="true">
    <IconSmartphone class="size-full" />
    <IconApps class="absolute size-[35%]" />
  </span>
</template>
