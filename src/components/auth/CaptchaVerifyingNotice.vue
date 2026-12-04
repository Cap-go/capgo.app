<script setup lang="ts">
import { useI18n } from 'vue-i18n'

// Small box shown while the Turnstile check is still running, with a pixel robot.
// Decorative for assistive technology: the page announces the same text in a live region.
const { t } = useI18n()
</script>

<template>
  <div
    class="flex items-center gap-3 rounded-xl border border-slate-200/80 bg-slate-50/90 px-3.5 py-2.5 text-sm font-medium text-slate-600 dark:border-slate-600/80 dark:bg-slate-900/60 dark:text-slate-300"
    aria-hidden="true"
  >
    <svg class="h-9 w-9 shrink-0" viewBox="0 0 12 12" shape-rendering="crispEdges">
      <rect class="antenna fill-azure-500" x="5" y="0" width="2" height="1" />
      <g class="fill-slate-700 dark:fill-slate-300">
        <rect x="5" y="1" width="2" height="1" />
        <rect x="2" y="2" width="8" height="8" />
        <rect x="1" y="3" width="10" height="6" />
        <rect x="0" y="5" width="1" height="2" />
        <rect x="11" y="5" width="1" height="2" />
        <rect x="5" y="10" width="2" height="1" />
        <rect x="3" y="11" width="6" height="1" />
      </g>
      <g class="fill-white dark:fill-slate-900">
        <rect x="2" y="4" width="3" height="2" />
        <rect x="7" y="4" width="3" height="2" />
        <rect x="4" y="7" width="4" height="1" />
      </g>
      <g class="fill-azure-500">
        <rect class="pupil" x="2" y="4" width="1" height="2" />
        <rect class="pupil" x="7" y="4" width="1" height="2" />
        <rect class="runner" x="4" y="7" width="1" height="1" />
      </g>
      <g class="lid fill-slate-700 dark:fill-slate-300">
        <rect x="2" y="4" width="3" height="2" />
        <rect x="7" y="4" width="3" height="2" />
      </g>
    </svg>
    <span class="min-w-0">
      {{ t('login-captcha-verifying-human') }}
      <span class="dots ml-0.5 inline-flex gap-1">
        <i class="h-1 w-1 bg-current" />
        <i class="h-1 w-1 bg-current" />
        <i class="h-1 w-1 bg-current" />
      </span>
    </span>
  </div>
</template>

<style scoped>
/* Static robot by default: eyes open, looking left. Motion is opt-in. */
.lid {
  opacity: 0;
}

.dots i {
  opacity: 0.6;
}

@media (prefers-reduced-motion: no-preference) {
  .pupil {
    animation: robot-scan 1.8s steps(1, end) infinite;
  }

  .runner {
    animation: robot-talk 0.9s steps(1, end) infinite;
  }

  .lid {
    animation: robot-blink 3.6s steps(1, end) infinite;
  }

  .antenna {
    animation: robot-beacon 1.2s steps(1, end) infinite;
  }

  .dots i {
    opacity: 0.25;
    animation: robot-dots 1.2s steps(1, end) infinite;
  }

  .dots i:nth-child(2) {
    animation-delay: 0.4s;
  }

  .dots i:nth-child(3) {
    animation-delay: 0.8s;
  }
}

/* One unit is one robot pixel (the SVG viewBox is 12 by 12). */
@keyframes robot-scan {
  0% {
    translate: 0;
  }

  25%,
  75% {
    translate: 1px;
  }

  50% {
    translate: 2px;
  }
}

@keyframes robot-talk {
  0% {
    translate: 0;
  }

  25% {
    translate: 1px;
  }

  50% {
    translate: 2px;
  }

  75% {
    translate: 3px;
  }
}

@keyframes robot-blink {
  0%,
  92% {
    opacity: 0;
  }

  93%,
  100% {
    opacity: 1;
  }
}

@keyframes robot-beacon {
  0% {
    opacity: 1;
  }

  50% {
    opacity: 0.3;
  }
}

@keyframes robot-dots {
  0% {
    opacity: 1;
  }

  33.3% {
    opacity: 0.25;
  }
}
</style>
