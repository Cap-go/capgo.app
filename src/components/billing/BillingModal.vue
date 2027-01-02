<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import IconX from '~/icons/x.svg?component'
import { setBillingModalOpen } from '~/services/billingModalState'

const props = withDefaults(defineProps<{
  title: string
  description?: string
  // Hide without unmounting embedded content such as a running simulator.
  open?: boolean
  // Fullscreen callers supply their own visible controls in the default slot.
  fullscreen?: boolean
  // Keep the fullscreen slot mounted as a non-modal floating panel.
  floating?: boolean
  size?: 'md' | 'lg' | 'xl' | 'checkout'
  // Block Escape/backdrop while a payment is being confirmed.
  busy?: boolean
  // Drop body padding so embedded content (e.g. Stripe Checkout iframe) fills the modal edge to edge.
  flush?: boolean
  // Hide the visual header when the content already shows its own title (e.g. Stripe Checkout).
  // The title stays available to screen readers and the close button floats in the corner.
  headerless?: boolean
}>(), {
  open: true,
  fullscreen: false,
  size: 'md',
  busy: false,
  flush: false,
  headerless: false,
})

const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n()
const titleId = useId()
const box = ref<HTMLElement | null>(null)
let previouslyFocused: HTMLElement | null = null

const sizeClass = {
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  // Stripe Embedded Checkout only switches to its two-column layout when its container is ~1000px+.
  checkout: 'max-w-6xl',
}

function requestClose() {
  if (!props.busy)
    emit('close')
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape')
    return
  event.preventDefault()
  event.stopPropagation()
  requestClose()
}

// Escape while focus has left the dialog (e.g. on <body>); keys inside Stripe iframes never bubble.
function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape')
    requestClose()
}

let active = false

function syncVisibility(open: boolean, floating = false) {
  const modal = open && !floating
  if (modal !== active) {
    active = modal
    if (modal) {
      window.addEventListener('keydown', onWindowKeydown)
      if (!box.value?.contains(document.activeElement)) {
        previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
        void nextTick(() => {
          if (active && !box.value?.contains(document.activeElement))
            box.value?.focus()
        })
      }
    }
    else {
      window.removeEventListener('keydown', onWindowKeydown)
    }
    setBillingModalOpen(modal)
  }
  // Resizing keeps the same controls mounted. Only return focus on close.
  if (!open) {
    const focused = document.activeElement
    if (!focused || focused === document.body || box.value?.contains(focused))
      previouslyFocused?.focus()
    previouslyFocused = null
  }
}

onMounted(() => syncVisibility(props.open, props.floating))
watch(() => [props.open, props.floating] as const, ([open, floating]) => syncVisibility(open, floating), { flush: 'post' })
onBeforeUnmount(() => syncVisibility(false))
</script>

<template>
  <Teleport to="body">
    <dialog
      v-show="props.open"
      :open="props.open"
      :class="props.fullscreen ? 'fixed inset-0 z-[100] m-0 h-full max-h-none w-full max-w-none border-0 p-0' : 'd-modal d-modal-open'"
      :aria-modal="!props.floating"
      :style="props.floating ? { pointerEvents: 'none', background: 'transparent', zIndex: 40 } : undefined"
      :aria-labelledby="titleId"
      @click.self="requestClose"
      @keydown="onKeydown"
      @cancel.prevent="requestClose"
    >
      <div
        v-if="props.fullscreen"
        ref="box"
        tabindex="-1"
        class="h-full outline-none"
      >
        <h2 :id="titleId" class="sr-only">
          {{ props.title }}
        </h2>
        <slot />
      </div>
      <div
        v-else
        ref="box"
        tabindex="-1"
        class="d-modal-box relative outline-none w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-0 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        :class="sizeClass[props.size]"
      >
        <template v-if="props.headerless">
          <h2 :id="titleId" class="sr-only">
            {{ props.title }}
          </h2>
          <button
            type="button"
            class="d-btn d-btn-circle d-btn-sm absolute right-3 top-3 z-10 border-slate-200 bg-white/90 text-slate-700 shadow-sm hover:bg-white dark:border-slate-700 dark:bg-slate-800/90 dark:text-slate-200 dark:hover:bg-slate-800"
            :aria-label="t('button-cancel')"
            :disabled="props.busy"
            data-test="billing-modal-close"
            @click="requestClose"
          >
            <IconX class="h-5 w-5" />
          </button>
        </template>
        <div v-else class="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-slate-100 bg-white px-5 py-4 dark:border-slate-800 dark:bg-slate-900 sm:px-6">
          <div class="min-w-0">
            <h2 :id="titleId" class="text-lg font-semibold leading-7 text-slate-950 dark:text-white">
              {{ props.title }}
            </h2>
            <p v-if="props.description" class="mt-1 text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ props.description }}
            </p>
          </div>
          <button
            type="button"
            class="d-btn d-btn-ghost d-btn-sm d-btn-square shrink-0"
            :aria-label="t('button-cancel')"
            :disabled="props.busy"
            data-test="billing-modal-close"
            @click="requestClose"
          >
            <IconX class="h-5 w-5" />
          </button>
        </div>
        <div :class="props.flush ? '' : 'px-5 py-5 sm:px-6'">
          <slot />
        </div>
        <div v-if="$slots.footer" class="flex flex-wrap justify-end gap-2 border-t border-slate-100 px-5 py-4 dark:border-slate-800 sm:px-6">
          <slot name="footer" />
        </div>
      </div>
    </dialog>
  </Teleport>
</template>
