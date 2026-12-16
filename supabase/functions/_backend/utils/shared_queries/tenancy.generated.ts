// Written by `reylo generate typescript` from supabase/functions/_backend/utils/shared_queries/tenancy: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, Query, QueryColumns } from "reylo";

export const appVersionsRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, app_id, name, owner_org, user_id, created_at, updated_at, deleted, deleted_at, external_url, checksum,\n  session_key, storage_provider, min_update_version, r2_path, link, manifest_count, key_id, cli_version,\n  created_by_apikey_rbac_id\nFROM public.app_versions\n",
  params: [],
  cardinality: "many",
  text: "SELECT id, app_id, name, owner_org, user_id, created_at, updated_at, deleted, deleted_at, external_url, checksum,\n  session_key, storage_provider, min_update_version, r2_path, link, manifest_count, key_id, cli_version,\n  created_by_apikey_rbac_id\nFROM public.app_versions",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","int8"],["app_id","text"],["name","text"],["owner_org","text"],["user_id","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["deleted","bool"],["deleted_at","timestamptz"],["external_url","text"],["checksum","text"],["session_key","text"],["storage_provider","text"],["min_update_version","text"],["r2_path","text"],["link","text"],["manifest_count","int"],["key_id","text"],["cli_version","text"],["created_by_apikey_rbac_id","text"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "app_id": v[1], "name": v[2], "owner_org": v[3], "user_id": v[4], "created_at": v[5], "updated_at": v[6], "deleted": v[7], "deleted_at": v[8], "external_url": v[9], "checksum": v[10], "session_key": v[11], "storage_provider": v[12], "min_update_version": v[13], "r2_path": v[14], "link": v[15], "manifest_count": v[16], "key_id": v[17], "cli_version": v[18], "created_by_apikey_rbac_id": v[19] }),
  key: ["id"],
  outer: {},
  source: "supabase/functions/_backend/utils/shared_queries/tenancy/app_versions_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<appVersionsRef.Params, appVersionsRef.Row, "many", "postgres", appVersionsRef.QueryError> & QueryColumns<appVersionsRef.Row> & {
  readonly source: string;
  readonly "~standard": appVersionsRef.StandardQuery;
};
export declare namespace appVersionsRef {
  type Params = Record<string, never>;
  type Row = {
    id: bigint;
    app_id: string;
    name: string;
    owner_org: string;
    user_id: string | null;
    created_at: string | null;
    updated_at: string | null;
    deleted: boolean;
    deleted_at: string | null;
    external_url: string | null;
    checksum: string | null;
    session_key: string | null;
    storage_provider: string;
    min_update_version: string | null;
    r2_path: string | null;
    link: string | null;
    manifest_count: number;
    /** First 4 characters of the base64-encoded public key used to encrypt this bundle (identifies which key was used for encryption) */
    key_id: string | null;
    /** The version of @capgo/cli used to upload this bundle */
    cli_version: string | null;
    /** Immutable API-key RBAC principal recorded only for bundles created by an active app_preview API key. Legacy bundles remain NULL and are not preview-key manageable. */
    created_by_apikey_rbac_id: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }, { readonly name: "deleted_at"; decode(value: string): string }, { readonly name: "external_url"; decode(value: string): string }, { readonly name: "checksum"; decode(value: string): string }, { readonly name: "session_key"; decode(value: string): string }, { readonly name: "storage_provider"; decode(value: string): string }, { readonly name: "min_update_version"; decode(value: string): string }, { readonly name: "r2_path"; decode(value: string): string }, { readonly name: "link"; decode(value: string): string }, { readonly name: "manifest_count"; decode(value: string): number }, { readonly name: "key_id"; decode(value: string): string }, { readonly name: "cli_version"; decode(value: string): string }, { readonly name: "created_by_apikey_rbac_id"; decode(value: string): string }] } }
}

