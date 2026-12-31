import type { Chart, TooltipItem as ChartTooltipItem, TooltipModel } from 'chart.js'
import { formatLocalDateLong, utcCalendarDayAsLocalDate } from '~/services/date'
import { createNumberFormatter, formatNumberValue, getFormatLocale } from '~/services/formatLocale'

interface TooltipContext {
  chart: Chart
  tooltip: TooltipModel<'bar' | 'line'>
}

interface ProcessedTooltipItem {
  text: string
  value: number
  count?: number | null
  bgColor: string
  borderColor: string
  appId?: string
}

interface CachedPointSnapshot {
  datasetIndex: number
  dataIndex: number
  parsedY: number
  baseValue: number
  count: number | null
  label: string
  bgColor: string
  borderColor: string
  appId: string | undefined
}

interface CachedRenderHeader {
  isDark: boolean
  dataIndex: number
  isAccumulated: boolean
  hasMultipleDatasets: boolean
  dateKey: number
  totalCountLabel: string
  hasClickHandler: boolean
  locale: string
}

interface TooltipState {
  chart: Chart
  canvas: HTMLCanvasElement
  tooltipEl: HTMLElement
  bodyEl: HTMLElement | null
  hideTimer: ReturnType<typeof setTimeout> | null
  isHovered: boolean
  isVisible: boolean
  isDark: boolean
  lastHeader: CachedRenderHeader | null
  lastPoints: CachedPointSnapshot[]
  lastDataIndex: number
  lastTooltipDate: Date | null
  dateStartOrUseBillingPeriod: Date | boolean | undefined
  clickHandler: TooltipClickHandler | undefined
  hoveredRow: HTMLElement | null
  cachedCanvasWidth: number
  cachedCanvasHeight: number
  cachedTooltipWidth: number
  cachedTooltipHeight: number
  cachedBodyScrollable: boolean
  hasCachedLayout: boolean
  lastLeft: number | null
  lastTop: number | null
  pointerEvents: 'auto' | 'none'
  hoverHandlersAttached: boolean
  cleanedUp: boolean
}

export interface TooltipClickHandler {
  onAppClick?: (appId: string, clickContext?: { date: Date, dataIndex: number }) => void
  datasetIdKey?: 'appId' | 'breakdownId'
  appIdByLabel?: Record<string, string> // Maps app label/name to app ID
}

const MS_PER_DAY = 86_400_000
const tooltipStateByElement = new WeakMap<HTMLElement, TooltipState>()
const tooltipStateByChart = new WeakMap<Chart, TooltipState>()
const wrappedDestroyCharts = new WeakSet<Chart>()
const activeTouchStates = new Set<TooltipState>()
let documentTouchListenerAttached = false

let clickableRowTemplate: HTMLElement | null = null
let plainRowTemplate: HTMLElement | null = null

function createRowTemplate(clickable: boolean): HTMLElement {
  const rowEl = document.createElement('div')
  rowEl.style.display = 'flex'
  rowEl.style.alignItems = 'center'
  rowEl.style.marginBottom = '4px'
  rowEl.style.padding = '4px 6px'
  rowEl.style.marginLeft = '-6px'
  rowEl.style.marginRight = '-6px'
  rowEl.style.borderRadius = '4px'

  if (clickable) {
    rowEl.classList.add('tooltip-app-item')
    rowEl.style.cursor = 'pointer'
    rowEl.style.transition = 'background-color 0.15s ease'
  }

  const colorIndicator = document.createElement('div')
  colorIndicator.style.width = '12px'
  colorIndicator.style.height = '12px'
  colorIndicator.style.borderRadius = '2px'
  colorIndicator.style.marginRight = '8px'
  colorIndicator.style.flexShrink = '0'

  const textContent = document.createElement('span')
  textContent.style.fontSize = '11px'

  rowEl.appendChild(colorIndicator)
  rowEl.appendChild(textContent)
  return rowEl
}

function getRowTemplate(clickable: boolean): HTMLElement {
  if (clickable) {
    clickableRowTemplate ??= createRowTemplate(true)
    return clickableRowTemplate
  }
  plainRowTemplate ??= createRowTemplate(false)
  return plainRowTemplate
}

function setHoveredRow(state: TooltipState, nextRow: HTMLElement | null) {
  if (state.hoveredRow === nextRow)
    return
  if (state.hoveredRow)
    state.hoveredRow.style.backgroundColor = 'transparent'
  state.hoveredRow = nextRow
  if (nextRow)
    nextRow.style.backgroundColor = state.isDark ? 'rgba(55, 65, 81, 0.5)' : 'rgba(229, 231, 235, 0.8)'
}

function detachDocumentTouchListenerIfUnused() {
  if (documentTouchListenerAttached && activeTouchStates.size === 0) {
    document.removeEventListener('touchstart', handleDocumentTouchStart)
    documentTouchListenerAttached = false
  }
}

function cleanupTooltipState(state: TooltipState) {
  if (state.cleanedUp)
    return
  state.cleanedUp = true

  if (state.hideTimer !== null) {
    clearTimeout(state.hideTimer)
    state.hideTimer = null
  }
  setHoveredRow(state, null)
  state.isHovered = false
  state.isVisible = false
  state.tooltipEl.style.opacity = '0'

  activeTouchStates.delete(state)
  detachDocumentTouchListenerIfUnused()

  if (tooltipStateByChart.get(state.chart) === state)
    tooltipStateByChart.delete(state.chart)
  if (tooltipStateByElement.get(state.tooltipEl) === state)
    tooltipStateByElement.delete(state.tooltipEl)

  state.tooltipEl.remove()
}

