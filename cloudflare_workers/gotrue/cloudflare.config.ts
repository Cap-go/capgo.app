import type { WorkerConfig } from 'cf/config'
import { bindings, defineConfig, defineContainer, exports } from 'cf/config'

// Nothing is imported from ../shared: every rollout restarts GoTrue, and only
// changes in this folder deploy it (scripts/deploy-scope.ts).

// Mirrors the hosted Supabase Auth settings of the production project.
const settings = {
  GOTRUE_API_HOST: '0.0.0.0',
  PORT: '9999',
  GOTRUE_DB_DRIVER: 'postgres',
  DB_NAMESPACE: 'auth_cf',
  GOTRUE_DB_MAX_POOL_SIZE: '10',
  // Unset means 0 idle: every query opened a new connection to the London pooler.
  GOTRUE_DB_MAX_IDLE_POOL_SIZE: '10',
  // Public auth URL: email links and the SAML entity ID / ACS (…/sso/saml/*) keep
  // hosted Supabase's addresses; the sb.capgo.app snippet relays /auth/v1/* to us.
  API_EXTERNAL_URL: 'https://sb.capgo.app/auth/v1',
  GOTRUE_SITE_URL: 'https://console.capgo.app',
  GOTRUE_URI_ALLOW_LIST: 'http://localhost:5173/login,http://localhost:5173/login?to=**,http://localhost:5173/onboarding/set_password,http://localhost:5173/forgot_password?step=2,http://localhost:5173/onboarding/verify_email,http://localhost:5173/login?to=%2Fonboarding%2Fapp,http://localhost:5173,https://console.capgo.app/login,https://console.capgo.app/login?to=**,https://console.capgo.app/onboarding/set_password,https://console.capgo.app/onboarding/verify_email,https://console.capgo.app/login?to=%2Fonboarding%2Fapp,https://console.capgo.com.cn,https://console.capgo.com.cn/login,https://console.capgo.com.cn/login?to=**,https://console.capgo.com.cn/onboarding/set_password,https://console.capgo.com.cn/forgot_password?step=2,https://console.capgo.com.cn/onboarding/verify_email,https://console.capgo.com.cn/login?to=%2Fonboarding%2Fapp,https://console.capgo.com.cn/sso-callback',
  // Keeps hosted Supabase's issuer on purpose: it is only the `iss` claim inside
  // tokens, and changing it would sign every user out.
  GOTRUE_JWT_ISSUER: 'https://xvwzpoazmxkqosrdewyv.supabase.co/auth/v1',
  GOTRUE_JWT_AUD: 'authenticated',
  // Role of new users (signup.go SetRole) despite GoTrue's deprecation notice; empty breaks auth.role().
  GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated',
  GOTRUE_JWT_ADMIN_ROLES: 'service_role',
  GOTRUE_JWT_EXP: '604800',
  GOTRUE_SESSIONS_SINGLE_PER_USER: 'true',
  GOTRUE_SECURITY_REFRESH_TOKEN_REUSE_INTERVAL: '10',
  GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_REAUTHENTICATION: 'true',
  GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD: 'true',
  GOTRUE_SECURITY_CAPTCHA_ENABLED: 'true',
  GOTRUE_SECURITY_CAPTCHA_PROVIDER: 'turnstile',
  // The relay sets X-Forwarded-For from cf-connecting-ip; clients cannot reach GoTrue directly.
  GOTRUE_RATE_LIMIT_HEADER: 'X-Forwarded-For',
  GOTRUE_RATE_LIMIT_EMAIL_SENT: '2',
  GOTRUE_PASSWORD_MIN_LENGTH: '6',
  GOTRUE_PASSWORD_HIBP_ENABLED: 'true',
  GOTRUE_MAILER_AUTOCONFIRM: 'true',
  GOTRUE_MAILER_OTP_EXP: '3600',
  GOTRUE_MAILER_OTP_LENGTH: '6',
  GOTRUE_MAILER_NOTIFICATIONS_PASSWORD_CHANGED_ENABLED: 'true',
  GOTRUE_MAILER_NOTIFICATIONS_EMAIL_CHANGED_ENABLED: 'true',
  GOTRUE_MAILER_NOTIFICATIONS_MFA_FACTOR_ENROLLED_ENABLED: 'true',
  GOTRUE_MAILER_NOTIFICATIONS_MFA_FACTOR_UNENROLLED_ENABLED: 'true',
  GOTRUE_SAML_ENABLED: 'true',
  // GitHub OAuth: activated automatically by container_env.ts when
  // GOTRUE_EXTERNAL_GITHUB_CLIENT_ID + GOTRUE_EXTERNAL_GITHUB_SECRET
  // (or SUPABASE_AUTH_EXTERNAL_GITHUB_*) are set as Worker secrets.
  GOTRUE_EXTERNAL_GITHUB_REDIRECT_URI: 'https://sb.capgo.app/auth/v1/callback',
  // Passkey sign-in (/passkeys/*). Passkeys are bound to the RP ID for good:
  // changing it later makes every registered passkey unusable.
  GOTRUE_PASSKEY_ENABLED: 'true',
  GOTRUE_WEBAUTHN_RP_ID: 'capgo.app',
  GOTRUE_WEBAUTHN_RP_DISPLAY_NAME: 'Capgo',
  GOTRUE_WEBAUTHN_RP_ORIGINS: 'https://console.capgo.app,https://console.preprod.capgo.app',
  GOTRUE_HOOK_SEND_EMAIL_ENABLED: 'true',
  GOTRUE_HOOK_SEND_EMAIL_URI: 'pg-functions://postgres/public/hook_send_email',
  GOTRUE_HOOK_BEFORE_USER_CREATED_ENABLED: 'true',
  GOTRUE_HOOK_BEFORE_USER_CREATED_URI: 'pg-functions://postgres/public/hook_before_user_created',
}

const container = defineContainer({
  // The live application: another name would create a second one.
  name: 'capgo_gotrue-prod-gotrue',
  image: { dockerfile: './Dockerfile' },
  instanceType: 'basic',
  maxInstances: 1,
  // Close to the primary database in London.
  constraints: { regions: ['WEUR'] },
})

// Self-hosted GoTrue (auth migration, PR 2). No route: only the API Worker's
// service binding reaches it. Database URL, JWT, SAML and Turnstile secrets come from
// internal/cloudflare_gotrue_auth/.env.prod via `deploy:cloudflare_env:gotrue:prod`.
export const modes = {
  prod: {
    name: 'capgo_gotrue-prod',
    compatibilityDate: '2026-11-10',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint: './index.ts',
    workersDev: false,
    observability: { enabled: true },
    env: {
      ...Object.fromEntries(Object.entries(settings).map(([name, value]) => [name, bindings.text(value)])),
      GOTRUE: bindings.durableObject({ worker: 'capgo_gotrue-prod', exportName: 'GoTrue' }),
      // Its id keys the JWKS cache (jwks_cache.ts): a deploy, which is how keys rotate, starts a fresh entry.
      CF_VERSION_METADATA: bindings.versionMetadata(),
    },
    exports: {
      GoTrue: exports.durableObject({ storage: 'sqlite', container }),
    },
  },
} satisfies Record<string, WorkerConfig>

// Same check as defineModes in ../shared: no mode may silently mean production.
export default defineConfig((ctx) => {
  if (ctx.mode !== 'prod')
    throw new Error(`Unknown mode ${JSON.stringify(ctx.mode)}. Pass --mode with one of: prod`)
  return { worker: modes.prod, containers: [container] }
})