export const appsFull = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.apps\n",
  params: [],
  cardinality: "many",
  text: "SELECT *\nFROM public.apps",
  order: [],
  marks: [],
  inputs: {},
  columns: [["created_at","timestamptz"],["app_id","text"],["icon_url","text"],["user_id","text"],["name","text"],["last_version","text"],["updated_at","timestamptz"],["id","text"],["retention","int8"],["owner_org","text"],["default_upload_channel","text"],["transfer_history","json[]"],["channel_device_count","int8"],["manifest_bundle_count","int8"],["expose_metadata","bool"],["allow_preview","bool"],["allow_device_custom_id","bool"],["need_onboarding","bool"],["existing_app","bool"],["ios_store_url","text"],["android_store_url","text"],["build_timeout_seconds","int8"],["build_timeout_updated_at","timestamptz"],["block_provider_infra_requests","bool"],["rollout_channel_count","int8"],["rollout_paused_version_names","text[]"],["created_from_onboarding","bool"],["onboarding_completed_at","timestamptz"],["onboarding","json"],["device_data_collection","json"],["bundle_incompatible_alert","text"],["serving_regions","text[]"],["serving_region_mode","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "app_id": v[1], "icon_url": v[2], "user_id": v[3], "name": v[4], "last_version": v[5], "updated_at": v[6], "id": v[7], "retention": v[8], "owner_org": v[9], "default_upload_channel": v[10], "transfer_history": v[11], "channel_device_count": v[12], "manifest_bundle_count": v[13], "expose_metadata": v[14], "allow_preview": v[15], "allow_device_custom_id": v[16], "need_onboarding": v[17], "existing_app": v[18], "ios_store_url": v[19], "android_store_url": v[20], "build_timeout_seconds": v[21], "build_timeout_updated_at": v[22], "block_provider_infra_requests": v[23], "rollout_channel_count": v[24], "rollout_paused_version_names": v[25], "created_from_onboarding": v[26], "onboarding_completed_at": v[27], "onboarding": v[28], "device_data_collection": v[29], "bundle_incompatible_alert": v[30], "serving_regions": v[31], "serving_region_mode": v[32] }),
  dimensions: reylo.arrayDimensions,
  key: ["app_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/shared_queries/tenancy/apps_full.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<appsFull.Params, appsFull.Row, "many", "postgres", appsFull.QueryError> & QueryColumns<appsFull.Row> & {
  readonly source: string;
  readonly "~standard": appsFull.StandardQuery;
};
export declare namespace appsFull {
  type Params = Record<string, never>;
  type Row = {
    created_at: string | null;
    app_id: string;
    icon_url: string;
    user_id: string | null;
    name: string | null;
    last_version: string | null;
    updated_at: string | null;
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    retention: bigint;
    owner_org: string;
    default_upload_channel: string;
    transfer_history: Json[] | null;
    channel_device_count: bigint;
    manifest_bundle_count: bigint;
    /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
    expose_metadata: boolean;
    /** When true, bundle preview is enabled for this app */
    allow_preview: boolean;
    /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
    allow_device_custom_id: boolean;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existing_app: boolean;
    /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
    ios_store_url: string | null;
    /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
    android_store_url: string | null;
    /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
    build_timeout_seconds: bigint;
    /** Timestamp when the native cloud build timeout setting last changed. */
    build_timeout_updated_at: string;
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
    rollout_channel_count: bigint;
    rollout_paused_version_names: (string | null)[];
    /** True when the app was created from the guided CLI onboarding flow. */
    created_from_onboarding: boolean;
    /** Timestamp when the guided onboarding flow was completed for this app. */
    onboarding_completed_at: string | null;
    /**
     * Feature ledger plus setup source.
     * Shape: {"refreshed_at": iso, "features": {...}, "setup": {
     * "todo_list_version": positive integer (default 2),
     * "source": manual|cli|mcp|ai,
     * "outcome": in_progress|completed|skipped|switched_to_manual,
     * "steps": {step_id: {"status": done|skipped, "at": iso}}}} for v1-v3.
     * Version 1 starts with add_app; version 2 starts with login_cli_mcp.
     * Version 3 has seven flat goals. Version 4 has independent paths.
     * OTA v1 uses setup.ota_todo_list_version="1" and setup.steps.ota.
     * Builder v1 uses setup.builder_todo_list_version="1" and
     * setup.steps.builder.ios/android. Each path is present only when assigned.
     * Manual is the default when setup.source is missing.
     */
    onboarding: Json;
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
    /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
    bundle_incompatible_alert: "default" | "all";
    /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
    serving_regions: (string | null)[];
    /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
    serving_region_mode: "route" | "block";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "icon_url"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "last_version"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "retention"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "default_upload_channel"; decode(value: string): string }, { readonly name: "transfer_history"; decode(value: string): Json[] }, { readonly name: "channel_device_count"; decode(value: string): bigint }, { readonly name: "manifest_bundle_count"; decode(value: string): bigint }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_preview"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "existing_app"; decode(value: string): boolean }, { readonly name: "ios_store_url"; decode(value: string): string }, { readonly name: "android_store_url"; decode(value: string): string }, { readonly name: "build_timeout_seconds"; decode(value: string): bigint }, { readonly name: "build_timeout_updated_at"; decode(value: string): string }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "rollout_channel_count"; decode(value: string): bigint }, { readonly name: "rollout_paused_version_names"; decode(value: string): (string | null)[] }, { readonly name: "created_from_onboarding"; decode(value: string): boolean }, { readonly name: "onboarding_completed_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "bundle_incompatible_alert"; decode(value: string): "default" | "all" }, { readonly name: "serving_regions"; decode(value: string): (string | null)[] }, { readonly name: "serving_region_mode"; decode(value: string): "route" | "block" }] } }
}

