import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { cwd } from 'node:process'
import vue from '@vitejs/plugin-vue'
import { FileSystemIconLoader } from 'unplugin-icons/loaders'
import Icons from 'unplugin-icons/vite'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'
import { cloudflareWorkerUrl } from './scripts/cloudflare-test-config.ts'

const rawIconId = '\0vitest-raw-icon'

export default defineConfig(({ mode }) => ({
  plugins: [
    {
      name: 'vitest-auth-email-templates',
      enforce: 'pre',
      async load(id) {
        if (!id.includes('/cloudflare_workers/api/email_templates/') || !/\.(?:html|txt)$/.test(id))
          return null
        return `export default ${JSON.stringify(await readFile(id, 'utf8'))}`
      },
    },
    {
      name: 'vitest-raw-icon',
      enforce: 'pre',
      resolveId(id) {
        return id.startsWith('~icons/') && id.endsWith('?raw') ? rawIconId : null
      },
      load(id) {
        return id === rawIconId ? 'export default "<svg />"' : null
      },
    },
    {
      name: 'vitest-route-block',
      enforce: 'pre',
      transform(_, id) {
        if (!id.includes('?vue&type=route'))
          return null
        return id.includes('/src/pages/ApiKeys.vue') ? 'export default { path: "/apikeys" }' : 'export default {}'
      },
    },
    vue(),
    Icons({ compiler: 'vue3', customCollections: { capgo: FileSystemIconLoader('./src/icons') } }),
  ],
  resolve: {
    // Bun keeps a stale nested Vue next to Pinia/vue-i18n. A second Vue copy
    // breaks reactivity between stores and components.
    dedupe: ['vue', '@vue/runtime-core', '@vue/runtime-dom', '@vue/reactivity', '@vue/shared'],
    alias: {
      '@capgo/cli/sdk': path.resolve(cwd(), 'cli/src/sdk.ts'),
      '~/': `${path.resolve(cwd(), 'src')}/`,
      '@capgo/capacitor-notifications': path.resolve(cwd(), 'packages/capacitor-notifications/src/index.ts'),
      'cloudflare:workers': path.resolve(cwd(), 'tests/stubs/cloudflare-workers.ts'),
      'cloudflare:email': path.resolve(cwd(), 'tests/stubs/cloudflare-email.ts'),
    },
  },
  test: {
    include: ['tests/*.test.ts'],
    // Miniflare harness + wrangler dry-run; runs on vitest.config.cloudflare.ts shards only.
    exclude: ['tests/terminal-mcp-streamable-do.test.ts'],
    setupFiles: ['./tests/happy-dom-storage.setup.ts'],
    environment: 'node',
    watch: false,
    // Let the run report all failures rather than stopping at the first one.
    bail: 0,
    testTimeout: 30_000,
    hookTimeout: 30_000, // Seed + worker warm-up under sharded CI needs headroom
    retry: 0,
    maxConcurrency: 2, // Keep local workerd load modest in CI shards
    maxWorkers: 2,
    // Vitest 4: pool options are now top-level
    isolate: true,
    fileParallelism: true,
    // Allow graceful shutdown of workers
    teardownTimeout: 15_000,
    sequence: {
      shuffle: false, // Run in predictable order
    },
    // Integration tests call the local Cloudflare Workers (`bun run backend:workers`).
    env: {
      ...loadEnv(mode, cwd(), ''),
      CLOUDFLARE_API_URL: cloudflareWorkerUrl('CLOUDFLARE_API_URL', 8787),
      CLOUDFLARE_PLUGIN_URL: cloudflareWorkerUrl('CLOUDFLARE_PLUGIN_URL', 8788),
      CLOUDFLARE_FILES_URL: cloudflareWorkerUrl('CLOUDFLARE_FILES_URL', 8789),
    },
    // External node_modules resolve Vue from the package folder. Pinia still
    // points at a stale Vue 3.5.40, so store updates never reach components.
    server: {
      deps: {
        inline: ['pinia', 'vue-i18n', 'vue-router', 'vue-sonner', '@vueuse/core', '@vueuse/shared', '@vue/devtools-api', 'agents', '@cloudflare/sandbox'],
      },
    },
  },
}))