function pruneDisconnectedTouchStates(exclude?: TooltipState) {
  for (const state of Array.from(activeTouchStates)) {
    if (state === exclude)
      continue
    if (state.cleanedUp || !state.canvas.isConnected || !state.tooltipEl.isConnected)
      cleanupTooltipState(state)
  }
}

function handleDocumentTouchStart(e: TouchEvent) {
  const target = e.target as Node | null
  for (const state of Array.from(activeTouchStates)) {
    if (state.cleanedUp || !state.canvas.isConnected || !state.tooltipEl.isConnected) {
      cleanupTooltipState(state)
      continue
    }
    if (!target || !state.canvas.contains(target)) {
      if (state.isVisible || state.tooltipEl.style.opacity !== '0') {
        state.tooltipEl.style.opacity = '0'
        state.isVisible = false
        clearTooltipSelection(state.chart)
      }
    }
  }
  detachDocumentTouchListenerIfUnused()
}

function registerTouchDismiss(state: TooltipState) {
  pruneDisconnectedTouchStates(state)
  activeTouchStates.add(state)
  if (!documentTouchListenerAttached) {
    document.addEventListener('touchstart', handleDocumentTouchStart, { passive: true })
    documentTouchListenerAttached = true
  }
}

function ensureChartDestroyCleanup(chart: Chart) {
  if (wrappedDestroyCharts.has(chart))
    return
  const originalDestroy = (chart as { destroy?: (...args: unknown[]) => unknown }).destroy
  if (typeof originalDestroy !== 'function' || !Object.isExtensible(chart))
    return

  wrappedDestroyCharts.add(chart)
  try {
    ;(chart as { destroy: (...args: unknown[]) => unknown }).destroy = function wrappedDestroy(this: Chart, ...args: unknown[]) {
      cleanupChartTooltip(this)
      return Reflect.apply(originalDestroy, this, args)
    }
  }
  catch {
    // Non-writable destroy property; plugin hooks and touchstart disconnect guard still clean up.
  }
}

export function cleanupChartTooltip(chart: Chart | null | undefined) {
  if (!chart)
    return

  const state = tooltipStateByChart.get(chart)
  if (state) {
    cleanupTooltipState(state)
    return
  }

  const tooltipEl = chart.canvas?.parentNode?.querySelector('.chartjs-tooltip') as HTMLElement | null
  if (tooltipEl) {
    const fallbackState = tooltipStateByElement.get(tooltipEl)
    if (fallbackState && fallbackState.chart === chart)
      cleanupTooltipState(fallbackState)
  }
}

export const chartTooltipCleanupPlugin = {
  id: 'chartTooltipCleanup',
  beforeDestroy(chart: Chart) {
    cleanupChartTooltip(chart)
  },
  afterDestroy(chart: Chart) {
    cleanupChartTooltip(chart)
  },
}

function getCanvasContext(ctx: unknown): CanvasRenderingContext2D | null {
  if (ctx && typeof (ctx as CanvasRenderingContext2D).save === 'function')
    return ctx as CanvasRenderingContext2D

  return null
}

function hasConnectedCanvas(chart: Pick<Chart, 'canvas' | 'ctx'>): boolean {
  const ctx = getCanvasContext(chart.ctx)
  const canvas = chart.canvas ?? ctx?.canvas
  return canvas?.isConnected !== false
}

function canSafelyUpdateChart(chart: Chart): boolean {
  return !!getCanvasContext(chart.ctx) && hasConnectedCanvas(chart)
}

function clearTooltipSelection(chart: Chart) {
  if (!canSafelyUpdateChart(chart))
    return

  chart.setActiveElements([])
  chart.update('none')
}

const formatTooltipNumber = createNumberFormatter({ minimumFractionDigits: 0, maximumFractionDigits: 1 })

// Whole counts (builds, uploads, devices) must render as integers ("4", not
// "4.0"); only genuinely fractional values (percentages, GB) keep one decimal.
export function formatTooltipValue(value: unknown) {
  if (typeof value !== 'number' || Number.isNaN(value))
    return '0'

  return formatTooltipNumber(value)
}

/**
 * Calculate the actual date from the chart data index
 * @param dataIndex The index in the chart data array
 * @param dateStartOrUseBillingPeriod Either a Date for billing start, or boolean (false = last 30 days mode)
 */
function getDateFromIndex(dataIndex: number, dateStartOrUseBillingPeriod?: Date | boolean): Date {
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)

  if (dateStartOrUseBillingPeriod instanceof Date) {
    // Billing period mode: start from billing start date (UTC day)
    const date = new Date(dateStartOrUseBillingPeriod)
    date.setUTCHours(0, 0, 0, 0)
    date.setUTCDate(date.getUTCDate() + dataIndex)
    return date
  }

  // Last 30 days mode (dateStartOrUseBillingPeriod is false or undefined)
  const date = new Date(today)
  date.setUTCDate(date.getUTCDate() - 29 + dataIndex) // 29 days ago + index
  return date
}

/**
 * Format a date for tooltip display using the app's locale (e.g., "December 10" in English, "10 décembre" in French)
 */
function formatDateForTooltip(date: Date): string {
  return formatLocalDateLong(utcCalendarDayAsLocalDate(date))
}

function getDatasetBaseValue(
  chart: Chart | undefined,
  dataset: any,
  datasetIndex: number,
  dataIndex: number,
  parsedY: unknown,
  isAccumulated: boolean = false,
) {
  const metaValues = Array.isArray(dataset?.metaBaseValues) ? dataset.metaBaseValues as Array<number | null> : null
  if (metaValues) {
    const candidate = metaValues[dataIndex]
    if (typeof candidate === 'number' && Number.isFinite(candidate))
      return candidate
    return null
  }

  if (typeof parsedY !== 'number' || Number.isNaN(parsedY))
    return null

  // In non-accumulated charts, parsedY is already the real value.
  if (!isAccumulated)
    return parsedY

  if (!chart || datasetIndex <= 0)
    return parsedY

  const previousDataset: any = chart.data?.datasets?.[datasetIndex - 1]
  const previousRaw = Array.isArray(previousDataset?.data) ? previousDataset.data[dataIndex] : undefined
  const previousValue = typeof previousRaw === 'number' && Number.isFinite(previousRaw) ? previousRaw : 0
  return parsedY - previousValue
}

