import type { BuildOptions, Plugin } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const HERE = import.meta.dirname
const REPO = resolve(HERE, '../../..')
/** The tracking shim's module name in the test worker (next to the main module). */
export const SOCKETS_MODULE = 'do-leak-sockets.mjs'
const SOCKETS_SPECIFIER = `./${SOCKETS_MODULE}`
const CF_SOCKETS = 'cloudflare:sockets'

// Every way the worker can reach `cloudflare:sockets` ends at the tracking shim:
// - static imports (drizzle's workerd transport) resolve to it;
// - repo code that loads it at run time (`import(CF_SOCKETS_MODULE)`, so Node
//   and Deno can still load the file) gets the string itself rewritten.
// The test also checks that every Postgres connection showed up in the ledger,
// so a new way around the shim fails loudly instead of hiding a leak.
const trackSockets: Plugin = {
  name: 'do-leak-track-sockets',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^cloudflare:sockets$|^\.\/do-leak-sockets\.mjs$/ }, () => ({ path: SOCKETS_SPECIFIER, external: true }))
    pluginBuild.onResolve({ filter: /^cloudflare:/ }, args => ({ path: args.path, external: true }))
    pluginBuild.onLoad({ filter: /\.ts$/ }, async (args) => {
      if (!args.path.startsWith(REPO) || args.path.includes('/node_modules/') || args.path.startsWith(HERE))
        return undefined
      const source = await readFile(args.path, 'utf8')
      if (!source.includes(CF_SOCKETS))
        return undefined
      return { contents: source.replaceAll(`'${CF_SOCKETS}'`, `'${SOCKETS_SPECIFIER}'`).replaceAll(`"${CF_SOCKETS}"`, `"${SOCKETS_SPECIFIER}"`), loader: 'ts' }
    })
  },
}

const shared: BuildOptions = {
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'neutral',
  target: 'es2024',
  conditions: ['workerd', 'worker', 'import', 'default'],
  mainFields: ['module', 'main'],
  logLevel: 'silent',
}

export interface LeakWorkerModules {
  main: string
  sockets: string
}

/** Bundle the do-leak test worker for workerd (main module plus the cloudflare:sockets shim). */
export async function buildLeakWorker(): Promise<LeakWorkerModules> {
  const [main, sockets] = await Promise.all([
    build({
      ...shared,
      entryPoints: [resolve(HERE, 'worker.ts')],
      external: ['node:*'],
      plugins: [trackSockets],
      loader: { '.html': 'text', '.txt': 'text' },
    }),
    build({
      ...shared,
      entryPoints: [resolve(HERE, 'sockets.ts')],
      external: [CF_SOCKETS],
    }),
  ])
  const [mainFile] = main.outputFiles ?? []
  const [socketsFile] = sockets.outputFiles ?? []
  if (!mainFile || !socketsFile)
    throw new Error('esbuild produced no output for the do-leak test worker')
  return { main: mainFile.text, sockets: socketsFile.text }
}
