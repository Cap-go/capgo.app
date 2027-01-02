import { afterAll, beforeAll } from 'bun:test'

// Applies env overrides (undefined deletes) and a fetch stub only while this file's tests run.
export function isolateEnv(env, fetchStub) {
  const saved = {}
  let savedFetch
  const set = (key, value) => {
    if (value === undefined)
      delete process.env[key]
    else
      process.env[key] = value
  }
  beforeAll(() => {
    savedFetch = globalThis.fetch
    for (const [key, value] of Object.entries(env)) {
      saved[key] = process.env[key]
      set(key, value)
    }
    if (fetchStub)
      globalThis.fetch = fetchStub
  })
  afterAll(() => {
    globalThis.fetch = savedFetch
    for (const key of Object.keys(env))
      set(key, saved[key])
  })
}