function resolveTooltipAppId(
  dataset: any,
  label: string,
  clickHandler: TooltipClickHandler | undefined,
  hasClickHandler: boolean,
): string | undefined {
  if (!hasClickHandler || !clickHandler)
    return undefined
  const candidateId: unknown = clickHandler.datasetIdKey
    ? dataset?.[clickHandler.datasetIdKey]
    : clickHandler.appIdByLabel?.[label]
  return typeof candidateId === 'string' ? candidateId : undefined
}

function getDateKey(dateStartOrUseBillingPeriod: Date | boolean | undefined): number {
  if (dateStartOrUseBillingPeriod instanceof Date)
    return dateStartOrUseBillingPeriod.getTime()
  return Math.floor(Date.now() / MS_PER_DAY)
}

function matchesLastRender(
  state: TooltipState,
  header: CachedRenderHeader,
  chart: Chart,
  dataPoints: TooltipModel<'bar' | 'line'>['dataPoints'],
  labelColors: TooltipModel<'bar' | 'line'>['labelColors'],
  clickHandler: TooltipClickHandler | undefined,
): boolean {
  const prevHeader = state.lastHeader
  if (!prevHeader)
    return false

  if (
    prevHeader.isDark !== header.isDark
    || prevHeader.dataIndex !== header.dataIndex
    || prevHeader.isAccumulated !== header.isAccumulated
    || prevHeader.hasMultipleDatasets !== header.hasMultipleDatasets
    || prevHeader.dateKey !== header.dateKey
    || prevHeader.totalCountLabel !== header.totalCountLabel
    || prevHeader.hasClickHandler !== header.hasClickHandler
    || prevHeader.locale !== header.locale
  ) {
    return false
  }

  const prevPoints = state.lastPoints
  if (prevPoints.length !== dataPoints.length)
    return false

  for (let i = 0; i < dataPoints.length; i++) {
    const prev = prevPoints[i]
    const dp = dataPoints[i]
    const datasetIndex = dp.datasetIndex ?? 0
    const dpDataIndex = dp.dataIndex ?? 0
    if (prev.datasetIndex !== datasetIndex || prev.dataIndex !== dpDataIndex)
      return false

    const parsedY = typeof dp.parsed?.y === 'number' && Number.isFinite(dp.parsed.y) ? dp.parsed.y : Number.NaN
    if (!Object.is(prev.parsedY, parsedY))
      return false

    const dataset = dp.dataset as any
    const label = dataset?.label ?? ''
    if (prev.label !== label)
      return false

    const baseValue = getDatasetBaseValue(chart, dataset, datasetIndex, dpDataIndex, dp.parsed?.y, header.isAccumulated)
    const numericValue = typeof baseValue === 'number' && Number.isFinite(baseValue) ? baseValue : 0
    if (prev.baseValue !== numericValue)
      return false

    const countValues = Array.isArray(dataset?.metaCountValues) ? dataset.metaCountValues as Array<number | null | undefined> : null
    const countCandidate = countValues ? countValues[dpDataIndex] : null
    const numericCount = typeof countCandidate === 'number' && Number.isFinite(countCandidate)
      ? Math.max(0, Math.round(countCandidate))
      : null
    if (prev.count !== numericCount)
      return false

    const colors = labelColors?.[i]
    const bgColor = typeof colors?.backgroundColor === 'string' ? colors.backgroundColor : '#666'
    const borderColor = typeof colors?.borderColor === 'string' ? colors.borderColor : '#999'
    if (prev.bgColor !== bgColor || prev.borderColor !== borderColor)
      return false

    const appId = resolveTooltipAppId(dataset, label, clickHandler, header.hasClickHandler)
    if (prev.appId !== appId)
      return false
  }

  return true
}

function attachDelegatedItemHandlers(state: TooltipState) {
  const { tooltipEl } = state

  tooltipEl.addEventListener('mouseover', (e) => {
    if (!state.clickHandler?.onAppClick) {
      setHoveredRow(state, null)
      return
    }
    const target = e.target as Element | null
    const rowEl = target?.closest?.('.tooltip-app-item[data-app-id]') as HTMLElement | null
    setHoveredRow(state, rowEl && tooltipEl.contains(rowEl) ? rowEl : null)
  })

  tooltipEl.addEventListener('mouseout', (e) => {
    const related = e.relatedTarget as Element | null
    const nextRow = related?.closest?.('.tooltip-app-item[data-app-id]') as HTMLElement | null
    if (!nextRow || !tooltipEl.contains(nextRow))
      setHoveredRow(state, null)
  })

  tooltipEl.addEventListener('click', (e) => {
    const onAppClick = state.clickHandler?.onAppClick
    if (!onAppClick)
      return
    const target = e.target as Element | null
    const rowEl = target?.closest?.('.tooltip-app-item[data-app-id]') as HTMLElement | null
    const appId = rowEl?.dataset.appId
    if (!appId || !tooltipEl.contains(rowEl))
      return
    e.stopPropagation()
    const date = state.lastTooltipDate ?? getDateFromIndex(state.lastDataIndex, state.dateStartOrUseBillingPeriod)
    onAppClick(appId, { date, dataIndex: state.lastDataIndex })
    tooltipEl.style.opacity = '0'
    state.isVisible = false
  })
}

