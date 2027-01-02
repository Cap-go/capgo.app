// Written by `reylo generate typescript` from backend/functions/_backend/utils/shared_queries/billing: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, Query, QueryColumns } from "reylo";

export const deleteStripeInfoByCustomerId = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.stripe_info\nWHERE customer_id = :customerId\n",
  params: ["customerId"],
  cardinality: "none",
  text: "DELETE FROM public.stripe_info\nWHERE customer_id = $1",
  order: ["customerId"],
  marks: [[51,53]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/utils/shared_queries/billing/delete_stripe_info_by_customer_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteStripeInfoByCustomerId.Params, deleteStripeInfoByCustomerId.Row, "none", "postgres", deleteStripeInfoByCustomerId.QueryError> & QueryColumns<deleteStripeInfoByCustomerId.Row> & {
  readonly source: string;
  readonly "~standard": deleteStripeInfoByCustomerId.StandardQuery;
};
export declare namespace deleteStripeInfoByCustomerId {
  type Params = { customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const orgsBilling = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, name, created_by, created_at, management_email, customer_id, has_usage_credits, auto_top_up_enabled,\n  auto_top_up_threshold, auto_top_up_monthly_limit, auto_top_up_last_attempt_at, stats_updated_at, last_stats_updated_at,\n  stats_refresh_requested_at, enforcing_2fa, enforce_hashed_api_keys, require_apikey_expiration, max_apikey_expiration_days,\n  enforce_encrypted_bundles, password_policy_config\nFROM public.orgs\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, name, created_by, created_at, management_email, customer_id, has_usage_credits, auto_top_up_enabled,\n  auto_top_up_threshold, auto_top_up_monthly_limit, auto_top_up_last_attempt_at, stats_updated_at, last_stats_updated_at,\n  stats_refresh_requested_at, enforcing_2fa, enforce_hashed_api_keys, require_apikey_expiration, max_apikey_expiration_days,\n  enforce_encrypted_bundles, password_policy_config\nFROM public.orgs",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["name","text"],["created_by","text"],["created_at","timestamptz"],["management_email","text"],["customer_id","text"],["has_usage_credits","bool"],["auto_top_up_enabled","bool"],["auto_top_up_threshold","decimal"],["auto_top_up_monthly_limit","decimal"],["auto_top_up_last_attempt_at","timestamptz"],["stats_updated_at","timestamp"],["last_stats_updated_at","timestamp"],["stats_refresh_requested_at","timestamp"],["enforcing_2fa","bool"],["enforce_hashed_api_keys","bool"],["require_apikey_expiration","bool"],["max_apikey_expiration_days","int"],["enforce_encrypted_bundles","bool"],["password_policy_config","json"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, json: reylo.readJson, timestamp: reylo.readTimestamp, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "created_by": v[2], "created_at": v[3], "management_email": v[4], "customer_id": v[5], "has_usage_credits": v[6], "auto_top_up_enabled": v[7], "auto_top_up_threshold": v[8], "auto_top_up_monthly_limit": v[9], "auto_top_up_last_attempt_at": v[10], "stats_updated_at": v[11], "last_stats_updated_at": v[12], "stats_refresh_requested_at": v[13], "enforcing_2fa": v[14], "enforce_hashed_api_keys": v[15], "require_apikey_expiration": v[16], "max_apikey_expiration_days": v[17], "enforce_encrypted_bundles": v[18], "password_policy_config": v[19] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/billing/orgs_billing.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<orgsBilling.Params, orgsBilling.Row, "many", "postgres", orgsBilling.QueryError> & QueryColumns<orgsBilling.Row> & {
  readonly source: string;
  readonly "~standard": orgsBilling.StandardQuery;
};
export declare namespace orgsBilling {
  type Params = Record<string, never>;
  type Row = {
    id: string;
    name: string;
    created_by: string;
    created_at: string | null;
    management_email: string;
    customer_id: string | null;
    /** True only with positive, unexpired usage credits. */
    has_usage_credits: boolean;
    /** When true, the plan-check cron charges the saved card if available credits fall below auto_top_up_threshold. Default false. */
    auto_top_up_enabled: boolean;
    /** Credit balance (USD/credits, 1:1) that triggers an automatic top-up of this same amount. Minimum 10. */
    auto_top_up_threshold: string;
    /** Maximum credits (USD, 1:1) that auto top-up may buy per calendar month (UTC). 0 means no limit; otherwise it must be at least auto_top_up_threshold. Auto top-up stops once the next charge would exceed it. */
    auto_top_up_monthly_limit: string;
    /** Last automatic top-up attempt. Used as a cooldown so cron does not create overlapping charges. */
    auto_top_up_last_attempt_at: string | null;
    stats_updated_at: string | null;
    last_stats_updated_at: string | null;
    stats_refresh_requested_at: string | null;
    /** When true, all members of this organization must have 2FA enabled to access the organization */
    enforcing_2fa: boolean;
    /** When true, only hashed API keys can access this organization. Plain-text keys will be rejected. */
    enforce_hashed_api_keys: boolean;
    /** When true, API keys used with this organization must have an expiration date set. */
    require_apikey_expiration: boolean;
    /** Maximum number of days an API key can be valid when creating/updating keys limited to this org. NULL means no maximum. */
    max_apikey_expiration_days: number | null;
    /** When true, all bundles uploaded to this organization must be encrypted (have session_key set). Unencrypted bundles will be rejected. */
    enforce_encrypted_bundles: boolean;
    /** JSON configuration for password policy: {enabled: boolean, min_length: number, require_uppercase: boolean, require_number: boolean, require_special: boolean} */
    password_policy_config: Record<string, Json> | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "management_email"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "has_usage_credits"; decode(value: string): boolean }, { readonly name: "auto_top_up_enabled"; decode(value: string): boolean }, { readonly name: "auto_top_up_threshold"; decode(value: string): string }, { readonly name: "auto_top_up_monthly_limit"; decode(value: string): string }, { readonly name: "auto_top_up_last_attempt_at"; decode(value: string): string }, { readonly name: "stats_updated_at"; decode(value: string): string }, { readonly name: "last_stats_updated_at"; decode(value: string): string }, { readonly name: "stats_refresh_requested_at"; decode(value: string): string }, { readonly name: "enforcing_2fa"; decode(value: string): boolean }, { readonly name: "enforce_hashed_api_keys"; decode(value: string): boolean }, { readonly name: "require_apikey_expiration"; decode(value: string): boolean }, { readonly name: "max_apikey_expiration_days"; decode(value: string): number }, { readonly name: "enforce_encrypted_bundles"; decode(value: string): boolean }, { readonly name: "password_policy_config"; decode(value: string): Record<string, Json> }] } }
}

