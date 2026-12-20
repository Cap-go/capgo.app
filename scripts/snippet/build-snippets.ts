import type { BuiltSnippet } from './catalog.ts'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { servingRegionReaderEpoch } from '../../supabase/functions/_backend/plugin_runtime/utils/servingRegionRollout.js'
import { PLUGIN_SNIPPET_EXTRA_SOURCES, SNIPPETS, validateSnippets } from './catalog.ts'

export function getSnippetBuildConfig(
  entrypoint: string,
  servingEpoch: string | null = servingRegionReaderEpoch,
): Parameters<typeof Bun.build>[0] {
  return {
    entrypoints: [entrypoint],
    minify: true,
    target: 'browser',
    format: 'esm',
    drop: ['console'],
    define: {
      __CAPGO_SNIPPET_SERVING_EPOCH__: JSON.stringify(servingEpoch),
    },
  }
}

export async function buildSnippets(options?: { servingEpoch?: string | null }): Promise<BuiltSnippet[]> {
  const root = resolve(import.meta.dir, '../..')
  const servingEpoch = options?.servingEpoch === undefined ? servingRegionReaderEpoch : options.servingEpoch
  const snippets = await Promise.all(SNIPPETS.map(async ({ name, source, rule }) => {
    const sourcePath = resolve(root, source)
    const extraSources = name === 'plugin_load_balancer' ? PLUGIN_SNIPPET_EXTRA_SOURCES : []
    let hash: string
    if (extraSources.length) {
      const digest = createHash('sha256')
      for (const file of [sourcePath, ...extraSources.map(path => resolve(root, path))]) {
        digest.update(file.slice(root.length))
        digest.update('\0')
        digest.update(await readFile(file))
        digest.update('\0')
      }
      hash = digest.digest('hex')
    }
    else {
      hash = createHash('sha256').update(await readFile(sourcePath)).digest('hex')
    }
    const result = await Bun.build(getSnippetBuildConfig(sourcePath, servingEpoch))
    if (!result.success || result.outputs.length !== 1)
      throw new Error(`Failed to build ${name}: ${result.logs.join('\n')}`)
    return { name, code: `// ${name} source:${hash}\n${await result.outputs[0].text()}`, ...(rule ? { rule } : {}) }
  }))
  validateSnippets(snippets)
  return snippets
}

if (import.meta.main) {
  for (const snippet of await buildSnippets())
    console.log(`${snippet.name}: ${new TextEncoder().encode(snippet.code).length} bytes`)
}