function getOrCreateTooltipState(chart: Chart, canvas: HTMLCanvasElement, isDark: boolean): TooltipState {
  let state = tooltipStateByChart.get(chart)
  if (state && !state.cleanedUp && state.tooltipEl.parentNode === canvas.parentNode) {
    state.canvas = canvas
    state.isDark = isDark
    return state
  }

  let tooltipEl = canvas.parentNode?.querySelector('.chartjs-tooltip') as HTMLElement | null
  if (tooltipEl) {
    const existing = tooltipStateByElement.get(tooltipEl)
    if (existing && !existing.cleanedUp) {
      if (existing.chart !== chart) {
        if (tooltipStateByChart.get(existing.chart) === existing)
          tooltipStateByChart.delete(existing.chart)
        existing.chart = chart
        existing.canvas = canvas
        existing.lastHeader = null
        existing.lastPoints = []
        existing.hasCachedLayout = false
        existing.lastLeft = null
        existing.lastTop = null
        tooltipStateByChart.set(chart, existing)
        ensureChartDestroyCleanup(chart)
      }
      existing.isDark = isDark
      return existing
    }
  }
  else {
    tooltipEl = document.createElement('div')
    tooltipEl.className = 'chartjs-tooltip'
    tooltipEl.style.opacity = '0'
    tooltipEl.style.position = 'absolute'
    tooltipEl.style.backdropFilter = 'blur(12px)'
    tooltipEl.style.borderRadius = '8px'
    // Default to non-interactive; we'll enable pointer events when needed
    tooltipEl.style.pointerEvents = 'none'
    tooltipEl.style.transform = 'translate(-50%, 0)'
    tooltipEl.style.transition = 'opacity .1s ease, left .1s ease, top .1s ease, transform .1s ease'
    tooltipEl.style.boxShadow = '0 10px 30px rgba(0, 0, 0, 0.15), 0 4px 10px rgba(0, 0, 0, 0.1)'
    tooltipEl.style.zIndex = '1000'
    tooltipEl.style.fontSize = '12px'
    tooltipEl.style.maxHeight = '60vh'
    tooltipEl.style.overflow = 'hidden'
    tooltipEl.style.width = 'max-content'
    tooltipEl.style.minWidth = '200px'
    tooltipEl.style.maxWidth = '300px'
    canvas.parentNode?.appendChild(tooltipEl)
  }

  state = {
    chart,
    canvas,
    tooltipEl,
    bodyEl: tooltipEl.querySelector('.tooltip-body') as HTMLElement | null,
    hideTimer: null,
    isHovered: false,
    isVisible: false,
    isDark,
    lastHeader: null,
    lastPoints: [],
    lastDataIndex: 0,
    lastTooltipDate: null,
    dateStartOrUseBillingPeriod: undefined,
    clickHandler: undefined,
    hoveredRow: null,
    cachedCanvasWidth: -1,
    cachedCanvasHeight: -1,
    cachedTooltipWidth: 0,
    cachedTooltipHeight: 0,
    cachedBodyScrollable: false,
    hasCachedLayout: false,
    lastLeft: null,
    lastTop: null,
    pointerEvents: 'none',
    hoverHandlersAttached: false,
    cleanedUp: false,
  }

  attachDelegatedItemHandlers(state)
  tooltipStateByElement.set(tooltipEl, state)
  tooltipStateByChart.set(chart, state)
  ensureChartDestroyCleanup(chart)
  return state
}

/**
 * Creates a custom Chart.js tooltip with smart positioning and scrollable content
 * @param context Chart.js tooltip context
 * @param isAccumulated Whether the chart is in accumulated mode
 * @param hasMultipleDatasets Whether the chart has multiple datasets (apps)
 * @param dateStartOrUseBillingPeriod Either a Date for billing start, or boolean for mode
 * @param clickHandler Optional click handler for interactive tooltip items
 */