export const orgsFull = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.orgs\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.orgs",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["created_by","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["logo","text"],["name","text"],["management_email","text"],["customer_id","text"],["stats_updated_at","timestamp"],["last_stats_updated_at","timestamp"],["enforcing_2fa","bool"],["email_preferences","json"],["password_policy_config","json"],["enforce_hashed_api_keys","bool"],["require_apikey_expiration","bool"],["max_apikey_expiration_days","int"],["enforce_encrypted_bundles","bool"],["required_encryption_key","text"],["has_usage_credits","bool"],["website","text"],["stats_refresh_requested_at","timestamp"],["onboarding","json"],["auto_top_up_enabled","bool"],["auto_top_up_threshold","decimal"],["auto_top_up_last_attempt_at","timestamptz"],["support_channel_type","text"],["support_channel_url","text"],["support_channel_set_at","timestamptz"],["auto_top_up_monthly_limit","decimal"],["signup_plugin","text"],["default_channels_enabled","bool"],["created_via_apikey_rbac_id","text"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, json: reylo.readJson, timestamp: reylo.readTimestamp, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_by": v[1], "created_at": v[2], "updated_at": v[3], "logo": v[4], "name": v[5], "management_email": v[6], "customer_id": v[7], "stats_updated_at": v[8], "last_stats_updated_at": v[9], "enforcing_2fa": v[10], "email_preferences": v[11], "password_policy_config": v[12], "enforce_hashed_api_keys": v[13], "require_apikey_expiration": v[14], "max_apikey_expiration_days": v[15], "enforce_encrypted_bundles": v[16], "required_encryption_key": v[17], "has_usage_credits": v[18], "website": v[19], "stats_refresh_requested_at": v[20], "onboarding": v[21], "auto_top_up_enabled": v[22], "auto_top_up_threshold": v[23], "auto_top_up_last_attempt_at": v[24], "support_channel_type": v[25], "support_channel_url": v[26], "support_channel_set_at": v[27], "auto_top_up_monthly_limit": v[28], "signup_plugin": v[29], "default_channels_enabled": v[30], "created_via_apikey_rbac_id": v[31] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/billing/orgs_full.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<orgsFull.Params, orgsFull.Row, "many", "postgres", orgsFull.QueryError> & QueryColumns<orgsFull.Row> & {
  readonly source: string;
  readonly "~standard": orgsFull.StandardQuery;
};
export declare namespace orgsFull {
  type Params = Record<string, never>;
  type Row = {
    id: string;
    created_by: string;
    created_at: string | null;
    updated_at: string | null;
    logo: string | null;
    name: string;
    management_email: string;
    customer_id: string | null;
    stats_updated_at: string | null;
    last_stats_updated_at: string | null;
    /** When true, all members of this organization must have 2FA enabled to access the organization */
    enforcing_2fa: boolean;
    /** JSONB object containing email notification preferences for the organization. When enabled, emails are also sent to the management_email if it differs from admin user emails. Keys: usage_limit, credit_usage, onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected. All default to true. */
    email_preferences: Json;
    /** JSON configuration for password policy: {enabled: boolean, min_length: number, require_uppercase: boolean, require_number: boolean, require_special: boolean} */
    password_policy_config: Record<string, Json> | null;
    /** When true, only hashed API keys can access this organization. Plain-text keys will be rejected. */
    enforce_hashed_api_keys: boolean;
    /** When true, API keys used with this organization must have an expiration date set. */
    require_apikey_expiration: boolean;
    /** Maximum number of days an API key can be valid when creating/updating keys limited to this org. NULL means no maximum. */
    max_apikey_expiration_days: number | null;
    /** When true, all bundles uploaded to this organization must be encrypted (have session_key set). Unencrypted bundles will be rejected. */
    enforce_encrypted_bundles: boolean;
    /** Optional: First 21 characters of the base64-encoded public key. When set, only bundles encrypted with this specific key (matching key_id) will be accepted. */
    required_encryption_key: string | null;
    /** True only with positive, unexpired usage credits. */
    has_usage_credits: boolean;
    website: string | null;
    stats_refresh_requested_at: string | null;
    /** Onboarding answers (extensible JSONB). Currently: {"intent": unknown|ota|builder|both|exploring|publish, "starting_out": boolean, "development_environment": hosted_builder|ai_assistant|hand_coded|other|local_project|exploring|skipped}. Used for segmentation and to tailor the org experience. */
    onboarding: Json;
    /** When true, the plan-check cron charges the saved card if available credits fall below auto_top_up_threshold. Default false. */
    auto_top_up_enabled: boolean;
    /** Credit balance (USD/credits, 1:1) that triggers an automatic top-up of this same amount. Minimum 10. */
    auto_top_up_threshold: string;
    /** Last automatic top-up attempt. Used as a cooldown so cron does not create overlapping charges. */
    auto_top_up_last_attempt_at: string | null;
    /** Capgo-admin-managed support channel kind for the org: slack, discord, or teams. */
    support_channel_type: "slack" | "discord" | "teams" | null;
    /** HTTPS invite/link for the org support channel. Null when unset. */
    support_channel_url: string | null;
    /** When the support channel was first set. Used for enterprise adoption charts. */
    support_channel_set_at: string | null;
    /** Maximum credits (USD, 1:1) that auto top-up may buy per calendar month (UTC). 0 means no limit; otherwise it must be at least auto_top_up_threshold. Auto top-up stops once the next charge would exceed it. */
    auto_top_up_monthly_limit: string;
    /** Plugin name from signup ref=plugin_<name> for SQL attribution. No PII. */
    signup_plugin: string | null;
    /** When true, apps created in this org get a default production channel. On for every org created through POST /organization and every org that existed when default channels were extended to all orgs. */
    default_channels_enabled: boolean;
    /** When set, the org was created through POST /organization with this API-key rbac principal; such orgs do not count toward org.create capability. */
    created_via_apikey_rbac_id: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "logo"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "management_email"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "stats_updated_at"; decode(value: string): string }, { readonly name: "last_stats_updated_at"; decode(value: string): string }, { readonly name: "enforcing_2fa"; decode(value: string): boolean }, { readonly name: "email_preferences"; decode(value: string): Json }, { readonly name: "password_policy_config"; decode(value: string): Record<string, Json> }, { readonly name: "enforce_hashed_api_keys"; decode(value: string): boolean }, { readonly name: "require_apikey_expiration"; decode(value: string): boolean }, { readonly name: "max_apikey_expiration_days"; decode(value: string): number }, { readonly name: "enforce_encrypted_bundles"; decode(value: string): boolean }, { readonly name: "required_encryption_key"; decode(value: string): string }, { readonly name: "has_usage_credits"; decode(value: string): boolean }, { readonly name: "website"; decode(value: string): string }, { readonly name: "stats_refresh_requested_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "auto_top_up_enabled"; decode(value: string): boolean }, { readonly name: "auto_top_up_threshold"; decode(value: string): string }, { readonly name: "auto_top_up_last_attempt_at"; decode(value: string): string }, { readonly name: "support_channel_type"; decode(value: string): "slack" | "discord" | "teams" }, { readonly name: "support_channel_url"; decode(value: string): string }, { readonly name: "support_channel_set_at"; decode(value: string): string }, { readonly name: "auto_top_up_monthly_limit"; decode(value: string): string }, { readonly name: "signup_plugin"; decode(value: string): string }, { readonly name: "default_channels_enabled"; decode(value: string): boolean }, { readonly name: "created_via_apikey_rbac_id"; decode(value: string): string }] } }
}

export const orgsRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, name, created_by, created_at, updated_at, logo, management_email, customer_id, website, email_preferences,\n  enforcing_2fa, enforce_hashed_api_keys, require_apikey_expiration, max_apikey_expiration_days, enforce_encrypted_bundles,\n  required_encryption_key, password_policy_config, signup_plugin, default_channels_enabled, support_channel_type,\n  support_channel_url, support_channel_set_at\nFROM public.orgs\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, name, created_by, created_at, updated_at, logo, management_email, customer_id, website, email_preferences,\n  enforcing_2fa, enforce_hashed_api_keys, require_apikey_expiration, max_apikey_expiration_days, enforce_encrypted_bundles,\n  required_encryption_key, password_policy_config, signup_plugin, default_channels_enabled, support_channel_type,\n  support_channel_url, support_channel_set_at\nFROM public.orgs",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["name","text"],["created_by","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["logo","text"],["management_email","text"],["customer_id","text"],["website","text"],["email_preferences","json"],["enforcing_2fa","bool"],["enforce_hashed_api_keys","bool"],["require_apikey_expiration","bool"],["max_apikey_expiration_days","int"],["enforce_encrypted_bundles","bool"],["required_encryption_key","text"],["password_policy_config","json"],["signup_plugin","text"],["default_channels_enabled","bool"],["support_channel_type","text"],["support_channel_url","text"],["support_channel_set_at","timestamptz"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "created_by": v[2], "created_at": v[3], "updated_at": v[4], "logo": v[5], "management_email": v[6], "customer_id": v[7], "website": v[8], "email_preferences": v[9], "enforcing_2fa": v[10], "enforce_hashed_api_keys": v[11], "require_apikey_expiration": v[12], "max_apikey_expiration_days": v[13], "enforce_encrypted_bundles": v[14], "required_encryption_key": v[15], "password_policy_config": v[16], "signup_plugin": v[17], "default_channels_enabled": v[18], "support_channel_type": v[19], "support_channel_url": v[20], "support_channel_set_at": v[21] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/billing/orgs_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<orgsRef.Params, orgsRef.Row, "many", "postgres", orgsRef.QueryError> & QueryColumns<orgsRef.Row> & {
  readonly source: string;
  readonly "~standard": orgsRef.StandardQuery;
};
export declare namespace orgsRef {
  type Params = Record<string, never>;
  type Row = {
    id: string;
    name: string;
    created_by: string;
    created_at: string | null;
    updated_at: string | null;
    logo: string | null;
    management_email: string;
    customer_id: string | null;
    website: string | null;
    /** JSONB object containing email notification preferences for the organization. When enabled, emails are also sent to the management_email if it differs from admin user emails. Keys: usage_limit, credit_usage, onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected. All default to true. */
    email_preferences: Json;
    /** When true, all members of this organization must have 2FA enabled to access the organization */
    enforcing_2fa: boolean;
    /** When true, only hashed API keys can access this organization. Plain-text keys will be rejected. */
    enforce_hashed_api_keys: boolean;
    /** When true, API keys used with this organization must have an expiration date set. */
    require_apikey_expiration: boolean;
    /** Maximum number of days an API key can be valid when creating/updating keys limited to this org. NULL means no maximum. */
    max_apikey_expiration_days: number | null;
    /** When true, all bundles uploaded to this organization must be encrypted (have session_key set). Unencrypted bundles will be rejected. */
    enforce_encrypted_bundles: boolean;
    /** Optional: First 21 characters of the base64-encoded public key. When set, only bundles encrypted with this specific key (matching key_id) will be accepted. */
    required_encryption_key: string | null;
    /** JSON configuration for password policy: {enabled: boolean, min_length: number, require_uppercase: boolean, require_number: boolean, require_special: boolean} */
    password_policy_config: Record<string, Json> | null;
    /** Plugin name from signup ref=plugin_<name> for SQL attribution. No PII. */
    signup_plugin: string | null;
    /** When true, apps created in this org get a default production channel. On for every org created through POST /organization and every org that existed when default channels were extended to all orgs. */
    default_channels_enabled: boolean;
    /** Capgo-admin-managed support channel kind for the org: slack, discord, or teams. */
    support_channel_type: "slack" | "discord" | "teams" | null;
    /** HTTPS invite/link for the org support channel. Null when unset. */
    support_channel_url: string | null;
    /** When the support channel was first set. Used for enterprise adoption charts. */
    support_channel_set_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "logo"; decode(value: string): string }, { readonly name: "management_email"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "website"; decode(value: string): string }, { readonly name: "email_preferences"; decode(value: string): Json }, { readonly name: "enforcing_2fa"; decode(value: string): boolean }, { readonly name: "enforce_hashed_api_keys"; decode(value: string): boolean }, { readonly name: "require_apikey_expiration"; decode(value: string): boolean }, { readonly name: "max_apikey_expiration_days"; decode(value: string): number }, { readonly name: "enforce_encrypted_bundles"; decode(value: string): boolean }, { readonly name: "required_encryption_key"; decode(value: string): string }, { readonly name: "password_policy_config"; decode(value: string): Record<string, Json> }, { readonly name: "signup_plugin"; decode(value: string): string }, { readonly name: "default_channels_enabled"; decode(value: string): boolean }, { readonly name: "support_channel_type"; decode(value: string): "slack" | "discord" | "teams" }, { readonly name: "support_channel_url"; decode(value: string): string }, { readonly name: "support_channel_set_at"; decode(value: string): string }] } }
}

