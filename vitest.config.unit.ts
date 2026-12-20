import { readdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { cwd } from 'node:process'
import vue from '@vitejs/plugin-vue'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'
import { consoleIcons } from './scripts/console-icons'

const repoRoot = cwd()
const testsDir = path.resolve(repoRoot, 'tests')

const sharedResolve = {
  dedupe: ['vue', '@vue/runtime-core', '@vue/runtime-dom', '@vue/reactivity', '@vue/shared'],
  alias: {
    '@capgo/cli/sdk': path.resolve(repoRoot, 'cli/src/sdk.ts'),
    '~/': `${path.resolve(repoRoot, 'src')}/`,
    '@capgo/capacitor-notifications': path.resolve(repoRoot, 'packages/capacitor-notifications/src/index.ts'),
    'cloudflare:workers': path.resolve(repoRoot, 'tests/stubs/cloudflare-workers.ts'),
    'cloudflare:email': path.resolve(repoRoot, 'tests/stubs/cloudflare-email.ts'),
  },
}

const authEmailTemplatesPlugin = {
  name: 'vitest-auth-email-templates',
  enforce: 'pre' as const,
  async load(id: string) {
    if (!id.includes('/cloudflare_workers/api/email_templates/') || !/\.(?:html|txt)$/.test(id))
      return null
    return `export default ${JSON.stringify(await readFile(id, 'utf8'))}`
  },
}

const vueDomPlugins = [
  authEmailTemplatesPlugin,
  {
    name: 'vitest-route-block',
    enforce: 'pre' as const,
    transform(_: string, id: string) {
      if (!id.includes('?vue&type=route'))
        return null
      return id.includes('/src/pages/ApiKeys.vue') ? 'export default { path: "/apikeys" }' : 'export default {}'
    },
  },
  vue(),
  consoleIcons(),
]

// Classify tests/*.unit.test.ts once at config load (~15ms) so new unit tests
// automatically land in the fastest safe execution tier with zero manual lists:
// - dom-isolated: Vue/DOM tests with module mocks or global/env mutations
// - dom-fast: Vue/DOM tests without module mocks (isolate: false)
// - node-isolated: pure Node tests using module mocks, chdir, or global/env mutations
// - node-fast: pure Node tests safe to share worker module graphs (isolate: false)
function classifyUnitTests() {
  const domFast: string[] = []
  const domIsolated: string[] = []
  const nodeIsolated: string[] = []
  const nodeFast: string[] = []

  const files = readdirSync(testsDir)
    .filter(name => name.endsWith('.unit.test.ts'))
    .sort()

  for (const name of files) {
    const content = readFileSync(path.join(testsDir, name), 'utf8')
    const rel = `tests/${name}`
    const needsModuleIsolation = (
      /\b(?:vi\.(?:mock|doMock|resetModules|stubGlobal|stubEnv|useFakeTimers)|process\.chdir|globalThis\.)/.test(content)
      || /\bObject\.defineProperty\(\s*(?:globalThis|window)\b/.test(content)
      || /\bprocess\.env(?:\.[A-Z0-9_]+|\[[^\]]+\])\s*=|\bdelete\s+process\.env(?:\.|\[)/.test(content)
      || content.includes('cloudflare_workers/')
      || content.includes('collectAnalyticsEngineSqlFixtures')
      || content.includes('vite.config')
    )
    if (
      content.includes('@vitest-environment')
      || content.includes('.vue')
      || /(?:from\s+|import\s*\(\s*)['"](?:~\/|\.\.\/src\/|vue|pinia|vue-router|vue-i18n|@vue)/.test(content)
    ) {
      if (needsModuleIsolation)
        domIsolated.push(rel)
      else
        domFast.push(rel)
    }
    else if (needsModuleIsolation) {
      nodeIsolated.push(rel)
    }
    else {
      nodeFast.push(rel)
    }
  }

  return { domFast, domIsolated, nodeIsolated, nodeFast }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repoRoot, '')
  const { domFast, domIsolated, nodeIsolated, nodeFast } = classifyUnitTests()

  return {
    test: {
      watch: false,
      bail: 0,
      retry: 0,
      testTimeout: 60_000,
      hookTimeout: 60_000,
      teardownTimeout: 15_000,
      maxWorkers: '100%',
      fileParallelism: true,
      env,
      projects: [
        {
          plugins: [authEmailTemplatesPlugin],
          resolve: sharedResolve,
          test: {
            name: 'unit-node-fast',
            include: nodeFast,
            environment: 'node',
            isolate: false,
            testTimeout: 30_000,
            hookTimeout: 30_000,
            server: {
              deps: {
                inline: ['agents', '@cloudflare/sandbox'],
              },
            },
          },
        },
        {
          plugins: [authEmailTemplatesPlugin],
          resolve: sharedResolve,
          test: {
            name: 'unit-node-isolated',
            include: nodeIsolated,
            environment: 'node',
            isolate: true,
            testTimeout: 30_000,
            hookTimeout: 30_000,
            server: {
              deps: {
                inline: ['agents', '@cloudflare/sandbox'],
              },
            },
          },
        },
        {
          plugins: vueDomPlugins,
          resolve: sharedResolve,
          test: {
            name: 'unit-dom-fast',
            include: domFast,
            environment: 'node',
            setupFiles: ['./tests/happy-dom-storage.setup.ts'],
            isolate: false,
            testTimeout: 30_000,
            hookTimeout: 30_000,
            server: {
              deps: {
                inline: ['pinia', 'vue-i18n', 'vue-router', 'vue-sonner', '@vueuse/core', '@vueuse/shared', '@vue/devtools-api', 'agents', '@cloudflare/sandbox'],
              },
            },
          },
        },
        {
          plugins: vueDomPlugins,
          resolve: sharedResolve,
          test: {
            name: 'unit-dom-isolated',
            include: domIsolated,
            environment: 'node',
            setupFiles: ['./tests/happy-dom-storage.setup.ts'],
            isolate: true,
            testTimeout: 30_000,
            hookTimeout: 30_000,
            server: {
              deps: {
                inline: ['pinia', 'vue-i18n', 'vue-router', 'vue-sonner', '@vueuse/core', '@vueuse/shared', '@vue/devtools-api', 'agents', '@cloudflare/sandbox'],
              },
            },
          },
        },
      ],
    },
  }
})