export function createCustomTooltip(context: TooltipContext, isAccumulated: boolean = false, hasMultipleDatasets: boolean = true, dateStartOrUseBillingPeriod?: Date | boolean, clickHandler?: TooltipClickHandler, totalCountLabel: string = 'Total devices') {
  const { chart, tooltip } = context
  const { canvas } = chart
  // Chart.js invokes this outside Vue's component scope on every hover.
  // Read the applied theme without registering new storage or media listeners.
  const isDark = document.documentElement.classList.contains('dark')
  const isMobile = 'ontouchstart' in window || navigator.maxTouchPoints > 0

  const state = getOrCreateTooltipState(chart, canvas, isDark)
  const { tooltipEl } = state
  state.clickHandler = clickHandler
  state.dateStartOrUseBillingPeriod = dateStartOrUseBillingPeriod

  if (isMobile)
    registerTouchDismiss(state)

  // Clear any existing auto-hide timer
  if (state.hideTimer !== null) {
    clearTimeout(state.hideTimer)
    state.hideTimer = null
  }

  // Hide if no tooltip (but not if user is hovering over the tooltip for interactive mode)
  if (tooltip.opacity === 0) {
    // If tooltip is being hovered and we have click handlers, don't hide it
    if (state.isHovered && clickHandler?.onAppClick) {
      return
    }
    if (state.isVisible || tooltipEl.style.opacity !== '0') {
      tooltipEl.style.opacity = '0'
      state.isVisible = false
    }
    return
  }

  // Auto-hide on mobile after 3 seconds
  if (isMobile) {
    state.hideTimer = setTimeout(() => {
      state.hideTimer = null
      if (state.cleanedUp)
        return
      state.tooltipEl.style.opacity = '0'
      state.isVisible = false
      // Trigger chart update to clear tooltip
      clearTooltipSelection(state.chart)
    }, 3000)
  }

  const theme = isDark ? 'dark' : 'light'
  if (tooltipEl.dataset.tooltipTheme !== theme) {
    tooltipEl.dataset.tooltipTheme = theme
    tooltipEl.style.background = isDark ? 'rgba(17, 24, 39, 0.97)' : 'rgba(255, 255, 255, 1)'
    tooltipEl.style.color = isDark ? 'white' : 'black'
    tooltipEl.style.border = isDark ? '1px solid rgba(55, 65, 81, 0.6)' : '1px solid rgba(209, 213, 219, 0.8)'
  }

  const hasClickHandler = !!clickHandler?.onAppClick
  let contentChanged = false

  // Set content only when rendered data/theme/options actually changed
  if (tooltip.body) {
    const dataPoints = tooltip.dataPoints || []
    const labelColors = tooltip.labelColors || []
    const dataIndex = dataPoints[0]?.dataIndex ?? 0
    const renderHeader: CachedRenderHeader = {
      isDark,
      dataIndex,
      isAccumulated,
      hasMultipleDatasets,
      dateKey: getDateKey(dateStartOrUseBillingPeriod),
      totalCountLabel,
      hasClickHandler,
      locale: getFormatLocale(),
    }

    if (!matchesLastRender(state, renderHeader, chart, dataPoints, labelColors, clickHandler)) {
      contentChanged = true
      const tooltipDate = getDateFromIndex(dataIndex, dateStartOrUseBillingPeriod)
      const formattedTitle = formatDateForTooltip(tooltipDate)

      const nextPoints: CachedPointSnapshot[] = Array.from({ length: dataPoints.length })
      const items: ProcessedTooltipItem[] = []

      for (let i = 0; i < dataPoints.length; i++) {
        const dataPoint = dataPoints[i]
        const datasetIndex = dataPoint.datasetIndex ?? 0
        const dpDataIndex = dataPoint.dataIndex ?? 0
        const dataset = dataPoint.dataset as any
        const parsedY = typeof dataPoint.parsed?.y === 'number' && Number.isFinite(dataPoint.parsed.y) ? dataPoint.parsed.y : Number.NaN
        const baseValue = getDatasetBaseValue(chart, dataset, datasetIndex, dpDataIndex, dataPoint.parsed?.y, isAccumulated)
        const numericValue = typeof baseValue === 'number' && Number.isFinite(baseValue) ? baseValue : 0
        const countValues = Array.isArray(dataset?.metaCountValues) ? dataset.metaCountValues as Array<number | null | undefined> : null
        const countCandidate = countValues ? countValues[dpDataIndex] : null
        const numericCount = typeof countCandidate === 'number' && Number.isFinite(countCandidate)
          ? Math.max(0, Math.round(countCandidate))
          : null
        const label = dataset?.label ?? ''
        const appId = resolveTooltipAppId(dataset, label, clickHandler, hasClickHandler)
        const colors = labelColors[i]
        const bgColor = typeof colors?.backgroundColor === 'string' ? colors.backgroundColor : '#666'
        const borderColor = typeof colors?.borderColor === 'string' ? colors.borderColor : '#999'

        nextPoints[i] = {
          datasetIndex,
          dataIndex: dpDataIndex,
          parsedY,
          baseValue: numericValue,
          count: numericCount,
          label,
          bgColor,
          borderColor,
          appId,
        }

        if (numericValue !== 0 || (numericCount ?? 0) !== 0) {
          const formattedValue = numericCount !== null
            ? `${formatTooltipValue(numericValue)}% (${formatNumberValue(numericCount)})`
            : formatTooltipValue(numericValue)
          items.push({
            text: `${formattedValue} - ${label}`,
            value: numericValue,
            count: numericCount,
            bgColor,
            borderColor,
            appId,
          })
        }
      }

      // Sort by value in descending order (highest to lowest)
      items.sort((a, b) => b.value - a.value)

      // Calculate total value based on mode - matching UsageCard logic
      let totalValue = 0
      const isSingleApp = !hasMultipleDatasets
      if (isSingleApp && isAccumulated) {
        // Single app cumulative mode: for the tooltip at a specific point,
        // we show the accumulated value at that point (which is already calculated in the data)
        const firstParsedY = (dataPoints[0] as any)?.parsed?.y
        totalValue = dataPoints.length > 0 ? firstParsedY : 0
      }
      else {
        for (let i = 0; i < items.length; i++)
          totalValue += items[i].value
      }

      let totalCount = 0
      let hasCountValues = false
      for (let i = 0; i < items.length; i++) {
        const count = items[i].count
        if (typeof count === 'number') {
          hasCountValues = true
          totalCount += count
        }
      }

      const titleColor = isDark ? '#e5e7eb' : '#374151'
      const totalColor = isDark ? '#60a5fa' : '#2563eb'
      const container = document.createElement('div')
      container.style.padding = '12px'

      // Add title with formatted date
      const titleEl = document.createElement('div')
      titleEl.style.fontWeight = '600'
      titleEl.style.marginBottom = '4px'
      titleEl.style.color = titleColor
      titleEl.textContent = formattedTitle
      container.appendChild(titleEl)

      // Add total value
      if (items.length > 1) {
        const totalEl = document.createElement('div')
        totalEl.style.fontWeight = '600'
        totalEl.style.marginBottom = '8px'
        totalEl.style.paddingBottom = '8px'
        totalEl.style.borderBottom = `1px solid ${isDark ? 'rgba(75, 85, 99, 0.3)' : 'rgba(209, 213, 219, 0.3)'}`
        totalEl.style.color = totalColor
        totalEl.textContent = hasCountValues
          ? `${totalCountLabel}: ${formatNumberValue(Math.round(totalCount))}`
          : `Total: ${formatTooltipValue(totalValue)}`
        container.appendChild(totalEl)
      }

      // Add body with scrollable content (now sorted)
      const bodyEl = document.createElement('div')
      bodyEl.className = 'tooltip-body'
      bodyEl.style.maxHeight = 'var(--tooltip-body-max-height, 40vh)'
      bodyEl.style.overflowY = 'auto'

      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        const isClickable = hasClickHandler && !!item.appId
        const rowEl = getRowTemplate(isClickable).cloneNode(true) as HTMLElement
        const colorIndicator = rowEl.firstChild as HTMLElement
        const textContent = rowEl.lastChild as HTMLElement

        colorIndicator.style.backgroundColor = item.bgColor
        colorIndicator.style.border = `1px solid ${item.borderColor}`

        if (isClickable)
          rowEl.dataset.appId = item.appId

        textContent.textContent = item.text
        bodyEl.appendChild(rowEl)
      }

      container.appendChild(bodyEl)
      state.hoveredRow = null
      tooltipEl.replaceChildren(container)
      state.bodyEl = bodyEl
      state.lastHeader = renderHeader
      state.lastPoints = nextPoints
      state.lastDataIndex = dataIndex
      state.lastTooltipDate = tooltipDate
      state.hasCachedLayout = false
    }
  }

  // Position tooltip with smart viewport bounds checking and batched layout reads
  const bodyScrollable = positionTooltip(state, chart, canvas, tooltip, contentChanged, hasClickHandler)

  // Enable pointer events only when needed (clicks or scrolling)
  const needsInteraction = hasClickHandler || bodyScrollable
  const nextPointerEvents: 'auto' | 'none' = needsInteraction ? 'auto' : 'none'
  if (state.pointerEvents !== nextPointerEvents) {
    state.pointerEvents = nextPointerEvents
    tooltipEl.style.pointerEvents = nextPointerEvents
  }

  if (needsInteraction && !state.hoverHandlersAttached) {
    tooltipEl.addEventListener('mouseenter', () => {
      state.isHovered = true
      if (state.hideTimer !== null) {
        clearTimeout(state.hideTimer)
        state.hideTimer = null
      }
    })
    tooltipEl.addEventListener('mouseleave', () => {
      state.isHovered = false
      setHoveredRow(state, null)
      if (state.hideTimer !== null)
        clearTimeout(state.hideTimer)
      state.hideTimer = setTimeout(() => {
        state.hideTimer = null
        if (!state.cleanedUp && !state.isHovered) {
          state.tooltipEl.style.opacity = '0'
          state.isVisible = false
          clearTooltipSelection(state.chart)
        }
      }, 100)
    })
    state.hoverHandlersAttached = true
  }
}

