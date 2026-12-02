import { defineConfig } from 'vitest/config'

// Unit tests run anywhere; the conformance suite needs workerd and an S3 server (see README).
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
})
