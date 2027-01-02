<script setup lang="ts">
import { createReusableTemplate } from '@vueuse/core'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import BillingModal from '~/components/billing/BillingModal.vue'
import Spinner from '~/components/Spinner.vue'
import { useSimulatorViewerStatus } from '~/composables/useSimulatorViewerStatus'
import IconMinus from '~/icons/minus.svg?component'
import IconPhone from '~/icons/smartphone.svg?component'
import IconClose from '~/icons/x.svg?component'
import { dismissSimulatorViewer, simulatorVisible, toggleSimulatorViewer } from '~/services/simulatorViewer'

defineProps<{ url: string }>()
useSimulatorViewerStatus()
const { t } = useI18n()
const [DefineHandle, SimulatorHandle] = createReusableTemplate()
const loading = ref(true)
const left = ref(false)
const height = ref(65)
let pointer: { id: number, x: number, y: number } | undefined
let moved = false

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
      class="simulator-handle fixed z-[101] flex -translate-y-1/2 flex-col items-center gap-2"
      :class="left ? 'left-[calc(var(--safe-area-left)+0.5rem)]' : 'right-[calc(var(--safe-area-right)+0.5rem)]'"
      :style="{ '--handle-y': `${height}vh` }"
    >
      <button
        type="button"
        class="d-btn d-btn-circle size-12 touch-none select-none border-white/30 bg-slate-900/80 text-white shadow-lg"
        :aria-label="simulatorVisible ? t('simulator-hide') : t('simulator-open')"
        aria-controls="simulator-layer"
        :aria-expanded="simulatorVisible"
        @pointerdown="start"
        @pointermove="drag"
        @lostpointercapture="pointer = undefined"
        @click="activate"
      >
        <IconMinus v-if="simulatorVisible" class="size-6" />
        <IconPhone v-else class="size-6" />
      </button>
      <button
        v-if="simulatorVisible"
        type="button"
        class="d-btn d-btn-circle size-11 border-white/30 bg-slate-900/80 text-white shadow-lg"
        :aria-label="t('simulator-dismiss')"
        @click="dismissSimulatorViewer()"
      >
        <IconClose class="size-5" />
      </button>
    </div>
  </DefineHandle>
  <div v-show="!simulatorVisible">
    <SimulatorHandle />
  </div>
  <BillingModal :open="simulatorVisible" :title="t('simulator')" fullscreen @close="toggleSimulatorViewer">
    <div id="simulator-layer" class="h-full bg-black safe-areas pt-safe">
      <Spinner v-if="loading" class="absolute top-1/2 left-1/2 -translate-1/2" />
      <iframe
        class="relative h-full w-full border-0"
        :src="url"
        :title="t('simulator')"
        referrerpolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-forms"
        @load="loading = false"
      />
      <SimulatorHandle />
    </div>
  </BillingModal>
</template>

<style scoped>
.simulator-handle {
  top: clamp(calc(var(--safe-area-top) + 4rem), var(--handle-y), calc(100% - var(--overlay-inset-bottom) - 5rem));
}
</style>
