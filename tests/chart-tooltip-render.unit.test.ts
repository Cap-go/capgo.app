// @vitest-environment happy-dom

import { expect, it, vi } from 'vitest'
import { createCustomTooltip } from '../src/services/chartTooltip'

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
  }
})
