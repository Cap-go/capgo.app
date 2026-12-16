import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { bundleSupabaseEdgeFunctions, SUPABASE_USE_API_MAX_BYTES } from '../scripts/bundle-supabase-edge-functions.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

describe('bundleSupabaseEdgeFunctions', () => {
  it('pre-bundles the triggers Edge Function well below the 5 MB Supabase --use-api limit', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'capgo-edge-bundle-test-'))
    try {
      const result = await bundleSupabaseEdgeFunctions({
        outDir,
        functions: ['triggers'],
      })

      expect(result.functions).toHaveLength(1)
      const [triggers] = result.functions
      expect(triggers.name).toBe('triggers')
      expect(triggers.bytes).toBeGreaterThan(100_000)
      expect(triggers.bytes + result.denoJsonBytes).toBeLessThan(SUPABASE_USE_API_MAX_BYTES)
      expect(triggers.bytes + result.denoJsonBytes).toBeLessThan(3.5 * 1024 * 1024)

      const configTomlPath = join(outDir, 'supabase', 'config.toml')
      expect(existsSync(configTomlPath)).toBe(true)
      expect(readFileSync(configTomlPath, 'utf8')).toContain('[functions.triggers]')
      // Templates must be real copies inside outDir (supabase CLI v3 rejects symlinks escaping --workdir).
      expect(lstatSync(join(outDir, 'supabase', 'templates')).isSymbolicLink()).toBe(false)
      expect(existsSync(join(outDir, 'supabase', 'templates', 'confirmation.html'))).toBe(true)

      const stagedDenoJson = JSON.parse(readFileSync(join(outDir, 'supabase', 'functions', 'deno.json'), 'utf8')) as {
        imports?: Record<string, string>
      }
      const imports = stagedDenoJson.imports ?? {}
      expect(imports.reylo).toBeUndefined()
      expect(imports['reylo/module']).toBeUndefined()
      expect(imports['drizzle-orm/postgres/client']).toBe('npm:drizzle-orm@1.0.0-rc.6/postgres/client/node')
      for (const target of Object.values(imports)) {
        expect(target.startsWith('./')).toBe(false)
        expect(target.startsWith('../')).toBe(false)
      }

      const bundledCode = readFileSync(triggers.outFile, 'utf8')
      expect(bundledCode).not.toContain('@reylosql/engine')
      // All local relative imports must be inlined into the single file.
      expect(bundledCode).not.toMatch(/\b(?:from\s*|import\s*\(\s*|import\s*)["']\.\.?\//)
    }
    finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('bundles reylo_clauses.ts with a single shared copy of Reylo', async () => {
    const repoDir = resolve('.')
    const rootDir = mkdtempSync(join(tmpdir(), 'capgo-edge-clauses-root-'))
    const outDir = mkdtempSync(join(tmpdir(), 'capgo-edge-clauses-out-'))
    try {
      // A throwaway Edge Function next to the real deno.json and node_modules, importing a generated
      // query module (`reylo/module`) and the clause shim (`reylo_module.generated.js`) side by side.
      mkdirSync(join(rootDir, 'supabase', 'functions', 'clauses_probe'), { recursive: true })
      copyFileSync(join(repoDir, 'supabase', 'functions', 'deno.json'), join(rootDir, 'supabase', 'functions', 'deno.json'))
      symlinkSync(join(repoDir, 'node_modules'), join(rootDir, 'node_modules'), 'dir')
      const backend = join(repoDir, 'supabase', 'functions', '_backend')
      writeFileSync(join(rootDir, 'supabase', 'functions', 'clauses_probe', 'index.ts'), [
        `import { listChannelsByApp } from ${JSON.stringify(join(backend, 'plugin_runtime', 'queries.generated.ts'))}`,
        `import { count, limit, where } from ${JSON.stringify(join(backend, 'utils', 'reylo_clauses.ts'))}`,
        'export const page = listChannelsByApp.extend(where`${listChannelsByApp.$public} = ${true}`, limit(10))',
        'export const total = listChannelsByApp.extend(where`${listChannelsByApp.$ios}`, count())',
        '',
      ].join('\n'))

      const result = await bundleSupabaseEdgeFunctions({ rootDir, outDir, functions: ['clauses_probe'] })
      const [probe] = result.functions
      expect(probe.bytes + result.denoJsonBytes).toBeLessThan(1024 * 1024)

      const bundledCode = readFileSync(probe.outFile, 'utf8')
      expect(bundledCode).not.toContain('@reylosql/engine')
      // One copy of Reylo's clause runtime and of its executor (reached from both `reylo/module`
      // and the clauses), not one per import path.
      expect(bundledCode.match(/Symbol\.for\("reylo\.clause"\)/g)).toHaveLength(1)
      expect(bundledCode.match(/the drivers it runs on/g)).toHaveLength(1)

      type Runnable = { run: (client: unknown, params: { appId: string }) => Promise<unknown> }
      const bundled = await import(pathToFileURL(probe.outFile).href) as { page: Runnable, total: Runnable }
      const texts: string[] = []
      const client = mockPgClient(async (text) => {
        texts.push(text)
        return text.includes('count(*)') ? { rows: [{ count: 4.5 }] } : { rows: [] }
      })
      await expect(bundled.page.run(client, { appId: 'com.demo.app' })).resolves.toEqual([])
      await expect(bundled.total.run(client, { appId: 'com.demo.app' })).resolves.toBe(4.5)
      expect(texts[0]).toContain('reylo_query where (reylo_query."public" = $2) limit $3')
      expect(texts[1]).toContain('select count(*)::float8 as count from (')
    }
    finally {
      rmSync(rootDir, { recursive: true, force: true })
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})
