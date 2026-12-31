// @vitest-environment happy-dom

import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import TrialBanner from '../src/components/dashboard/TrialBanner.vue'

interface TrialOrg {
  gid: string
  paying: boolean
  trial_left: number
  created_at: string
  app_count: number
}

const orgStore = reactive<{
  currentOrganization: TrialOrg | null
  organizations: TrialOrg[]
  getFreshOrgApps: () => Array<{ need_onboarding: boolean }>
}>({
  currentOrganization: null,
  organizations: [],
  getFreshOrgApps: () => [{ need_onboarding: false }],
})

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => orgStore,
  isPendingOrganizationInvite: () => false,
}))
vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.app' }),
  useConsole: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          limit: async () => ({ data: [{ need_onboarding: false }], error: null }),
        }),
      }),
    }),
  }),
}))
vi.mock('~/services/nativeCompliance', () => ({
  isNativeAppStoreContext: () => false,
}))
vi.mock('~/services/posthog', () => ({
  pushEvent: vi.fn(),
}))

function makeTrialOrg(overrides: Partial<TrialOrg> = {}): TrialOrg {
  return {
    gid: 'org-trial-test',
    paying: false,
    trial_left: 10,
    created_at: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
    app_count: 2,
    ...overrides,
  }
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect
}

let mounted: App | undefined
let container: HTMLDivElement
let renderCount = 0
let rafNextId = 1
let rafQueue: Map<number, FrameRequestCallback>
let rafSpy: ReturnType<typeof vi.fn>
let cancelFrameSpy: ReturnType<typeof vi.fn>
let origRAF: typeof window.requestAnimationFrame
let origCancelFrame: typeof window.cancelAnimationFrame

function flushRaf() {
  const callbacks = [...rafQueue.entries()]
  rafQueue.clear()
  for (const [, cb] of callbacks)
    cb(performance.now())
}

function mountBanner() {
  const org = makeTrialOrg()
  orgStore.currentOrganization = org
  orgStore.organizations = [org]

  const RouterLinkStub = defineComponent({
    name: 'RouterLink',
    props: { to: { type: [String, Object], required: true } },
    setup(props, { slots, attrs }) {
      return () => h('a', { ...attrs, href: String(props.to) }, slots.default?.())
    },
  })

  mounted = createApp(TrialBanner)
  mounted.mixin({
    updated() {
      const file = (this.$options as { __file?: string } | undefined)?.__file ?? ''
      if (file.includes('TrialBanner.vue'))
        renderCount++
    },
  })
  mounted.component('RouterLink', RouterLinkStub)
  mounted.use(createI18n({
    legacy: false,
    locale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: { en: { 'trial-banner-message': 'Trial', 'trial-banner-cta': 'View plans' } },
  }))
  mounted.mount(container)
}

function stubGeometry(
  geometry: { leftEye: DOMRect, rightEye: DOMRect, cta: DOMRect },
  onRead?: (target: 'leftEye' | 'rightEye' | 'cta') => void,
) {
  const eyes = container.querySelectorAll<HTMLElement>('.eye')
  const cta = container.querySelector<HTMLElement>('.cta-button')
  expect(eyes.length).toBe(2)
  expect(cta).not.toBeNull()

  const leftSpy = vi.spyOn(eyes[0]!, 'getBoundingClientRect').mockImplementation(() => {
    onRead?.('leftEye')
    return geometry.leftEye
  })
  const rightSpy = vi.spyOn(eyes[1]!, 'getBoundingClientRect').mockImplementation(() => {
    onRead?.('rightEye')
    return geometry.rightEye
  })
  const ctaSpy = vi.spyOn(cta!, 'getBoundingClientRect').mockImplementation(() => {
    onRead?.('cta')
    return geometry.cta
  })

  return {
    leftEye: eyes[0]!,
    rightEye: eyes[1]!,
    cta: cta!,
    leftSpy,
    rightSpy,
    ctaSpy,
    totalCalls: () => leftSpy.mock.calls.length + rightSpy.mock.calls.length + ctaSpy.mock.calls.length,
    resetCalls: () => {
      leftSpy.mockClear()
      rightSpy.mockClear()
      ctaSpy.mockClear()
    },
  }
}

