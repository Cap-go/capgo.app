import { readdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { cwd } from 'node:process'
import vue from '@vitejs/plugin-vue'
import { FileSystemIconLoader } from 'unplugin-icons/loaders'
import Icons from 'unplugin-icons/vite'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

const rawIconId = '\0vitest-raw-icon'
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
    name: 'vitest-raw-icon',
    enforce: 'pre' as const,
    resolveId(id: string) {
      return id.startsWith('~icons/') && id.endsWith('?raw') ? rawIconId : null
    },
    load(id: string) {
      return id === rawIconId ? 'export default "<svg />"' : null
    },
  },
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
  Icons({ compiler: 'vue3', customCollections: { capgo: FileSystemIconLoader('./src/icons') } }),
]

// Classify tests/*.unit.test.ts once at config load (~15ms) so new unit tests
// automatically land in the fastest safe execution tier with zero manual lists:
// - dom: tests using happy-dom, .vue SFCs, or frontend Vue/Pinia/Router modules
// - node-isolated: pure Node tests using module mocks, global/env stubs, or Worker entrypoints
// - node-fast: stateless pure Node tests safe to share worker module graphs (isolate: false)
function classifyUnitTests() {
  const dom: string[] = []
  const nodeIsolated: string[] = []
  const nodeFast: string[] = []

  const files = readdirSync(testsDir)
    .filter(name => name.endsWith('.unit.test.ts'))
    .sort()

  for (const name of files) {
    const content = readFileSync(path.join(testsDir, name), 'utf8')
    const rel = `tests/${name}`
    if (
      content.includes('@vitest-environment')
      || content.includes('.vue')
      || /(?:from\s+|import\s*\(\s*)['"](?:~\/|\.\.\/src\/|vue|pinia|vue-router|vue-i18n|@vue)/.test(content)
    ) {
      dom.push(rel)
    }
    else if (
      /\b(?:vi\.(?:mock|doMock|resetModules|stubGlobal|stubEnv|spyOn)|process\.chdir|globalThis\.|process\.env\.)/.test(content)
      || content.includes('cloudflare_workers/')
      || content.includes('vite.config')
    ) {
      nodeIsolated.push(rel)
    }
    else {
      nodeFast.push(rel)
    }
  }

  return { dom, nodeIsolated, nodeFast }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repoRoot, '')
  const { dom, nodeIsolated, nodeFast } = classifyUnitTests()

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
            name: 'unit-dom',
            include: dom,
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