export const plansFull = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.plans\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.plans",
  order: [],
  marks: [],
  inputs: {},
  columns: [["created_at","timestamptz"],["updated_at","timestamptz"],["name","text"],["description","text"],["price_m","int8"],["price_y","int8"],["stripe_id","text"],["id","text"],["price_m_id","text"],["price_y_id","text"],["storage","int8"],["bandwidth","int8"],["mau","int8"],["market_desc","text"],["build_time_unit","int8"],["credit_id","text"],["native_build_concurrency","int"],["stripe_id_us","text"],["price_m_id_us","text"],["price_y_id_us","text"],["credit_id_us","text"],["alt_price_m_ids","text[]"],["alt_price_y_ids","text[]"],["regional_price_ids","json"],["native_build_queue_priority","int"],["observe_events","int8"],["price_amounts","json"],["terminal_time_unit","int8"],["terminal_concurrency","int"],["terminal_max_session_minutes","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "updated_at": v[1], "name": v[2], "description": v[3], "price_m": v[4], "price_y": v[5], "stripe_id": v[6], "id": v[7], "price_m_id": v[8], "price_y_id": v[9], "storage": v[10], "bandwidth": v[11], "mau": v[12], "market_desc": v[13], "build_time_unit": v[14], "credit_id": v[15], "native_build_concurrency": v[16], "stripe_id_us": v[17], "price_m_id_us": v[18], "price_y_id_us": v[19], "credit_id_us": v[20], "alt_price_m_ids": v[21], "alt_price_y_ids": v[22], "regional_price_ids": v[23], "native_build_queue_priority": v[24], "observe_events": v[25], "price_amounts": v[26], "terminal_time_unit": v[27], "terminal_concurrency": v[28], "terminal_max_session_minutes": v[29] }),
  dimensions: reylo.arrayDimensions,
  key: ["stripe_id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/billing/plans_full.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<plansFull.Params, plansFull.Row, "many", "postgres", plansFull.QueryError> & QueryColumns<plansFull.Row> & {
  readonly source: string;
  readonly "~standard": plansFull.StandardQuery;
};
export declare namespace plansFull {
  type Params = Record<string, never>;
  type Row = {
    created_at: string;
    updated_at: string;
    name: string;
    description: string;
    price_m: bigint;
    price_y: bigint;
    stripe_id: string;
    id: string;
    price_m_id: string;
    price_y_id: string;
    storage: bigint;
    bandwidth: bigint;
    mau: bigint;
    market_desc: string | null;
    /** Maximum build time in seconds per billing cycle */
    build_time_unit: bigint;
    /** Stripe product identifier used for purchasing additional credits. */
    credit_id: string;
    /** Maximum number of active native builds allowed concurrently for this plan. */
    native_build_concurrency: number;
    /** Stripe product id on the US Stripe account. */
    stripe_id_us: string | null;
    /** Monthly Stripe price id on the US Stripe account. */
    price_m_id_us: string | null;
    /** Yearly Stripe price id on the US Stripe account. */
    price_y_id_us: string | null;
    /** Stripe product id for credit top-ups on the US Stripe account. */
    credit_id_us: string | null;
    /** Every other monthly Stripe price ID (EE and US) billed as this plan: regional tiers and replaced prices. */
    alt_price_m_ids: (string | null)[];
    /** Every other yearly Stripe price ID (EE and US) billed as this plan: regional tiers and replaced prices. */
    alt_price_y_ids: (string | null)[];
    /** Stripe prices per regional price tier: {"<tier>": {"price_m_id", "price_y_id", "price_m_id_us", "price_y_id_us"}}. Tiers absent here sell the full price. */
    regional_price_ids: Record<string, Json>;
    /** Base native build queue priority for this plan. Higher values start sooner when the builder queue is busy. Enterprise and custom plans should use the highest tier. */
    native_build_queue_priority: number;
    /** Included Capgo Observe events per billing cycle. Usage is the sum of daily event counts. Update-funnel stats are not part of this allowance. */
    observe_events: bigint;
    /** USD amount (cents per billing interval) a Stripe price bills, keyed by price ID, for prices that are not the plan price times their tier share: regional prices (rounded per tier) and replaced prices still billed on existing subscriptions. Revenue tracking uses it before the plan price. */
    price_amounts: Record<string, Json>;
    /** Cloud terminal seconds included per billing cycle; usage past it is charged from usage credits. */
    terminal_time_unit: bigint;
    /** Cloud terminal sessions an org on this plan can run at once. */
    terminal_concurrency: number;
    /** Longest cloud terminal session on this plan, in minutes. */
    terminal_max_session_minutes: number;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "price_m"; decode(value: string): bigint }, { readonly name: "price_y"; decode(value: string): bigint }, { readonly name: "stripe_id"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "price_m_id"; decode(value: string): string }, { readonly name: "price_y_id"; decode(value: string): string }, { readonly name: "storage"; decode(value: string): bigint }, { readonly name: "bandwidth"; decode(value: string): bigint }, { readonly name: "mau"; decode(value: string): bigint }, { readonly name: "market_desc"; decode(value: string): string }, { readonly name: "build_time_unit"; decode(value: string): bigint }, { readonly name: "credit_id"; decode(value: string): string }, { readonly name: "native_build_concurrency"; decode(value: string): number }, { readonly name: "stripe_id_us"; decode(value: string): string }, { readonly name: "price_m_id_us"; decode(value: string): string }, { readonly name: "price_y_id_us"; decode(value: string): string }, { readonly name: "credit_id_us"; decode(value: string): string }, { readonly name: "alt_price_m_ids"; decode(value: string): (string | null)[] }, { readonly name: "alt_price_y_ids"; decode(value: string): (string | null)[] }, { readonly name: "regional_price_ids"; decode(value: string): Record<string, Json> }, { readonly name: "native_build_queue_priority"; decode(value: string): number }, { readonly name: "observe_events"; decode(value: string): bigint }, { readonly name: "price_amounts"; decode(value: string): Record<string, Json> }, { readonly name: "terminal_time_unit"; decode(value: string): bigint }, { readonly name: "terminal_concurrency"; decode(value: string): number }, { readonly name: "terminal_max_session_minutes"; decode(value: string): number }] } }
}

