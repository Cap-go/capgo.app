import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bundleSupabaseEdgeFunctions, SUPABASE_USE_API_MAX_BYTES } from '../scripts/bundle-supabase-edge-functions.ts'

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
})