export const appsOnboarding = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, app_id, owner_org, name, created_at, updated_at, need_onboarding, existing_app, created_from_onboarding,\n  onboarding_completed_at, onboarding, device_data_collection, transfer_history\nFROM public.apps\n",
  params: [],
  cardinality: "many",
  text: "SELECT id, app_id, owner_org, name, created_at, updated_at, need_onboarding, existing_app, created_from_onboarding,\n  onboarding_completed_at, onboarding, device_data_collection, transfer_history\nFROM public.apps",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["app_id","text"],["owner_org","text"],["name","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["need_onboarding","bool"],["existing_app","bool"],["created_from_onboarding","bool"],["onboarding_completed_at","timestamptz"],["onboarding","json"],["device_data_collection","json"],["transfer_history","json[]"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "app_id": v[1], "owner_org": v[2], "name": v[3], "created_at": v[4], "updated_at": v[5], "need_onboarding": v[6], "existing_app": v[7], "created_from_onboarding": v[8], "onboarding_completed_at": v[9], "onboarding": v[10], "device_data_collection": v[11], "transfer_history": v[12] }),
  dimensions: reylo.arrayDimensions,
  key: ["app_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/shared_queries/tenancy/apps_onboarding.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<appsOnboarding.Params, appsOnboarding.Row, "many", "postgres", appsOnboarding.QueryError> & QueryColumns<appsOnboarding.Row> & {
  readonly source: string;
  readonly "~standard": appsOnboarding.StandardQuery;
};
export declare namespace appsOnboarding {
  type Params = Record<string, never>;
  type Row = {
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    app_id: string;
    owner_org: string;
    name: string | null;
    created_at: string | null;
    updated_at: string | null;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existing_app: boolean;
    /** True when the app was created from the guided CLI onboarding flow. */
    created_from_onboarding: boolean;
    /** Timestamp when the guided onboarding flow was completed for this app. */
    onboarding_completed_at: string | null;
    /**
     * Feature ledger plus setup source.
     * Shape: {"refreshed_at": iso, "features": {...}, "setup": {
     * "todo_list_version": positive integer (default 2),
     * "source": manual|cli|mcp|ai,
     * "outcome": in_progress|completed|skipped|switched_to_manual,
     * "steps": {step_id: {"status": done|skipped, "at": iso}}}} for v1-v3.
     * Version 1 starts with add_app; version 2 starts with login_cli_mcp.
     * Version 3 has seven flat goals. Version 4 has independent paths.
     * OTA v1 uses setup.ota_todo_list_version="1" and setup.steps.ota.
     * Builder v1 uses setup.builder_todo_list_version="1" and
     * setup.steps.builder.ios/android. Each path is present only when assigned.
     * Manual is the default when setup.source is missing.
     */
    onboarding: Json;
    /** Per-app flags for optional device telemetry persisted to stats/devices. Update routing may still use request fields when a flag is false. Missing keys default to true. */
    device_data_collection: Json;
    transfer_history: Json[] | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "existing_app"; decode(value: string): boolean }, { readonly name: "created_from_onboarding"; decode(value: string): boolean }, { readonly name: "onboarding_completed_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "device_data_collection"; decode(value: string): Json }, { readonly name: "transfer_history"; decode(value: string): Json[] }] } }
}

export const appsRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, app_id, owner_org, user_id, name, icon_url, last_version, created_at, updated_at, retention, default_upload_channel,\n  channel_device_count, manifest_bundle_count, rollout_channel_count, expose_metadata, allow_preview, allow_device_custom_id,\n  need_onboarding, existing_app, created_from_onboarding, onboarding_completed_at, ios_store_url, android_store_url,\n  build_timeout_seconds, build_timeout_updated_at, block_provider_infra_requests, bundle_incompatible_alert,\n  serving_regions, serving_region_mode\nFROM public.apps\n",
  params: [],
  cardinality: "many",
  text: "SELECT id, app_id, owner_org, user_id, name, icon_url, last_version, created_at, updated_at, retention, default_upload_channel,\n  channel_device_count, manifest_bundle_count, rollout_channel_count, expose_metadata, allow_preview, allow_device_custom_id,\n  need_onboarding, existing_app, created_from_onboarding, onboarding_completed_at, ios_store_url, android_store_url,\n  build_timeout_seconds, build_timeout_updated_at, block_provider_infra_requests, bundle_incompatible_alert,\n  serving_regions, serving_region_mode\nFROM public.apps",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","text"],["app_id","text"],["owner_org","text"],["user_id","text"],["name","text"],["icon_url","text"],["last_version","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["retention","int8"],["default_upload_channel","text"],["channel_device_count","int8"],["manifest_bundle_count","int8"],["rollout_channel_count","int8"],["expose_metadata","bool"],["allow_preview","bool"],["allow_device_custom_id","bool"],["need_onboarding","bool"],["existing_app","bool"],["created_from_onboarding","bool"],["onboarding_completed_at","timestamptz"],["ios_store_url","text"],["android_store_url","text"],["build_timeout_seconds","int8"],["build_timeout_updated_at","timestamptz"],["block_provider_infra_requests","bool"],["bundle_incompatible_alert","text"],["serving_regions","text[]"],["serving_region_mode","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "app_id": v[1], "owner_org": v[2], "user_id": v[3], "name": v[4], "icon_url": v[5], "last_version": v[6], "created_at": v[7], "updated_at": v[8], "retention": v[9], "default_upload_channel": v[10], "channel_device_count": v[11], "manifest_bundle_count": v[12], "rollout_channel_count": v[13], "expose_metadata": v[14], "allow_preview": v[15], "allow_device_custom_id": v[16], "need_onboarding": v[17], "existing_app": v[18], "created_from_onboarding": v[19], "onboarding_completed_at": v[20], "ios_store_url": v[21], "android_store_url": v[22], "build_timeout_seconds": v[23], "build_timeout_updated_at": v[24], "block_provider_infra_requests": v[25], "bundle_incompatible_alert": v[26], "serving_regions": v[27], "serving_region_mode": v[28] }),
  dimensions: reylo.arrayDimensions,
  key: ["app_id"],
  outer: {},
  source: "supabase/functions/_backend/utils/shared_queries/tenancy/apps_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<appsRef.Params, appsRef.Row, "many", "postgres", appsRef.QueryError> & QueryColumns<appsRef.Row> & {
  readonly source: string;
  readonly "~standard": appsRef.StandardQuery;
};
export declare namespace appsRef {
  type Params = Record<string, never>;
  type Row = {
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    app_id: string;
    owner_org: string;
    user_id: string | null;
    name: string | null;
    icon_url: string;
    last_version: string | null;
    created_at: string | null;
    updated_at: string | null;
    retention: bigint;
    default_upload_channel: string;
    channel_device_count: bigint;
    manifest_bundle_count: bigint;
    rollout_channel_count: bigint;
    /** When true, bundle link and comment metadata are exposed to the plugin in update responses */
    expose_metadata: boolean;
    /** When true, bundle preview is enabled for this app */
    allow_preview: boolean;
    /** When true, devices can persist custom_id via unauthenticated /stats telemetry. When false, custom_id is ignored and a customIdBlocked stat is emitted. */
    allow_device_custom_id: boolean;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existing_app: boolean;
    /** True when the app was created from the guided CLI onboarding flow. */
    created_from_onboarding: boolean;
    /** Timestamp when the guided onboarding flow was completed for this app. */
    onboarding_completed_at: string | null;
    /** Optional App Store URL collected during onboarding to prefill metadata for existing apps. */
    ios_store_url: string | null;
    /** Optional Google Play URL collected during onboarding to prefill metadata for existing apps. */
    android_store_url: string | null;
    /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
    build_timeout_seconds: bigint;
    /** Timestamp when the native cloud build timeout setting last changed. */
    build_timeout_updated_at: string;
    /** When true, /updates, /stats, and /channel_self block known Google/Apple infrastructure IPs. Existing apps default to false; newly created apps default to true. */
    block_provider_infra_requests: boolean;
    /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
    bundle_incompatible_alert: "default" | "all";
    /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
    serving_regions: (string | null)[];
    /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
    serving_region_mode: "route" | "block";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "icon_url"; decode(value: string): string }, { readonly name: "last_version"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "retention"; decode(value: string): bigint }, { readonly name: "default_upload_channel"; decode(value: string): string }, { readonly name: "channel_device_count"; decode(value: string): bigint }, { readonly name: "manifest_bundle_count"; decode(value: string): bigint }, { readonly name: "rollout_channel_count"; decode(value: string): bigint }, { readonly name: "expose_metadata"; decode(value: string): boolean }, { readonly name: "allow_preview"; decode(value: string): boolean }, { readonly name: "allow_device_custom_id"; decode(value: string): boolean }, { readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "existing_app"; decode(value: string): boolean }, { readonly name: "created_from_onboarding"; decode(value: string): boolean }, { readonly name: "onboarding_completed_at"; decode(value: string): string }, { readonly name: "ios_store_url"; decode(value: string): string }, { readonly name: "android_store_url"; decode(value: string): string }, { readonly name: "build_timeout_seconds"; decode(value: string): bigint }, { readonly name: "build_timeout_updated_at"; decode(value: string): string }, { readonly name: "block_provider_infra_requests"; decode(value: string): boolean }, { readonly name: "bundle_incompatible_alert"; decode(value: string): "default" | "all" }, { readonly name: "serving_regions"; decode(value: string): (string | null)[] }, { readonly name: "serving_region_mode"; decode(value: string): "route" | "block" }] } }
}