/**
 * Positions the tooltip element with intelligent viewport bounds checking.
 * Batches layout reads before position writes and reuses measured dimensions
 * while content and canvas bounds remain unchanged.
 */
function positionTooltip(
  state: TooltipState,
  chart: Chart,
  canvas: HTMLCanvasElement,
  tooltip: TooltipModel<'bar' | 'line'>,
  contentChanged: boolean,
  hasClickHandler: boolean,
): boolean {
  const { tooltipEl } = state

  // Prefer Chart.js's cached CSS dimensions when available to avoid a layout read per frame.
  const chartWidth = typeof chart.width === 'number' && chart.width > 0 ? chart.width : null
  const chartHeight = typeof chart.height === 'number' && chart.height > 0 ? chart.height : null
  const canReuseCachedBounds = !contentChanged && state.hasCachedLayout && chartWidth === null && state.cachedCanvasWidth >= 0

  const canvasWidth = chartWidth ?? (canReuseCachedBounds ? state.cachedCanvasWidth : canvas.offsetWidth)
  const canvasHeight = chartHeight ?? (canReuseCachedBounds ? state.cachedCanvasHeight : canvas.offsetHeight)
  const sizeChanged = canvasWidth !== state.cachedCanvasWidth || canvasHeight !== state.cachedCanvasHeight

  if (sizeChanged || !state.hasCachedLayout) {
    // Constrain tooltip size to the canvas to avoid clipping in dense charts
    const maxTooltipWidth = Math.max(180, canvasWidth - 20)
    const maxTooltipHeight = Math.max(160, canvasHeight - 20)
    if (sizeChanged) {
      tooltipEl.style.maxWidth = `${Math.min(320, maxTooltipWidth)}px`
      tooltipEl.style.minWidth = `${Math.min(200, maxTooltipWidth)}px`
      tooltipEl.style.maxHeight = `${maxTooltipHeight}px`
      // Reserve space for title/total padding so body can scroll without nested scrollbars
      const bodyMaxHeight = Math.max(120, maxTooltipHeight - 80)
      tooltipEl.style.setProperty('--tooltip-body-max-height', `${bodyMaxHeight}px`)
    }

    // Batch layout reads together BEFORE writing left/top/opacity so layout runs at most once.
    const tooltipRect = tooltipEl.getBoundingClientRect()
    state.cachedCanvasWidth = canvasWidth
    state.cachedCanvasHeight = canvasHeight
    state.cachedTooltipWidth = tooltipRect.width
    state.cachedTooltipHeight = tooltipRect.height
    state.cachedBodyScrollable = hasClickHandler
      ? false
      : (!!state.bodyEl && state.bodyEl.scrollHeight > state.bodyEl.clientHeight)
    state.hasCachedLayout = true
  }

  const tooltipWidth = state.cachedTooltipWidth
  const tooltipHeight = state.cachedTooltipHeight

  // Position relative to the canvas parent (which is where tooltip is appended)
  // Use tooltip.caretX/Y directly since they're relative to the canvas
  let left = tooltip.caretX
  let top = tooltip.caretY

  // Horizontal positioning - keep tooltip within canvas bounds
  // Center the tooltip on the caret position, then clamp within bounds
  const halfWidth = tooltipWidth / 2
  const minLeft = halfWidth + 10
  const maxLeft = canvasWidth - halfWidth - 10
  if (minLeft > maxLeft) {
    left = canvasWidth / 2
  }
  else {
    left = Math.min(Math.max(left, minLeft), maxLeft)
  }

  // Vertical positioning - prefer below caret, then above; clamp to canvas
  const minTop = 10
  const maxTop = canvasHeight - tooltipHeight - 10
  if (tooltipHeight + 20 > canvasHeight) {
    top = minTop
  }
  else if (top + tooltipHeight > canvasHeight - 10) {
    top = tooltip.caretY - tooltipHeight - 10
  }
  if (top < minTop)
    top = minTop
  if (maxTop >= minTop && top > maxTop)
    top = maxTop

  // Apply position writes only when changed
  if (state.lastLeft !== left) {
    state.lastLeft = left
    tooltipEl.style.left = `${left}px`
  }
  if (state.lastTop !== top) {
    state.lastTop = top
    tooltipEl.style.top = `${top}px`
  }
  if (!state.isVisible || tooltipEl.style.opacity !== '1') {
    tooltipEl.style.opacity = '1'
    state.isVisible = true
  }

  return state.cachedBodyScrollable
}

