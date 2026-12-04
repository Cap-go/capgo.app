<script setup lang="ts">
// The heroicons outline fingerprint, one path per ridge. Once `accepted` is set the ridges
// retract, a circle draws around them and a check mark draws from its short left leg to
// the top of its right leg. The whole sequence ends after 1s; login.vue waits for it
// (passkeyAcceptedAnimationMs) before it redirects.
defineProps<{ accepted: boolean }>()

// Inner ridges first, so the icon empties from the centre out to the circle.
const ridges = [
  'M12 10.5a14.94 14.94 0 0 1-3.6 9.75',
  'M15.033 15.654a18.7 18.7 0 0 1-2.485 5.33',
  'M5.339 18.052A11.2 11.2 0 0 0 8.25 10.5a3.75 3.75 0 1 1 7.5 0q0 .79-.064 1.565',
  'M5.742 6.364A7.47 7.47 0 0 0 4.5 10.5a7.46 7.46 0 0 1-1.15 3.993',
  'M7.864 4.243A7.5 7.5 0 0 1 19.5 10.5c0 2.92-.556 5.709-1.568 8.269',
]
</script>

<template>
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="passkey-icon"
    :class="accepted ? 'is-accepted text-emerald-500 dark:text-emerald-400' : ''"
    aria-hidden="true"
  >
    <g class="ridges">
      <path
        v-for="(ridge, index) in ridges"
        :key="ridge"
        :d="ridge"
        pathLength="1"
        class="ridge"
        :style="{ '--ridge-delay': `${index * 35}ms` }"
      />
    </g>
    <circle class="ring" cx="12" cy="12" r="9" pathLength="1" transform="rotate(-90 12 12)" />
    <path class="check" d="M9 12.75 11.25 15 15 9.75" pathLength="1" />
  </svg>
</template>

<style scoped>
.passkey-icon {
  overflow: visible;
  transition:
    color 0.3s ease 0.1s,
    transform 0.38s cubic-bezier(0.34, 1.56, 0.64, 1) 0.62s;
}

.passkey-icon.is-accepted {
  transform: scale(1.15);
}

.ridges {
  transform-origin: 12px 12px;
  transition: transform 0.45s cubic-bezier(0.65, 0, 0.35, 1);
}

.is-accepted .ridges {
  transform: scale(1.12);
}

.ridge,
.ring,
.check {
  stroke-dasharray: 1;
}

.ridge {
  stroke-dashoffset: 0;
  transition:
    stroke-dashoffset 0.32s cubic-bezier(0.65, 0, 0.35, 1) var(--ridge-delay),
    opacity 0.2s ease calc(var(--ridge-delay) + 0.12s);
}

.is-accepted .ridge {
  stroke-dashoffset: 1;
  opacity: 0;
}

/* Hidden until they start: a round line cap would leave a dot at offset 1. */
.ring,
.check {
  stroke-dashoffset: 1;
  opacity: 0;
}

.ring {
  transition:
    stroke-dashoffset 0.45s cubic-bezier(0.65, 0, 0.35, 1) 0.08s,
    opacity 0.01s linear 0.08s;
}

.check {
  transition:
    stroke-dashoffset 0.28s cubic-bezier(0.33, 1, 0.68, 1) 0.52s,
    opacity 0.01s linear 0.52s;
}

.is-accepted .ring,
.is-accepted .check {
  stroke-dashoffset: 0;
  opacity: 1;
}

@media (prefers-reduced-motion: reduce) {
  .passkey-icon,
  .passkey-icon * {
    transition: none !important;
  }
}
</style>
