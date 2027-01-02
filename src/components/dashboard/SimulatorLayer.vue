<script setup lang="ts">
import { createReusableTemplate } from '@vueuse/core'
import { nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BillingModal from '~/components/billing/BillingModal.vue'
import Spinner from '~/components/Spinner.vue'
import { useSimulatorViewerStatus } from '~/composables/useSimulatorViewerStatus'
import IconResize from '~/icons/arrow-up-right.svg?component'
import IconMinus from '~/icons/minus.svg?component'
import IconPhone from '~/icons/smartphone.svg?component'
import IconClose from '~/icons/x.svg?component'
import { dismissSimulatorViewer, simulatorCompact, simulatorViewer, simulatorVisible, toggleSimulatorViewer } from '~/services/simulatorViewer'

defineProps<{ url: string }>()
useSimulatorViewerStatus()
const { t } = useI18n()
const [DefineHandle, SimulatorHandle] = createReusableTemplate()
const launcher = ref<HTMLElement>()
const panel = ref<HTMLElement>()
const loading = ref(true)
const left = ref(false)
const height = ref(65)
let pointer: { id: number, x: number, y: number } | undefined
let moved = false

watch(simulatorVisible, async (visible) => {
  await nextTick()
  if (visible !== simulatorVisible.value || !simulatorViewer.value)
    return
  if (visible) {
    // Only the fullscreen modal manages focus on entry.
    if (simulatorCompact.value)
      panel.value?.querySelector('button')?.focus({ preventScroll: true })
    return
  }
  // Keep the modal's restored opener unless focus was lost or hidden.
  const focused = document.activeElement
  if (!focused || focused === document.body || panel.value?.contains(focused))
    launcher.value?.querySelector('button')?.focus({ preventScroll: true })
})

function start(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0)
    return
  const button = event.currentTarget as HTMLButtonElement
  button.setPointerCapture(event.pointerId)
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY }
  moved = false
}

function drag(event: PointerEvent) {
  if (pointer?.id !== event.pointerId)
    return
  if (!moved && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 6)
    return
  moved = true
  left.value = event.clientX < window.innerWidth / 2
  height.value = 100 * event.clientY / window.innerHeight
}

function activate(event: MouseEvent) {
  if (!moved || event.detail === 0)
    toggleSimulatorViewer()
}
</script>

<template>
  <DefineHandle>
    <div
      class="flex shrink-0 items-center bg-slate-950/85 text-white shadow-lg"
      :class="[
        simulatorVisible && simulatorCompact ? 'justify-center' : 'simulator-handle fixed z-[101] -translate-y-1/2 flex-col rounded-full border border-white/15',
        left ? 'left-[calc(var(--safe-area-left)+0.5rem)]' : 'right-[calc(var(--safe-area-right)+0.5rem)]',
      ]"
      :style="{ '--handle-y': `${height}vh` }"
    >
      <button
        v-if="simulatorVisible"
        type="button"
        class="grid size-11 place-items-center rounded-full active:bg-white/20"
        :aria-label="simulatorCompact ? t('simulator-expand') : t('simulator-shrink')"
        @click="simulatorCompact = !simulatorCompact"
      >
        <IconResize class="size-5" :class="{ 'rotate-180': !simulatorCompact }" />
      </button>
      <button
        type="button"
        class="grid size-11 touch-none select-none place-items-center rounded-full active:bg-white/20"
        :aria-label="simulatorVisible ? t('simulator-hide') : t('simulator-open')"
        aria-controls="simulator-layer"
        :aria-expanded="simulatorVisible"
        @pointerdown="start"
        @pointermove="drag"
        @lostpointercapture="pointer = undefined"
        @click="activate"
      >
        <IconMinus v-if="simulatorVisible" class="size-5" />
        <IconPhone v-else class="size-5" />
      </button>
      <button
        v-if="simulatorVisible"
        type="button"
        class="grid size-11 place-items-center rounded-full active:bg-white/20"
        :aria-label="t('simulator-dismiss')"
        @click="dismissSimulatorViewer()"
      >
        <IconClose class="size-5" />
      </button>
    </div>
  </DefineHandle>
  <div v-show="!simulatorVisible" ref="launcher">
    <SimulatorHandle />
  </div>
  <BillingModal :open="simulatorVisible" :floating="simulatorCompact" :title="t('simulator')" fullscreen @close="toggleSimulatorViewer">
    <div
      id="simulator-layer"
      ref="panel"
      class="pointer-events-auto bg-black"
      :class="simulatorCompact ? ['simulator-mini', left ? 'left-[calc(var(--safe-area-left)+0.5rem)]' : 'right-[calc(var(--safe-area-right)+0.5rem)]'] : 'h-full safe-areas pt-safe'"
      :style="{ '--handle-y': `${height}vh` }"
    >
      <SimulatorHandle />
      <Spinner v-if="loading" class="absolute top-1/2 left-1/2 -translate-1/2" />
      <iframe
        class="relative block h-full min-h-0 w-full border-0"
        :src="url"
        :title="t('simulator')"
        referrerpolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-forms"
        @load="loading = false"
      />
    </div>
  </BillingModal>
</template>

<style scoped>
.simulator-mini {
  --panel-height: min(34dvh, 19rem, calc(100dvh - var(--overlay-inset-top) - var(--overlay-inset-bottom) - 1rem));

  position: fixed;
  top: clamp(
    calc(var(--overlay-inset-top) + 0.5rem),
    var(--handle-y),
    calc(100% - var(--overlay-inset-bottom) - var(--panel-height) - 0.5rem)
  );
  display: flex;
  flex-direction: column;
  width: clamp(8.5rem, 36vw, 10rem);
  height: var(--panel-height);
  overflow: hidden;
  border-radius: 1rem;
  box-shadow: 0 6px 24px #0005;
}

.simulator-handle {
  top: clamp(calc(var(--safe-area-top) + 4.5rem), var(--handle-y), calc(100% - var(--overlay-inset-bottom) - 5rem));
}
</style>
