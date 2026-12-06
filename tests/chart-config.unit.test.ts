import { describe, expect, it } from 'vitest'
import { createStackedChartScales } from '../src/services/chartConfig'

describe('createStackedChartScales', () => {
  it('forces whole-number y ticks when precision is 0', () => {
    const scales = createStackedChartScales(true, true, { yPrecision: 0 })
    expect(scales.y.ticks?.precision).toBe(0)
    expect(scales.y.stacked).toBe(true)
  })

  it('leaves y tick precision unset by default', () => {
    const scales = createStackedChartScales(false, false)
    expect(scales.y.ticks).not.toHaveProperty('precision')
  })
})
