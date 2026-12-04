<script setup lang="ts">
// Shows or hides its slot with an animated height and a fade, without ever removing the
// slot from the page. With `keepRendered` the closed slot also stays rendered (clipped and
// transparent, not `visibility: hidden`), so a password manager can still fill a field in it.
//
// Height animates to `auto` through `interpolate-size` where the browser has it (Chrome,
// Edge) and through a grid row elsewhere. Under reduced motion only the fade remains.
defineProps<{
  open: boolean
  keepRendered?: boolean
}>()
</script>

<template>
  <div
    class="smooth-reveal"
    :data-open="open ? 'true' : 'false'"
    :data-keep-rendered="keepRendered ? 'true' : undefined"
  >
    <div class="smooth-reveal-content">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.smooth-reveal {
  /* Room for focus rings and shadows of the controls inside, which the clipping would cut. */
  --reveal-bleed: 0.5rem;
  --reveal-ease: cubic-bezier(0.2, 0, 0, 1);

  interpolate-size: allow-keywords;
  block-size: 0;
  margin-block: 0;
  margin-inline: calc(-1 * var(--reveal-bleed));
  padding-block: 0;
  padding-inline: var(--reveal-bleed);
  overflow: hidden;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition:
    opacity 0.2s ease-out,
    visibility 0.2s;

  @media (prefers-reduced-motion: no-preference) {
    transition:
      block-size 0.32s var(--reveal-ease),
      grid-template-rows 0.32s var(--reveal-ease),
      margin-block-start 0.32s var(--reveal-ease),
      padding-block-start 0.32s var(--reveal-ease),
      opacity 0.25s ease-out,
      visibility 0.32s;
  }
}

.smooth-reveal[data-keep-rendered='true'] {
  block-size: 1px;
  visibility: visible;
}

.smooth-reveal[data-open='true'] {
  block-size: auto;
  margin-block-start: calc(-1 * var(--reveal-bleed));
  padding-block-start: var(--reveal-bleed);
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
}

/* Browsers without interpolate-size jump to `auto`: animate a grid row there instead. */
@supports not (interpolate-size: allow-keywords) {
  .smooth-reveal,
  .smooth-reveal[data-keep-rendered='true'] {
    display: grid;
    grid-template-rows: 0fr;
    block-size: auto;
  }

  .smooth-reveal[data-open='true'] {
    grid-template-rows: 1fr;
  }

  .smooth-reveal-content {
    min-block-size: 0;
    overflow: hidden;
  }
}
</style>