/**
 * Plugin to draw vertical line at tooltip position
 */
interface VerticalLinePluginOptions {
  color?: string
  glowColor?: string
  lineWidth?: number
  glowWidth?: number
  dash?: number[]
  glowDash?: number[]
}

function isDarkMode() {
  if (typeof document !== 'undefined' && document.documentElement.classList.contains('dark'))
    return true

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function')
    return window.matchMedia('(prefers-color-scheme: dark)').matches

  return false
}

export const verticalLinePlugin = {
  id: 'verticalLine',
  beforeDestroy(chart: Chart) {
    cleanupChartTooltip(chart)
  },
  afterDatasetsDraw(chart: Chart) {
    if (!hasConnectedCanvas(chart))
      return

    const active = chart.tooltip?.getActiveElements()
    if (chart.tooltip && active && active.length > 0) {
      const activePoint = active[0]
      const ctx = getCanvasContext(chart.ctx)
      if (!ctx)
        return
      const x = activePoint.element.x
      const topY = chart.scales.y.top
      const bottomY = chart.scales.y.bottom
      const pluginOptions = (chart.options?.plugins as any)?.verticalLine as VerticalLinePluginOptions | undefined
      const dark = isDarkMode()

      const lineColor = pluginOptions?.color ?? (dark ? 'rgba(255, 255, 255, 0.7)' : 'rgba(49, 70, 87, 0.6)')
      const glowColor = pluginOptions?.glowColor ?? (dark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(129, 140, 248, 0.25)')
      const lineWidth = pluginOptions?.lineWidth ?? 2
      const glowWidth = pluginOptions?.glowWidth ?? 4
      const dash = pluginOptions?.dash ?? [8, 4]
      const glowDash = pluginOptions?.glowDash ?? dash

      // Save context state
      ctx.save()

      // Set higher z-index by drawing last
      ctx.globalCompositeOperation = 'source-over'

      // Draw vertical line with more visibility
      ctx.beginPath()
      ctx.moveTo(x, topY)
      ctx.lineTo(x, bottomY)
      ctx.lineWidth = lineWidth
      ctx.strokeStyle = lineColor
      ctx.setLineDash(dash)
      ctx.stroke()

      if (glowWidth > 0 && glowColor) {
        // Draw a subtle glow effect for better visibility
        ctx.beginPath()
        ctx.moveTo(x, topY)
        ctx.lineTo(x, bottomY)
        ctx.lineWidth = glowWidth
        ctx.strokeStyle = glowColor
        ctx.setLineDash(glowDash)
        ctx.stroke()
      }

      // Restore context state
      ctx.restore()
    }
  },
}

interface TodayLinePluginOptions {
  enabled?: boolean
  xIndex?: number
  label?: string
  color?: string
  glowColor?: string
  badgeFill?: string
  textColor?: string
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  const r = Math.min(radius, width / 2, height / 2)

  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + width - r, y)
  ctx.quadraticCurveTo(x + width, y, x + width, y + r)
  ctx.lineTo(x + width, y + height - r)
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  ctx.lineTo(x + r, y + height)
  ctx.quadraticCurveTo(x, y + height, x, y + height - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function resolveScale(chart: Chart, axisId: 'x' | 'y') {
  const scale = (chart.scales as Record<string, any>)[axisId]
  if (scale)
    return scale

  // Fallback to first matching axis for legacy ids
  const fallbackKey = Object.keys(chart.scales).find(key => key.toLowerCase().startsWith(axisId))
  return fallbackKey ? (chart.scales as Record<string, any>)[fallbackKey] : undefined
}

export const todayLinePlugin = {
  id: 'todayLine',
  afterDatasetsDraw(chart: Chart, _args: unknown, pluginOptions?: TodayLinePluginOptions) {
    const options = pluginOptions ?? {}
    if (!options.enabled)
      return

    if (!hasConnectedCanvas(chart))
      return

    const xScale = resolveScale(chart, 'x')
    const yScale = resolveScale(chart, 'y')
    if (!xScale || !yScale)
      return

    const index = typeof options.xIndex === 'number' ? options.xIndex : -1
    if (index < 0)
      return

    const x = typeof xScale.getPixelForValue === 'function'
      ? xScale.getPixelForValue(index)
      : undefined

    if (typeof x !== 'number' || Number.isNaN(x))
      return

    const ctx = getCanvasContext(chart.ctx)
    if (!ctx)
      return
    const topY = yScale.top ?? chart.chartArea?.top
    const bottomY = yScale.bottom ?? chart.chartArea?.bottom
    if (typeof topY !== 'number' || typeof bottomY !== 'number')
      return

    const strokeColor = options.color ?? 'rgba(99, 102, 241, 0.6)'
    const glowColor = options.glowColor ?? 'rgba(159, 168, 255, 0.25)'

    ctx.save()
    ctx.globalCompositeOperation = 'source-over'

    ctx.beginPath()
    ctx.moveTo(x, topY)
    ctx.lineTo(x, bottomY)
    ctx.lineWidth = 2
    ctx.strokeStyle = strokeColor
    ctx.setLineDash([8, 4])
    ctx.stroke()

    ctx.beginPath()
    ctx.moveTo(x, topY)
    ctx.lineTo(x, bottomY)
    ctx.lineWidth = 4
    ctx.strokeStyle = glowColor
    ctx.setLineDash([8, 4])
    ctx.stroke()

    ctx.setLineDash([])

    if (options.label) {
      const badgeFill = options.badgeFill ?? 'rgba(199, 210, 254, 0.85)'
      const textColor = options.textColor ?? '#312e81'
      const fontSize = 12
      const paddingX = 10
      const paddingY = 6
      const badgeY = (chart.chartArea?.top ?? topY) + 8

      ctx.font = `${fontSize}px sans-serif`
      const labelWidth = ctx.measureText(options.label).width
      const badgeWidth = labelWidth + paddingX * 2
      const badgeHeight = fontSize + paddingY

      let badgeX = x - badgeWidth / 2
      const chartLeft = chart.chartArea?.left ?? 0
      const chartRight = chart.chartArea?.right ?? chart.width

      if (badgeX < chartLeft + 4)
        badgeX = chartLeft + 4
      if (badgeX + badgeWidth > chartRight - 4)
        badgeX = chartRight - badgeWidth - 4

      drawRoundedRect(ctx, badgeX, badgeY, badgeWidth, badgeHeight, 6)
      ctx.fillStyle = badgeFill
      ctx.fill()

      ctx.lineWidth = 1
      ctx.strokeStyle = strokeColor
      ctx.stroke()

      ctx.fillStyle = textColor
      ctx.fillText(options.label, badgeX + paddingX, badgeY + badgeHeight - paddingY / 2)
    }

    ctx.restore()
  },
}

/**
 * Creates tooltip configuration for Chart.js options
 * @param hasMultipleDatasets Whether the chart has multiple datasets (apps)
 * @param isAccumulated Whether the chart is in accumulated/cumulative mode
 * @param dateStartOrUseBillingPeriod Either a Date for billing start, or boolean for mode
 * @param clickHandler Optional click handler for interactive tooltip items
 * @returns Chart.js tooltip configuration object
 */
export function createTooltipConfig(hasMultipleDatasets: boolean, isAccumulated: boolean = false, dateStartOrUseBillingPeriod?: Date | boolean, clickHandler?: TooltipClickHandler, totalCountLabel?: string) {
  return {
    mode: 'index' as const,
    intersect: false,
    position: 'nearest' as const,
    // Always use custom tooltip for consistent design across single and multi-app views
    external: (context: TooltipContext) => createCustomTooltip(context, isAccumulated, hasMultipleDatasets, dateStartOrUseBillingPeriod, clickHandler, totalCountLabel),
    enabled: false, // Always disable default tooltip since we use custom
    callbacks: {
      title(tooltipItems: ChartTooltipItem<any>[]) {
        // Format the title to show full date like "December 10"
        const dataIndex = tooltipItems[0].dataIndex
        const date = getDateFromIndex(dataIndex, dateStartOrUseBillingPeriod)
        return formatDateForTooltip(date)
      },
      label(context: ChartTooltipItem<any>) {
        if (isAccumulated && !hasMultipleDatasets) {
          // For single dataset in accumulated mode, show total
          return `Total: ${formatNumberValue(context.parsed.y)}`
        }
        else if (hasMultipleDatasets) {
          const datasetIndex = context.datasetIndex ?? 0
          const dataIndex = context.dataIndex ?? 0
          const baseValue = getDatasetBaseValue(context.chart, context.dataset, datasetIndex, dataIndex, context.parsed?.y, isAccumulated)
          const numericValue = typeof baseValue === 'number' && Number.isFinite(baseValue) ? baseValue : 0
          const countValues = Array.isArray((context.dataset as any)?.metaCountValues)
            ? ((context.dataset as any).metaCountValues as Array<number | null | undefined>)
            : null
          const countCandidate = countValues ? countValues[dataIndex] : null
          const numericCount = typeof countCandidate === 'number' && Number.isFinite(countCandidate)
            ? Math.max(0, Math.round(countCandidate))
            : null
          if (numericCount !== null)
            return `${formatTooltipValue(numericValue)}% (${formatNumberValue(numericCount)}) - ${context.dataset.label}`
          return `${formatTooltipValue(numericValue)} - ${context.dataset.label}`
        }
        // For single dataset in daily mode, use default formatting
        return undefined
      },
      afterLabel(context: ChartTooltipItem<any>) {
        // In accumulated mode, show the daily value in parentheses
        if (isAccumulated && !hasMultipleDatasets && context.parsed.y > 0) {
          const dataIndex = context.dataIndex
          const currentValue = context.parsed.y
          const previousValue = dataIndex > 0 ? context.dataset.data[dataIndex - 1] : 0
          const dailyValue = currentValue - previousValue
          return dailyValue > 0 ? `(+${formatNumberValue(dailyValue)} today)` : undefined
        }
        return undefined
      },
    },
  }
}
