import { defineWranglerConfig } from 'wrangler/experimental-config'

export default defineWranglerConfig(ctx => ({
  // Local workers stay readable; everything deployed or self-hosted is minified.
  minify: !ctx.mode?.startsWith('local'),
  uploadSourceMaps: true,
  // The Workers types of this repo come from @cloudflare/workers-types.
  types: { generate: false },
}))