export const channelDevicesRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, channel_id, app_id, device_id, owner_org, is_self_set, created_at, updated_at\nFROM public.channel_devices\n",
  params: [],
  cardinality: "many",
  text: "SELECT id, channel_id, app_id, device_id, owner_org, is_self_set, created_at, updated_at\nFROM public.channel_devices",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","int8"],["channel_id","int8"],["app_id","text"],["device_id","text"],["owner_org","text"],["is_self_set","bool"],["created_at","timestamptz"],["updated_at","timestamptz"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "channel_id": v[1], "app_id": v[2], "device_id": v[3], "owner_org": v[4], "is_self_set": v[5], "created_at": v[6], "updated_at": v[7] }),
  key: ["id"],
  outer: {},
  source: "supabase/functions/_backend/utils/shared_queries/tenancy/channel_devices_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<channelDevicesRef.Params, channelDevicesRef.Row, "many", "postgres", channelDevicesRef.QueryError> & QueryColumns<channelDevicesRef.Row> & {
  readonly source: string;
  readonly "~standard": channelDevicesRef.StandardQuery;
};
export declare namespace channelDevicesRef {
  type Params = Record<string, never>;
  type Row = {
    id: bigint;
    channel_id: bigint;
    app_id: string;
    device_id: string;
    owner_org: string;
    /** Written by the device through /channel_self. Only these rows expire (cleanup_old_channel_devices); console/API overrides never expire. */
    is_self_set: boolean;
    created_at: string | null;
    updated_at: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "device_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "is_self_set"; decode(value: string): boolean }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }] } }
}

export const channelsRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, rbac_id, app_id, owner_org, name, created_at, updated_at, created_by, version, public, ios, android, electron,\n  allow_device_self_set, allow_emulator, allow_dev, allow_device, allow_prod, disable_auto_update,\n  disable_auto_update_under_native, update_package, rollout_id, rollout_version, rollout_enabled, rollout_percentage_bps,\n  rollout_paused_at, rollout_pause_reason, paused_at, review_hold_versions, bundle_alert_enabled\nFROM public.channels\n",
  params: [],
  cardinality: "many",
  text: "SELECT id, rbac_id, app_id, owner_org, name, created_at, updated_at, created_by, version, public, ios, android, electron,\n  allow_device_self_set, allow_emulator, allow_dev, allow_device, allow_prod, disable_auto_update,\n  disable_auto_update_under_native, update_package, rollout_id, rollout_version, rollout_enabled, rollout_percentage_bps,\n  rollout_paused_at, rollout_pause_reason, paused_at, review_hold_versions, bundle_alert_enabled\nFROM public.channels",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","int8"],["rbac_id","text"],["app_id","text"],["owner_org","text"],["name","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["created_by","text"],["version","int8"],["public","bool"],["ios","bool"],["android","bool"],["electron","bool"],["allow_device_self_set","bool"],["allow_emulator","bool"],["allow_dev","bool"],["allow_device","bool"],["allow_prod","bool"],["disable_auto_update","text"],["disable_auto_update_under_native","bool"],["update_package","text"],["rollout_id","text"],["rollout_version","int8"],["rollout_enabled","bool"],["rollout_percentage_bps","int"],["rollout_paused_at","timestamptz"],["rollout_pause_reason","text"],["paused_at","timestamptz"],["review_hold_versions","text[]"],["bundle_alert_enabled","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "rbac_id": v[1], "app_id": v[2], "owner_org": v[3], "name": v[4], "created_at": v[5], "updated_at": v[6], "created_by": v[7], "version": v[8], "public": v[9], "ios": v[10], "android": v[11], "electron": v[12], "allow_device_self_set": v[13], "allow_emulator": v[14], "allow_dev": v[15], "allow_device": v[16], "allow_prod": v[17], "disable_auto_update": v[18], "disable_auto_update_under_native": v[19], "update_package": v[20], "rollout_id": v[21], "rollout_version": v[22], "rollout_enabled": v[23], "rollout_percentage_bps": v[24], "rollout_paused_at": v[25], "rollout_pause_reason": v[26], "paused_at": v[27], "review_hold_versions": v[28], "bundle_alert_enabled": v[29] }),
  dimensions: reylo.arrayDimensions,
  key: ["id"],
  outer: {},
  source: "supabase/functions/_backend/utils/shared_queries/tenancy/channels_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<channelsRef.Params, channelsRef.Row, "many", "postgres", channelsRef.QueryError> & QueryColumns<channelsRef.Row> & {
  readonly source: string;
  readonly "~standard": channelsRef.StandardQuery;
};
export declare namespace channelsRef {
  type Params = Record<string, never>;
  type Row = {
    id: bigint;
    /** Stable UUID to bind RBAC roles to channel scope. */
    rbac_id: string;
    app_id: string;
    owner_org: string;
    name: string;
    created_at: string;
    updated_at: string;
    created_by: string;
    version: bigint | null;
    public: boolean;
    ios: boolean;
    android: boolean;
    electron: boolean;
    allow_device_self_set: boolean;
    allow_emulator: boolean;
    allow_dev: boolean;
    allow_device: boolean;
    allow_prod: boolean;
    disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none";
    disable_auto_update_under_native: boolean;
    /** How /updates serves the channel bundle: all (zip+delta), zip, delta, or zip/delta only when the device is still on the store builtin version. */
    update_package: "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin";
    rollout_id: string;
    rollout_version: bigint | null;
    rollout_enabled: boolean;
    rollout_percentage_bps: number;
    rollout_paused_at: string | null;
    rollout_pause_reason: string | null;
    /** When set, the channel is paused: /updates answers channel_paused and devices keep their current bundle. */
    paused_at: string | null;
    /** Native version_build strings held on their embedded store binary for every caller (no IP detection). /updates returns no_new_version_available while a device version_build is listed here. */
    review_hold_versions: (string | null)[];
    /** Override the app incompatible bundle email setting for this channel. NULL inherits the app setting. */
    bundle_alert_enabled: boolean | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "rbac_id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "version"; decode(value: string): bigint }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "allow_emulator"; decode(value: string): boolean }, { readonly name: "allow_dev"; decode(value: string): boolean }, { readonly name: "allow_device"; decode(value: string): boolean }, { readonly name: "allow_prod"; decode(value: string): boolean }, { readonly name: "disable_auto_update"; decode(value: string): "major" | "minor" | "patch" | "version_number" | "none" }, { readonly name: "disable_auto_update_under_native"; decode(value: string): boolean }, { readonly name: "update_package"; decode(value: string): "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin" }, { readonly name: "rollout_id"; decode(value: string): string }, { readonly name: "rollout_version"; decode(value: string): bigint }, { readonly name: "rollout_enabled"; decode(value: string): boolean }, { readonly name: "rollout_percentage_bps"; decode(value: string): number }, { readonly name: "rollout_paused_at"; decode(value: string): string }, { readonly name: "rollout_pause_reason"; decode(value: string): string }, { readonly name: "paused_at"; decode(value: string): string }, { readonly name: "review_hold_versions"; decode(value: string): (string | null)[] }, { readonly name: "bundle_alert_enabled"; decode(value: string): boolean }] } }
}

export const devicesRef = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, device_id, app_id, updated_at, version, version_name, platform, plugin_version, os_version, version_build,\n  custom_id, is_prod, is_emulator, default_channel, key_id, install_source, country_code\nFROM public.devices\n",
  params: [],
  cardinality: "many",
  text: "SELECT id, device_id, app_id, updated_at, version, version_name, platform, plugin_version, os_version, version_build,\n  custom_id, is_prod, is_emulator, default_channel, key_id, install_source, country_code\nFROM public.devices",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","int8"],["device_id","text"],["app_id","text"],["updated_at","timestamptz"],["version","int8"],["version_name","text"],["platform","text"],["plugin_version","text"],["os_version","text"],["version_build","text"],["custom_id","text"],["is_prod","bool"],["is_emulator","bool"],["default_channel","text"],["key_id","text"],["install_source","text"],["country_code","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "device_id": v[1], "app_id": v[2], "updated_at": v[3], "version": v[4], "version_name": v[5], "platform": v[6], "plugin_version": v[7], "os_version": v[8], "version_build": v[9], "custom_id": v[10], "is_prod": v[11], "is_emulator": v[12], "default_channel": v[13], "key_id": v[14], "install_source": v[15], "country_code": v[16] }),
  key: ["id"],
  outer: {},
  source: "supabase/functions/_backend/utils/shared_queries/tenancy/devices_ref.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<devicesRef.Params, devicesRef.Row, "many", "postgres", devicesRef.QueryError> & QueryColumns<devicesRef.Row> & {
  readonly source: string;
  readonly "~standard": devicesRef.StandardQuery;
};
export declare namespace devicesRef {
  type Params = Record<string, never>;
  type Row = {
    id: bigint;
    device_id: string;
    app_id: string;
    updated_at: string;
    version: bigint | null;
    version_name: string;
    /** Device OS platform. Null when the app disables platform collection. */
    platform: "ios" | "android" | "electron" | null;
    plugin_version: string;
    os_version: string | null;
    version_build: string | null;
    custom_id: string;
    is_prod: boolean | null;
    is_emulator: boolean | null;
    /** The default channel name that the device is configured to request updates from */
    default_channel: string | null;
    /** First 4 characters of the base64-encoded public key (identifies which key is in use) */
    key_id: string | null;
    /** Optional native install source reported by the updater plugin, for example app_store, testflight, or google_play. Android store sources only identify the installer, not the production/alpha/beta/internal track. */
    install_source: string | null;
    /** Latest ISO 3166-1 alpha-2 country code reported by Cloudflare for device update requests. */
    country_code: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "device_id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "version"; decode(value: string): bigint }, { readonly name: "version_name"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" | "electron" }, { readonly name: "plugin_version"; decode(value: string): string }, { readonly name: "os_version"; decode(value: string): string }, { readonly name: "version_build"; decode(value: string): string }, { readonly name: "custom_id"; decode(value: string): string }, { readonly name: "is_prod"; decode(value: string): boolean }, { readonly name: "is_emulator"; decode(value: string): boolean }, { readonly name: "default_channel"; decode(value: string): string }, { readonly name: "key_id"; decode(value: string): string }, { readonly name: "install_source"; decode(value: string): string }, { readonly name: "country_code"; decode(value: string): string }] } }
}
