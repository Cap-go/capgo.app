import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'vue/compiler-sfc'

const source = readFileSync(new URL('../src/components/dashboard/TrialBanner.vue', import.meta.url), 'utf8')
const css = parse(source).descriptor.styles.map(style => style.content).join('\n').replace(/\/\*[\s\S]*?\*\//g, '')

/** Body of the first block whose selector is exactly `selector`. */
function block(selector: string) {
  const start = css.indexOf(`\n${selector} {`)
  expect(start, selector).toBeGreaterThanOrEqual(0)
  let depth = 0
  for (let i = css.indexOf('{', start); i < css.length; i++) {
    if (css[i] === '{')
      depth++
    else if (css[i] === '}' && --depth === 0)
      return css.slice(css.indexOf('{', start) + 1, i)
  }
  throw new Error(`Unclosed block: ${selector}`)
}

/** Percentage or `calc(100% * a / b)`, as a fraction. */
function fraction(body: string, pattern: RegExp) {
  const value = pattern.exec(body)?.[1] ?? ''
  const calc = /^calc\(100% \* ([\d.]+) \/ ([\d.]+)\)$/.exec(value)
  const result = calc ? Number(calc[1]) / Number(calc[2]) : Number.parseFloat(value) / 100
  expect(result, `${pattern}`).not.toBeNaN()
  return result
}

describe('trial banner animations', () => {
  it.each(['shimmer', 'sparkle-float'])('%s only animates properties the compositor can run', (name) => {
    const properties = [...block(`@keyframes ${name}`).matchAll(/([\w-]+)\s*:/g)].map(match => match[1])
    expect(properties.length).toBeGreaterThan(0)
    expect([...new Set(properties)].filter(property => !['transform', 'opacity'].includes(property))).toEqual([])
  })

  it('moves the shimmer highlight along the same path as before', () => {
    const strip = block('.cta-button::before')
    // All lengths are in button widths.
    const left = fraction(strip, /\bleft: (.+);/)
    const width = fraction(strip, /\bwidth: (.+);/)
    const tile = width * fraction(strip, /background-size: (.+) 100%;/)
    const travel = width * fraction(block('@keyframes shimmer'), /translateX\((.+)\);/)
    const highlight = left + (width - tile) * fraction(strip, /background-position: (.+) 0;/) + tile / 2

    expect(tile).toBeCloseTo(2.5)
    // Was background-position 100% to -50% with a 250% wide background.
    expect(highlight).toBeCloseTo(-0.25)
    expect(highlight + travel).toBeCloseTo(2)
    // The strip covers the whole button from the first frame to the last.
    expect(left + travel).toBeLessThanOrEqual(1e-9)
    expect(left + width).toBeGreaterThanOrEqual(1 - 1e-9)
  })

  it('stops every endless loop for people who asked for less motion', () => {
    const reduced = block('@media (prefers-reduced-motion: reduce)')
    expect(reduced).toMatch(/\.cta-sparkle::before,\s*\.sparkles-active \.sparkle \{\s*animation: none;/)
  })
})
