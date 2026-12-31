import type { BrowserContext, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The moment every capture pretends to run at. The browser clock, the mocked data
 * (fixtures.ts), and the seeded rows (seed.sql) all use it, so two runs on different days
 * show the same dates and the same "3 hours ago".
 *
 * It must stay in the past: the login token comes from the real auth server, and a browser
 * clock ahead of real time would see it as expired. Move it forward by hand when the dates
 * start to look old; the next run then refreshes every image that shows one.
 */
export const DEMO_NOW = Date.parse('2026-12-16T14:32:10.000Z')

/** seed.sql with every `now()` pinned to DEMO_NOW. */
export function demoSeedSql() {
  const sql = readFileSync(resolve(import.meta.dirname, 'seed.sql'), 'utf8')
  return sql.replace(/\bnow\(\)/g, `'${new Date(DEMO_NOW).toISOString()}'::timestamptz`)
}

/**
 * Start every page load at DEMO_NOW. Only `Date` is replaced, and it keeps ticking: Chart.js
 * animates with Date.now(), so a stopped clock would leave the charts empty. Playwright's
 * `clock.install` carries the elapsed time over to the next page, this one starts again.
 */
export async function installDemoClock(target: BrowserContext | Page) {
  await target.addInitScript((start) => {
    const RealDate = Date
    const loadedAt = performance.now()
    let frozenAt: number | null = null
    const current = () => frozenAt ?? Math.floor(start + performance.now() - loadedAt)
    const DemoDate = new Proxy(RealDate, {
      construct: (target, args, newTarget) => Reflect.construct(target, args.length > 0 ? args : [current()], newTarget),
      apply: () => new RealDate(current()).toString(),
      get: (target, key, receiver) => key === 'now' ? current : Reflect.get(target, key, receiver),
    })
    RealDate.prototype.constructor = DemoDate
    Object.assign(globalThis, { Date: DemoDate, __freezeDemoClock: (at: number) => { frozenAt = at } })
  }, DEMO_NOW)
}

/**
 * Stop the clock at DEMO_NOW, then give per-second counters one tick to render the final value.
 * Going back to the start, not on to a later second: "Updated 4s ago" counts from the moment the
 * data arrived, which depends on how fast the page loaded, and this way it is always 0.
 */
export async function freezeDemoClock(page: Page) {
  await page.evaluate(at => (globalThis as unknown as { __freezeDemoClock: (at: number) => void }).__freezeDemoClock(at), DEMO_NOW)
  await page.waitForTimeout(1200)
}
