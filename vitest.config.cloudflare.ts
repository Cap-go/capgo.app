import path from 'node:path'
import { cwd } from 'node:process'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'
import { cloudflareWorkerUrl } from './scripts/cloudflare-test-config.ts'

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
    // Keep raw-DB/SQL files in tests/local-db-sql-tests.txt and hot plugin paths
    // (/updates, /stats, /channel_self) in vitest.config.cloudflare-plugin.ts.
    exclude: [
      // Hot plugin paths (/updates, /stats, /channel_self) overload workerd under shard
      // parallelism. Run them serially via vitest.config.cloudflare-plugin.ts.
      // stats-export.test.ts hits the API worker (/private/stats/export) so it stays here.
      'tests/updates.test.ts',
      'tests/updates-manifest.test.ts',
      'tests/stats.test.ts',
      'tests/stats-download.test.ts',
      'tests/channel_self.test.ts',
      'tests/channel_self_channel_deletion.test.ts',
      'tests/channel-rate-limit.test.ts',
      'tests/plugin-kv-state.test.ts',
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
      // Override to use Cloudflare Workers instead of Supabase Edge Functions
      USE_CLOUDFLARE_WORKERS: 'true',
      CLOUDFLARE_API_URL: cloudflareWorkerUrl('CLOUDFLARE_API_URL', 8787),
      CLOUDFLARE_PLUGIN_URL: cloudflareWorkerUrl('CLOUDFLARE_PLUGIN_URL', 8788),
      CLOUDFLARE_FILES_URL: cloudflareWorkerUrl('CLOUDFLARE_FILES_URL', 8789),
    },
  },
}))
