import { defineWranglerConfig } from 'wrangler/experimental-config'

export default defineWranglerConfig({
  minify: true,
  uploadSourceMaps: true,
  // The Workers types of this repo come from @cloudflare/workers-types.
  types: { generate: false },
})
