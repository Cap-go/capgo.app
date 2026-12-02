# Console runtime config (`/config.js`)

The console reads a few per-install settings from `/config.js` when the page loads, so one
`vite build` output can be served on any domain (self-hosting). `index.html` loads it before the app:

```html
<script src="/config.js"></script>
```

and it sets one global:

```js
window.__CAPGO_CONFIG__ = {
  apiHost: 'https://api.example.com', // Capgo API: data, auth and files
  appUrl: 'https://console.example.com', // this console's URL (password-reset links, redirect allowlist)
  captchaKey: '', // Cloudflare Turnstile site key; empty turns captcha off
  servingPolicyUrl: 'https://plugin.example.com/serving_policy/', // keep the trailing slash
}
```

Every key is optional. A missing key keeps the value baked in at build time (`configs.json`, or the
`API_DOMAIN`, `BASE_DOMAIN`, `CAPTCHA_KEY` and `PLUGIN_REGION_TARGETS` env vars). A URL that is not
`http(s)` or a value that is not a string is ignored and logged in the browser console.

Capgo Cloud and the mobile app bundle ship `public/config.js` with an empty object, so they keep the
build-time values.

## Serving it

- Serve `/config.js` with `cache-control: no-cache` so a changed value reaches browsers on the next
  load. Everything under `/assets/` is cached for a year and must not be rewritten.
- `public/_headers` (with the CSP) only applies on Cloudflare. Another server must send its own
  `Content-Security-Policy`, with the API origin in `connect-src`
  (`buildConsoleContentSecurityPolicy()` in `scripts/console-security-policy.ts` builds the Cloud one).

Example with Caddy, filling the file from container env vars (a template file replacing
`config.js` in the served directory):

```js
window.__CAPGO_CONFIG__ = {
  apiHost: '{{env "CAPGO_API_URL" | js}}',
  appUrl: '{{env "CAPGO_CONSOLE_URL" | js}}',
  captchaKey: '{{env "CAPGO_CAPTCHA_KEY" | js}}',
}
```

```caddyfile
handle /config.js {
  header Cache-Control no-cache
  templates {
    mime text/javascript application/javascript
  }
  file_server
}
```