beforeEach(() => {
  renderCount = 0
  rafNextId = 1
  rafQueue = new Map()

  origRAF = window.requestAnimationFrame
  origCancelFrame = window.cancelAnimationFrame

  rafSpy = vi.fn((cb: FrameRequestCallback) => {
    const id = rafNextId++
    rafQueue.set(id, cb)
    return id
  })
  cancelFrameSpy = vi.fn((id: number) => {
    rafQueue.delete(id)
  })
  window.requestAnimationFrame = rafSpy as unknown as typeof window.requestAnimationFrame
  window.cancelAnimationFrame = cancelFrameSpy as unknown as typeof window.cancelAnimationFrame

  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  container.remove()
  window.requestAnimationFrame = origRAF
  window.cancelAnimationFrame = origCancelFrame
  vi.restoreAllMocks()
})

describe('trial banner mousemove performance and lifecycle', () => {
  it('coalesces 600 mousemoves into 60 rAF frames (180 rect reads vs 1,800) and updates pupils directly without Vue re-renders', async () => {
    mountBanner()
    await nextTick()

    const geometry = {
      leftEye: makeRect(50, 100, 20, 25),
      rightEye: makeRect(73, 100, 20, 25),
      cta: makeRect(1100, 90, 120, 40),
    }
    const spies = stubGeometry(geometry)
    const pupils = container.querySelectorAll<HTMLElement>('.pupil')
    expect(pupils.length).toBe(2)

    renderCount = 0
    for (let frame = 0; frame < 60; frame++) {
      for (let step = 0; step < 10; step++) {
        const i = frame * 10 + step
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 120 + (i % 600), clientY: 220 + (i % 200) }))
      }
      flushRaf()
    }
    await nextTick()

    // One batch of 3 rect reads per active animation frame (180 total, not 1,800)
    expect(spies.totalCalls()).toBe(180)
    expect(spies.leftSpy).toHaveBeenCalledTimes(60)
    expect(spies.rightSpy).toHaveBeenCalledTimes(60)
    expect(spies.ctaSpy).toHaveBeenCalledTimes(60)

    // Coalesced 600 mousemoves into 60 rAF frames
    expect(rafSpy).toHaveBeenCalledTimes(60)

    // Pupils updated via direct DOM translate3d with zero Vue re-renders
    expect(pupils[0]!.style.transform).toMatch(/^translate3d\(calc\(-50% \+ [\d.-]+px\), calc\(-50% \+ [\d.-]+px\), 0\)$/)
    expect(pupils[1]!.style.transform).toMatch(/^translate3d\(calc\(-50% \+ [\d.-]+px\), calc\(-50% \+ [\d.-]+px\), 0\)$/)
    expect(renderCount).toBe(0)
  })

  it('coalesces bursty mousemove events into a single rAF with zero reads before the frame and uses the latest coordinates', async () => {
    mountBanner()
    await nextTick()

    const geometry = {
      leftEye: makeRect(100, 100, 20, 20), // center (110, 110)
      rightEye: makeRect(130, 100, 20, 20), // center (140, 110)
      cta: makeRect(900, 100, 100, 40),
    }
    const spies = stubGeometry(geometry)
    const pupils = container.querySelectorAll<HTMLElement>('.pupil')

    for (let i = 0; i < 24; i++)
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 50 + i, clientY: 50 }))
    // Final event straight right of both eyes -> expected (+4, 0)
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 500, clientY: 110 }))

    // Only one frame scheduled, zero rect reads and no DOM writes before rAF fires
    expect(rafSpy).toHaveBeenCalledTimes(1)
    expect(spies.totalCalls()).toBe(0)
    expect(pupils[0]!.style.transform).toBe('')

    flushRaf()
    expect(spies.totalCalls()).toBe(3)
    expect(pupils[0]!.style.transform).toBe('translate3d(calc(-50% + 4px), calc(-50% + 0px), 0)')
    expect(pupils[1]!.style.transform).toBe('translate3d(calc(-50% + 4px), calc(-50% + 0px), 0)')
  })

  it('batches all rect reads before writing any pupil transforms within a frame', async () => {
    mountBanner()
    await nextTick()

    const ops: string[] = []
    stubGeometry({
      leftEye: makeRect(100, 100, 20, 20),
      rightEye: makeRect(130, 100, 20, 20),
      cta: makeRect(900, 100, 100, 40),
    }, target => ops.push(`read:${target}`))

    const pupils = container.querySelectorAll<HTMLElement>('.pupil')
    for (const [index, pupil] of pupils.entries()) {
      const origStyle = pupil.style
      const styleProxy = new Proxy(origStyle, {
        set(target, prop, value, receiver) {
          if (prop === 'transform')
            ops.push(`write:pupil-${index}`)
          return Reflect.set(target, prop, value, receiver)
        },
      })
      Object.defineProperty(pupil, 'style', {
        configurable: true,
        get: () => styleProxy,
      })
    }

    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 400, clientY: 200 }))
    flushRaf()

    expect(ops).toEqual([
      'read:leftEye',
      'read:rightEye',
      'read:cta',
      'write:pupil-0',
      'write:pupil-1',
    ])
  })

  it('only triggers a Vue re-render when the excited proximity state actually flips', async () => {
    mountBanner()
    await nextTick()

    const geometry = {
      leftEye: makeRect(50, 100, 20, 25),
      rightEye: makeRect(73, 100, 20, 25),
      cta: makeRect(1000, 100, 120, 40),
    }
    stubGeometry(geometry)
    const eyesContainer = container.querySelector<HTMLElement>('.eyes-container')!
    const pupils = container.querySelectorAll<HTMLElement>('.pupil')
    renderCount = 0

    // Far from CTA -> stays unexcited (0 re-renders)
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 300 }))
    flushRaf()
    await nextTick()
    expect(eyesContainer.classList.contains('eyes-excited')).toBe(false)
    expect(pupils[0]!.style.transform).not.toContain('scale(1.4)')
    expect(renderCount).toBe(0)

    // Move near CTA (within 80px) -> flips excited to true (1 re-render)
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 980, clientY: 120 }))
    flushRaf()
    await nextTick()
    expect(eyesContainer.classList.contains('eyes-excited')).toBe(true)
    expect(pupils[0]!.style.transform).toContain('scale(1.4)')
    expect(renderCount).toBe(1)

    // Move around while still near CTA -> stays excited (no extra re-renders)
    for (let i = 0; i < 15; i++) {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 985 + i, clientY: 115 + (i % 5) }))
      flushRaf()
    }
    await nextTick()
    expect(eyesContainer.classList.contains('eyes-excited')).toBe(true)
    expect(renderCount).toBe(1)

    // Move away from CTA -> flips excited to false (1 more re-render, total 2)
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 200, clientY: 400 }))
    flushRaf()
    await nextTick()
    expect(eyesContainer.classList.contains('eyes-excited')).toBe(false)
    expect(pupils[0]!.style.transform).not.toContain('scale(1.4)')
    expect(renderCount).toBe(2)
  })

  it('tracks fresh eye and CTA positions when the banner moves without firing resize or scroll events', async () => {
    mountBanner()
    await nextTick()

    // Initial wide-viewport position (e.g. 1920px centered max-w-9xl shell with expanded sidebar)
    const geometry = {
      leftEye: makeRect(370, 48, 20, 25),
      rightEye: makeRect(393, 48, 20, 25),
      cta: makeRect(1660, 40, 120, 40),
    }
    stubGeometry(geometry)
    const eyesContainer = container.querySelector<HTMLElement>('.eyes-container')!
    const pupils = container.querySelectorAll<HTMLElement>('.pupil')

    // Cursor at x=1562 is 98px left of CTA (outside 80px excite threshold)
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 1562, clientY: 60 }))
    flushRaf()
    await nextTick()
    expect(eyesContainer.classList.contains('eyes-excited')).toBe(false)
    expect(pupils[0]!.style.transform).not.toContain('scale(1.4)')

    // Collapsing the sidebar shifts the centered banner 98px left (identical size, no resize/scroll events)
    geometry.leftEye = makeRect(272, 36, 20, 25)
    geometry.rightEye = makeRect(295, 36, 20, 25)
    geometry.cta = makeRect(1562, 28, 120, 40)

    // Pointer over the shifted CTA must immediately trigger excited state
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 1580, clientY: 48 }))
    flushRaf()
    await nextTick()
    expect(eyesContainer.classList.contains('eyes-excited')).toBe(true)
    expect(pupils[0]!.style.transform).toContain('scale(1.4)')

    // Shifting eyes below the cursor without any scroll/resize event flips vertical gaze immediately
    geometry.leftEye = makeRect(272, 400, 20, 20) // center (282, 410)
    geometry.rightEye = makeRect(295, 400, 20, 20)
    geometry.cta = makeRect(1562, 400, 120, 40)

    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 282, clientY: 210 }))
    flushRaf()
    await nextTick()
    expect(eyesContainer.classList.contains('eyes-excited')).toBe(false)
    expect(pupils[0]!.style.transform).toBe('translate3d(calc(-50% + 0px), calc(-50% + -4px), 0)')
  })

  it('registers a passive mousemove listener and cleans up listeners and pending rAF on unmount', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    mountBanner()
    await nextTick()

    expect(addSpy).toHaveBeenCalledWith('mousemove', expect.any(Function), { passive: true })

    const spies = stubGeometry({
      leftEye: makeRect(50, 100, 20, 25),
      rightEye: makeRect(73, 100, 20, 25),
      cta: makeRect(1000, 100, 120, 40),
    })

    // Queue a pending rAF, then unmount before it runs
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 500, clientY: 300 }))
    expect(rafQueue.size).toBe(1)
    const pendingId = [...rafQueue.keys()][0]!

    mounted!.unmount()
    mounted = undefined

    expect(cancelFrameSpy).toHaveBeenCalledWith(pendingId)
    expect(rafQueue.size).toBe(0)
    expect(removeSpy).toHaveBeenCalledWith('mousemove', expect.any(Function))

    // Subsequent events after unmount do zero work
    spies.resetCalls()
    rafSpy.mockClear()
    for (let i = 0; i < 50; i++)
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 100 + i, clientY: 200 }))
    flushRaf()

    expect(spies.totalCalls()).toBe(0)
    expect(rafSpy).not.toHaveBeenCalled()
  })

  it('detaches tracking on hide and cleanly re-attaches when showBanner turns true again', async () => {
    mountBanner()
    await nextTick()

    // Queue a pending frame and flip excited
    stubGeometry({
      leftEye: makeRect(50, 100, 20, 25),
      rightEye: makeRect(73, 100, 20, 25),
      cta: makeRect(200, 100, 120, 40),
    })
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 250, clientY: 120 }))
    flushRaf()
    await nextTick()
    expect(container.querySelector('.eyes-excited')).not.toBeNull()

    // Queue another pending rAF then hide banner by making org paying
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 260, clientY: 120 }))
    expect(rafQueue.size).toBe(1)

    orgStore.currentOrganization = makeTrialOrg({ paying: true })
    await nextTick()

    expect(rafQueue.size).toBe(0)

    rafSpy.mockClear()
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 400, clientY: 400 }))
    expect(rafSpy).not.toHaveBeenCalled()

    // Show banner again -> re-attaches and writes fresh pupil transforms
    orgStore.currentOrganization = makeTrialOrg({ paying: false })
    await nextTick()

    stubGeometry({
      leftEye: makeRect(50, 100, 20, 25),
      rightEye: makeRect(73, 100, 20, 25),
      cta: makeRect(200, 100, 120, 40),
    })
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 250, clientY: 120 }))
    expect(rafSpy).toHaveBeenCalledTimes(1)
    flushRaf()
    await nextTick()
    expect(container.querySelector('.eyes-excited')).not.toBeNull()
    expect(container.querySelector<HTMLElement>('.pupil')!.style.transform).toContain('scale(1.4)')
  })
})
