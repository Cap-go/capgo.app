// Per-install console settings (docs/console-runtime-config.md), rendered by capgo-proxy from its
// env vars on every request. Replaces the build's empty public/config.js.
window.__CAPGO_CONFIG__ = {
  apiHost: '{{env "CAPGO_PUBLIC_URL" | js}}/api',
  appUrl: '{{env "CAPGO_PUBLIC_URL" | js}}',
  captchaKey: '{{env "CAPGO_CAPTCHA_KEY" | js}}',
  servingPolicyUrl: '{{env "CAPGO_PUBLIC_URL" | js}}/serving_policy/',
}