export const stripeInfoFull = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.stripe_info\n",
  params: [],
  cardinality: "many",
  text: "SELECT *\nFROM public.stripe_info",
  order: [],
  marks: [],
  inputs: {},
  columns: [["created_at","timestamptz"],["updated_at","timestamptz"],["subscription_id","text"],["customer_id","text"],["status","text"],["product_id","text"],["trial_at","timestamptz"],["price_id","text"],["is_good_plan","bool"],["plan_usage","int8"],["subscription_anchor_start","timestamptz"],["subscription_anchor_end","timestamptz"],["canceled_at","timestamptz"],["mau_exceeded","bool"],["storage_exceeded","bool"],["bandwidth_exceeded","bool"],["id","int"],["plan_calculated_at","timestamptz"],["build_time_exceeded","bool"],["upgraded_at","timestamptz"],["paid_at","timestamptz"],["customer_country","text"],["last_stripe_event_at","timestamptz"],["past_due_at","timestamptz"],["churn_reason","text"],["is_above_plan","bool"],["extra_mau","int8"],["billing_account","text"],["billing_address","json"],["billing_currency","text"],["terminal_time_exceeded","bool"],["dunning_emails","text[]"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "updated_at": v[1], "subscription_id": v[2], "customer_id": v[3], "status": v[4], "product_id": v[5], "trial_at": v[6], "price_id": v[7], "is_good_plan": v[8], "plan_usage": v[9], "subscription_anchor_start": v[10], "subscription_anchor_end": v[11], "canceled_at": v[12], "mau_exceeded": v[13], "storage_exceeded": v[14], "bandwidth_exceeded": v[15], "id": v[16], "plan_calculated_at": v[17], "build_time_exceeded": v[18], "upgraded_at": v[19], "paid_at": v[20], "customer_country": v[21], "last_stripe_event_at": v[22], "past_due_at": v[23], "churn_reason": v[24], "is_above_plan": v[25], "extra_mau": v[26], "billing_account": v[27], "billing_address": v[28], "billing_currency": v[29], "terminal_time_exceeded": v[30], "dunning_emails": v[31] }),
  dimensions: reylo.arrayDimensions,
  key: ["customer_id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/billing/stripe_info_full.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<stripeInfoFull.Params, stripeInfoFull.Row, "many", "postgres", stripeInfoFull.QueryError> & QueryColumns<stripeInfoFull.Row> & {
  readonly source: string;
  readonly "~standard": stripeInfoFull.StandardQuery;
};
export declare namespace stripeInfoFull {
  type Params = Record<string, never>;
  type Row = {
    created_at: string;
    updated_at: string;
    subscription_id: string | null;
    customer_id: string;
    status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
    product_id: string;
    trial_at: string;
    price_id: string | null;
    is_good_plan: boolean | null;
    plan_usage: bigint | null;
    subscription_anchor_start: string;
    subscription_anchor_end: string;
    canceled_at: string | null;
    mau_exceeded: boolean | null;
    storage_exceeded: boolean | null;
    bandwidth_exceeded: boolean | null;
    id: number;
    /** Deprecated compatibility column. Current plan calculation state is stored on org_stats_refresh_state. */
    plan_calculated_at: string | null;
    /** Organization exceeded build time limit */
    build_time_exceeded: boolean | null;
    /** Timestamp of last paid plan upgrade for the org */
    upgraded_at: string | null;
    /** Timestamp when the org first became a paying customer */
    paid_at: string | null;
    /** Latest ISO 3166-1 alpha-2 billing country code synced from the Stripe customer profile. */
    customer_country: string | null;
    /** Timestamp of the most recent Stripe event applied to this row, used for webhook ordering checks. */
    last_stripe_event_at: string | null;
    /** Timestamp when the subscription entered the current Stripe past_due state. */
    past_due_at: string | null;
    /** Internal churn reason captured when a subscription cancels because an unresolved past_due state was not fixed. */
    churn_reason: string | null;
    /** Raw plan-fit result before usage credits are applied; null until the next plan-status refresh. */
    is_above_plan: boolean | null;
    /** MAU bought on top of the plan allowance (Enterprise extra MAU subscription item). 0 when none. */
    extra_mau: bigint;
    /** Stripe account: ee (Capgo OÜ legacy) or us (CodepushGo LLC). */
    billing_account: "ee" | "us";
    /** Current Stripe customer billing address, synchronized on billing edits and customer webhooks. */
    billing_address: Json;
    /** Selected billing currency, or Stripe default when unset. Active subscriptions keep their existing currency until they end. */
    billing_currency: string | null;
    /** Cloud terminal minutes are past the plan and usage credits did not cover them. Blocks new terminal sessions only; it does not affect is_good_plan. */
    terminal_time_exceeded: boolean | null;
    /** Normalized lowercase email addresses sent org:failed_payment for this customer; cleared after org:charge_succeeded is accepted for them. */
    dunning_emails: (string | null)[];
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "product_id"; decode(value: string): string }, { readonly name: "trial_at"; decode(value: string): string }, { readonly name: "price_id"; decode(value: string): string }, { readonly name: "is_good_plan"; decode(value: string): boolean }, { readonly name: "plan_usage"; decode(value: string): bigint }, { readonly name: "subscription_anchor_start"; decode(value: string): string }, { readonly name: "subscription_anchor_end"; decode(value: string): string }, { readonly name: "canceled_at"; decode(value: string): string }, { readonly name: "mau_exceeded"; decode(value: string): boolean }, { readonly name: "storage_exceeded"; decode(value: string): boolean }, { readonly name: "bandwidth_exceeded"; decode(value: string): boolean }, { readonly name: "id"; decode(value: string): number }, { readonly name: "plan_calculated_at"; decode(value: string): string }, { readonly name: "build_time_exceeded"; decode(value: string): boolean }, { readonly name: "upgraded_at"; decode(value: string): string }, { readonly name: "paid_at"; decode(value: string): string }, { readonly name: "customer_country"; decode(value: string): string }, { readonly name: "last_stripe_event_at"; decode(value: string): string }, { readonly name: "past_due_at"; decode(value: string): string }, { readonly name: "churn_reason"; decode(value: string): string }, { readonly name: "is_above_plan"; decode(value: string): boolean }, { readonly name: "extra_mau"; decode(value: string): bigint }, { readonly name: "billing_account"; decode(value: string): "ee" | "us" }, { readonly name: "billing_address"; decode(value: string): Json }, { readonly name: "billing_currency"; decode(value: string): string }, { readonly name: "terminal_time_exceeded"; decode(value: string): boolean }, { readonly name: "dunning_emails"; decode(value: string): (string | null)[] }] } }
}

