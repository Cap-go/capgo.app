import path from 'node:path'
import { cwd } from 'node:process'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'
import { backendIsolatedTests, cloudflareWorkerUrl } from './scripts/cloudflare-test-config.ts'

export default defineConfig(({ mode }) => ({
  resolve: {
    alias: {
      '@capgo/cli/sdk': path.resolve(cwd(), 'cli/src/sdk.ts'),
      '~/': `${path.resolve(cwd(), 'src')}/`,
      'cloudflare:workers': path.resolve(cwd(), 'tests/stubs/cloudflare-workers.ts'),
      'cloudflare:email': path.resolve(cwd(), 'tests/stubs/cloudflare-email.ts'),
    },
  },
  test: {
    include: ['tests/*.test.ts'],
    // Raw PostgreSQL DDL/RBAC, queue and auth-trigger suites (tests/backend-isolated-tests.txt)
    // run in their own CI job so the concurrent worker shards stay light.
    exclude: [
      ...backendIsolatedTests,
      // Runs alone in the backend SQL checks job.
      'tests/read-replica-schema-catalog.test.ts',
      // Hot plugin paths (/updates, /stats, /channel_self) overload workerd under shard
      // parallelism. Run them serially via vitest.config.cloudflare-plugin.ts.
      'tests/updates*.test.ts',
      'tests/stats*.test.ts',
      'tests/channel_self*.test.ts',
      'tests/channel-rate-limit.test.ts',
    ],
    environment: 'node',
    watch: false,
    bail: 0, // Run all tests to see full results
    testTimeout: 30_000, // Increased timeout for Cloudflare Workers
    hookTimeout: 30_000, // Cloudflare worker-backed fixture setup can be slower in CI
    // Keep concurrency modest: maxWorkers=5 overloaded local workerd into intermittent 503s.
    // Zero-retry policy: flaky cases are fixed at the source, not masked by re-running tests.
    retry: 0,
    maxConcurrency: 2,
    maxWorkers: 3,
    server: {
      deps: {
        inline: ['agents', '@cloudflare/sandbox'],
      },
    },
    env: {
      ...loadEnv(mode, cwd(), ''),
      CLOUDFLARE_API_URL: cloudflareWorkerUrl('CLOUDFLARE_API_URL', 8787),
      CLOUDFLARE_PLUGIN_URL: cloudflareWorkerUrl('CLOUDFLARE_PLUGIN_URL', 8788),
      CLOUDFLARE_FILES_URL: cloudflareWorkerUrl('CLOUDFLARE_FILES_URL', 8789),
    },
  },
}))
