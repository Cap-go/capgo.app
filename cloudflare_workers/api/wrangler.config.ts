import { defineWranglerConfig } from 'wrangler/experimental-config'

export default defineWranglerConfig(ctx => ({
  // Local workers stay readable; everything deployed or self-hosted is minified.
  minify: !ctx.mode?.startsWith('local'),
  uploadSourceMaps: true,
  // Only the modes with an ASSETS binding (cloudflare.config.ts).
  ...(ctx.mode?.endsWith('prod') && { assetsDirectory: './assets' }),
  // The Workers types of this repo come from @cloudflare/workers-types.
  types: { generate: false },
}))
