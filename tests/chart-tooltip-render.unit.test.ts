// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  chartTooltipCleanupPlugin,
  cleanupChartTooltip,
  createCustomTooltip,
  type TooltipClickHandler,
} from '../src/services/chartTooltip'

interface MockChartSetup {
  parent: HTMLDivElement
  canvas: HTMLCanvasElement
  chart: {
    canvas: HTMLCanvasElement
    ctx: { save: ReturnType<typeof vi.fn<() => void>>, canvas: HTMLCanvasElement }
    width: number
    height: number
    data: { datasets: Array<{ label: string, appId?: string, data: number[] }> }
    setActiveElements: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>
    update: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>
    destroy: ReturnType<typeof vi.fn<() => void>>
  }
  makeContext: (opts?: {
    dataIndex?: number
    caretX?: number
    caretY?: number
    opacity?: number
    values?: number[]
  }) => Parameters<typeof createCustomTooltip>[0]
}

function createMockChart(seriesCount: number, mountToBody = true): MockChartSetup {
  const parent = document.createElement('div')
  const canvas = document.createElement('canvas')
  parent.appendChild(canvas)
  if (mountToBody)
    document.body.appendChild(parent)

  const datasets = Array.from({ length: seriesCount }, (_, s) => ({
    label: `App ${s}`,
    appId: `app-${s}`,
    data: [10 + s, 20 + s, 30 + s],
  }))
  const labelColors = datasets.map((_, s) => ({
    backgroundColor: `rgb(${s % 255}, 100, 150)`,
    borderColor: `rgb(${s % 255}, 80, 120)`,
  }))

  const chart = {
    canvas,
    ctx: { save: vi.fn<() => void>(), canvas },
    width: 800,
    height: 360,
    data: { datasets },
    setActiveElements: vi.fn<(...args: unknown[]) => void>(),
    update: vi.fn<(...args: unknown[]) => void>(),
    destroy: vi.fn<() => void>(),
  }

  const makeContext: MockChartSetup['makeContext'] = (opts = {}) => {
    const dataIndex = opts.dataIndex ?? 0
    const dataPoints = datasets.map((dataset, datasetIndex) => ({
      datasetIndex,
      dataIndex,
      dataset,
      parsed: { y: opts.values ? opts.values[datasetIndex] : dataset.data[dataIndex] },
    }))
    return {
      chart,
      tooltip: {
        opacity: opts.opacity ?? 1,
        caretX: opts.caretX ?? 100,
        caretY: opts.caretY ?? 40,
        body: [''],
        dataPoints,
        labelColors,
      },
    } as unknown as Parameters<typeof createCustomTooltip>[0]
  }

  return { parent, canvas, chart, makeContext }
}

const originalMaxTouchPoints = Object.getOwnPropertyDescriptor(Navigator.prototype, 'maxTouchPoints')

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
  if (originalMaxTouchPoints)
    Object.defineProperty(Navigator.prototype, 'maxTouchPoints', originalMaxTouchPoints)
  else
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 0, configurable: true })
})

it('renders repeated chart updates using the applied theme without subscribing to media changes', () => {
  const parent = document.createElement('div')
  const canvas = parent.appendChild(document.createElement('canvas'))
  const context = {
    chart: { canvas },
    tooltip: {
      opacity: 1,
      caretX: 100,
      caretY: 20,
      body: [],
      dataPoints: [{ dataIndex: 0, datasetIndex: 0, dataset: { label: 'Devices' }, parsed: { y: 42 } }],
      labelColors: [{ backgroundColor: 'blue' }],
    },
  } as unknown as Parameters<typeof createCustomTooltip>[0]
  const media = vi.spyOn(window, 'matchMedia')
  const wasDark = document.documentElement.classList.contains('dark')
  try {
    document.documentElement.classList.add('dark')
    for (let i = 0; i < 10; i++)
      createCustomTooltip(context)

    const tooltips = parent.querySelectorAll<HTMLElement>('.chartjs-tooltip')
    expect(tooltips).toHaveLength(1)
    expect(tooltips[0]?.style.width).toBe('max-content')
    expect(tooltips[0]?.textContent).toContain('42 - Devices')
    expect(tooltips[0]?.style.color).toBe('white')
    document.documentElement.classList.remove('dark')
    createCustomTooltip(context)
    expect(tooltips[0]?.style.color).toBe('black')
    expect(media).not.toHaveBeenCalled()
  }
  finally {
    media.mockRestore()
    document.documentElement.classList.toggle('dark', wasDark)
    cleanupChartTooltip(context.chart)
  }
})