export const stripeInfoRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, customer_id, subscription_id, product_id, price_id, status, is_good_plan, is_above_plan, billing_account,\n  billing_currency, customer_country, trial_at, paid_at, canceled_at, upgraded_at, past_due_at, last_stripe_event_at,\n  subscription_anchor_start, subscription_anchor_end, mau_exceeded, storage_exceeded, bandwidth_exceeded,\n  build_time_exceeded, terminal_time_exceeded, plan_usage, extra_mau, created_at, updated_at\nFROM public.stripe_info\n",
  params: [],
  cardinality: "many",
  text: "SELECT id, customer_id, subscription_id, product_id, price_id, status, is_good_plan, is_above_plan, billing_account,\n  billing_currency, customer_country, trial_at, paid_at, canceled_at, upgraded_at, past_due_at, last_stripe_event_at,\n  subscription_anchor_start, subscription_anchor_end, mau_exceeded, storage_exceeded, bandwidth_exceeded,\n  build_time_exceeded, terminal_time_exceeded, plan_usage, extra_mau, created_at, updated_at\nFROM public.stripe_info",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","int"],["customer_id","text"],["subscription_id","text"],["product_id","text"],["price_id","text"],["status","text"],["is_good_plan","bool"],["is_above_plan","bool"],["billing_account","text"],["billing_currency","text"],["customer_country","text"],["trial_at","timestamptz"],["paid_at","timestamptz"],["canceled_at","timestamptz"],["upgraded_at","timestamptz"],["past_due_at","timestamptz"],["last_stripe_event_at","timestamptz"],["subscription_anchor_start","timestamptz"],["subscription_anchor_end","timestamptz"],["mau_exceeded","bool"],["storage_exceeded","bool"],["bandwidth_exceeded","bool"],["build_time_exceeded","bool"],["terminal_time_exceeded","bool"],["plan_usage","int8"],["extra_mau","int8"],["created_at","timestamptz"],["updated_at","timestamptz"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "customer_id": v[1], "subscription_id": v[2], "product_id": v[3], "price_id": v[4], "status": v[5], "is_good_plan": v[6], "is_above_plan": v[7], "billing_account": v[8], "billing_currency": v[9], "customer_country": v[10], "trial_at": v[11], "paid_at": v[12], "canceled_at": v[13], "upgraded_at": v[14], "past_due_at": v[15], "last_stripe_event_at": v[16], "subscription_anchor_start": v[17], "subscription_anchor_end": v[18], "mau_exceeded": v[19], "storage_exceeded": v[20], "bandwidth_exceeded": v[21], "build_time_exceeded": v[22], "terminal_time_exceeded": v[23], "plan_usage": v[24], "extra_mau": v[25], "created_at": v[26], "updated_at": v[27] }),
  key: ["customer_id"],
  outer: {},
  source: "backend/functions/_backend/utils/shared_queries/billing/stripe_info_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<stripeInfoRef.Params, stripeInfoRef.Row, "many", "postgres", stripeInfoRef.QueryError> & QueryColumns<stripeInfoRef.Row> & {
  readonly source: string;
  readonly "~standard": stripeInfoRef.StandardQuery;
};
export declare namespace stripeInfoRef {
  type Params = Record<string, never>;
  type Row = {
    id: number;
    customer_id: string;
    subscription_id: string | null;
    product_id: string;
    price_id: string | null;
    status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
    is_good_plan: boolean | null;
    /** Raw plan-fit result before usage credits are applied; null until the next plan-status refresh. */
    is_above_plan: boolean | null;
    /** Stripe account: ee (Capgo OÜ legacy) or us (CodepushGo LLC). */
    billing_account: "ee" | "us";
    /** Selected billing currency, or Stripe default when unset. Active subscriptions keep their existing currency until they end. */
    billing_currency: string | null;
    /** Latest ISO 3166-1 alpha-2 billing country code synced from the Stripe customer profile. */
    customer_country: string | null;
    trial_at: string;
    /** Timestamp when the org first became a paying customer */
    paid_at: string | null;
    canceled_at: string | null;
    /** Timestamp of last paid plan upgrade for the org */
    upgraded_at: string | null;
    /** Timestamp when the subscription entered the current Stripe past_due state. */
    past_due_at: string | null;
    /** Timestamp of the most recent Stripe event applied to this row, used for webhook ordering checks. */
    last_stripe_event_at: string | null;
    subscription_anchor_start: string;
    subscription_anchor_end: string;
    mau_exceeded: boolean | null;
    storage_exceeded: boolean | null;
    bandwidth_exceeded: boolean | null;
    /** Organization exceeded build time limit */
    build_time_exceeded: boolean | null;
    /** Cloud terminal minutes are past the plan and usage credits did not cover them. Blocks new terminal sessions only; it does not affect is_good_plan. */
    terminal_time_exceeded: boolean | null;
    plan_usage: bigint | null;
    /** MAU bought on top of the plan allowance (Enterprise extra MAU subscription item). 0 when none. */
    extra_mau: bigint;
    created_at: string;
    updated_at: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): number }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }, { readonly name: "product_id"; decode(value: string): string }, { readonly name: "price_id"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "is_good_plan"; decode(value: string): boolean }, { readonly name: "is_above_plan"; decode(value: string): boolean }, { readonly name: "billing_account"; decode(value: string): "ee" | "us" }, { readonly name: "billing_currency"; decode(value: string): string }, { readonly name: "customer_country"; decode(value: string): string }, { readonly name: "trial_at"; decode(value: string): string }, { readonly name: "paid_at"; decode(value: string): string }, { readonly name: "canceled_at"; decode(value: string): string }, { readonly name: "upgraded_at"; decode(value: string): string }, { readonly name: "past_due_at"; decode(value: string): string }, { readonly name: "last_stripe_event_at"; decode(value: string): string }, { readonly name: "subscription_anchor_start"; decode(value: string): string }, { readonly name: "subscription_anchor_end"; decode(value: string): string }, { readonly name: "mau_exceeded"; decode(value: string): boolean }, { readonly name: "storage_exceeded"; decode(value: string): boolean }, { readonly name: "bandwidth_exceeded"; decode(value: string): boolean }, { readonly name: "build_time_exceeded"; decode(value: string): boolean }, { readonly name: "terminal_time_exceeded"; decode(value: string): boolean }, { readonly name: "plan_usage"; decode(value: string): bigint }, { readonly name: "extra_mau"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }] } }
}