describe('chartTooltip hover caching, delegation, and touch leak cleanup', () => {
  it('skips DOM rebuilds and layout re-measurements on same-index pointermove while updating position', () => {
    const { parent, chart, makeContext } = createMockChart(5)
    const clickHandler: TooltipClickHandler = {
      datasetIdKey: 'appId',
      onAppClick: vi.fn(),
    }

    createCustomTooltip(makeContext({ dataIndex: 0, caretX: 120, caretY: 50 }), false, true, false, clickHandler)
    const tooltipEl = parent.querySelector<HTMLElement>('.chartjs-tooltip')!
    expect(tooltipEl).toBeTruthy()
    // Sizing properties (maxWidth/minWidth/maxHeight) must not be animated by `transition: all`
    // so getBoundingClientRect() never caches intermediate dimensions on resize.
    expect(tooltipEl.style.transition).not.toContain('all')
    expect(tooltipEl.style.transition).toContain('opacity')

    const replaceSpy = vi.spyOn(tooltipEl, 'replaceChildren')
    const rectSpy = vi.spyOn(tooltipEl, 'getBoundingClientRect')

    // Same dataIndex, different cursor coordinates -> 0 DOM rebuilds, 0 getBoundingClientRect reflows
    for (let i = 0; i < 30; i++) {
      createCustomTooltip(
        makeContext({ dataIndex: 0, caretX: 120 + i * 5, caretY: 50 + i * 2 }),
        false,
        true,
        false,
        clickHandler,
      )
    }

    expect(replaceSpy).not.toHaveBeenCalled()
    expect(rectSpy).not.toHaveBeenCalled()
    expect(tooltipEl.style.left).toBe('265px')
    expect(tooltipEl.style.top).toBe('108px')

    // Changing dataIndex rebuilds DOM and re-measures once
    createCustomTooltip(makeContext({ dataIndex: 1, caretX: 300, caretY: 80 }), false, true, false, clickHandler)
    expect(replaceSpy).toHaveBeenCalledTimes(1)
    expect(rectSpy).toHaveBeenCalledTimes(1)

    // Mutating values at the same dataIndex also invalidates cache and rebuilds
    createCustomTooltip(
      makeContext({ dataIndex: 1, caretX: 300, caretY: 80, values: [99, 1, 1, 1, 1] }),
      false,
      true,
      false,
      clickHandler,
    )
    expect(replaceSpy).toHaveBeenCalledTimes(2)
    expect(tooltipEl.textContent).toContain('99 - App 0')

    chart.destroy()
  })

  it('preserves delegated click and hover highlight behavior for clickable app rows', () => {
    const { parent, chart, makeContext } = createMockChart(3)
    const onAppClick = vi.fn()
    const clickHandler: TooltipClickHandler = {
      datasetIdKey: 'appId',
      onAppClick,
    }
    const billingStart = new Date('2026-06-01T00:00:00.000Z')
    const wasDark = document.documentElement.classList.contains('dark')

    try {
      document.documentElement.classList.remove('dark')
      createCustomTooltip(makeContext({ dataIndex: 2, caretX: 200, caretY: 60 }), false, true, billingStart, clickHandler)

      const tooltipEl = parent.querySelector<HTMLElement>('.chartjs-tooltip')!
      const rows = tooltipEl.querySelectorAll<HTMLElement>('.tooltip-app-item[data-app-id]')
      expect(rows).toHaveLength(3)
      // Sorted descending by value: App 2 (32), App 1 (31), App 0 (30)
      expect(rows[0].dataset.appId).toBe('app-2')

      // Hover highlight via delegated mouseover / mouseout
      rows[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      expect(rows[0].style.backgroundColor).toBe('rgba(229, 231, 235, 0.8)')
      rows[0].dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: parent }))
      expect(rows[0].style.backgroundColor).toBe('transparent')

      // Clicking nested <span> inside the row invokes onAppClick with date & dataIndex and hides tooltip
      const parentClickSpy = vi.fn()
      parent.addEventListener('click', parentClickSpy)
      const labelSpan = rows[0].querySelector('span')!
      labelSpan.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      expect(onAppClick).toHaveBeenCalledTimes(1)
      expect(onAppClick).toHaveBeenCalledWith('app-2', {
        date: new Date('2026-06-03T00:00:00.000Z'),
        dataIndex: 2,
      })
      expect(parentClickSpy).not.toHaveBeenCalled()
      expect(tooltipEl.style.opacity).toBe('0')

      // Updating clickHandler on a cache-hit frame invokes the latest callback
      const updatedClick = vi.fn()
      createCustomTooltip(
        makeContext({ dataIndex: 2, caretX: 210, caretY: 65 }),
        false,
        true,
        billingStart,
        { datasetIdKey: 'appId', onAppClick: updatedClick },
      )
      rows[1].dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(updatedClick).toHaveBeenCalledWith('app-1', {
        date: new Date('2026-06-03T00:00:00.000Z'),
        dataIndex: 2,
      })
    }
    finally {
      document.documentElement.classList.toggle('dark', wasDark)
      chart.destroy()
    }
  })

  it('renders 200-series chart hover cleanly with zero per-item event listeners', () => {
    const { parent, chart, makeContext } = createMockChart(200)
    const clickHandler: TooltipClickHandler = {
      datasetIdKey: 'appId',
      onAppClick: vi.fn(),
    }

    const addListenerSpy = vi.spyOn(HTMLElement.prototype, 'addEventListener')
    createCustomTooltip(makeContext({ dataIndex: 0, caretX: 150, caretY: 80 }), false, true, false, clickHandler)

    const tooltipEl = parent.querySelector<HTMLElement>('.chartjs-tooltip')!
    const rows = tooltipEl.querySelectorAll<HTMLElement>('.tooltip-app-item[data-app-id]')
    expect(rows).toHaveLength(200)
    expect(rows[0].dataset.appId).toBe('app-199')
    // Only delegated listeners + tooltip container hover handlers (5 total), never 3 * 200 = 600 per-item listeners
    expect(addListenerSpy.mock.calls.length).toBeLessThanOrEqual(6)

    addListenerSpy.mockClear()
    const replaceSpy = vi.spyOn(tooltipEl, 'replaceChildren')
    for (let i = 0; i < 120; i++) {
      createCustomTooltip(
        makeContext({ dataIndex: Math.floor(i / 40), caretX: 100 + (i % 500), caretY: 60 }),
        false,
        true,
        false,
        clickHandler,
      )
    }
    expect(addListenerSpy).not.toHaveBeenCalled()
    // Initial index 0 already rendered; only indices 1 and 2 trigger DOM rebuilds across 120 frames
    expect(replaceSpy).toHaveBeenCalledTimes(2)

    chart.destroy()
  })

  it('leaks 0 document touchstart listeners, timers, or tooltip elements across 50 touch mount/unmount cycles', () => {
    vi.useFakeTimers()
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true })

    const activeTouchListeners = new Set<EventListenerOrEventListenerObject>()
    const origAdd = document.addEventListener.bind(document)
    const origRemove = document.removeEventListener.bind(document)
    vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'touchstart' && listener)
        activeTouchListeners.add(listener)
      return origAdd(type, listener, options)
    })
    vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
      if (type === 'touchstart' && listener)
        activeTouchListeners.delete(listener)
      return origRemove(type, listener, options)
    })

    const destroyedCharts: MockChartSetup['chart'][] = []
    for (let i = 0; i < 50; i++) {
      const { parent, chart, makeContext } = createMockChart(10)
      createCustomTooltip(makeContext({ dataIndex: i % 3, caretX: 200, caretY: 100 }))
      expect(parent.querySelectorAll('.chartjs-tooltip')).toHaveLength(1)
      // Alternate between plugin hook and chart.destroy()
      if (i % 2 === 0)
        chartTooltipCleanupPlugin.beforeDestroy(chart as unknown as Parameters<typeof cleanupChartTooltip>[0] & Record<string, any>)
      else
        chart.destroy()
      expect(parent.querySelectorAll('.chartjs-tooltip')).toHaveLength(0)
      parent.remove()
      destroyedCharts.push(chart)
    }

    expect(activeTouchListeners.size).toBe(0)
    expect(document.querySelectorAll('.chartjs-tooltip')).toHaveLength(0)

    // Advance past the 3000ms mobile auto-hide timer; no cleared timers should fire
    vi.advanceTimersByTime(5000)
    for (const chart of destroyedCharts)
      expect(chart.update).not.toHaveBeenCalled()
  })

  it('auto-detaches document touchstart listener when a chart canvas is removed without calling destroy', () => {
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true })

    const activeTouchListeners = new Set<EventListenerOrEventListenerObject>()
    const origAdd = document.addEventListener.bind(document)
    const origRemove = document.removeEventListener.bind(document)
    vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'touchstart' && listener)
        activeTouchListeners.add(listener)
      return origAdd(type, listener, options)
    })
    vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
      if (type === 'touchstart' && listener)
        activeTouchListeners.delete(listener)
      return origRemove(type, listener, options)
    })

    // First verify an active connected chart still dismisses on outside touchstart
    const active = createMockChart(3)
    createCustomTooltip(active.makeContext({ dataIndex: 0 }))
    const activeTooltip = active.parent.querySelector<HTMLElement>('.chartjs-tooltip')!
    expect(activeTooltip.style.opacity).toBe('1')
    expect(activeTouchListeners.size).toBe(1)

    // Touch inside canvas keeps tooltip open
    active.canvas.dispatchEvent(new Event('touchstart', { bubbles: true }))
    expect(activeTooltip.style.opacity).toBe('1')

    // Touch outside canvas dismisses tooltip
    document.body.dispatchEvent(new Event('touchstart', { bubbles: true }))
    expect(activeTooltip.style.opacity).toBe('0')
    expect(active.chart.setActiveElements).toHaveBeenCalledWith([])

    // Now detach without calling chart.destroy()
    active.parent.remove()
    document.dispatchEvent(new Event('touchstart'))
    expect(activeTouchListeners.size).toBe(0)
  })
})
