// Written by `reylo generate typescript` from queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, JsonInput, Query } from "reylo";

/**
 * ```sql
 * SELECT id
 * FROM public.channels
 * WHERE app_id = :appId AND name = :channelName
 * LIMIT 1
 * ```
 */
export const checkAppChannelExistsByName = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.channels\nWHERE app_id = :appId AND name = :channelName\nLIMIT 1\n",
  params: ["appId","channelName"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.channels\nWHERE app_id = $1 AND name = $2\nLIMIT 1",
  order: ["appId","channelName"],
  marks: [[46,48],[60,62]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/private/queries/onboarding/check_app_channel_exists_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channelName: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkAppChannelExistsByName.StandardQuery;
};
export declare namespace checkAppChannelExistsByName {
  type Params = { appId: string; channelName: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT (NOT :preset::boolean OR ch.version IS NOT NULL) AS proof
 * FROM public.channels ch
 * WHERE ch.app_id = :appId
 * ORDER BY 1 DESC
 * LIMIT 1
 * ```
 */
export const checkAppChannelOnboardingProof = reylo.definePostgresQuery({
  sql: "SELECT (NOT :preset::boolean OR ch.version IS NOT NULL) AS proof\nFROM public.channels ch\nWHERE ch.app_id = :appId\nORDER BY 1 DESC\nLIMIT 1\n",
  params: ["preset","appId"],
  cardinality: "maybeOne",
  text: "SELECT (NOT $1::boolean OR ch.version IS NOT NULL) AS proof\nFROM public.channels ch\nWHERE ch.app_id = $2\nORDER BY 1 DESC\nLIMIT 1",
  order: ["preset","appId"],
  marks: [[12,14],[102,104]],
  inputs: {"preset":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["proof","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "proof": v[0] }),
  source: "supabase/functions/_backend/private/queries/onboarding/check_app_channel_onboarding_proof.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ preset: boolean; appId: string }, { proof: boolean }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkAppChannelOnboardingProof.StandardQuery;
};
export declare namespace checkAppChannelOnboardingProof {
  type Params = { preset: boolean; appId: string };
  type Row = { proof: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "proof"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.app_versions
 * WHERE app_id = :appId
 *   AND name = ANY(:versionNames::text[])
 *   AND storage_provider <> 'revert_to_builtin'
 * LIMIT 1
 * ```
 */
export const checkAppHasAppliedBundle = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.app_versions\nWHERE app_id = :appId\n  AND name = ANY(:versionNames::text[])\n  AND storage_provider <> 'revert_to_builtin'\nLIMIT 1\n",
  params: ["appId","versionNames"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.app_versions\nWHERE app_id = $1\n  AND name = ANY($2::text[])\n  AND storage_provider <> 'revert_to_builtin'\nLIMIT 1",
  order: ["appId","versionNames"],
  marks: [[50,52],[70,72]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionNames":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/private/queries/onboarding/check_app_has_applied_bundle.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionNames: string[] }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkAppHasAppliedBundle.StandardQuery;
};
export declare namespace checkAppHasAppliedBundle {
  type Params = { appId: string; versionNames: string[] };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT EXISTS (
 *   SELECT 1
 *   FROM public.channels d
 *   JOIN public.orgs o ON o.id = d.owner_org
 *   WHERE d.app_id = :appId
 *     AND d.name = 'production'
 *     AND o.default_channels_enabled
 * ) AS preset
 * ```
 */
export const checkAppHasDefaultProductionChannel = reylo.definePostgresQuery({
  sql: "SELECT EXISTS (\n  SELECT 1\n  FROM public.channels d\n  JOIN public.orgs o ON o.id = d.owner_org\n  WHERE d.app_id = :appId\n    AND d.name = 'production'\n    AND o.default_channels_enabled\n) AS preset\n",
  params: ["appId"],
  cardinality: "one",
  text: "SELECT EXISTS (\n  SELECT 1\n  FROM public.channels d\n  JOIN public.orgs o ON o.id = d.owner_org\n  WHERE d.app_id = $1\n    AND d.name = 'production'\n    AND o.default_channels_enabled\n) AS preset",
  order: ["appId"],
  marks: [[114,116]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["preset","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "preset": v[0] }),
  source: "supabase/functions/_backend/private/queries/onboarding/check_app_has_default_production_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { preset: boolean }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkAppHasDefaultProductionChannel.StandardQuery;
};
export declare namespace checkAppHasDefaultProductionChannel {
  type Params = { appId: string };
  type Row = { preset: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "preset"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT v.id
 * FROM public.app_versions v
 * WHERE v.app_id = :appId
 *   AND v.deleted = false
 *   AND NOT (v.name IN ('builtin', 'unknown'))
 *   AND v.storage_provider <> 'revert_to_builtin'
 *   AND (v.manifest_count > 0 OR v.external_url <> '')
 * LIMIT 1
 * ```
 */
export const checkAppHasManifestOrExternalBundle = reylo.definePostgresQuery({
  sql: "SELECT v.id\nFROM public.app_versions v\nWHERE v.app_id = :appId\n  AND v.deleted = false\n  AND NOT (v.name IN ('builtin', 'unknown'))\n  AND v.storage_provider <> 'revert_to_builtin'\n  AND (v.manifest_count > 0 OR v.external_url <> '')\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT v.id\nFROM public.app_versions v\nWHERE v.app_id = $1\n  AND v.deleted = false\n  AND NOT (v.name IN ('builtin', 'unknown'))\n  AND v.storage_provider <> 'revert_to_builtin'\n  AND (v.manifest_count > 0 OR v.external_url <> '')\nLIMIT 1",
  order: ["appId"],
  marks: [[56,58]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/private/queries/onboarding/check_app_has_manifest_or_external_bundle.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkAppHasManifestOrExternalBundle.StandardQuery;
};
export declare namespace checkAppHasManifestOrExternalBundle {
  type Params = { appId: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT v.id
 * FROM public.app_versions v
 * WHERE v.app_id = :appId
 *   AND v.deleted = false
 *   AND NOT (v.name IN ('builtin', 'unknown'))
 *   AND v.storage_provider <> 'revert_to_builtin'
 *   AND EXISTS (
 *     SELECT 1
 *     FROM public.app_versions_meta m
 *     WHERE m.id = v.id AND m.size > 0
 *   )
 * LIMIT 1
 * ```
 */
export const checkAppHasMetaBundle = reylo.definePostgresQuery({
  sql: "SELECT v.id\nFROM public.app_versions v\nWHERE v.app_id = :appId\n  AND v.deleted = false\n  AND NOT (v.name IN ('builtin', 'unknown'))\n  AND v.storage_provider <> 'revert_to_builtin'\n  AND EXISTS (\n    SELECT 1\n    FROM public.app_versions_meta m\n    WHERE m.id = v.id AND m.size > 0\n  )\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT v.id\nFROM public.app_versions v\nWHERE v.app_id = $1\n  AND v.deleted = false\n  AND NOT (v.name IN ('builtin', 'unknown'))\n  AND v.storage_provider <> 'revert_to_builtin'\n  AND EXISTS (\n    SELECT 1\n    FROM public.app_versions_meta m\n    WHERE m.id = v.id AND m.size > 0\n  )\nLIMIT 1",
  order: ["appId"],
  marks: [[56,58]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/private/queries/onboarding/check_app_has_meta_bundle.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkAppHasMetaBundle.StandardQuery;
};
export declare namespace checkAppHasMetaBundle {
  type Params = { appId: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.check_org_members_2fa_enabled(org_id => :orgId::uuid)
 * LIMIT 1000
 * ```
 */
export const checkOrgMembers2faEnabled = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.check_org_members_2fa_enabled(org_id => :orgId::uuid)\nLIMIT 1000\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT *\nFROM public.check_org_members_2fa_enabled(org_id => $1::uuid)\nLIMIT 1000",
  order: ["orgId"],
  marks: [[61,63]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["user_id","text"],["2fa_enabled","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "user_id": v[0], "2fa_enabled": v[1] }),
  source: "supabase/functions/_backend/private/queries/cli/check_org_members_2fa_enabled.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { user_id: string | null; "2fa_enabled": boolean | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkOrgMembers2faEnabled.StandardQuery;
};
export declare namespace checkOrgMembers2faEnabled {
  type Params = { orgId: string };
  type Row = { user_id: string | null; "2fa_enabled": boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_id"; decode(value: string): string }, { readonly name: "2fa_enabled"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.check_org_members_password_policy(org_id => :orgId::uuid)
 * LIMIT 1000
 * ```
 */
export const checkOrgMembersPasswordPolicy = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.check_org_members_password_policy(org_id => :orgId::uuid)\nLIMIT 1000\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT *\nFROM public.check_org_members_password_policy(org_id => $1::uuid)\nLIMIT 1000",
  order: ["orgId"],
  marks: [[65,67]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["user_id","text"],["email","text"],["first_name","text"],["last_name","text"],["password_policy_compliant","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "user_id": v[0], "email": v[1], "first_name": v[2], "last_name": v[3], "password_policy_compliant": v[4] }),
  source: "supabase/functions/_backend/private/queries/cli/check_org_members_password_policy.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { user_id: string | null; email: string | null; first_name: string | null; last_name: string | null; password_policy_compliant: boolean | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkOrgMembersPasswordPolicy.StandardQuery;
};
export declare namespace checkOrgMembersPasswordPolicy {
  type Params = { orgId: string };
  type Row = { user_id: string | null; email: string | null; first_name: string | null; last_name: string | null; password_policy_compliant: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }, { readonly name: "password_policy_compliant"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT 1 AS exists
 * FROM public.version_manifest
 * WHERE app_version_id = :appVersionId::int8
 * LIMIT 1
 * ```
 */
export const checkVersionManifestExists = reylo.definePostgresQuery({
  sql: "SELECT 1 AS exists\nFROM public.version_manifest\nWHERE app_version_id = :appVersionId::int8\nLIMIT 1\n",
  params: ["appVersionId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT 1 AS exists\nFROM public.version_manifest\nWHERE app_version_id = $1::int8\nLIMIT 1",
  order: ["appVersionId"],
  marks: [[71,73]],
  inputs: {"appVersionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["exists","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "exists": v[0] }),
  source: "supabase/functions/_backend/private/queries/bundles/check_version_manifest_exists.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appVersionId: number | bigint | string }, { exists: 1 }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkVersionManifestExists.StandardQuery;
};
export declare namespace checkVersionManifestExists {
  type Params = { appVersionId: number | bigint | string };
  type Row = { exists: 1 };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "exists"; decode(value: string): 1 }] } }
}

/**
 * ```sql
 * DELETE FROM public.channel_devices
 * WHERE device_id = :deviceId AND app_id = :appId
 * ```
 */
export const deleteChannelDeviceOverride = reylo.definePostgresQuery({
  sql: "DELETE FROM public.channel_devices\nWHERE device_id = :deviceId AND app_id = :appId\n",
  params: ["deviceId","appId"],
  cardinality: "none",
  text: "DELETE FROM public.channel_devices\nWHERE device_id = $1 AND app_id = $2",
  order: ["deviceId","appId"],
  marks: [[53,55],[69,71]],
  inputs: {"deviceId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/queries/channels/delete_channel_device_override.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deviceId: string; appId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteChannelDeviceOverride.StandardQuery;
};
export declare namespace deleteChannelDeviceOverride {
  type Params = { deviceId: string; appId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT
 *     :r2Path::nullable(text) AS r2_path,
 *     :expectedUpdatedAt::nullable(timestamptz) AS expected_updated_at
 * )
 * DELETE FROM public.app_versions av
 * USING input
 * WHERE av.id = :versionId::int8
 *   AND av.storage_provider = 'r2-direct'
 *   AND av.deleted = false
 *   AND av.r2_path IS NOT DISTINCT FROM input.r2_path
 *   AND (input.expected_updated_at IS NULL OR av.updated_at = input.expected_updated_at)
 * RETURNING av.id
 * ```
 */
export const deleteFailedR2DirectVersion = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :r2Path::nullable(text) AS r2_path,\n    :expectedUpdatedAt::nullable(timestamptz) AS expected_updated_at\n)\nDELETE FROM public.app_versions av\nUSING input\nWHERE av.id = :versionId::int8\n  AND av.storage_provider = 'r2-direct'\n  AND av.deleted = false\n  AND av.r2_path IS NOT DISTINCT FROM input.r2_path\n  AND (input.expected_updated_at IS NULL OR av.updated_at = input.expected_updated_at)\nRETURNING av.id\n",
  params: ["r2Path","expectedUpdatedAt","versionId"],
  cardinality: "maybeOne",
  text: "WITH input AS (\n  SELECT\n    $1::text AS r2_path,\n    $2::timestamptz AS expected_updated_at\n)\nDELETE FROM public.app_versions av\nUSING input\nWHERE av.id = $3::int8\n  AND av.storage_provider = 'r2-direct'\n  AND av.deleted = false\n  AND av.r2_path IS NOT DISTINCT FROM input.r2_path\n  AND (input.expected_updated_at IS NULL OR av.updated_at = input.expected_updated_at)\nRETURNING av.id",
  order: ["r2Path","expectedUpdatedAt","versionId"],
  marks: [[29,31],[54,56],[156,158]],
  inputs: {"r2Path":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"expectedUpdatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/queries/bundles/delete_failed_r2_direct_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ r2Path?: string | null; expectedUpdatedAt?: string | null; versionId: number | bigint | string }, { id: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteFailedR2DirectVersion.StandardQuery;
};
export declare namespace deleteFailedR2DirectVersion {
  type Params = { r2Path?: string | null; expectedUpdatedAt?: string | null; versionId: number | bigint | string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * DELETE FROM public.org_custom_domains
 * WHERE org_id = :orgId::uuid
 * ```
 */
export const deleteOrgCustomDomain = reylo.definePostgresQuery({
  sql: "DELETE FROM public.org_custom_domains\nWHERE org_id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "none",
  text: "DELETE FROM public.org_custom_domains\nWHERE org_id = $1::uuid",
  order: ["orgId"],
  marks: [[53,55]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/queries/custom_domains/delete_org_custom_domain.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "created_at" | "hostname" | "org_id"; table: "org_custom_domains" };
  "23503": { constraint: "org_custom_domains_org_id_fkey"; table: "org_custom_domains" | "orgs" };
  "23505": { constraint: "org_custom_domains_hostname_key" | "org_custom_domains_pkey" | "org_custom_domains_provider_id_key" | "org_custom_domains_provider_route_id_key"; table: "org_custom_domains" };
  "23514": { constraint: "org_custom_domains_hostname"; table: "org_custom_domains" };
}>> & {
  readonly source: string;
  readonly "~standard": deleteOrgCustomDomain.StandardQuery;
};
export declare namespace deleteOrgCustomDomain {
  type Params = { orgId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "hostname" | "org_id"; table: "org_custom_domains" };
    "23503": { constraint: "org_custom_domains_org_id_fkey"; table: "org_custom_domains" | "orgs" };
    "23505": { constraint: "org_custom_domains_hostname_key" | "org_custom_domains_pkey" | "org_custom_domains_provider_id_key" | "org_custom_domains_provider_route_id_key"; table: "org_custom_domains" };
    "23514": { constraint: "org_custom_domains_hostname"; table: "org_custom_domains" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT app_id, owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 1
 * ```
 */
export const findAppOwnerOrgByAppId = reylo.definePostgresQuery({
  sql: "SELECT app_id, owner_org\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT app_id, owner_org\nFROM public.apps\nWHERE app_id = $1\nLIMIT 1",
  order: ["appId"],
  marks: [[57,59]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"]],
  row: (v) => ({ "app_id": v[0], "owner_org": v[1] }),
  source: "supabase/functions/_backend/private/queries/shared/find_app_owner_org_by_app_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { app_id: string; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findAppOwnerOrgByAppId.StandardQuery;
};
export declare namespace findAppOwnerOrgByAppId {
  type Params = { appId: string };
  type Row = { app_id: string; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, r2_path, owner_org
 * FROM public.app_versions
 * WHERE name = :name
 *   AND app_id = :appId
 *   AND storage_provider = 'r2-direct'
 *   AND deleted = false
 * LIMIT 2
 * ```
 */
export const findFailedR2DirectVersion = reylo.definePostgresQuery({
  sql: "SELECT id, r2_path, owner_org\nFROM public.app_versions\nWHERE name = :name\n  AND app_id = :appId\n  AND storage_provider = 'r2-direct'\n  AND deleted = false\nLIMIT 2\n",
  params: ["name","appId"],
  cardinality: "maybeOne",
  text: "SELECT id, r2_path, owner_org\nFROM public.app_versions\nWHERE name = $1\n  AND app_id = $2\n  AND storage_provider = 'r2-direct'\n  AND deleted = false\nLIMIT 2",
  order: ["name","appId"],
  marks: [[68,70],[86,88]],
  inputs: {"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["r2_path","text"],["owner_org","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "r2_path": v[1], "owner_org": v[2] }),
  source: "supabase/functions/_backend/private/queries/bundles/find_failed_r2_direct_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ name: string; appId: string }, { id: bigint; r2_path: string | null; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findFailedR2DirectVersion.StandardQuery;
};
export declare namespace findFailedR2DirectVersion {
  type Params = { name: string; appId: string };
  type Row = { id: bigint; r2_path: string | null; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "r2_path"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT target.app_id, hit.plugin_version
 * FROM unnest(:appIds::varchar[]) AS target(app_id)
 * CROSS JOIN unnest(ARRAY[5, 6, 7]::int[]) AS majors(major)
 * CROSS JOIN generate_series(0, 33) AS minors(minor)
 * CROSS JOIN LATERAL (
 *   SELECT d.plugin_version
 *   FROM public.devices d
 *   WHERE d.app_id = target.app_id
 *     AND d.is_prod IS TRUE
 *     AND d.is_emulator IS NOT TRUE
 *     AND d.plugin_version >= (majors.major::text || '.' || minors.minor::text)
 *     AND d.plugin_version < (majors.major::text || '.' || minors.minor::text || '/')
 *   ORDER BY d.plugin_version
 *   LIMIT 1
 * ) hit
 * ```
 */
export const findLegacyPluginVersionsForApps = reylo.definePostgresQuery({
  sql: "SELECT target.app_id, hit.plugin_version\nFROM unnest(:appIds::varchar[]) AS target(app_id)\nCROSS JOIN unnest(ARRAY[5, 6, 7]::int[]) AS majors(major)\nCROSS JOIN generate_series(0, 33) AS minors(minor)\nCROSS JOIN LATERAL (\n  SELECT d.plugin_version\n  FROM public.devices d\n  WHERE d.app_id = target.app_id\n    AND d.is_prod IS TRUE\n    AND d.is_emulator IS NOT TRUE\n    AND d.plugin_version >= (majors.major::text || '.' || minors.minor::text)\n    AND d.plugin_version < (majors.major::text || '.' || minors.minor::text || '/')\n  ORDER BY d.plugin_version\n  LIMIT 1\n) hit\n",
  params: ["appIds"],
  cardinality: "many",
  text: "SELECT target.app_id, hit.plugin_version\nFROM unnest($1::varchar[]) AS target(app_id)\nCROSS JOIN unnest(ARRAY[5, 6, 7]::int[]) AS majors(major)\nCROSS JOIN generate_series(0, 33) AS minors(minor)\nCROSS JOIN LATERAL (\n  SELECT d.plugin_version\n  FROM public.devices d\n  WHERE d.app_id = target.app_id\n    AND d.is_prod IS TRUE\n    AND d.is_emulator IS NOT TRUE\n    AND d.plugin_version >= (majors.major::text || '.' || minors.minor::text)\n    AND d.plugin_version < (majors.major::text || '.' || minors.minor::text || '/')\n  ORDER BY d.plugin_version\n  LIMIT 1\n) hit",
  order: ["appIds"],
  marks: [[53,55]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["plugin_version","text"]],
  row: (v) => ({ "app_id": v[0], "plugin_version": v[1] }),
  source: "supabase/functions/_backend/private/queries/channels/find_legacy_plugin_versions_for_apps.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appIds: string[] }, { app_id: string | null; plugin_version: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findLegacyPluginVersionsForApps.StandardQuery;
};
export declare namespace findLegacyPluginVersionsForApps {
  type Params = { appIds: string[] };
  type Row = { app_id: string | null; plugin_version: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "plugin_version"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT org_id
 * FROM public.org_custom_domains
 * WHERE org_id = :orgId::uuid
 * ```
 */
export const findOrgCustomDomainExists = reylo.definePostgresQuery({
  sql: "SELECT org_id\nFROM public.org_custom_domains\nWHERE org_id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT org_id\nFROM public.org_custom_domains\nWHERE org_id = $1::uuid",
  order: ["orgId"],
  marks: [[60,62]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["org_id","text"]],
  row: (v) => ({ "org_id": v[0] }),
  source: "supabase/functions/_backend/private/queries/custom_domains/find_org_custom_domain_exists.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { org_id: string }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": findOrgCustomDomainExists.StandardQuery;
};
export declare namespace findOrgCustomDomainExists {
  type Params = { orgId: string };
  type Row = { org_id: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   source_ref->>'sessionId' AS session_id,
 *   source_ref->>'paymentIntentId' AS payment_intent_id
 * FROM public.usage_credit_transactions
 * WHERE org_id = :orgId::uuid
 *   AND transaction_type = 'purchase'
 *   AND (
 *     source_ref->>'sessionId' = ANY(:sessionIds::text[])
 *     OR source_ref->>'paymentIntentId' = ANY(:paymentIntentIds::text[])
 *   )
 * ```
 */
export const findProcessedCreditTopUps = reylo.definePostgresQuery({
  sql: "SELECT\n  source_ref->>'sessionId' AS session_id,\n  source_ref->>'paymentIntentId' AS payment_intent_id\nFROM public.usage_credit_transactions\nWHERE org_id = :orgId::uuid\n  AND transaction_type = 'purchase'\n  AND (\n    source_ref->>'sessionId' = ANY(:sessionIds::text[])\n    OR source_ref->>'paymentIntentId' = ANY(:paymentIntentIds::text[])\n  )\n",
  params: ["orgId","sessionIds","paymentIntentIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT\n  source_ref->>'sessionId' AS session_id,\n  source_ref->>'paymentIntentId' AS payment_intent_id\nFROM public.usage_credit_transactions\nWHERE org_id = $1::uuid\n  AND transaction_type = 'purchase'\n  AND (\n    source_ref->>'sessionId' = ANY($2::text[])\n    OR source_ref->>'paymentIntentId' = ANY($3::text[])\n  )",
  order: ["orgId","sessionIds","paymentIntentIds"],
  marks: [[156,158],[244,246],[300,302]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"sessionIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"paymentIntentIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["session_id","text"],["payment_intent_id","text"]],
  row: (v) => ({ "session_id": v[0], "payment_intent_id": v[1] }),
  source: "supabase/functions/_backend/private/queries/credits/find_processed_credit_top_ups.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; sessionIds: string[]; paymentIntentIds: string[] }, { session_id: string | null; payment_intent_id: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findProcessedCreditTopUps.StandardQuery;
};
export declare namespace findProcessedCreditTopUps {
  type Params = { orgId: string; sessionIds: string[]; paymentIntentIds: string[] };
  type Row = { session_id: string | null; payment_intent_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "session_id"; decode(value: string): string }, { readonly name: "payment_intent_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, app_id, name, storage_provider, deleted, owner_org
 * FROM public.app_versions
 * WHERE name = :name
 *   AND app_id = :appId
 *   AND deleted = false
 * LIMIT 2
 * ```
 */
export const findSetManifestVersion = reylo.definePostgresQuery({
  sql: "SELECT id, app_id, name, storage_provider, deleted, owner_org\nFROM public.app_versions\nWHERE name = :name\n  AND app_id = :appId\n  AND deleted = false\nLIMIT 2\n",
  params: ["name","appId"],
  cardinality: "maybeOne",
  text: "SELECT id, app_id, name, storage_provider, deleted, owner_org\nFROM public.app_versions\nWHERE name = $1\n  AND app_id = $2\n  AND deleted = false\nLIMIT 2",
  order: ["name","appId"],
  marks: [[100,102],[118,120]],
  inputs: {"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["app_id","text"],["name","text"],["storage_provider","text"],["deleted","bool"],["owner_org","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "app_id": v[1], "name": v[2], "storage_provider": v[3], "deleted": v[4], "owner_org": v[5] }),
  source: "supabase/functions/_backend/private/queries/bundles/find_set_manifest_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ name: string; appId: string }, { id: bigint; app_id: string; name: string; storage_provider: string; deleted: boolean; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findSetManifestVersion.StandardQuery;
};
export declare namespace findSetManifestVersion {
  type Params = { name: string; appId: string };
  type Row = { id: bigint; app_id: string; name: string; storage_provider: string; deleted: boolean; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "storage_provider"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, grant_id, balance_after
 * FROM public.usage_credit_transactions
 * WHERE org_id = :orgId::uuid
 *   AND transaction_type = 'purchase'
 *   AND source_ref->>'sessionId' = :sessionId
 * LIMIT 1
 * ```
 */
export const findTopUpTxBySession = reylo.definePostgresQuery({
  sql: "SELECT id, grant_id, balance_after\nFROM public.usage_credit_transactions\nWHERE org_id = :orgId::uuid\n  AND transaction_type = 'purchase'\n  AND source_ref->>'sessionId' = :sessionId\nLIMIT 1\n",
  params: ["orgId","sessionId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, grant_id, balance_after\nFROM public.usage_credit_transactions\nWHERE org_id = $1::uuid\n  AND transaction_type = 'purchase'\n  AND source_ref->>'sessionId' = $2\nLIMIT 1",
  order: ["orgId","sessionId"],
  marks: [[88,90],[166,168]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"sessionId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["grant_id","text"],["balance_after","decimal"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "grant_id": v[1], "balance_after": v[2] }),
  source: "supabase/functions/_backend/private/queries/credits/find_top_up_tx_by_session.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; sessionId: string }, { id: bigint; grant_id: string | null; balance_after: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findTopUpTxBySession.StandardQuery;
};
export declare namespace findTopUpTxBySession {
  type Params = { orgId: string; sessionId: string };
  type Row = { id: bigint; grant_id: string | null; balance_after: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "grant_id"; decode(value: string): string }, { readonly name: "balance_after"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, grant_id, balance_after
 * FROM public.usage_credit_transactions
 * WHERE org_id = :orgId::uuid
 *   AND transaction_type = 'purchase'
 *   AND (
 *     source_ref->>'sessionId' = :sessionId
 *     OR source_ref->>'paymentIntentId' = :paymentIntentId
 *   )
 * LIMIT 1
 * ```
 */
export const findTopUpTxBySessionOrPi = reylo.definePostgresQuery({
  sql: "SELECT id, grant_id, balance_after\nFROM public.usage_credit_transactions\nWHERE org_id = :orgId::uuid\n  AND transaction_type = 'purchase'\n  AND (\n    source_ref->>'sessionId' = :sessionId\n    OR source_ref->>'paymentIntentId' = :paymentIntentId\n  )\nLIMIT 1\n",
  params: ["orgId","sessionId","paymentIntentId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, grant_id, balance_after\nFROM public.usage_credit_transactions\nWHERE org_id = $1::uuid\n  AND transaction_type = 'purchase'\n  AND (\n    source_ref->>'sessionId' = $2\n    OR source_ref->>'paymentIntentId' = $3\n  )\nLIMIT 1",
  order: ["orgId","sessionId","paymentIntentId"],
  marks: [[88,90],[172,174],[215,217]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"sessionId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"paymentIntentId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["grant_id","text"],["balance_after","decimal"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "grant_id": v[1], "balance_after": v[2] }),
  source: "supabase/functions/_backend/private/queries/credits/find_top_up_tx_by_session_or_pi.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; sessionId: string; paymentIntentId: string }, { id: bigint; grant_id: string | null; balance_after: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findTopUpTxBySessionOrPi.StandardQuery;
};
export declare namespace findTopUpTxBySessionOrPi {
  type Params = { orgId: string; sessionId: string; paymentIntentId: string };
  type Row = { id: bigint; grant_id: string | null; balance_after: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "grant_id"; decode(value: string): string }, { readonly name: "balance_after"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, name
 * FROM public.app_versions
 * WHERE name = :name
 *   AND app_id = :appId
 *   AND storage_provider = 'r2-direct'
 *   AND user_id = :userId::uuid
 * LIMIT 2
 * ```
 */
export const findUploadLinkVersion = reylo.definePostgresQuery({
  sql: "SELECT id, name\nFROM public.app_versions\nWHERE name = :name\n  AND app_id = :appId\n  AND storage_provider = 'r2-direct'\n  AND user_id = :userId::uuid\nLIMIT 2\n",
  params: ["name","appId","userId"],
  cardinality: "maybeOne",
  text: "SELECT id, name\nFROM public.app_versions\nWHERE name = $1\n  AND app_id = $2\n  AND storage_provider = 'r2-direct'\n  AND user_id = $3::uuid\nLIMIT 2",
  order: ["name","appId","userId"],
  marks: [[54,56],[72,74],[128,130]],
  inputs: {"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["name","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  source: "supabase/functions/_backend/private/queries/bundles/find_upload_link_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ name: string; appId: string; userId: string }, { id: bigint; name: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findUploadLinkVersion.StandardQuery;
};
export declare namespace findUploadLinkVersion {
  type Params = { name: string; appId: string; userId: string };
  type Row = { id: bigint; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, email, enable_notifications, opt_for_newsletters, email_preferences
 * FROM public.users
 * WHERE email ILIKE :emailPattern
 * LIMIT 2
 * ```
 */
export const findUserEmailPreferencesByEmail = reylo.definePostgresQuery({
  sql: "SELECT id, email, enable_notifications, opt_for_newsletters, email_preferences\nFROM public.users\nWHERE email ILIKE :emailPattern\nLIMIT 2\n",
  params: ["emailPattern"],
  cardinality: "many",
  text: "SELECT id, email, enable_notifications, opt_for_newsletters, email_preferences\nFROM public.users\nWHERE email ILIKE $1\nLIMIT 2",
  order: ["emailPattern"],
  marks: [[115,117]],
  inputs: {"emailPattern":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["email","text"],["enable_notifications","bool"],["opt_for_newsletters","bool"],["email_preferences","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson },
  row: (v) => ({ "id": v[0], "email": v[1], "enable_notifications": v[2], "opt_for_newsletters": v[3], "email_preferences": v[4] }),
  key: ["id"],
  source: "supabase/functions/_backend/private/queries/email_preferences/find_user_email_preferences_by_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ emailPattern: string }, {
  id: string;
  email: string;
  enable_notifications: boolean;
  opt_for_newsletters: boolean;
  /** Per-user email notification preferences. Keys: usage_limit, credit_usage, onboarding, builder_onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected, cli_realtime_feed, bundle_incompatible, security_updates. Values are booleans. security_updates defaults false (opt-in). */
  email_preferences: Json;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findUserEmailPreferencesByEmail.StandardQuery;
};
export declare namespace findUserEmailPreferencesByEmail {
  type Params = { emailPattern: string };
  type Row = {
    id: string;
    email: string;
    enable_notifications: boolean;
    opt_for_newsletters: boolean;
    /** Per-user email notification preferences. Keys: usage_limit, credit_usage, onboarding, builder_onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected, cli_realtime_feed, bundle_incompatible, security_updates. Values are booleans. security_updates defaults false (opt-in). */
    email_preferences: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "enable_notifications"; decode(value: string): boolean }, { readonly name: "opt_for_newsletters"; decode(value: string): boolean }, { readonly name: "email_preferences"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT onboarding, created_at, owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 2
 * ```
 */
export const getAppOnboardingProgressRow = reylo.definePostgresQuery({
  sql: "SELECT onboarding, created_at, owner_org\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 2\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT onboarding, created_at, owner_org\nFROM public.apps\nWHERE app_id = $1\nLIMIT 2",
  order: ["appId"],
  marks: [[73,75]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["onboarding","json"],["created_at","timestamptz"],["owner_org","text"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "onboarding": v[0], "created_at": v[1], "owner_org": v[2] }),
  source: "supabase/functions/_backend/private/queries/onboarding/get_app_onboarding_progress_row.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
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
  created_at: string | null;
  owner_org: string;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppOnboardingProgressRow.StandardQuery;
};
export declare namespace getAppOnboardingProgressRow {
  type Params = { appId: string };
  type Row = {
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
    created_at: string | null;
    owner_org: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   ch.name,
 *   (SELECT pg_catalog.json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = ch.version) AS version
 * FROM public.channels ch
 * WHERE ch.id = :channelId::int8 AND ch.app_id = :appId
 * ```
 */
export const getBundleInstallChannel = reylo.definePostgresQuery({
  sql: "SELECT\n  ch.name,\n  (SELECT pg_catalog.json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = ch.version) AS version\nFROM public.channels ch\nWHERE ch.id = :channelId::int8 AND ch.app_id = :appId\n",
  params: ["channelId","appId"],
  cardinality: "maybeOne",
  text: "SELECT\n  ch.name,\n  (SELECT pg_catalog.json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = ch.version) AS version\nFROM public.channels ch\nWHERE ch.id = $1::int8 AND ch.app_id = $2",
  order: ["channelId","appId"],
  marks: [[177,179],[202,204]],
  inputs: {"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"],["version","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "name": v[0], "version": v[1] }),
  source: "supabase/functions/_backend/private/queries/stats/get_bundle_install_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ channelId: number | bigint | string; appId: string }, { name: string; version: { name: string } | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBundleInstallChannel.StandardQuery;
};
export declare namespace getBundleInstallChannel {
  type Params = { channelId: number | bigint | string; appId: string };
  type Row = { name: string; version: { name: string } | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "version"; decode(value: string): { name: string } }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :startAt::timestamptz AS start_at
 * ),
 * scoped AS (
 *   SELECT
 *     s.app_id,
 *     s.device_id,
 *     COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,
 *     s.action,
 *     s.created_at,
 *     CASE
 *       WHEN s.metadata ? 'duration_ms'
 *         AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$'
 *         AND char_length(s.metadata ->> 'duration_ms') <= 15
 *         THEN (s.metadata ->> 'duration_ms')::double precision
 *       WHEN s.metadata ? 'duration'
 *         AND s.metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$'
 *         AND char_length(s.metadata ->> 'duration') <= 15
 *         THEN (s.metadata ->> 'duration')::double precision
 *       ELSE NULL
 *     END AS meta_duration_ms
 *   FROM public.stats s
 *   CROSS JOIN input
 *   WHERE s.app_id = :appId
 *     AND s.created_at >= (input.start_at - INTERVAL '2 hours')
 *     AND s.created_at < :endExclusive::timestamptz
 *     AND s.action = ANY(:timingActions::public.stats_action[])
 * ),
 * installs AS (
 *   SELECT s.*
 *   FROM scoped s
 *   CROSS JOIN input
 *   WHERE s.action = 'set'
 *     AND s.created_at >= input.start_at
 * ),
 * starts AS (
 *   SELECT *
 *   FROM scoped
 *   WHERE action = ANY(:startActions::public.stats_action[])
 * ),
 * install_timings AS (
 *   SELECT
 *     i.version_name,
 *     COALESCE(
 *       i.meta_duration_ms,
 *       EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000
 *     ) AS duration_ms
 *   FROM installs i
 *   LEFT JOIN LATERAL (
 *     SELECT s.created_at
 *     FROM starts s
 *     WHERE s.app_id = i.app_id
 *       AND s.device_id = i.device_id
 *       AND s.version_name = i.version_name
 *       AND s.created_at <= i.created_at
 *       AND s.created_at > i.created_at - INTERVAL '2 hours'
 *     ORDER BY s.created_at DESC
 *     LIMIT 1
 *   ) AS start_event ON TRUE
 *   WHERE COALESCE(
 *     i.meta_duration_ms,
 *     EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000
 *   ) IS NOT NULL
 *     AND COALESCE(
 *       i.meta_duration_ms,
 *       EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000
 *     ) >= 0
 *     AND COALESCE(
 *       i.meta_duration_ms,
 *       EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000
 *     ) <= 7200000
 * )
 * SELECT
 *   version_name,
 *   count(*)::integer AS samples,
 *   percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,
 *   percentile_cont(0.70) WITHIN GROUP (ORDER BY duration_ms) AS p70_ms,
 *   percentile_cont(0.90) WITHIN GROUP (ORDER BY duration_ms) AS p90_ms,
 *   percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms
 * FROM install_timings
 * GROUP BY version_name
 * ```
 */
export const getBundleInstallTimings = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :startAt::timestamptz AS start_at\n),\nscoped AS (\n  SELECT\n    s.app_id,\n    s.device_id,\n    COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,\n    s.action,\n    s.created_at,\n    CASE\n      WHEN s.metadata ? 'duration_ms'\n        AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration_ms') <= 15\n        THEN (s.metadata ->> 'duration_ms')::double precision\n      WHEN s.metadata ? 'duration'\n        AND s.metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration') <= 15\n        THEN (s.metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS meta_duration_ms\n  FROM public.stats s\n  CROSS JOIN input\n  WHERE s.app_id = :appId\n    AND s.created_at >= (input.start_at - INTERVAL '2 hours')\n    AND s.created_at < :endExclusive::timestamptz\n    AND s.action = ANY(:timingActions::public.stats_action[])\n),\ninstalls AS (\n  SELECT s.*\n  FROM scoped s\n  CROSS JOIN input\n  WHERE s.action = 'set'\n    AND s.created_at >= input.start_at\n),\nstarts AS (\n  SELECT *\n  FROM scoped\n  WHERE action = ANY(:startActions::public.stats_action[])\n),\ninstall_timings AS (\n  SELECT\n    i.version_name,\n    COALESCE(\n      i.meta_duration_ms,\n      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n    ) AS duration_ms\n  FROM installs i\n  LEFT JOIN LATERAL (\n    SELECT s.created_at\n    FROM starts s\n    WHERE s.app_id = i.app_id\n      AND s.device_id = i.device_id\n      AND s.version_name = i.version_name\n      AND s.created_at <= i.created_at\n      AND s.created_at > i.created_at - INTERVAL '2 hours'\n    ORDER BY s.created_at DESC\n    LIMIT 1\n  ) AS start_event ON TRUE\n  WHERE COALESCE(\n    i.meta_duration_ms,\n    EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n  ) IS NOT NULL\n    AND COALESCE(\n      i.meta_duration_ms,\n      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n    ) >= 0\n    AND COALESCE(\n      i.meta_duration_ms,\n      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n    ) <= 7200000\n)\nSELECT\n  version_name,\n  count(*)::integer AS samples,\n  percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,\n  percentile_cont(0.70) WITHIN GROUP (ORDER BY duration_ms) AS p70_ms,\n  percentile_cont(0.90) WITHIN GROUP (ORDER BY duration_ms) AS p90_ms,\n  percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms\nFROM install_timings\nGROUP BY version_name\n",
  params: ["startAt","appId","endExclusive","timingActions","startActions"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::timestamptz AS start_at\n),\nscoped AS (\n  SELECT\n    s.app_id,\n    s.device_id,\n    COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,\n    s.action,\n    s.created_at,\n    CASE\n      WHEN s.metadata ? 'duration_ms'\n        AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration_ms') <= 15\n        THEN (s.metadata ->> 'duration_ms')::double precision\n      WHEN s.metadata ? 'duration'\n        AND s.metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration') <= 15\n        THEN (s.metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS meta_duration_ms\n  FROM public.stats s\n  CROSS JOIN input\n  WHERE s.app_id = $2\n    AND s.created_at >= (input.start_at - INTERVAL '2 hours')\n    AND s.created_at < $3::timestamptz\n    AND s.action = ANY($4::public.stats_action[])\n),\ninstalls AS (\n  SELECT s.*\n  FROM scoped s\n  CROSS JOIN input\n  WHERE s.action = 'set'\n    AND s.created_at >= input.start_at\n),\nstarts AS (\n  SELECT *\n  FROM scoped\n  WHERE action = ANY($5::public.stats_action[])\n),\ninstall_timings AS (\n  SELECT\n    i.version_name,\n    COALESCE(\n      i.meta_duration_ms,\n      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n    ) AS duration_ms\n  FROM installs i\n  LEFT JOIN LATERAL (\n    SELECT s.created_at\n    FROM starts s\n    WHERE s.app_id = i.app_id\n      AND s.device_id = i.device_id\n      AND s.version_name = i.version_name\n      AND s.created_at <= i.created_at\n      AND s.created_at > i.created_at - INTERVAL '2 hours'\n    ORDER BY s.created_at DESC\n    LIMIT 1\n  ) AS start_event ON TRUE\n  WHERE COALESCE(\n    i.meta_duration_ms,\n    EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n  ) IS NOT NULL\n    AND COALESCE(\n      i.meta_duration_ms,\n      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n    ) >= 0\n    AND COALESCE(\n      i.meta_duration_ms,\n      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n    ) <= 7200000\n)\nSELECT\n  version_name,\n  count(*)::integer AS samples,\n  percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,\n  percentile_cont(0.70) WITHIN GROUP (ORDER BY duration_ms) AS p70_ms,\n  percentile_cont(0.90) WITHIN GROUP (ORDER BY duration_ms) AS p90_ms,\n  percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms\nFROM install_timings\nGROUP BY version_name",
  order: ["startAt","appId","endExclusive","timingActions","startActions"],
  marks: [[25,27],[760,762],[848,850],[887,889],[1104,1106]],
  inputs: {"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"endExclusive":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"timingActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"startActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false}},
  columns: [["version_name","text"],["samples","int"],["p50_ms","float"],["p70_ms","float"],["p90_ms","float"],["p95_ms","float"]],
  readers: { float: reylo.readNumber, int: reylo.readNumber },
  row: (v) => ({ "version_name": v[0], "samples": v[1], "p50_ms": v[2], "p70_ms": v[3], "p90_ms": v[4], "p95_ms": v[5] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["version_name"],
  source: "supabase/functions/_backend/private/queries/stats/get_bundle_install_timings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ startAt: string; appId: string; endExclusive: string; timingActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; startActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] }, { version_name: string; samples: number; p50_ms: number | null; p70_ms: number | null; p90_ms: number | null; p95_ms: number | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBundleInstallTimings.StandardQuery;
};
export declare namespace getBundleInstallTimings {
  type Params = { startAt: string; appId: string; endExclusive: string; timingActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; startActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] };
  type Row = { version_name: string; samples: number; p50_ms: number | null; p70_ms: number | null; p90_ms: number | null; p95_ms: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_name"; decode(value: string): string }, { readonly name: "samples"; decode(value: string): number }, { readonly name: "p50_ms"; decode(value: string): number }, { readonly name: "p70_ms"; decode(value: string): number }, { readonly name: "p90_ms"; decode(value: string): number }, { readonly name: "p95_ms"; decode(value: string): number }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :startAt::timestamptz AS start_at
 * ),
 * scoped AS (
 *   SELECT
 *     s.app_id,
 *     s.device_id,
 *     COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,
 *     s.action,
 *     s.created_at,
 *     CASE
 *       WHEN s.metadata ? 'duration_ms'
 *         AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$'
 *         AND char_length(s.metadata ->> 'duration_ms') <= 15
 *         THEN (s.metadata ->> 'duration_ms')::double precision
 *       WHEN s.metadata ? 'duration'
 *         AND s.metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$'
 *         AND char_length(s.metadata ->> 'duration') <= 15
 *         THEN (s.metadata ->> 'duration')::double precision
 *       ELSE NULL
 *     END AS meta_duration_ms
 *   FROM public.stats s
 *   CROSS JOIN input
 *   WHERE s.app_id = :appId
 *     AND s.created_at >= (input.start_at - INTERVAL '2 hours')
 *     AND s.created_at < :endExclusive::timestamptz
 *     AND s.action = ANY(:timingActions::public.stats_action[])
 *     AND COALESCE(NULLIF(s.version_name, ''), 'unknown') = ANY(:versionNames::text[])
 * ),
 * installs AS (
 *   SELECT s.*
 *   FROM scoped s
 *   CROSS JOIN input
 *   WHERE s.action = 'set'
 *     AND s.created_at >= input.start_at
 * ),
 * starts AS (
 *   SELECT *
 *   FROM scoped
 *   WHERE action = ANY(:startActions::public.stats_action[])
 * ),
 * install_timings AS (
 *   SELECT
 *     i.version_name,
 *     COALESCE(
 *       i.meta_duration_ms,
 *       EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000
 *     ) AS duration_ms
 *   FROM installs i
 *   LEFT JOIN LATERAL (
 *     SELECT s.created_at
 *     FROM starts s
 *     WHERE s.app_id = i.app_id
 *       AND s.device_id = i.device_id
 *       AND s.version_name = i.version_name
 *       AND s.created_at <= i.created_at
 *       AND s.created_at > i.created_at - INTERVAL '2 hours'
 *     ORDER BY s.created_at DESC
 *     LIMIT 1
 *   ) AS start_event ON TRUE
 *   WHERE COALESCE(
 *     i.meta_duration_ms,
 *     EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000
 *   ) IS NOT NULL
 *     AND COALESCE(
 *       i.meta_duration_ms,
 *       EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000
 *     ) >= 0
 *     AND COALESCE(
 *       i.meta_duration_ms,
 *       EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000
 *     ) <= 7200000
 * )
 * SELECT
 *   version_name,
 *   count(*)::integer AS samples,
 *   percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,
 *   percentile_cont(0.70) WITHIN GROUP (ORDER BY duration_ms) AS p70_ms,
 *   percentile_cont(0.90) WITHIN GROUP (ORDER BY duration_ms) AS p90_ms,
 *   percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms
 * FROM install_timings
 * GROUP BY version_name
 * ```
 */
export const getBundleInstallTimingsFiltered = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :startAt::timestamptz AS start_at\n),\nscoped AS (\n  SELECT\n    s.app_id,\n    s.device_id,\n    COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,\n    s.action,\n    s.created_at,\n    CASE\n      WHEN s.metadata ? 'duration_ms'\n        AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration_ms') <= 15\n        THEN (s.metadata ->> 'duration_ms')::double precision\n      WHEN s.metadata ? 'duration'\n        AND s.metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration') <= 15\n        THEN (s.metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS meta_duration_ms\n  FROM public.stats s\n  CROSS JOIN input\n  WHERE s.app_id = :appId\n    AND s.created_at >= (input.start_at - INTERVAL '2 hours')\n    AND s.created_at < :endExclusive::timestamptz\n    AND s.action = ANY(:timingActions::public.stats_action[])\n    AND COALESCE(NULLIF(s.version_name, ''), 'unknown') = ANY(:versionNames::text[])\n),\ninstalls AS (\n  SELECT s.*\n  FROM scoped s\n  CROSS JOIN input\n  WHERE s.action = 'set'\n    AND s.created_at >= input.start_at\n),\nstarts AS (\n  SELECT *\n  FROM scoped\n  WHERE action = ANY(:startActions::public.stats_action[])\n),\ninstall_timings AS (\n  SELECT\n    i.version_name,\n    COALESCE(\n      i.meta_duration_ms,\n      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n    ) AS duration_ms\n  FROM installs i\n  LEFT JOIN LATERAL (\n    SELECT s.created_at\n    FROM starts s\n    WHERE s.app_id = i.app_id\n      AND s.device_id = i.device_id\n      AND s.version_name = i.version_name\n      AND s.created_at <= i.created_at\n      AND s.created_at > i.created_at - INTERVAL '2 hours'\n    ORDER BY s.created_at DESC\n    LIMIT 1\n  ) AS start_event ON TRUE\n  WHERE COALESCE(\n    i.meta_duration_ms,\n    EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n  ) IS NOT NULL\n    AND COALESCE(\n      i.meta_duration_ms,\n      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n    ) >= 0\n    AND COALESCE(\n      i.meta_duration_ms,\n      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n    ) <= 7200000\n)\nSELECT\n  version_name,\n  count(*)::integer AS samples,\n  percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,\n  percentile_cont(0.70) WITHIN GROUP (ORDER BY duration_ms) AS p70_ms,\n  percentile_cont(0.90) WITHIN GROUP (ORDER BY duration_ms) AS p90_ms,\n  percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms\nFROM install_timings\nGROUP BY version_name\n",
  params: ["startAt","appId","endExclusive","timingActions","versionNames","startActions"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::timestamptz AS start_at\n),\nscoped AS (\n  SELECT\n    s.app_id,\n    s.device_id,\n    COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,\n    s.action,\n    s.created_at,\n    CASE\n      WHEN s.metadata ? 'duration_ms'\n        AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration_ms') <= 15\n        THEN (s.metadata ->> 'duration_ms')::double precision\n      WHEN s.metadata ? 'duration'\n        AND s.metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration') <= 15\n        THEN (s.metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS meta_duration_ms\n  FROM public.stats s\n  CROSS JOIN input\n  WHERE s.app_id = $2\n    AND s.created_at >= (input.start_at - INTERVAL '2 hours')\n    AND s.created_at < $3::timestamptz\n    AND s.action = ANY($4::public.stats_action[])\n    AND COALESCE(NULLIF(s.version_name, ''), 'unknown') = ANY($5::text[])\n),\ninstalls AS (\n  SELECT s.*\n  FROM scoped s\n  CROSS JOIN input\n  WHERE s.action = 'set'\n    AND s.created_at >= input.start_at\n),\nstarts AS (\n  SELECT *\n  FROM scoped\n  WHERE action = ANY($6::public.stats_action[])\n),\ninstall_timings AS (\n  SELECT\n    i.version_name,\n    COALESCE(\n      i.meta_duration_ms,\n      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n    ) AS duration_ms\n  FROM installs i\n  LEFT JOIN LATERAL (\n    SELECT s.created_at\n    FROM starts s\n    WHERE s.app_id = i.app_id\n      AND s.device_id = i.device_id\n      AND s.version_name = i.version_name\n      AND s.created_at <= i.created_at\n      AND s.created_at > i.created_at - INTERVAL '2 hours'\n    ORDER BY s.created_at DESC\n    LIMIT 1\n  ) AS start_event ON TRUE\n  WHERE COALESCE(\n    i.meta_duration_ms,\n    EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n  ) IS NOT NULL\n    AND COALESCE(\n      i.meta_duration_ms,\n      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n    ) >= 0\n    AND COALESCE(\n      i.meta_duration_ms,\n      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000\n    ) <= 7200000\n)\nSELECT\n  version_name,\n  count(*)::integer AS samples,\n  percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,\n  percentile_cont(0.70) WITHIN GROUP (ORDER BY duration_ms) AS p70_ms,\n  percentile_cont(0.90) WITHIN GROUP (ORDER BY duration_ms) AS p90_ms,\n  percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms\nFROM install_timings\nGROUP BY version_name",
  order: ["startAt","appId","endExclusive","timingActions","versionNames","startActions"],
  marks: [[25,27],[760,762],[848,850],[887,889],[976,978],[1178,1180]],
  inputs: {"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"endExclusive":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"timingActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"versionNames":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"startActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false}},
  columns: [["version_name","text"],["samples","int"],["p50_ms","float"],["p70_ms","float"],["p90_ms","float"],["p95_ms","float"]],
  readers: { float: reylo.readNumber, int: reylo.readNumber },
  row: (v) => ({ "version_name": v[0], "samples": v[1], "p50_ms": v[2], "p70_ms": v[3], "p90_ms": v[4], "p95_ms": v[5] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["version_name"],
  source: "supabase/functions/_backend/private/queries/stats/get_bundle_install_timings_filtered.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ startAt: string; appId: string; endExclusive: string; timingActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; versionNames: string[]; startActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] }, { version_name: string; samples: number; p50_ms: number | null; p70_ms: number | null; p90_ms: number | null; p95_ms: number | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBundleInstallTimingsFiltered.StandardQuery;
};
export declare namespace getBundleInstallTimingsFiltered {
  type Params = { startAt: string; appId: string; endExclusive: string; timingActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; versionNames: string[]; startActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] };
  type Row = { version_name: string; samples: number; p50_ms: number | null; p70_ms: number | null; p90_ms: number | null; p95_ms: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_name"; decode(value: string): string }, { readonly name: "samples"; decode(value: string): number }, { readonly name: "p50_ms"; decode(value: string): number }, { readonly name: "p70_ms"; decode(value: string): number }, { readonly name: "p90_ms"; decode(value: string): number }, { readonly name: "p95_ms"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT
 *   version_name,
 *   COALESCE(SUM(install), 0)::bigint AS install,
 *   COALESCE(SUM(fail), 0)::bigint AS fail
 * FROM public.daily_version
 * WHERE app_id = :appId
 *   AND date >= :startDate::date
 *   AND date <= :endDate::date
 * GROUP BY version_name
 * ```
 */
export const getBundleSuccessRates = reylo.definePostgresQuery({
  sql: "SELECT\n  version_name,\n  COALESCE(SUM(install), 0)::bigint AS install,\n  COALESCE(SUM(fail), 0)::bigint AS fail\nFROM public.daily_version\nWHERE app_id = :appId\n  AND date >= :startDate::date\n  AND date <= :endDate::date\nGROUP BY version_name\n",
  params: ["appId","startDate","endDate"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT\n  version_name,\n  COALESCE(SUM(install), 0)::bigint AS install,\n  COALESCE(SUM(fail), 0)::bigint AS fail\nFROM public.daily_version\nWHERE app_id = $1\n  AND date >= $2::date\n  AND date <= $3::date\nGROUP BY version_name",
  order: ["appId","startDate","endDate"],
  marks: [[153,155],[170,172],[193,195]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false}},
  columns: [["version_name","text"],["install","int8"],["fail","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "version_name": v[0], "install": v[1], "fail": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["version_name"],
  source: "supabase/functions/_backend/private/queries/stats/get_bundle_success_rates.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; startDate: string; endDate: string }, { version_name: string; install: bigint; fail: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBundleSuccessRates.StandardQuery;
};
export declare namespace getBundleSuccessRates {
  type Params = { appId: string; startDate: string; endDate: string };
  type Row = { version_name: string; install: bigint; fail: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_name"; decode(value: string): string }, { readonly name: "install"; decode(value: string): bigint }, { readonly name: "fail"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT
 *   version_name,
 *   COALESCE(SUM(install), 0)::bigint AS install,
 *   COALESCE(SUM(fail), 0)::bigint AS fail
 * FROM public.daily_version
 * WHERE app_id = :appId
 *   AND date >= :startDate::date
 *   AND date <= :endDate::date
 *   AND version_name = ANY(:versionNames::text[])
 * GROUP BY version_name
 * ```
 */
export const getBundleSuccessRatesFiltered = reylo.definePostgresQuery({
  sql: "SELECT\n  version_name,\n  COALESCE(SUM(install), 0)::bigint AS install,\n  COALESCE(SUM(fail), 0)::bigint AS fail\nFROM public.daily_version\nWHERE app_id = :appId\n  AND date >= :startDate::date\n  AND date <= :endDate::date\n  AND version_name = ANY(:versionNames::text[])\nGROUP BY version_name\n",
  params: ["appId","startDate","endDate","versionNames"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT\n  version_name,\n  COALESCE(SUM(install), 0)::bigint AS install,\n  COALESCE(SUM(fail), 0)::bigint AS fail\nFROM public.daily_version\nWHERE app_id = $1\n  AND date >= $2::date\n  AND date <= $3::date\n  AND version_name = ANY($4::text[])\nGROUP BY version_name",
  order: ["appId","startDate","endDate","versionNames"],
  marks: [[153,155],[170,172],[193,195],[227,229]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"versionNames":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["version_name","text"],["install","int8"],["fail","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "version_name": v[0], "install": v[1], "fail": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["version_name"],
  source: "supabase/functions/_backend/private/queries/stats/get_bundle_success_rates_filtered.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; startDate: string; endDate: string; versionNames: string[] }, { version_name: string; install: bigint; fail: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getBundleSuccessRatesFiltered.StandardQuery;
};
export declare namespace getBundleSuccessRatesFiltered {
  type Params = { appId: string; startDate: string; endDate: string; versionNames: string[] };
  type Row = { version_name: string; install: bigint; fail: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_name"; decode(value: string): string }, { readonly name: "install"; decode(value: string): bigint }, { readonly name: "fail"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT app_id, channel_id, owner_org
 * FROM public.channel_devices
 * WHERE device_id = :deviceId AND app_id = :appId
 * ```
 */
export const getChannelDeviceOverride = reylo.definePostgresQuery({
  sql: "SELECT app_id, channel_id, owner_org\nFROM public.channel_devices\nWHERE device_id = :deviceId AND app_id = :appId\n",
  params: ["deviceId","appId"],
  cardinality: "maybeOne",
  text: "SELECT app_id, channel_id, owner_org\nFROM public.channel_devices\nWHERE device_id = $1 AND app_id = $2",
  order: ["deviceId","appId"],
  marks: [[83,85],[99,101]],
  inputs: {"deviceId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["channel_id","int8"],["owner_org","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "app_id": v[0], "channel_id": v[1], "owner_org": v[2] }),
  source: "supabase/functions/_backend/private/queries/channels/get_channel_device_override.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deviceId: string; appId: string }, { app_id: string; channel_id: bigint; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getChannelDeviceOverride.StandardQuery;
};
export declare namespace getChannelDeviceOverride {
  type Params = { deviceId: string; appId: string };
  type Row = { app_id: string; channel_id: bigint; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   ch.id,
 *   ch.name,
 *   ch.public,
 *   ch.allow_device_self_set,
 *   ch.paused_at,
 *   ch.disable_auto_update,
 *   ch.disable_auto_update_under_native,
 *   ch.ios,
 *   ch.android,
 *   ch.electron,
 *   ch.allow_prod,
 *   ch.allow_dev,
 *   ch.allow_device,
 *   ch.allow_emulator,
 *   ch.update_package,
 *   ch.rollout_enabled,
 *   ch.rollout_percentage_bps,
 *   ch.rollout_paused_at,
 *   (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = ch.version) AS current_bundle,
 *   (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_bundle,
 *   (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name, 'min_update_version', av.min_update_version, 'key_id', av.key_id, 'has_zip', av.r2_path IS NOT NULL OR av.external_url IS NOT NULL)
 *     FROM public.deploy_history dh
 *     JOIN public.app_versions av ON av.id = dh.version_id
 *     WHERE dh.channel_id = ch.id
 *       AND dh.app_id = ch.app_id
 *       AND dh.version_id IS DISTINCT FROM ch.version
 *       AND av.deleted = false
 *       AND av.name NOT IN ('builtin', 'unknown')
 *     ORDER BY dh.deployed_at DESC NULLS LAST, dh.id DESC
 *     LIMIT 1) AS previous_bundle,
 *   (SELECT pg_catalog.json_agg(pg_catalog.json_build_object('id', av.id, 'name', av.name, 'min_update_version', av.min_update_version, 'key_id', av.key_id, 'has_zip', av.r2_path IS NOT NULL OR av.external_url IS NOT NULL, 'deleted', av.deleted))
 *     FROM public.app_versions av
 *     WHERE av.app_id = ch.app_id AND av.id = ANY(:bundleIds::bigint[])) AS bundles,
 *   EXISTS (SELECT 1 FROM public.channels sc WHERE sc.app_id = ch.app_id AND sc.allow_device_self_set) AS app_allows_self_assignment
 * FROM public.channels ch
 * WHERE ch.id = :channelId::int8 AND ch.app_id = :appId
 * ```
 */
export const getChannelImpactConfig = reylo.definePostgresQuery({
  sql: "SELECT\n  ch.id,\n  ch.name,\n  ch.public,\n  ch.allow_device_self_set,\n  ch.paused_at,\n  ch.disable_auto_update,\n  ch.disable_auto_update_under_native,\n  ch.ios,\n  ch.android,\n  ch.electron,\n  ch.allow_prod,\n  ch.allow_dev,\n  ch.allow_device,\n  ch.allow_emulator,\n  ch.update_package,\n  ch.rollout_enabled,\n  ch.rollout_percentage_bps,\n  ch.rollout_paused_at,\n  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = ch.version) AS current_bundle,\n  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_bundle,\n  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name, 'min_update_version', av.min_update_version, 'key_id', av.key_id, 'has_zip', av.r2_path IS NOT NULL OR av.external_url IS NOT NULL)\n    FROM public.deploy_history dh\n    JOIN public.app_versions av ON av.id = dh.version_id\n    WHERE dh.channel_id = ch.id\n      AND dh.app_id = ch.app_id\n      AND dh.version_id IS DISTINCT FROM ch.version\n      AND av.deleted = false\n      AND av.name NOT IN ('builtin', 'unknown')\n    ORDER BY dh.deployed_at DESC NULLS LAST, dh.id DESC\n    LIMIT 1) AS previous_bundle,\n  (SELECT pg_catalog.json_agg(pg_catalog.json_build_object('id', av.id, 'name', av.name, 'min_update_version', av.min_update_version, 'key_id', av.key_id, 'has_zip', av.r2_path IS NOT NULL OR av.external_url IS NOT NULL, 'deleted', av.deleted))\n    FROM public.app_versions av\n    WHERE av.app_id = ch.app_id AND av.id = ANY(:bundleIds::bigint[])) AS bundles,\n  EXISTS (SELECT 1 FROM public.channels sc WHERE sc.app_id = ch.app_id AND sc.allow_device_self_set) AS app_allows_self_assignment\nFROM public.channels ch\nWHERE ch.id = :channelId::int8 AND ch.app_id = :appId\n",
  params: ["bundleIds","channelId","appId"],
  cardinality: "maybeOne",
  text: "SELECT\n  ch.id,\n  ch.name,\n  ch.public,\n  ch.allow_device_self_set,\n  ch.paused_at,\n  ch.disable_auto_update,\n  ch.disable_auto_update_under_native,\n  ch.ios,\n  ch.android,\n  ch.electron,\n  ch.allow_prod,\n  ch.allow_dev,\n  ch.allow_device,\n  ch.allow_emulator,\n  ch.update_package,\n  ch.rollout_enabled,\n  ch.rollout_percentage_bps,\n  ch.rollout_paused_at,\n  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = ch.version) AS current_bundle,\n  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_bundle,\n  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name, 'min_update_version', av.min_update_version, 'key_id', av.key_id, 'has_zip', av.r2_path IS NOT NULL OR av.external_url IS NOT NULL)\n    FROM public.deploy_history dh\n    JOIN public.app_versions av ON av.id = dh.version_id\n    WHERE dh.channel_id = ch.id\n      AND dh.app_id = ch.app_id\n      AND dh.version_id IS DISTINCT FROM ch.version\n      AND av.deleted = false\n      AND av.name NOT IN ('builtin', 'unknown')\n    ORDER BY dh.deployed_at DESC NULLS LAST, dh.id DESC\n    LIMIT 1) AS previous_bundle,\n  (SELECT pg_catalog.json_agg(pg_catalog.json_build_object('id', av.id, 'name', av.name, 'min_update_version', av.min_update_version, 'key_id', av.key_id, 'has_zip', av.r2_path IS NOT NULL OR av.external_url IS NOT NULL, 'deleted', av.deleted))\n    FROM public.app_versions av\n    WHERE av.app_id = ch.app_id AND av.id = ANY($1::bigint[])) AS bundles,\n  EXISTS (SELECT 1 FROM public.channels sc WHERE sc.app_id = ch.app_id AND sc.allow_device_self_set) AS app_allows_self_assignment\nFROM public.channels ch\nWHERE ch.id = $2::int8 AND ch.app_id = $3",
  order: ["bundleIds","channelId","appId"],
  marks: [[1548,1550],[1744,1746],[1769,1771]],
  inputs: {"bundleIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["name","text"],["public","bool"],["allow_device_self_set","bool"],["paused_at","timestamptz"],["disable_auto_update","text"],["disable_auto_update_under_native","bool"],["ios","bool"],["android","bool"],["electron","bool"],["allow_prod","bool"],["allow_dev","bool"],["allow_device","bool"],["allow_emulator","bool"],["update_package","text"],["rollout_enabled","bool"],["rollout_percentage_bps","int"],["rollout_paused_at","timestamptz"],["current_bundle","json"],["rollout_bundle","json"],["previous_bundle","json"],["bundles","json"],["app_allows_self_assignment","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "public": v[2], "allow_device_self_set": v[3], "paused_at": v[4], "disable_auto_update": v[5], "disable_auto_update_under_native": v[6], "ios": v[7], "android": v[8], "electron": v[9], "allow_prod": v[10], "allow_dev": v[11], "allow_device": v[12], "allow_emulator": v[13], "update_package": v[14], "rollout_enabled": v[15], "rollout_percentage_bps": v[16], "rollout_paused_at": v[17], "current_bundle": v[18], "rollout_bundle": v[19], "previous_bundle": v[20], "bundles": v[21], "app_allows_self_assignment": v[22] }),
  nonFinite: [null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,{"keys":[["id","integer"]]},{"keys":[["id","integer"]]},{"keys":[["id","integer"]]},{"items":{"keys":[["id","integer"]]},"flat":true},null],
  jsonNumbers: reylo.jsonNumbers,
  source: "supabase/functions/_backend/private/queries/channels/get_channel_impact_config.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ bundleIds: (number | bigint | string)[]; channelId: number | bigint | string; appId: string }, {
  id: bigint;
  name: string;
  public: boolean;
  allow_device_self_set: boolean;
  /** When set, the channel is paused: /updates answers channel_paused and devices keep their current bundle. */
  paused_at: string | null;
  disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none";
  disable_auto_update_under_native: boolean;
  ios: boolean;
  android: boolean;
  electron: boolean;
  allow_prod: boolean;
  allow_dev: boolean;
  allow_device: boolean;
  allow_emulator: boolean;
  /** How /updates serves the channel bundle: all (zip+delta), zip, delta, or zip/delta only when the device is still on the store builtin version. */
  update_package: "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin";
  rollout_enabled: boolean;
  rollout_percentage_bps: number;
  rollout_paused_at: string | null;
  current_bundle: { id: number; name: string } | null;
  rollout_bundle: { id: number; name: string } | null;
  previous_bundle: { id: number; name: string; min_update_version: string | null; key_id: string | null; has_zip: boolean } | null;
  bundles: { id: number; name: string; min_update_version: string | null; key_id: string | null; has_zip: boolean; deleted: boolean }[] | null;
  app_allows_self_assignment: boolean;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getChannelImpactConfig.StandardQuery;
};
export declare namespace getChannelImpactConfig {
  type Params = { bundleIds: (number | bigint | string)[]; channelId: number | bigint | string; appId: string };
  type Row = {
    id: bigint;
    name: string;
    public: boolean;
    allow_device_self_set: boolean;
    /** When set, the channel is paused: /updates answers channel_paused and devices keep their current bundle. */
    paused_at: string | null;
    disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none";
    disable_auto_update_under_native: boolean;
    ios: boolean;
    android: boolean;
    electron: boolean;
    allow_prod: boolean;
    allow_dev: boolean;
    allow_device: boolean;
    allow_emulator: boolean;
    /** How /updates serves the channel bundle: all (zip+delta), zip, delta, or zip/delta only when the device is still on the store builtin version. */
    update_package: "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin";
    rollout_enabled: boolean;
    rollout_percentage_bps: number;
    rollout_paused_at: string | null;
    current_bundle: { id: number; name: string } | null;
    rollout_bundle: { id: number; name: string } | null;
    previous_bundle: { id: number; name: string; min_update_version: string | null; key_id: string | null; has_zip: boolean } | null;
    bundles: { id: number; name: string; min_update_version: string | null; key_id: string | null; has_zip: boolean; deleted: boolean }[] | null;
    app_allows_self_assignment: boolean;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "paused_at"; decode(value: string): string }, { readonly name: "disable_auto_update"; decode(value: string): "major" | "minor" | "patch" | "version_number" | "none" }, { readonly name: "disable_auto_update_under_native"; decode(value: string): boolean }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "allow_prod"; decode(value: string): boolean }, { readonly name: "allow_dev"; decode(value: string): boolean }, { readonly name: "allow_device"; decode(value: string): boolean }, { readonly name: "allow_emulator"; decode(value: string): boolean }, { readonly name: "update_package"; decode(value: string): "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin" }, { readonly name: "rollout_enabled"; decode(value: string): boolean }, { readonly name: "rollout_percentage_bps"; decode(value: string): number }, { readonly name: "rollout_paused_at"; decode(value: string): string }, { readonly name: "current_bundle"; decode(value: string): { id: number; name: string } }, { readonly name: "rollout_bundle"; decode(value: string): { id: number; name: string } }, { readonly name: "previous_bundle"; decode(value: string): { id: number; name: string; min_update_version: string | null; key_id: string | null; has_zip: boolean } }, { readonly name: "bundles"; decode(value: string): { id: number; name: string; min_update_version: string | null; key_id: string | null; has_zip: boolean; deleted: boolean }[] }, { readonly name: "app_allows_self_assignment"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT
 *   ch.id,
 *   ch.name,
 *   (SELECT pg_catalog.json_build_object('name', av.name, 'created_at', av.created_at) FROM public.app_versions av WHERE av.id = ch.version) AS version
 * FROM public.channels ch
 * WHERE ch.id = :channelId::int8 AND ch.app_id = :appId
 * ```
 */
export const getChannelStatsChannel = reylo.definePostgresQuery({
  sql: "SELECT\n  ch.id,\n  ch.name,\n  (SELECT pg_catalog.json_build_object('name', av.name, 'created_at', av.created_at) FROM public.app_versions av WHERE av.id = ch.version) AS version\nFROM public.channels ch\nWHERE ch.id = :channelId::int8 AND ch.app_id = :appId\n",
  params: ["channelId","appId"],
  cardinality: "maybeOne",
  text: "SELECT\n  ch.id,\n  ch.name,\n  (SELECT pg_catalog.json_build_object('name', av.name, 'created_at', av.created_at) FROM public.app_versions av WHERE av.id = ch.version) AS version\nFROM public.channels ch\nWHERE ch.id = $1::int8 AND ch.app_id = $2",
  order: ["channelId","appId"],
  marks: [[215,217],[240,242]],
  inputs: {"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["name","text"],["version","json"]],
  readers: { int8: reylo.readInt8, json: reylo.readJson },
  row: (v) => ({ "id": v[0], "name": v[1], "version": v[2] }),
  source: "supabase/functions/_backend/private/queries/stats/get_channel_stats_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ channelId: number | bigint | string; appId: string }, { id: bigint; name: string; version: { name: string; created_at: string | null } | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getChannelStatsChannel.StandardQuery;
};
export declare namespace getChannelStatsChannel {
  type Params = { channelId: number | bigint | string; appId: string };
  type Row = { id: bigint; name: string; version: { name: string; created_at: string | null } | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "version"; decode(value: string): { name: string; created_at: string | null } }] } }
}

/**
 * ```sql
 * SELECT
 *   s.app_allowed,
 *   s.org_allowed,
 *   CASE WHEN s.allowed THEN public.is_paying_org(orgid => s.org_id) END AS is_paying,
 *   CASE WHEN s.allowed THEN public.is_trial_org(orgid => s.org_id) END AS trial_days,
 *   CASE WHEN s.allowed THEN public.has_usage_credits_org(orgid => s.org_id, appid => s.app_id) END AS has_credits
 * FROM (
 *   SELECT
 *     o.org_id,
 *     o.app_id,
 *     o.app_allowed,
 *     o.org_allowed,
 *     (o.app_allowed IS TRUE OR (o.app_id IS NULL AND o.org_allowed IS TRUE)) AS allowed
 *   FROM (
 *     SELECT
 *       a.org_id,
 *       a.app_id,
 *       a.app_allowed,
 *       CASE WHEN a.app_allowed IS TRUE THEN NULL ELSE public.is_allowed_action_org_action(orgid => a.org_id, actions => a.actions) END AS org_allowed
 *     FROM (
 *       SELECT
 *         p.org_id,
 *         p.actions,
 *         p.app_id,
 *         public.is_allowed_action_org_action(orgid => p.org_id, actions => p.actions, appid => p.app_id) AS app_allowed
 *       FROM (
 *         SELECT
 *           :orgId::uuid AS org_id,
 *           :actions::public.action_type[] AS actions,
 *           :appId::character varying AS app_id
 *       ) p
 *       OFFSET 0
 *     ) a
 *     OFFSET 0
 *   ) o
 *   OFFSET 0
 * ) s
 * ```
 */
export const getCliPlanStatusForApp = reylo.definePostgresQuery({
  sql: "SELECT\n  s.app_allowed,\n  s.org_allowed,\n  CASE WHEN s.allowed THEN public.is_paying_org(orgid => s.org_id) END AS is_paying,\n  CASE WHEN s.allowed THEN public.is_trial_org(orgid => s.org_id) END AS trial_days,\n  CASE WHEN s.allowed THEN public.has_usage_credits_org(orgid => s.org_id, appid => s.app_id) END AS has_credits\nFROM (\n  SELECT\n    o.org_id,\n    o.app_id,\n    o.app_allowed,\n    o.org_allowed,\n    (o.app_allowed IS TRUE OR (o.app_id IS NULL AND o.org_allowed IS TRUE)) AS allowed\n  FROM (\n    SELECT\n      a.org_id,\n      a.app_id,\n      a.app_allowed,\n      CASE WHEN a.app_allowed IS TRUE THEN NULL ELSE public.is_allowed_action_org_action(orgid => a.org_id, actions => a.actions) END AS org_allowed\n    FROM (\n      SELECT\n        p.org_id,\n        p.actions,\n        p.app_id,\n        public.is_allowed_action_org_action(orgid => p.org_id, actions => p.actions, appid => p.app_id) AS app_allowed\n      FROM (\n        SELECT\n          :orgId::uuid AS org_id,\n          :actions::public.action_type[] AS actions,\n          :appId::character varying AS app_id\n      ) p\n      OFFSET 0\n    ) a\n    OFFSET 0\n  ) o\n  OFFSET 0\n) s\n",
  params: ["orgId","actions","appId"],
  cardinality: "one",
  text: "SELECT\n  s.app_allowed,\n  s.org_allowed,\n  CASE WHEN s.allowed THEN public.is_paying_org(orgid => s.org_id) END AS is_paying,\n  CASE WHEN s.allowed THEN public.is_trial_org(orgid => s.org_id) END AS trial_days,\n  CASE WHEN s.allowed THEN public.has_usage_credits_org(orgid => s.org_id, appid => s.app_id) END AS has_credits\nFROM (\n  SELECT\n    o.org_id,\n    o.app_id,\n    o.app_allowed,\n    o.org_allowed,\n    (o.app_allowed IS TRUE OR (o.app_id IS NULL AND o.org_allowed IS TRUE)) AS allowed\n  FROM (\n    SELECT\n      a.org_id,\n      a.app_id,\n      a.app_allowed,\n      CASE WHEN a.app_allowed IS TRUE THEN NULL ELSE public.is_allowed_action_org_action(orgid => a.org_id, actions => a.actions) END AS org_allowed\n    FROM (\n      SELECT\n        p.org_id,\n        p.actions,\n        p.app_id,\n        public.is_allowed_action_org_action(orgid => p.org_id, actions => p.actions, appid => p.app_id) AS app_allowed\n      FROM (\n        SELECT\n          $1::uuid AS org_id,\n          $2::public.action_type[] AS actions,\n          $3::character varying AS app_id\n      ) p\n      OFFSET 0\n    ) a\n    OFFSET 0\n  ) o\n  OFFSET 0\n) s",
  order: ["orgId","actions","appId"],
  marks: [[951,953],[981,983],[1028,1030]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"mau"},{"value":"storage"},{"value":"bandwidth"},{"value":"build_time"}],"label":"public.action_type"},"nullable":true},"label":"public._action_type"},"kind":"text[]","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["app_allowed","bool"],["org_allowed","bool"],["is_paying","bool"],["trial_days","int"],["has_credits","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber },
  row: (v) => ({ "app_allowed": v[0], "org_allowed": v[1], "is_paying": v[2], "trial_days": v[3], "has_credits": v[4] }),
  source: "supabase/functions/_backend/private/queries/cli/get_cli_plan_status_for_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; actions: ("mau" | "storage" | "bandwidth" | "build_time")[]; appId: string }, { app_allowed: boolean | null; org_allowed: boolean | null; is_paying: boolean | null; trial_days: number | null; has_credits: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getCliPlanStatusForApp.StandardQuery;
};
export declare namespace getCliPlanStatusForApp {
  type Params = { orgId: string; actions: ("mau" | "storage" | "bandwidth" | "build_time")[]; appId: string };
  type Row = { app_allowed: boolean | null; org_allowed: boolean | null; is_paying: boolean | null; trial_days: number | null; has_credits: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_allowed"; decode(value: string): boolean }, { readonly name: "org_allowed"; decode(value: string): boolean }, { readonly name: "is_paying"; decode(value: string): boolean }, { readonly name: "trial_days"; decode(value: string): number }, { readonly name: "has_credits"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT
 *   s.app_allowed,
 *   s.org_allowed,
 *   CASE WHEN s.allowed THEN public.is_paying_org(orgid => s.org_id) END AS is_paying,
 *   CASE WHEN s.allowed THEN public.is_trial_org(orgid => s.org_id) END AS trial_days,
 *   CASE WHEN s.allowed THEN public.has_usage_credits_org(orgid => s.org_id) END AS has_credits
 * FROM (
 *   SELECT
 *     o.org_id,
 *     o.app_id,
 *     o.app_allowed,
 *     o.org_allowed,
 *     (o.app_allowed IS TRUE OR (o.app_id IS NULL AND o.org_allowed IS TRUE)) AS allowed
 *   FROM (
 *     SELECT
 *       a.org_id,
 *       a.app_id,
 *       a.app_allowed,
 *       CASE WHEN a.app_allowed IS TRUE THEN NULL ELSE public.is_allowed_action_org(orgid => a.org_id) END AS org_allowed
 *     FROM (
 *       SELECT
 *         p.org_id,
 *         p.app_id,
 *         NULL::boolean AS app_allowed
 *       FROM (
 *         SELECT
 *           :orgId::uuid AS org_id,
 *           NULL::character varying AS app_id
 *       ) p
 *       OFFSET 0
 *     ) a
 *     OFFSET 0
 *   ) o
 *   OFFSET 0
 * ) s
 * ```
 */
export const getCliPlanStatusForOrgAll = reylo.definePostgresQuery({
  sql: "SELECT\n  s.app_allowed,\n  s.org_allowed,\n  CASE WHEN s.allowed THEN public.is_paying_org(orgid => s.org_id) END AS is_paying,\n  CASE WHEN s.allowed THEN public.is_trial_org(orgid => s.org_id) END AS trial_days,\n  CASE WHEN s.allowed THEN public.has_usage_credits_org(orgid => s.org_id) END AS has_credits\nFROM (\n  SELECT\n    o.org_id,\n    o.app_id,\n    o.app_allowed,\n    o.org_allowed,\n    (o.app_allowed IS TRUE OR (o.app_id IS NULL AND o.org_allowed IS TRUE)) AS allowed\n  FROM (\n    SELECT\n      a.org_id,\n      a.app_id,\n      a.app_allowed,\n      CASE WHEN a.app_allowed IS TRUE THEN NULL ELSE public.is_allowed_action_org(orgid => a.org_id) END AS org_allowed\n    FROM (\n      SELECT\n        p.org_id,\n        p.app_id,\n        NULL::boolean AS app_allowed\n      FROM (\n        SELECT\n          :orgId::uuid AS org_id,\n          NULL::character varying AS app_id\n      ) p\n      OFFSET 0\n    ) a\n    OFFSET 0\n  ) o\n  OFFSET 0\n) s\n",
  params: ["orgId"],
  cardinality: "one",
  text: "SELECT\n  s.app_allowed,\n  s.org_allowed,\n  CASE WHEN s.allowed THEN public.is_paying_org(orgid => s.org_id) END AS is_paying,\n  CASE WHEN s.allowed THEN public.is_trial_org(orgid => s.org_id) END AS trial_days,\n  CASE WHEN s.allowed THEN public.has_usage_credits_org(orgid => s.org_id) END AS has_credits\nFROM (\n  SELECT\n    o.org_id,\n    o.app_id,\n    o.app_allowed,\n    o.org_allowed,\n    (o.app_allowed IS TRUE OR (o.app_id IS NULL AND o.org_allowed IS TRUE)) AS allowed\n  FROM (\n    SELECT\n      a.org_id,\n      a.app_id,\n      a.app_allowed,\n      CASE WHEN a.app_allowed IS TRUE THEN NULL ELSE public.is_allowed_action_org(orgid => a.org_id) END AS org_allowed\n    FROM (\n      SELECT\n        p.org_id,\n        p.app_id,\n        NULL::boolean AS app_allowed\n      FROM (\n        SELECT\n          $1::uuid AS org_id,\n          NULL::character varying AS app_id\n      ) p\n      OFFSET 0\n    ) a\n    OFFSET 0\n  ) o\n  OFFSET 0\n) s",
  order: ["orgId"],
  marks: [[802,804]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["app_allowed","bool"],["org_allowed","bool"],["is_paying","bool"],["trial_days","int"],["has_credits","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber },
  row: (v) => ({ "app_allowed": v[0], "org_allowed": v[1], "is_paying": v[2], "trial_days": v[3], "has_credits": v[4] }),
  source: "supabase/functions/_backend/private/queries/cli/get_cli_plan_status_for_org_all.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { app_allowed: boolean | null; org_allowed: boolean | null; is_paying: boolean | null; trial_days: number | null; has_credits: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getCliPlanStatusForOrgAll.StandardQuery;
};
export declare namespace getCliPlanStatusForOrgAll {
  type Params = { orgId: string };
  type Row = { app_allowed: boolean | null; org_allowed: boolean | null; is_paying: boolean | null; trial_days: number | null; has_credits: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_allowed"; decode(value: string): boolean }, { readonly name: "org_allowed"; decode(value: string): boolean }, { readonly name: "is_paying"; decode(value: string): boolean }, { readonly name: "trial_days"; decode(value: string): number }, { readonly name: "has_credits"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT
 *   s.app_allowed,
 *   s.org_allowed,
 *   CASE WHEN s.allowed THEN public.is_paying_org(orgid => s.org_id) END AS is_paying,
 *   CASE WHEN s.allowed THEN public.is_trial_org(orgid => s.org_id) END AS trial_days,
 *   CASE WHEN s.allowed THEN public.has_usage_credits_org(orgid => s.org_id) END AS has_credits
 * FROM (
 *   SELECT
 *     o.org_id,
 *     o.app_id,
 *     o.app_allowed,
 *     o.org_allowed,
 *     (o.app_allowed IS TRUE OR (o.app_id IS NULL AND o.org_allowed IS TRUE)) AS allowed
 *   FROM (
 *     SELECT
 *       a.org_id,
 *       a.app_id,
 *       a.app_allowed,
 *       CASE WHEN a.app_allowed IS TRUE THEN NULL ELSE public.is_allowed_action_org_action(orgid => a.org_id, actions => a.actions) END AS org_allowed
 *     FROM (
 *       SELECT
 *         p.org_id,
 *         p.actions,
 *         p.app_id,
 *         NULL::boolean AS app_allowed
 *       FROM (
 *         SELECT
 *           :orgId::uuid AS org_id,
 *           :actions::public.action_type[] AS actions,
 *           NULL::character varying AS app_id
 *       ) p
 *       OFFSET 0
 *     ) a
 *     OFFSET 0
 *   ) o
 *   OFFSET 0
 * ) s
 * ```
 */
export const getCliPlanStatusForOrgUpload = reylo.definePostgresQuery({
  sql: "SELECT\n  s.app_allowed,\n  s.org_allowed,\n  CASE WHEN s.allowed THEN public.is_paying_org(orgid => s.org_id) END AS is_paying,\n  CASE WHEN s.allowed THEN public.is_trial_org(orgid => s.org_id) END AS trial_days,\n  CASE WHEN s.allowed THEN public.has_usage_credits_org(orgid => s.org_id) END AS has_credits\nFROM (\n  SELECT\n    o.org_id,\n    o.app_id,\n    o.app_allowed,\n    o.org_allowed,\n    (o.app_allowed IS TRUE OR (o.app_id IS NULL AND o.org_allowed IS TRUE)) AS allowed\n  FROM (\n    SELECT\n      a.org_id,\n      a.app_id,\n      a.app_allowed,\n      CASE WHEN a.app_allowed IS TRUE THEN NULL ELSE public.is_allowed_action_org_action(orgid => a.org_id, actions => a.actions) END AS org_allowed\n    FROM (\n      SELECT\n        p.org_id,\n        p.actions,\n        p.app_id,\n        NULL::boolean AS app_allowed\n      FROM (\n        SELECT\n          :orgId::uuid AS org_id,\n          :actions::public.action_type[] AS actions,\n          NULL::character varying AS app_id\n      ) p\n      OFFSET 0\n    ) a\n    OFFSET 0\n  ) o\n  OFFSET 0\n) s\n",
  params: ["orgId","actions"],
  cardinality: "one",
  text: "SELECT\n  s.app_allowed,\n  s.org_allowed,\n  CASE WHEN s.allowed THEN public.is_paying_org(orgid => s.org_id) END AS is_paying,\n  CASE WHEN s.allowed THEN public.is_trial_org(orgid => s.org_id) END AS trial_days,\n  CASE WHEN s.allowed THEN public.has_usage_credits_org(orgid => s.org_id) END AS has_credits\nFROM (\n  SELECT\n    o.org_id,\n    o.app_id,\n    o.app_allowed,\n    o.org_allowed,\n    (o.app_allowed IS TRUE OR (o.app_id IS NULL AND o.org_allowed IS TRUE)) AS allowed\n  FROM (\n    SELECT\n      a.org_id,\n      a.app_id,\n      a.app_allowed,\n      CASE WHEN a.app_allowed IS TRUE THEN NULL ELSE public.is_allowed_action_org_action(orgid => a.org_id, actions => a.actions) END AS org_allowed\n    FROM (\n      SELECT\n        p.org_id,\n        p.actions,\n        p.app_id,\n        NULL::boolean AS app_allowed\n      FROM (\n        SELECT\n          $1::uuid AS org_id,\n          $2::public.action_type[] AS actions,\n          NULL::character varying AS app_id\n      ) p\n      OFFSET 0\n    ) a\n    OFFSET 0\n  ) o\n  OFFSET 0\n) s",
  order: ["orgId","actions"],
  marks: [[850,852],[880,882]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"mau"},{"value":"storage"},{"value":"bandwidth"},{"value":"build_time"}],"label":"public.action_type"},"nullable":true},"label":"public._action_type"},"kind":"text[]","nullable":false}},
  columns: [["app_allowed","bool"],["org_allowed","bool"],["is_paying","bool"],["trial_days","int"],["has_credits","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber },
  row: (v) => ({ "app_allowed": v[0], "org_allowed": v[1], "is_paying": v[2], "trial_days": v[3], "has_credits": v[4] }),
  source: "supabase/functions/_backend/private/queries/cli/get_cli_plan_status_for_org_upload.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; actions: ("mau" | "storage" | "bandwidth" | "build_time")[] }, { app_allowed: boolean | null; org_allowed: boolean | null; is_paying: boolean | null; trial_days: number | null; has_credits: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getCliPlanStatusForOrgUpload.StandardQuery;
};
export declare namespace getCliPlanStatusForOrgUpload {
  type Params = { orgId: string; actions: ("mau" | "storage" | "bandwidth" | "build_time")[] };
  type Row = { app_allowed: boolean | null; org_allowed: boolean | null; is_paying: boolean | null; trial_days: number | null; has_credits: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_allowed"; decode(value: string): boolean }, { readonly name: "org_allowed"; decode(value: string): boolean }, { readonly name: "is_paying"; decode(value: string): boolean }, { readonly name: "trial_days"; decode(value: string): number }, { readonly name: "has_credits"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT
 *   r.user_id,
 *   r.rejected_2fa,
 *   CASE WHEN r.user_id IS NOT NULL AND r.rejected_2fa IS NOT TRUE AND r.app_id IS NOT NULL THEN
 *     (SELECT pg_catalog.to_json(v) FROM (SELECT ap.app_id, ap.owner_org FROM public.apps ap WHERE ap.app_id = r.app_id) v)
 *   END AS app
 * FROM (
 *   SELECT
 *     a.user_id,
 *     a.app_id,
 *     CASE
 *       WHEN a.user_id IS NULL OR NOT a.check_2fa THEN false
 *       WHEN a.app_id IS NOT NULL THEN public.reject_access_due_to_2fa_for_app(app_id => a.app_id)
 *       WHEN a.org_id IS NOT NULL THEN public.reject_access_due_to_2fa_for_org(org_id => a.org_id)
 *       ELSE false
 *     END AS rejected_2fa
 *   FROM (
 *     SELECT
 *       public.request_actor_user_id() AS user_id,
 *       :appId::nullable(varchar) AS app_id,
 *       :orgId::nullable(uuid) AS org_id,
 *       :check2fa::boolean AS check_2fa
 *     OFFSET 0
 *   ) a
 *   OFFSET 0
 * ) r
 * ```
 */
export const getCliPreflightIdentity = reylo.definePostgresQuery({
  sql: "SELECT\n  r.user_id,\n  r.rejected_2fa,\n  CASE WHEN r.user_id IS NOT NULL AND r.rejected_2fa IS NOT TRUE AND r.app_id IS NOT NULL THEN\n    (SELECT pg_catalog.to_json(v) FROM (SELECT ap.app_id, ap.owner_org FROM public.apps ap WHERE ap.app_id = r.app_id) v)\n  END AS app\nFROM (\n  SELECT\n    a.user_id,\n    a.app_id,\n    CASE\n      WHEN a.user_id IS NULL OR NOT a.check_2fa THEN false\n      WHEN a.app_id IS NOT NULL THEN public.reject_access_due_to_2fa_for_app(app_id => a.app_id)\n      WHEN a.org_id IS NOT NULL THEN public.reject_access_due_to_2fa_for_org(org_id => a.org_id)\n      ELSE false\n    END AS rejected_2fa\n  FROM (\n    SELECT\n      public.request_actor_user_id() AS user_id,\n      :appId::nullable(varchar) AS app_id,\n      :orgId::nullable(uuid) AS org_id,\n      :check2fa::boolean AS check_2fa\n    OFFSET 0\n  ) a\n  OFFSET 0\n) r\n",
  params: ["appId","orgId","check2fa"],
  cardinality: "one",
  text: "SELECT\n  r.user_id,\n  r.rejected_2fa,\n  CASE WHEN r.user_id IS NOT NULL AND r.rejected_2fa IS NOT TRUE AND r.app_id IS NOT NULL THEN\n    (SELECT pg_catalog.to_json(v) FROM (SELECT ap.app_id, ap.owner_org FROM public.apps ap WHERE ap.app_id = r.app_id) v)\n  END AS app\nFROM (\n  SELECT\n    a.user_id,\n    a.app_id,\n    CASE\n      WHEN a.user_id IS NULL OR NOT a.check_2fa THEN false\n      WHEN a.app_id IS NOT NULL THEN public.reject_access_due_to_2fa_for_app(app_id => a.app_id)\n      WHEN a.org_id IS NOT NULL THEN public.reject_access_due_to_2fa_for_org(org_id => a.org_id)\n      ELSE false\n    END AS rejected_2fa\n  FROM (\n    SELECT\n      public.request_actor_user_id() AS user_id,\n      $1::varchar AS app_id,\n      $2::uuid AS org_id,\n      $3::boolean AS check_2fa\n    OFFSET 0\n  ) a\n  OFFSET 0\n) r",
  order: ["appId","orgId","check2fa"],
  marks: [[691,693],[720,722],[746,748]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"check2fa":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["user_id","text"],["rejected_2fa","bool"],["app","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson },
  row: (v) => ({ "user_id": v[0], "rejected_2fa": v[1], "app": v[2] }),
  source: "supabase/functions/_backend/private/queries/cli/get_cli_preflight_identity.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId?: string | null; orgId?: string | null; check2fa: boolean }, { user_id: string | null; rejected_2fa: boolean | null; app: { app_id: string; owner_org: string } | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getCliPreflightIdentity.StandardQuery;
};
export declare namespace getCliPreflightIdentity {
  type Params = { appId?: string | null; orgId?: string | null; check2fa: boolean };
  type Row = { user_id: string | null; rejected_2fa: boolean | null; app: { app_id: string; owner_org: string } | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_id"; decode(value: string): string }, { readonly name: "rejected_2fa"; decode(value: string): boolean }, { readonly name: "app"; decode(value: string): { app_id: string; owner_org: string } }] } }
}

/**
 * ```sql
 * SELECT
 *   av.id,
 *   av.r2_path,
 *   av.checksum,
 *   (SELECT o.created_by FROM public.orgs o WHERE o.id = av.owner_org) AS owner_created_by
 * FROM public.app_versions av
 * WHERE av.app_id = :appId
 *   AND av.id = :versionId::int8
 * LIMIT 2
 * ```
 */
export const getDownloadBundle = reylo.definePostgresQuery({
  sql: "SELECT\n  av.id,\n  av.r2_path,\n  av.checksum,\n  (SELECT o.created_by FROM public.orgs o WHERE o.id = av.owner_org) AS owner_created_by\nFROM public.app_versions av\nWHERE av.app_id = :appId\n  AND av.id = :versionId::int8\nLIMIT 2\n",
  params: ["appId","versionId"],
  cardinality: "maybeOne",
  text: "SELECT\n  av.id,\n  av.r2_path,\n  av.checksum,\n  (SELECT o.created_by FROM public.orgs o WHERE o.id = av.owner_org) AS owner_created_by\nFROM public.app_versions av\nWHERE av.app_id = $1\n  AND av.id = $2::int8\nLIMIT 2",
  order: ["appId","versionId"],
  marks: [[180,182],[197,199]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["r2_path","text"],["checksum","text"],["owner_created_by","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "r2_path": v[1], "checksum": v[2], "owner_created_by": v[3] }),
  source: "supabase/functions/_backend/private/queries/bundles/get_download_bundle.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionId: number | bigint | string }, { id: bigint; r2_path: string | null; checksum: string | null; owner_created_by: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getDownloadBundle.StandardQuery;
};
export declare namespace getDownloadBundle {
  type Params = { appId: string; versionId: number | bigint | string };
  type Row = { id: bigint; r2_path: string | null; checksum: string | null; owner_created_by: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "r2_path"; decode(value: string): string }, { readonly name: "checksum"; decode(value: string): string }, { readonly name: "owner_created_by"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT name, bundle_incompatible_alert
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 2
 * ```
 */
export const getEventAppBundleAlert = reylo.definePostgresQuery({
  sql: "SELECT name, bundle_incompatible_alert\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 2\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT name, bundle_incompatible_alert\nFROM public.apps\nWHERE app_id = $1\nLIMIT 2",
  order: ["appId"],
  marks: [[71,73]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"],["bundle_incompatible_alert","text"]],
  row: (v) => ({ "name": v[0], "bundle_incompatible_alert": v[1] }),
  source: "supabase/functions/_backend/private/queries/events/get_event_app_bundle_alert.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  name: string | null;
  /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
  bundle_incompatible_alert: "default" | "all";
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getEventAppBundleAlert.StandardQuery;
};
export declare namespace getEventAppBundleAlert {
  type Params = { appId: string };
  type Row = {
    name: string | null;
    /** Default sends incompatible bundle alerts for default download channels. All includes every channel unless overridden. */
    bundle_incompatible_alert: "default" | "all";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "bundle_incompatible_alert"; decode(value: string): "default" | "all" }] } }
}

/**
 * ```sql
 * SELECT name
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 2
 * ```
 */
export const getEventAppName = reylo.definePostgresQuery({
  sql: "SELECT name\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 2\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT name\nFROM public.apps\nWHERE app_id = $1\nLIMIT 2",
  order: ["appId"],
  marks: [[44,46]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"]],
  row: (v) => ({ "name": v[0] }),
  source: "supabase/functions/_backend/private/queries/events/get_event_app_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { name: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getEventAppName.StandardQuery;
};
export declare namespace getEventAppName {
  type Params = { appId: string };
  type Row = { name: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT app_id, existing_app, name, need_onboarding, onboarding
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 2
 * ```
 */
export const getEventAppOnboardingReady = reylo.definePostgresQuery({
  sql: "SELECT app_id, existing_app, name, need_onboarding, onboarding\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 2\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT app_id, existing_app, name, need_onboarding, onboarding\nFROM public.apps\nWHERE app_id = $1\nLIMIT 2",
  order: ["appId"],
  marks: [[95,97]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["existing_app","bool"],["name","text"],["need_onboarding","bool"],["onboarding","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson },
  row: (v) => ({ "app_id": v[0], "existing_app": v[1], "name": v[2], "need_onboarding": v[3], "onboarding": v[4] }),
  source: "supabase/functions/_backend/private/queries/events/get_event_app_onboarding_ready.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  app_id: string;
  /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
  existing_app: boolean;
  name: string | null;
  /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
  need_onboarding: boolean;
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
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getEventAppOnboardingReady.StandardQuery;
};
export declare namespace getEventAppOnboardingReady {
  type Params = { appId: string };
  type Row = {
    app_id: string;
    /** True when the customer already has an existing mobile app and the CLI should not scaffold a fresh Capacitor app during onboarding. */
    existing_app: boolean;
    name: string | null;
    /** True while the app is in the guided onboarding flow and may contain temporary onboarding/demo data. */
    need_onboarding: boolean;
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
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "existing_app"; decode(value: string): boolean }, { readonly name: "name"; decode(value: string): string }, { readonly name: "need_onboarding"; decode(value: string): boolean }, { readonly name: "onboarding"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 2
 * ```
 */
export const getEventAppOwnerOrg = reylo.definePostgresQuery({
  sql: "SELECT owner_org\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 2\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT owner_org\nFROM public.apps\nWHERE app_id = $1\nLIMIT 2",
  order: ["appId"],
  marks: [[49,51]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"]],
  row: (v) => ({ "owner_org": v[0] }),
  source: "supabase/functions/_backend/private/queries/events/get_event_app_owner_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getEventAppOwnerOrg.StandardQuery;
};
export declare namespace getEventAppOwnerOrg {
  type Params = { appId: string };
  type Row = { owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   disable_auto_update,
 *   public AND (ios OR android OR electron) AS default_download,
 *   bundle_alert_enabled
 * FROM public.channels
 * WHERE app_id = :appId
 *   AND name = :channelName::nullable(text)
 * LIMIT 2
 * ```
 */
export const getEventChannelAlertSettings = reylo.definePostgresQuery({
  sql: "SELECT\n  disable_auto_update,\n  public AND (ios OR android OR electron) AS default_download,\n  bundle_alert_enabled\nFROM public.channels\nWHERE app_id = :appId\n  AND name = :channelName::nullable(text)\nLIMIT 2\n",
  params: ["appId","channelName"],
  cardinality: "maybeOne",
  text: "SELECT\n  disable_auto_update,\n  public AND (ios OR android OR electron) AS default_download,\n  bundle_alert_enabled\nFROM public.channels\nWHERE app_id = $1\n  AND name = $2::text\nLIMIT 2",
  order: ["appId","channelName"],
  marks: [[152,154],[168,170]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["disable_auto_update","text"],["default_download","bool"],["bundle_alert_enabled","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "disable_auto_update": v[0], "default_download": v[1], "bundle_alert_enabled": v[2] }),
  source: "supabase/functions/_backend/private/queries/events/get_event_channel_alert_settings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channelName?: string | null }, {
  disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none";
  default_download: boolean;
  /** Override the app incompatible bundle email setting for this channel. NULL inherits the app setting. */
  bundle_alert_enabled: boolean | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getEventChannelAlertSettings.StandardQuery;
};
export declare namespace getEventChannelAlertSettings {
  type Params = { appId: string; channelName?: string | null };
  type Row = {
    disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none";
    default_download: boolean;
    /** Override the app incompatible bundle email setting for this channel. NULL inherits the app setting. */
    bundle_alert_enabled: boolean | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "disable_auto_update"; decode(value: string): "major" | "minor" | "patch" | "version_number" | "none" }, { readonly name: "default_download"; decode(value: string): boolean }, { readonly name: "bundle_alert_enabled"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT id, name
 * FROM public.orgs
 * WHERE id = :orgId::uuid
 * LIMIT 2
 * ```
 */
export const getEventOrgIdName = reylo.definePostgresQuery({
  sql: "SELECT id, name\nFROM public.orgs\nWHERE id = :orgId::uuid\nLIMIT 2\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT id, name\nFROM public.orgs\nWHERE id = $1::uuid\nLIMIT 2",
  order: ["orgId"],
  marks: [[44,46]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["name","text"]],
  row: (v) => ({ "id": v[0], "name": v[1] }),
  source: "supabase/functions/_backend/private/queries/events/get_event_org_id_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { id: string; name: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getEventOrgIdName.StandardQuery;
};
export declare namespace getEventOrgIdName {
  type Params = { orgId: string };
  type Row = { id: string; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, name, onboarding, website
 * FROM public.orgs
 * WHERE id = :orgId::uuid
 * LIMIT 2
 * ```
 */
export const getEventOrgOnboardingReady = reylo.definePostgresQuery({
  sql: "SELECT id, name, onboarding, website\nFROM public.orgs\nWHERE id = :orgId::uuid\nLIMIT 2\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT id, name, onboarding, website\nFROM public.orgs\nWHERE id = $1::uuid\nLIMIT 2",
  order: ["orgId"],
  marks: [[65,67]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["name","text"],["onboarding","json"],["website","text"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "id": v[0], "name": v[1], "onboarding": v[2], "website": v[3] }),
  source: "supabase/functions/_backend/private/queries/events/get_event_org_onboarding_ready.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, {
  id: string;
  name: string;
  /** Onboarding answers (extensible JSONB). Currently: {"intent": unknown|ota|builder|both|exploring|publish, "starting_out": boolean, "development_environment": hosted_builder|ai_assistant|hand_coded|other|local_project|exploring|skipped}. Used for segmentation and to tailor the org experience. */
  onboarding: Json;
  website: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getEventOrgOnboardingReady.StandardQuery;
};
export declare namespace getEventOrgOnboardingReady {
  type Params = { orgId: string };
  type Row = {
    id: string;
    name: string;
    /** Onboarding answers (extensible JSONB). Currently: {"intent": unknown|ota|builder|both|exploring|publish, "starting_out": boolean, "development_environment": hosted_builder|ai_assistant|hand_coded|other|local_project|exploring|skipped}. Used for segmentation and to tailor the org experience. */
    onboarding: Json;
    website: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "website"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, min_update_version
 * FROM public.app_versions
 * WHERE app_id = :appId
 *   AND name = :versionName
 * LIMIT 2
 * ```
 */
export const getEventVersionMinUpdate = reylo.definePostgresQuery({
  sql: "SELECT id, min_update_version\nFROM public.app_versions\nWHERE app_id = :appId\n  AND name = :versionName\nLIMIT 2\n",
  params: ["appId","versionName"],
  cardinality: "maybeOne",
  text: "SELECT id, min_update_version\nFROM public.app_versions\nWHERE app_id = $1\n  AND name = $2\nLIMIT 2",
  order: ["appId","versionName"],
  marks: [[70,72],[86,88]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["min_update_version","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "min_update_version": v[1] }),
  source: "supabase/functions/_backend/private/queries/events/get_event_version_min_update.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionName: string }, { id: bigint; min_update_version: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getEventVersionMinUpdate.StandardQuery;
};
export declare namespace getEventVersionMinUpdate {
  type Params = { appId: string; versionName: string };
  type Row = { id: bigint; min_update_version: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "min_update_version"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.has_2fa_enabled() AS value
 * ```
 */
export const getHas2faEnabled = reylo.definePostgresQuery({
  sql: "SELECT public.has_2fa_enabled() AS value\n",
  params: [],
  cardinality: "one",
  text: "SELECT public.has_2fa_enabled() AS value",
  order: [],
  marks: [],
  inputs: {},
  columns: [["value","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "value": v[0] }),
  source: "supabase/functions/_backend/private/queries/cli/get_has_2fa_enabled.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { value: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getHas2faEnabled.StandardQuery;
};
export declare namespace getHas2faEnabled {
  type Params = Record<never, never>;
  type Row = { value: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "value"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT id, name, deleted, created_at
 * FROM public.app_versions
 * WHERE app_id = :appId
 * ORDER BY created_at DESC
 * LIMIT 1
 * ```
 */
export const getLatestCliBundle = reylo.definePostgresQuery({
  sql: "SELECT id, name, deleted, created_at\nFROM public.app_versions\nWHERE app_id = :appId\nORDER BY created_at DESC\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT id, name, deleted, created_at\nFROM public.app_versions\nWHERE app_id = $1\nORDER BY created_at DESC\nLIMIT 1",
  order: ["appId"],
  marks: [[77,79]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["name","text"],["deleted","bool"],["created_at","timestamptz"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "deleted": v[2], "created_at": v[3] }),
  source: "supabase/functions/_backend/private/queries/cli/get_latest_cli_bundle.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { id: bigint; name: string; deleted: boolean; created_at: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getLatestCliBundle.StandardQuery;
};
export declare namespace getLatestCliBundle {
  type Params = { appId: string };
  type Row = { id: bigint; name: string; deleted: boolean; created_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }, { readonly name: "created_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   id,
 *   app_id AS "appId",
 *   deleted,
 *   deleted_at AS "deletedAt",
 *   storage_provider AS "storageProvider",
 *   session_key AS "sessionKey"
 * FROM public.app_versions
 * WHERE id = :versionId::int8
 * LIMIT 1
 * ```
 */
export const getManifestUploadVersion = reylo.definePostgresQuery({
  sql: "SELECT\n  id,\n  app_id AS \"appId\",\n  deleted,\n  deleted_at AS \"deletedAt\",\n  storage_provider AS \"storageProvider\",\n  session_key AS \"sessionKey\"\nFROM public.app_versions\nWHERE id = :versionId::int8\nLIMIT 1\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  text: "SELECT\n  id,\n  app_id AS \"appId\",\n  deleted,\n  deleted_at AS \"deletedAt\",\n  storage_provider AS \"storageProvider\",\n  session_key AS \"sessionKey\"\nFROM public.app_versions\nWHERE id = $1::int8\nLIMIT 1",
  order: ["versionId"],
  marks: [[181,183]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["appId","text"],["deleted","bool"],["deletedAt","timestamptz"],["storageProvider","text"],["sessionKey","text"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "appId": v[1], "deleted": v[2], "deletedAt": v[3], "storageProvider": v[4], "sessionKey": v[5] }),
  source: "supabase/functions/_backend/private/queries/bundles/get_manifest_upload_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, { id: bigint; appId: string; deleted: boolean; deletedAt: string | null; storageProvider: string; sessionKey: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getManifestUploadVersion.StandardQuery;
};
export declare namespace getManifestUploadVersion {
  type Params = { versionId: number | bigint | string };
  type Row = { id: bigint; appId: string; deleted: boolean; deletedAt: string | null; storageProvider: string; sessionKey: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "appId"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }, { readonly name: "deletedAt"; decode(value: string): string }, { readonly name: "storageProvider"; decode(value: string): string }, { readonly name: "sessionKey"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH filtered AS (
 *   SELECT
 *     to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
 *     action,
 *     COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,
 *     device_id,
 *     CASE
 *       WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision
 *       WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision
 *       ELSE NULL
 *     END AS duration_ms
 *   FROM public.stats
 *   WHERE app_id = :appId
 *     AND created_at >= :startAt::timestamptz
 *     AND created_at < :endExclusive::timestamptz
 *     AND action = ANY(:actions::public.stats_action[])
 * )
 * SELECT
 *   action::text AS action,
 *   count(*)::integer AS events,
 *   count(DISTINCT device_id)::integer AS devices,
 *   percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p50_ms,
 *   percentile_cont(0.9) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p90_ms,
 *   percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p99_ms
 * FROM filtered
 * GROUP BY action
 * ORDER BY events DESC, action ASC
 * ```
 */
export const getNativeObserveActionStats = reylo.definePostgresQuery({
  sql: "WITH filtered AS (\n  SELECT\n    to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    action,\n    COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,\n    device_id,\n    CASE\n      WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision\n      WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS duration_ms\n  FROM public.stats\n  WHERE app_id = :appId\n    AND created_at >= :startAt::timestamptz\n    AND created_at < :endExclusive::timestamptz\n    AND action = ANY(:actions::public.stats_action[])\n)\nSELECT\n  action::text AS action,\n  count(*)::integer AS events,\n  count(DISTINCT device_id)::integer AS devices,\n  percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p50_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p90_ms,\n  percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p99_ms\nFROM filtered\nGROUP BY action\nORDER BY events DESC, action ASC\n",
  params: ["appId","startAt","endExclusive","actions"],
  cardinality: "many",
  readOnly: true,
  text: "WITH filtered AS (\n  SELECT\n    to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    action,\n    COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,\n    device_id,\n    CASE\n      WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision\n      WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS duration_ms\n  FROM public.stats\n  WHERE app_id = $1\n    AND created_at >= $2::timestamptz\n    AND created_at < $3::timestamptz\n    AND action = ANY($4::public.stats_action[])\n)\nSELECT\n  action::text AS action,\n  count(*)::integer AS events,\n  count(DISTINCT device_id)::integer AS devices,\n  percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p50_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p90_ms,\n  percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p99_ms\nFROM filtered\nGROUP BY action\nORDER BY events DESC, action ASC",
  order: ["appId","startAt","endExclusive","actions"],
  marks: [[568,570],[593,595],[630,632],[667,669]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusive":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false}},
  columns: [["action","text"],["events","int"],["devices","int"],["p50_ms","float"],["p90_ms","float"],["p99_ms","float"]],
  readers: { float: reylo.readNumber, int: reylo.readNumber },
  row: (v) => ({ "action": v[0], "events": v[1], "devices": v[2], "p50_ms": v[3], "p90_ms": v[4], "p99_ms": v[5] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/queries/stats/get_native_observe_action_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; startAt: string; endExclusive: string; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] }, { action: string; events: number; devices: number; p50_ms: number | null; p90_ms: number | null; p99_ms: number | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getNativeObserveActionStats.StandardQuery;
};
export declare namespace getNativeObserveActionStats {
  type Params = { appId: string; startAt: string; endExclusive: string; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] };
  type Row = { action: string; events: number; devices: number; p50_ms: number | null; p90_ms: number | null; p99_ms: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "action"; decode(value: string): string }, { readonly name: "events"; decode(value: string): number }, { readonly name: "devices"; decode(value: string): number }, { readonly name: "p50_ms"; decode(value: string): number }, { readonly name: "p90_ms"; decode(value: string): number }, { readonly name: "p99_ms"; decode(value: string): number }] } }
}

/**
 * ```sql
 * WITH filtered AS (
 *   SELECT
 *     to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
 *     action,
 *     COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,
 *     device_id,
 *     CASE
 *       WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision
 *       WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision
 *       ELSE NULL
 *     END AS duration_ms
 *   FROM public.stats
 *   WHERE app_id = :appId
 *     AND created_at >= :startAt::timestamptz
 *     AND created_at < :endExclusive::timestamptz
 *     AND action = ANY(:actions::public.stats_action[])
 * )
 * SELECT
 *   day,
 *   action::text AS action,
 *   count(*)::integer AS events,
 *   count(DISTINCT device_id)::integer AS devices,
 *   percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p50_ms,
 *   percentile_cont(0.9) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p90_ms,
 *   percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p99_ms
 * FROM filtered
 * GROUP BY day, action
 * ORDER BY day ASC, action ASC
 * ```
 */
export const getNativeObserveDailyStats = reylo.definePostgresQuery({
  sql: "WITH filtered AS (\n  SELECT\n    to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    action,\n    COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,\n    device_id,\n    CASE\n      WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision\n      WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS duration_ms\n  FROM public.stats\n  WHERE app_id = :appId\n    AND created_at >= :startAt::timestamptz\n    AND created_at < :endExclusive::timestamptz\n    AND action = ANY(:actions::public.stats_action[])\n)\nSELECT\n  day,\n  action::text AS action,\n  count(*)::integer AS events,\n  count(DISTINCT device_id)::integer AS devices,\n  percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p50_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p90_ms,\n  percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p99_ms\nFROM filtered\nGROUP BY day, action\nORDER BY day ASC, action ASC\n",
  params: ["appId","startAt","endExclusive","actions"],
  cardinality: "many",
  readOnly: true,
  text: "WITH filtered AS (\n  SELECT\n    to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    action,\n    COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,\n    device_id,\n    CASE\n      WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision\n      WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS duration_ms\n  FROM public.stats\n  WHERE app_id = $1\n    AND created_at >= $2::timestamptz\n    AND created_at < $3::timestamptz\n    AND action = ANY($4::public.stats_action[])\n)\nSELECT\n  day,\n  action::text AS action,\n  count(*)::integer AS events,\n  count(DISTINCT device_id)::integer AS devices,\n  percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p50_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p90_ms,\n  percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p99_ms\nFROM filtered\nGROUP BY day, action\nORDER BY day ASC, action ASC",
  order: ["appId","startAt","endExclusive","actions"],
  marks: [[568,570],[593,595],[630,632],[667,669]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusive":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false}},
  columns: [["day","text"],["action","text"],["events","int"],["devices","int"],["p50_ms","float"],["p90_ms","float"],["p99_ms","float"]],
  readers: { float: reylo.readNumber, int: reylo.readNumber },
  row: (v) => ({ "day": v[0], "action": v[1], "events": v[2], "devices": v[3], "p50_ms": v[4], "p90_ms": v[5], "p99_ms": v[6] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/queries/stats/get_native_observe_daily_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; startAt: string; endExclusive: string; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] }, { day: string | null; action: string; events: number; devices: number; p50_ms: number | null; p90_ms: number | null; p99_ms: number | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getNativeObserveDailyStats.StandardQuery;
};
export declare namespace getNativeObserveDailyStats {
  type Params = { appId: string; startAt: string; endExclusive: string; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] };
  type Row = { day: string | null; action: string; events: number; devices: number; p50_ms: number | null; p90_ms: number | null; p99_ms: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "day"; decode(value: string): string }, { readonly name: "action"; decode(value: string): string }, { readonly name: "events"; decode(value: string): number }, { readonly name: "devices"; decode(value: string): number }, { readonly name: "p50_ms"; decode(value: string): number }, { readonly name: "p90_ms"; decode(value: string): number }, { readonly name: "p99_ms"; decode(value: string): number }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :issueActions::public.stats_action[] AS issue_actions
 * ),
 * filtered AS (
 *   SELECT
 *     to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
 *     action,
 *     COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,
 *     device_id,
 *     CASE
 *       WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision
 *       WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision
 *       ELSE NULL
 *     END AS duration_ms
 *   FROM public.stats
 *   WHERE app_id = :appId
 *     AND created_at >= :startAt::timestamptz
 *     AND created_at < :endExclusive::timestamptz
 *     AND action = ANY(:actions::public.stats_action[])
 * )
 * SELECT
 *   count(*)::integer AS events,
 *   count(DISTINCT filtered.device_id)::integer AS devices,
 *   count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,
 *   count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,
 *   count(*) FILTER (WHERE filtered.action = 'app_launch_timeout'::public.stats_action)::integer AS launch_timeout_count,
 *   percentile_cont(0.5) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p50_ms,
 *   percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,
 *   percentile_cont(0.5) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p50_ms,
 *   percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms
 * FROM filtered
 * CROSS JOIN input
 * ```
 */
export const getNativeObserveOverviewStats = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :issueActions::public.stats_action[] AS issue_actions\n),\nfiltered AS (\n  SELECT\n    to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    action,\n    COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,\n    device_id,\n    CASE\n      WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision\n      WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS duration_ms\n  FROM public.stats\n  WHERE app_id = :appId\n    AND created_at >= :startAt::timestamptz\n    AND created_at < :endExclusive::timestamptz\n    AND action = ANY(:actions::public.stats_action[])\n)\nSELECT\n  count(*)::integer AS events,\n  count(DISTINCT filtered.device_id)::integer AS devices,\n  count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,\n  count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,\n  count(*) FILTER (WHERE filtered.action = 'app_launch_timeout'::public.stats_action)::integer AS launch_timeout_count,\n  percentile_cont(0.5) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p50_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,\n  percentile_cont(0.5) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p50_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms\nFROM filtered\nCROSS JOIN input\n",
  params: ["issueActions","appId","startAt","endExclusive","actions"],
  cardinality: "one",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::public.stats_action[] AS issue_actions\n),\nfiltered AS (\n  SELECT\n    to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    action,\n    COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,\n    device_id,\n    CASE\n      WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision\n      WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS duration_ms\n  FROM public.stats\n  WHERE app_id = $2\n    AND created_at >= $3::timestamptz\n    AND created_at < $4::timestamptz\n    AND action = ANY($5::public.stats_action[])\n)\nSELECT\n  count(*)::integer AS events,\n  count(DISTINCT filtered.device_id)::integer AS devices,\n  count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,\n  count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,\n  count(*) FILTER (WHERE filtered.action = 'app_launch_timeout'::public.stats_action)::integer AS launch_timeout_count,\n  percentile_cont(0.5) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p50_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,\n  percentile_cont(0.5) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p50_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms\nFROM filtered\nCROSS JOIN input",
  order: ["issueActions","appId","startAt","endExclusive","actions"],
  marks: [[25,27],[634,636],[659,661],[696,698],[733,735]],
  inputs: {"issueActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusive":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false}},
  columns: [["events","int"],["devices","int"],["issue_count","int"],["affected_devices","int"],["launch_timeout_count","int"],["launch_p50_ms","float"],["launch_p90_ms","float"],["webview_load_p50_ms","float"],["webview_load_p90_ms","float"]],
  readers: { float: reylo.readNumber, int: reylo.readNumber },
  row: (v) => ({ "events": v[0], "devices": v[1], "issue_count": v[2], "affected_devices": v[3], "launch_timeout_count": v[4], "launch_p50_ms": v[5], "launch_p90_ms": v[6], "webview_load_p50_ms": v[7], "webview_load_p90_ms": v[8] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/queries/stats/get_native_observe_overview_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ issueActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; appId: string; startAt: string; endExclusive: string; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] }, { events: number; devices: number; issue_count: number; affected_devices: number; launch_timeout_count: number; launch_p50_ms: number | null; launch_p90_ms: number | null; webview_load_p50_ms: number | null; webview_load_p90_ms: number | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getNativeObserveOverviewStats.StandardQuery;
};
export declare namespace getNativeObserveOverviewStats {
  type Params = { issueActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; appId: string; startAt: string; endExclusive: string; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] };
  type Row = { events: number; devices: number; issue_count: number; affected_devices: number; launch_timeout_count: number; launch_p50_ms: number | null; launch_p90_ms: number | null; webview_load_p50_ms: number | null; webview_load_p90_ms: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "events"; decode(value: string): number }, { readonly name: "devices"; decode(value: string): number }, { readonly name: "issue_count"; decode(value: string): number }, { readonly name: "affected_devices"; decode(value: string): number }, { readonly name: "launch_timeout_count"; decode(value: string): number }, { readonly name: "launch_p50_ms"; decode(value: string): number }, { readonly name: "launch_p90_ms"; decode(value: string): number }, { readonly name: "webview_load_p50_ms"; decode(value: string): number }, { readonly name: "webview_load_p90_ms"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT
 *   COALESCE(NULLIF(plugin_version, ''), 'unknown') AS plugin_version,
 *   count(*)::integer AS devices,
 *   sum(count(*)) OVER ()::integer AS total_devices
 * FROM public.devices
 * WHERE app_id = :appId
 *   AND is_prod IS TRUE
 *   AND is_emulator IS NOT TRUE
 * GROUP BY COALESCE(NULLIF(plugin_version, ''), 'unknown')
 * ORDER BY devices DESC, plugin_version ASC
 * LIMIT 12
 * ```
 */
export const getNativeObservePluginVersions = reylo.definePostgresQuery({
  sql: "SELECT\n  COALESCE(NULLIF(plugin_version, ''), 'unknown') AS plugin_version,\n  count(*)::integer AS devices,\n  sum(count(*)) OVER ()::integer AS total_devices\nFROM public.devices\nWHERE app_id = :appId\n  AND is_prod IS TRUE\n  AND is_emulator IS NOT TRUE\nGROUP BY COALESCE(NULLIF(plugin_version, ''), 'unknown')\nORDER BY devices DESC, plugin_version ASC\nLIMIT 12\n",
  params: ["appId"],
  cardinality: "many",
  text: "SELECT\n  COALESCE(NULLIF(plugin_version, ''), 'unknown') AS plugin_version,\n  count(*)::integer AS devices,\n  sum(count(*)) OVER ()::integer AS total_devices\nFROM public.devices\nWHERE app_id = $1\n  AND is_prod IS TRUE\n  AND is_emulator IS NOT TRUE\nGROUP BY COALESCE(NULLIF(plugin_version, ''), 'unknown')\nORDER BY devices DESC, plugin_version ASC\nLIMIT 12",
  order: ["appId"],
  marks: [[193,195]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["plugin_version","text"],["devices","int"],["total_devices","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "plugin_version": v[0], "devices": v[1], "total_devices": v[2] }),
  source: "supabase/functions/_backend/private/queries/stats/get_native_observe_plugin_versions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { plugin_version: string; devices: number; total_devices: number }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getNativeObservePluginVersions.StandardQuery;
};
export declare namespace getNativeObservePluginVersions {
  type Params = { appId: string };
  type Row = { plugin_version: string; devices: number; total_devices: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "plugin_version"; decode(value: string): string }, { readonly name: "devices"; decode(value: string): number }, { readonly name: "total_devices"; decode(value: string): number }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :issueActions::public.stats_action[] AS issue_actions
 * ),
 * filtered AS (
 *   SELECT
 *     to_char(date_trunc('day', stats.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
 *     stats.action,
 *     COALESCE(NULLIF(stats.version_name, ''), 'unknown') AS version_name,
 *     COALESCE(NULLIF(devices.platform::text, ''), 'unknown') AS platform,
 *     COALESCE(NULLIF(devices.default_channel, ''), 'unknown') AS channel_name,
 *     stats.device_id,
 *     CASE
 *       WHEN stats.metadata ? 'duration_ms' AND stats.metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$' THEN (stats.metadata ->> 'duration_ms')::double precision
 *       WHEN stats.metadata ? 'duration' AND stats.metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$' THEN (stats.metadata ->> 'duration')::double precision
 *       ELSE NULL
 *     END AS duration_ms
 *   FROM public.stats
 *   LEFT JOIN public.devices
 *     ON devices.app_id = stats.app_id
 *     AND devices.device_id = stats.device_id
 *   WHERE stats.app_id = :appId
 *     AND stats.created_at >= :startAt::timestamptz
 *     AND stats.created_at < :endExclusive::timestamptz
 *     AND stats.action = ANY(:actions::public.stats_action[])
 * )
 * SELECT
 *   filtered.version_name,
 *   filtered.platform,
 *   filtered.channel_name,
 *   count(*)::integer AS events,
 *   count(DISTINCT filtered.device_id)::integer AS devices,
 *   count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,
 *   count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,
 *   percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,
 *   percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms
 * FROM filtered
 * CROSS JOIN input
 * GROUP BY filtered.version_name, filtered.platform, filtered.channel_name
 * ORDER BY events DESC, filtered.version_name ASC, filtered.platform ASC, filtered.channel_name ASC
 * LIMIT 36
 * ```
 */
export const getNativeObserveVersionPlatformChannelStats = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :issueActions::public.stats_action[] AS issue_actions\n),\nfiltered AS (\n  SELECT\n    to_char(date_trunc('day', stats.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    stats.action,\n    COALESCE(NULLIF(stats.version_name, ''), 'unknown') AS version_name,\n    COALESCE(NULLIF(devices.platform::text, ''), 'unknown') AS platform,\n    COALESCE(NULLIF(devices.default_channel, ''), 'unknown') AS channel_name,\n    stats.device_id,\n    CASE\n      WHEN stats.metadata ? 'duration_ms' AND stats.metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (stats.metadata ->> 'duration_ms')::double precision\n      WHEN stats.metadata ? 'duration' AND stats.metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (stats.metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS duration_ms\n  FROM public.stats\n  LEFT JOIN public.devices\n    ON devices.app_id = stats.app_id\n    AND devices.device_id = stats.device_id\n  WHERE stats.app_id = :appId\n    AND stats.created_at >= :startAt::timestamptz\n    AND stats.created_at < :endExclusive::timestamptz\n    AND stats.action = ANY(:actions::public.stats_action[])\n)\nSELECT\n  filtered.version_name,\n  filtered.platform,\n  filtered.channel_name,\n  count(*)::integer AS events,\n  count(DISTINCT filtered.device_id)::integer AS devices,\n  count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,\n  count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms\nFROM filtered\nCROSS JOIN input\nGROUP BY filtered.version_name, filtered.platform, filtered.channel_name\nORDER BY events DESC, filtered.version_name ASC, filtered.platform ASC, filtered.channel_name ASC\nLIMIT 36\n",
  params: ["issueActions","appId","startAt","endExclusive","actions"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT $1::public.stats_action[] AS issue_actions\n),\nfiltered AS (\n  SELECT\n    to_char(date_trunc('day', stats.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    stats.action,\n    COALESCE(NULLIF(stats.version_name, ''), 'unknown') AS version_name,\n    COALESCE(NULLIF(devices.platform::text, ''), 'unknown') AS platform,\n    COALESCE(NULLIF(devices.default_channel, ''), 'unknown') AS channel_name,\n    stats.device_id,\n    CASE\n      WHEN stats.metadata ? 'duration_ms' AND stats.metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (stats.metadata ->> 'duration_ms')::double precision\n      WHEN stats.metadata ? 'duration' AND stats.metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (stats.metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS duration_ms\n  FROM public.stats\n  LEFT JOIN public.devices\n    ON devices.app_id = stats.app_id\n    AND devices.device_id = stats.device_id\n  WHERE stats.app_id = $2\n    AND stats.created_at >= $3::timestamptz\n    AND stats.created_at < $4::timestamptz\n    AND stats.action = ANY($5::public.stats_action[])\n)\nSELECT\n  filtered.version_name,\n  filtered.platform,\n  filtered.channel_name,\n  count(*)::integer AS events,\n  count(DISTINCT filtered.device_id)::integer AS devices,\n  count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,\n  count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms\nFROM filtered\nCROSS JOIN input\nGROUP BY filtered.version_name, filtered.platform, filtered.channel_name\nORDER BY events DESC, filtered.version_name ASC, filtered.platform ASC, filtered.channel_name ASC\nLIMIT 36",
  order: ["issueActions","appId","startAt","endExclusive","actions"],
  marks: [[25,27],[959,961],[990,992],[1033,1035],[1076,1078]],
  inputs: {"issueActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusive":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false}},
  columns: [["version_name","text"],["platform","text"],["channel_name","text"],["events","int"],["devices","int"],["issue_count","int"],["affected_devices","int"],["launch_p90_ms","float"],["webview_load_p90_ms","float"]],
  readers: { float: reylo.readNumber, int: reylo.readNumber },
  row: (v) => ({ "version_name": v[0], "platform": v[1], "channel_name": v[2], "events": v[3], "devices": v[4], "issue_count": v[5], "affected_devices": v[6], "launch_p90_ms": v[7], "webview_load_p90_ms": v[8] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["version_name","platform","channel_name"],
  source: "supabase/functions/_backend/private/queries/stats/get_native_observe_version_platform_channel_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ issueActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; appId: string; startAt: string; endExclusive: string; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] }, { version_name: string; platform: string; channel_name: string; events: number; devices: number; issue_count: number; affected_devices: number; launch_p90_ms: number | null; webview_load_p90_ms: number | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getNativeObserveVersionPlatformChannelStats.StandardQuery;
};
export declare namespace getNativeObserveVersionPlatformChannelStats {
  type Params = { issueActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; appId: string; startAt: string; endExclusive: string; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] };
  type Row = { version_name: string; platform: string; channel_name: string; events: number; devices: number; issue_count: number; affected_devices: number; launch_p90_ms: number | null; webview_load_p90_ms: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_name"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): string }, { readonly name: "channel_name"; decode(value: string): string }, { readonly name: "events"; decode(value: string): number }, { readonly name: "devices"; decode(value: string): number }, { readonly name: "issue_count"; decode(value: string): number }, { readonly name: "affected_devices"; decode(value: string): number }, { readonly name: "launch_p90_ms"; decode(value: string): number }, { readonly name: "webview_load_p90_ms"; decode(value: string): number }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :issueActions::public.stats_action[] AS issue_actions
 * ),
 * filtered AS (
 *   SELECT
 *     to_char(date_trunc('day', stats.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
 *     stats.action,
 *     COALESCE(NULLIF(stats.version_name, ''), 'unknown') AS version_name,
 *     COALESCE(NULLIF(devices.platform::text, ''), 'unknown') AS platform,
 *     COALESCE(NULLIF(devices.default_channel, ''), 'unknown') AS channel_name,
 *     stats.device_id,
 *     CASE
 *       WHEN stats.metadata ? 'duration_ms' AND stats.metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$' THEN (stats.metadata ->> 'duration_ms')::double precision
 *       WHEN stats.metadata ? 'duration' AND stats.metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$' THEN (stats.metadata ->> 'duration')::double precision
 *       ELSE NULL
 *     END AS duration_ms
 *   FROM public.stats
 *   LEFT JOIN public.devices
 *     ON devices.app_id = stats.app_id
 *     AND devices.device_id = stats.device_id
 *   WHERE stats.app_id = :appId
 *     AND stats.created_at >= :startAt::timestamptz
 *     AND stats.created_at < :endExclusive::timestamptz
 *     AND stats.action = ANY(:actions::public.stats_action[])
 * )
 * SELECT
 *   filtered.version_name,
 *   filtered.platform,
 *   NULL::text AS channel_name,
 *   count(*)::integer AS events,
 *   count(DISTINCT filtered.device_id)::integer AS devices,
 *   count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,
 *   count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,
 *   percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,
 *   percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms
 * FROM filtered
 * CROSS JOIN input
 * GROUP BY filtered.version_name, filtered.platform
 * ORDER BY events DESC, filtered.version_name ASC, filtered.platform ASC
 * LIMIT 36
 * ```
 */
export const getNativeObserveVersionPlatformStats = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :issueActions::public.stats_action[] AS issue_actions\n),\nfiltered AS (\n  SELECT\n    to_char(date_trunc('day', stats.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    stats.action,\n    COALESCE(NULLIF(stats.version_name, ''), 'unknown') AS version_name,\n    COALESCE(NULLIF(devices.platform::text, ''), 'unknown') AS platform,\n    COALESCE(NULLIF(devices.default_channel, ''), 'unknown') AS channel_name,\n    stats.device_id,\n    CASE\n      WHEN stats.metadata ? 'duration_ms' AND stats.metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (stats.metadata ->> 'duration_ms')::double precision\n      WHEN stats.metadata ? 'duration' AND stats.metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (stats.metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS duration_ms\n  FROM public.stats\n  LEFT JOIN public.devices\n    ON devices.app_id = stats.app_id\n    AND devices.device_id = stats.device_id\n  WHERE stats.app_id = :appId\n    AND stats.created_at >= :startAt::timestamptz\n    AND stats.created_at < :endExclusive::timestamptz\n    AND stats.action = ANY(:actions::public.stats_action[])\n)\nSELECT\n  filtered.version_name,\n  filtered.platform,\n  NULL::text AS channel_name,\n  count(*)::integer AS events,\n  count(DISTINCT filtered.device_id)::integer AS devices,\n  count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,\n  count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms\nFROM filtered\nCROSS JOIN input\nGROUP BY filtered.version_name, filtered.platform\nORDER BY events DESC, filtered.version_name ASC, filtered.platform ASC\nLIMIT 36\n",
  params: ["issueActions","appId","startAt","endExclusive","actions"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT $1::public.stats_action[] AS issue_actions\n),\nfiltered AS (\n  SELECT\n    to_char(date_trunc('day', stats.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    stats.action,\n    COALESCE(NULLIF(stats.version_name, ''), 'unknown') AS version_name,\n    COALESCE(NULLIF(devices.platform::text, ''), 'unknown') AS platform,\n    COALESCE(NULLIF(devices.default_channel, ''), 'unknown') AS channel_name,\n    stats.device_id,\n    CASE\n      WHEN stats.metadata ? 'duration_ms' AND stats.metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (stats.metadata ->> 'duration_ms')::double precision\n      WHEN stats.metadata ? 'duration' AND stats.metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (stats.metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS duration_ms\n  FROM public.stats\n  LEFT JOIN public.devices\n    ON devices.app_id = stats.app_id\n    AND devices.device_id = stats.device_id\n  WHERE stats.app_id = $2\n    AND stats.created_at >= $3::timestamptz\n    AND stats.created_at < $4::timestamptz\n    AND stats.action = ANY($5::public.stats_action[])\n)\nSELECT\n  filtered.version_name,\n  filtered.platform,\n  NULL::text AS channel_name,\n  count(*)::integer AS events,\n  count(DISTINCT filtered.device_id)::integer AS devices,\n  count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,\n  count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms\nFROM filtered\nCROSS JOIN input\nGROUP BY filtered.version_name, filtered.platform\nORDER BY events DESC, filtered.version_name ASC, filtered.platform ASC\nLIMIT 36",
  order: ["issueActions","appId","startAt","endExclusive","actions"],
  marks: [[25,27],[959,961],[990,992],[1033,1035],[1076,1078]],
  inputs: {"issueActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusive":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false}},
  columns: [["version_name","text"],["platform","text"],["channel_name","text"],["events","int"],["devices","int"],["issue_count","int"],["affected_devices","int"],["launch_p90_ms","float"],["webview_load_p90_ms","float"]],
  readers: { float: reylo.readNumber, int: reylo.readNumber },
  row: (v) => ({ "version_name": v[0], "platform": v[1], "channel_name": v[2], "events": v[3], "devices": v[4], "issue_count": v[5], "affected_devices": v[6], "launch_p90_ms": v[7], "webview_load_p90_ms": v[8] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["version_name","platform"],
  source: "supabase/functions/_backend/private/queries/stats/get_native_observe_version_platform_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ issueActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; appId: string; startAt: string; endExclusive: string; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] }, { version_name: string; platform: string; channel_name: string | null; events: number; devices: number; issue_count: number; affected_devices: number; launch_p90_ms: number | null; webview_load_p90_ms: number | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getNativeObserveVersionPlatformStats.StandardQuery;
};
export declare namespace getNativeObserveVersionPlatformStats {
  type Params = { issueActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; appId: string; startAt: string; endExclusive: string; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] };
  type Row = { version_name: string; platform: string; channel_name: string | null; events: number; devices: number; issue_count: number; affected_devices: number; launch_p90_ms: number | null; webview_load_p90_ms: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_name"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): string }, { readonly name: "channel_name"; decode(value: string): string }, { readonly name: "events"; decode(value: string): number }, { readonly name: "devices"; decode(value: string): number }, { readonly name: "issue_count"; decode(value: string): number }, { readonly name: "affected_devices"; decode(value: string): number }, { readonly name: "launch_p90_ms"; decode(value: string): number }, { readonly name: "webview_load_p90_ms"; decode(value: string): number }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :issueActions::public.stats_action[] AS issue_actions
 * ),
 * filtered AS (
 *   SELECT
 *     to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
 *     action,
 *     COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,
 *     device_id,
 *     CASE
 *       WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision
 *       WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision
 *       ELSE NULL
 *     END AS duration_ms
 *   FROM public.stats
 *   WHERE app_id = :appId
 *     AND created_at >= :startAt::timestamptz
 *     AND created_at < :endExclusive::timestamptz
 *     AND action = ANY(:actions::public.stats_action[])
 * )
 * SELECT
 *   filtered.version_name,
 *   NULL::text AS platform,
 *   NULL::text AS channel_name,
 *   count(*)::integer AS events,
 *   count(DISTINCT filtered.device_id)::integer AS devices,
 *   count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,
 *   count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,
 *   percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,
 *   percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms
 * FROM filtered
 * CROSS JOIN input
 * GROUP BY filtered.version_name
 * ORDER BY events DESC, filtered.version_name ASC
 * LIMIT 12
 * ```
 */
export const getNativeObserveVersionStats = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :issueActions::public.stats_action[] AS issue_actions\n),\nfiltered AS (\n  SELECT\n    to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    action,\n    COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,\n    device_id,\n    CASE\n      WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision\n      WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS duration_ms\n  FROM public.stats\n  WHERE app_id = :appId\n    AND created_at >= :startAt::timestamptz\n    AND created_at < :endExclusive::timestamptz\n    AND action = ANY(:actions::public.stats_action[])\n)\nSELECT\n  filtered.version_name,\n  NULL::text AS platform,\n  NULL::text AS channel_name,\n  count(*)::integer AS events,\n  count(DISTINCT filtered.device_id)::integer AS devices,\n  count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,\n  count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms\nFROM filtered\nCROSS JOIN input\nGROUP BY filtered.version_name\nORDER BY events DESC, filtered.version_name ASC\nLIMIT 12\n",
  params: ["issueActions","appId","startAt","endExclusive","actions"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::public.stats_action[] AS issue_actions\n),\nfiltered AS (\n  SELECT\n    to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    action,\n    COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,\n    device_id,\n    CASE\n      WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision\n      WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS duration_ms\n  FROM public.stats\n  WHERE app_id = $2\n    AND created_at >= $3::timestamptz\n    AND created_at < $4::timestamptz\n    AND action = ANY($5::public.stats_action[])\n)\nSELECT\n  filtered.version_name,\n  NULL::text AS platform,\n  NULL::text AS channel_name,\n  count(*)::integer AS events,\n  count(DISTINCT filtered.device_id)::integer AS devices,\n  count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,\n  count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,\n  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms\nFROM filtered\nCROSS JOIN input\nGROUP BY filtered.version_name\nORDER BY events DESC, filtered.version_name ASC\nLIMIT 12",
  order: ["issueActions","appId","startAt","endExclusive","actions"],
  marks: [[25,27],[634,636],[659,661],[696,698],[733,735]],
  inputs: {"issueActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusive":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"actions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false}},
  columns: [["version_name","text"],["platform","text"],["channel_name","text"],["events","int"],["devices","int"],["issue_count","int"],["affected_devices","int"],["launch_p90_ms","float"],["webview_load_p90_ms","float"]],
  readers: { float: reylo.readNumber, int: reylo.readNumber },
  row: (v) => ({ "version_name": v[0], "platform": v[1], "channel_name": v[2], "events": v[3], "devices": v[4], "issue_count": v[5], "affected_devices": v[6], "launch_p90_ms": v[7], "webview_load_p90_ms": v[8] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["version_name"],
  source: "supabase/functions/_backend/private/queries/stats/get_native_observe_version_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ issueActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; appId: string; startAt: string; endExclusive: string; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] }, { version_name: string; platform: string | null; channel_name: string | null; events: number; devices: number; issue_count: number; affected_devices: number; launch_p90_ms: number | null; webview_load_p90_ms: number | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getNativeObserveVersionStats.StandardQuery;
};
export declare namespace getNativeObserveVersionStats {
  type Params = { issueActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; appId: string; startAt: string; endExclusive: string; actions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] };
  type Row = { version_name: string; platform: string | null; channel_name: string | null; events: number; devices: number; issue_count: number; affected_devices: number; launch_p90_ms: number | null; webview_load_p90_ms: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_name"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): string }, { readonly name: "channel_name"; decode(value: string): string }, { readonly name: "events"; decode(value: string): number }, { readonly name: "devices"; decode(value: string): number }, { readonly name: "issue_count"; decode(value: string): number }, { readonly name: "affected_devices"; decode(value: string): number }, { readonly name: "launch_p90_ms"; decode(value: string): number }, { readonly name: "webview_load_p90_ms"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT
 *   o.created_at,
 *   o.has_usage_credits,
 *   o.created_by,
 *   (
 *     SELECT pg_catalog.to_json(s)
 *     FROM (
 *       SELECT
 *         si.created_at AS provisioned_at,
 *         si.status,
 *         si.trial_at,
 *         si.paid_at,
 *         si.canceled_at,
 *         si.subscription_id
 *       FROM public.stripe_info si
 *       WHERE si.customer_id = o.customer_id
 *     ) s
 *   ) AS stripe_info
 * FROM public.orgs o
 * WHERE o.id = :orgId::uuid
 * ```
 */
export const getOnboardingBillingSummary = reylo.definePostgresQuery({
  sql: "SELECT\n  o.created_at,\n  o.has_usage_credits,\n  o.created_by,\n  (\n    SELECT pg_catalog.to_json(s)\n    FROM (\n      SELECT\n        si.created_at AS provisioned_at,\n        si.status,\n        si.trial_at,\n        si.paid_at,\n        si.canceled_at,\n        si.subscription_id\n      FROM public.stripe_info si\n      WHERE si.customer_id = o.customer_id\n    ) s\n  ) AS stripe_info\nFROM public.orgs o\nWHERE o.id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT\n  o.created_at,\n  o.has_usage_credits,\n  o.created_by,\n  (\n    SELECT pg_catalog.to_json(s)\n    FROM (\n      SELECT\n        si.created_at AS provisioned_at,\n        si.status,\n        si.trial_at,\n        si.paid_at,\n        si.canceled_at,\n        si.subscription_id\n      FROM public.stripe_info si\n      WHERE si.customer_id = o.customer_id\n    ) s\n  ) AS stripe_info\nFROM public.orgs o\nWHERE o.id = $1::uuid",
  order: ["orgId"],
  marks: [[410,412]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["has_usage_credits","bool"],["created_by","text"],["stripe_info","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "has_usage_credits": v[1], "created_by": v[2], "stripe_info": v[3] }),
  source: "supabase/functions/_backend/private/queries/onboarding/get_onboarding_billing_summary.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, {
  created_at: string | null;
  /** True only with positive, unexpired usage credits. */
  has_usage_credits: boolean;
  created_by: string;
  stripe_info: { provisioned_at: string; status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null; trial_at: string; paid_at: string | null; canceled_at: string | null; subscription_id: string | null } | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOnboardingBillingSummary.StandardQuery;
};
export declare namespace getOnboardingBillingSummary {
  type Params = { orgId: string };
  type Row = {
    created_at: string | null;
    /** True only with positive, unexpired usage credits. */
    has_usage_credits: boolean;
    created_by: string;
    stripe_info: { provisioned_at: string; status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null; trial_at: string; paid_at: string | null; canceled_at: string | null; subscription_id: string | null } | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "created_at"; decode(value: string): string }, { readonly name: "has_usage_credits"; decode(value: string): boolean }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "stripe_info"; decode(value: string): { provisioned_at: string; status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null; trial_at: string; paid_at: string | null; canceled_at: string | null; subscription_id: string | null } }] } }
}

/**
 * ```sql
 * SELECT customer_id, management_email, created_by, name
 * FROM public.orgs
 * WHERE id = :orgId::uuid
 * ```
 */
export const getOrgBillingEmailInfo = reylo.definePostgresQuery({
  sql: "SELECT customer_id, management_email, created_by, name\nFROM public.orgs\nWHERE id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT customer_id, management_email, created_by, name\nFROM public.orgs\nWHERE id = $1::uuid",
  order: ["orgId"],
  marks: [[83,85]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["customer_id","text"],["management_email","text"],["created_by","text"],["name","text"]],
  row: (v) => ({ "customer_id": v[0], "management_email": v[1], "created_by": v[2], "name": v[3] }),
  source: "supabase/functions/_backend/private/queries/billing/get_org_billing_email_info.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { customer_id: string | null; management_email: string; created_by: string; name: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgBillingEmailInfo.StandardQuery;
};
export declare namespace getOrgBillingEmailInfo {
  type Params = { orgId: string };
  type Row = { customer_id: string | null; management_email: string; created_by: string; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }, { readonly name: "management_email"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.get_organization_cli_warnings(
 *   orgid => :orgId::uuid,
 *   cli_version => :cliVersion
 * ) AS value
 * ```
 */
export const getOrgCliWarnings = reylo.definePostgresQuery({
  sql: "SELECT public.get_organization_cli_warnings(\n  orgid => :orgId::uuid,\n  cli_version => :cliVersion\n) AS value\n",
  params: ["orgId","cliVersion"],
  cardinality: "one",
  text: "SELECT public.get_organization_cli_warnings(\n  orgid => $1::uuid,\n  cli_version => $2\n) AS value",
  order: ["orgId","cliVersion"],
  marks: [[56,58],[83,85]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"cliVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["value","json[]"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "value": v[0] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/private/queries/cli/get_org_cli_warnings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; cliVersion: string }, { value: Json[] | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgCliWarnings.StandardQuery;
};
export declare namespace getOrgCliWarnings {
  type Params = { orgId: string; cliVersion: string };
  type Row = { value: Json[] | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "value"; decode(value: string): Json[] }] } }
}

/**
 * ```sql
 * SELECT provider_id
 * FROM public.org_custom_domains
 * WHERE org_id = :orgId::uuid
 * ```
 */
export const getOrgCustomDomainProvider = reylo.definePostgresQuery({
  sql: "SELECT provider_id\nFROM public.org_custom_domains\nWHERE org_id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT provider_id\nFROM public.org_custom_domains\nWHERE org_id = $1::uuid",
  order: ["orgId"],
  marks: [[65,67]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["provider_id","text"]],
  row: (v) => ({ "provider_id": v[0] }),
  source: "supabase/functions/_backend/private/queries/custom_domains/get_org_custom_domain_provider.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { provider_id: string | null }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getOrgCustomDomainProvider.StandardQuery;
};
export declare namespace getOrgCustomDomainProvider {
  type Params = { orgId: string };
  type Row = { provider_id: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "provider_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT customer_id
 * FROM public.orgs
 * WHERE id = :orgId::uuid
 * ```
 */
export const getOrgCustomerId = reylo.definePostgresQuery({
  sql: "SELECT customer_id\nFROM public.orgs\nWHERE id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT customer_id\nFROM public.orgs\nWHERE id = $1::uuid",
  order: ["orgId"],
  marks: [[47,49]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["customer_id","text"]],
  row: (v) => ({ "customer_id": v[0] }),
  source: "supabase/functions/_backend/private/queries/shared/get_org_customer_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { customer_id: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgCustomerId.StandardQuery;
};
export declare namespace getOrgCustomerId {
  type Params = { orgId: string };
  type Row = { customer_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :orgId::uuid AS org_id
 * )
 * SELECT
 *   (SELECT COUNT(*)::int FROM public.notification_campaigns WHERE owner_org = input.org_id) AS campaigns,
 *   (SELECT COUNT(*)::int FROM public.notification_provider_configs WHERE owner_org = input.org_id AND status = 'configured') AS configured_providers,
 *   COALESCE(
 *     (
 *       SELECT array_agg(app_id ORDER BY app_id)
 *       FROM public.apps
 *       WHERE owner_org = input.org_id
 *     ),
 *     '{}'::text[]
 *   ) AS app_ids
 * FROM input
 * ```
 */
export const getOrgNotificationOverview = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :orgId::uuid AS org_id\n)\nSELECT\n  (SELECT COUNT(*)::int FROM public.notification_campaigns WHERE owner_org = input.org_id) AS campaigns,\n  (SELECT COUNT(*)::int FROM public.notification_provider_configs WHERE owner_org = input.org_id AND status = 'configured') AS configured_providers,\n  COALESCE(\n    (\n      SELECT array_agg(app_id ORDER BY app_id)\n      FROM public.apps\n      WHERE owner_org = input.org_id\n    ),\n    '{}'::text[]\n  ) AS app_ids\nFROM input\n",
  params: ["orgId"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT $1::uuid AS org_id\n)\nSELECT\n  (SELECT COUNT(*)::int FROM public.notification_campaigns WHERE owner_org = input.org_id) AS campaigns,\n  (SELECT COUNT(*)::int FROM public.notification_provider_configs WHERE owner_org = input.org_id AND status = 'configured') AS configured_providers,\n  COALESCE(\n    (\n      SELECT array_agg(app_id ORDER BY app_id)\n      FROM public.apps\n      WHERE owner_org = input.org_id\n    ),\n    '{}'::text[]\n  ) AS app_ids\nFROM input",
  order: ["orgId"],
  marks: [[25,27]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["campaigns","int"],["configured_providers","int"],["app_ids","text[]"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "campaigns": v[0], "configured_providers": v[1], "app_ids": v[2] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/private/queries/stats/get_org_notification_overview.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { campaigns: number; configured_providers: number; app_ids: (string | null)[] }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgNotificationOverview.StandardQuery;
};
export declare namespace getOrgNotificationOverview {
  type Params = { orgId: string };
  type Row = { campaigns: number; configured_providers: number; app_ids: (string | null)[] };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "campaigns"; decode(value: string): number }, { readonly name: "configured_providers"; decode(value: string): number }, { readonly name: "app_ids"; decode(value: string): (string | null)[] }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.plans
 * WHERE name = :name
 * LIMIT 2
 * ```
 */
export const getPlanByName = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.plans\nWHERE name = :name\nLIMIT 2\n",
  params: ["name"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.plans\nWHERE name = $1\nLIMIT 2",
  order: ["name"],
  marks: [[40,42]],
  inputs: {"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["updated_at","timestamptz"],["name","text"],["description","text"],["price_m","int8"],["price_y","int8"],["stripe_id","text"],["id","text"],["price_m_id","text"],["price_y_id","text"],["storage","int8"],["bandwidth","int8"],["mau","int8"],["market_desc","text"],["build_time_unit","int8"],["credit_id","text"],["native_build_concurrency","int"],["stripe_id_us","text"],["price_m_id_us","text"],["price_y_id_us","text"],["credit_id_us","text"],["alt_price_m_ids","text[]"],["alt_price_y_ids","text[]"],["regional_price_ids","json"],["native_build_queue_priority","int"],["observe_events","int8"],["price_amounts","json"],["terminal_time_unit","int8"],["terminal_concurrency","int"],["terminal_max_session_minutes","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "updated_at": v[1], "name": v[2], "description": v[3], "price_m": v[4], "price_y": v[5], "stripe_id": v[6], "id": v[7], "price_m_id": v[8], "price_y_id": v[9], "storage": v[10], "bandwidth": v[11], "mau": v[12], "market_desc": v[13], "build_time_unit": v[14], "credit_id": v[15], "native_build_concurrency": v[16], "stripe_id_us": v[17], "price_m_id_us": v[18], "price_y_id_us": v[19], "credit_id_us": v[20], "alt_price_m_ids": v[21], "alt_price_y_ids": v[22], "regional_price_ids": v[23], "native_build_queue_priority": v[24], "observe_events": v[25], "price_amounts": v[26], "terminal_time_unit": v[27], "terminal_concurrency": v[28], "terminal_max_session_minutes": v[29] }),
  dimensions: reylo.arrayDimensions,
  key: ["stripe_id"],
  source: "supabase/functions/_backend/private/queries/credits/get_plan_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ name: string }, {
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
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getPlanByName.StandardQuery;
};
export declare namespace getPlanByName {
  type Params = { name: string };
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

/**
 * ```sql
 * WITH input AS (
 *   SELECT :productId::text AS product_id
 * )
 * SELECT p.*
 * FROM public.plans p
 * CROSS JOIN input
 * WHERE p.stripe_id = input.product_id
 *    OR p.stripe_id_us = input.product_id
 * LIMIT 2
 * ```
 *
 * Postgres reads every row of plans: no index serves its filter ((stripe_id)::text = :productId) OR ((stripe_id_us)::text = :productId).
 */
export const getPlanByStripeProductId = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :productId::text AS product_id\n)\nSELECT p.*\nFROM public.plans p\nCROSS JOIN input\nWHERE p.stripe_id = input.product_id\n   OR p.stripe_id_us = input.product_id\nLIMIT 2\n",
  params: ["productId"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text AS product_id\n)\nSELECT p.*\nFROM public.plans p\nCROSS JOIN input\nWHERE p.stripe_id = input.product_id\n   OR p.stripe_id_us = input.product_id\nLIMIT 2",
  order: ["productId"],
  marks: [[25,27]],
  inputs: {"productId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["updated_at","timestamptz"],["name","text"],["description","text"],["price_m","int8"],["price_y","int8"],["stripe_id","text"],["id","text"],["price_m_id","text"],["price_y_id","text"],["storage","int8"],["bandwidth","int8"],["mau","int8"],["market_desc","text"],["build_time_unit","int8"],["credit_id","text"],["native_build_concurrency","int"],["stripe_id_us","text"],["price_m_id_us","text"],["price_y_id_us","text"],["credit_id_us","text"],["alt_price_m_ids","text[]"],["alt_price_y_ids","text[]"],["regional_price_ids","json"],["native_build_queue_priority","int"],["observe_events","int8"],["price_amounts","json"],["terminal_time_unit","int8"],["terminal_concurrency","int"],["terminal_max_session_minutes","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "updated_at": v[1], "name": v[2], "description": v[3], "price_m": v[4], "price_y": v[5], "stripe_id": v[6], "id": v[7], "price_m_id": v[8], "price_y_id": v[9], "storage": v[10], "bandwidth": v[11], "mau": v[12], "market_desc": v[13], "build_time_unit": v[14], "credit_id": v[15], "native_build_concurrency": v[16], "stripe_id_us": v[17], "price_m_id_us": v[18], "price_y_id_us": v[19], "credit_id_us": v[20], "alt_price_m_ids": v[21], "alt_price_y_ids": v[22], "regional_price_ids": v[23], "native_build_queue_priority": v[24], "observe_events": v[25], "price_amounts": v[26], "terminal_time_unit": v[27], "terminal_concurrency": v[28], "terminal_max_session_minutes": v[29] }),
  dimensions: reylo.arrayDimensions,
  key: ["stripe_id"],
  source: "supabase/functions/_backend/private/queries/credits/get_plan_by_stripe_product_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ productId: string }, {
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
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getPlanByStripeProductId.StandardQuery;
};
export declare namespace getPlanByStripeProductId {
  type Params = { productId: string };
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

/**
 * ```sql
 * SELECT name, mau
 * FROM public.plans
 * WHERE stripe_id = :stripeId
 * ```
 */
export const getPlanNameAndMauByStripeId = reylo.definePostgresQuery({
  sql: "SELECT name, mau\nFROM public.plans\nWHERE stripe_id = :stripeId\n",
  params: ["stripeId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT name, mau\nFROM public.plans\nWHERE stripe_id = $1",
  order: ["stripeId"],
  marks: [[53,55]],
  inputs: {"stripeId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["name","text"],["mau","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "name": v[0], "mau": v[1] }),
  source: "supabase/functions/_backend/private/queries/billing/get_plan_name_and_mau_by_stripe_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ stripeId: string }, { name: string; mau: bigint }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getPlanNameAndMauByStripeId.StandardQuery;
};
export declare namespace getPlanNameAndMauByStripeId {
  type Params = { stripeId: string };
  type Row = { name: string; mau: bigint };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "mau"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT
 *   count(*) FILTER (WHERE d.last_set >= d.first_fail) AS recovered,
 *   count(*) FILTER (WHERE d.last_set IS NULL OR d.last_set < d.first_fail) AS stuck
 * FROM (
 *   SELECT
 *     s.device_id,
 *     min(date_trunc('second', s.created_at)) FILTER (WHERE s.action <> 'set') AS first_fail,
 *     max(date_trunc('second', s.created_at)) FILTER (WHERE s.action = 'set') AS last_set
 *   FROM public.stats s
 *   WHERE s.app_id = :appId
 *     AND s.version_name = :versionName
 *     AND s.created_at >= :startAt::timestamptz
 *     AND s.created_at < :endAt::timestamptz
 *     AND (
 *       s.action = 'set'
 *       OR (
 *         (s.action::text LIKE '%\_fail' OR s.action::text = ANY(:extraFailureActions::text[]))
 *         AND EXISTS (
 *           SELECT 1 FROM public.devices dv
 *           WHERE dv.app_id = s.app_id
 *             AND dv.device_id = s.device_id
 *             AND dv.default_channel = :channelName::text
 *         )
 *       )
 *     )
 *   GROUP BY s.device_id
 * ) d
 * WHERE d.first_fail IS NOT NULL
 * ```
 */
export const getReleaseLiveFailedDevices = reylo.definePostgresQuery({
  sql: "SELECT\n  count(*) FILTER (WHERE d.last_set >= d.first_fail) AS recovered,\n  count(*) FILTER (WHERE d.last_set IS NULL OR d.last_set < d.first_fail) AS stuck\nFROM (\n  SELECT\n    s.device_id,\n    min(date_trunc('second', s.created_at)) FILTER (WHERE s.action <> 'set') AS first_fail,\n    max(date_trunc('second', s.created_at)) FILTER (WHERE s.action = 'set') AS last_set\n  FROM public.stats s\n  WHERE s.app_id = :appId\n    AND s.version_name = :versionName\n    AND s.created_at >= :startAt::timestamptz\n    AND s.created_at < :endAt::timestamptz\n    AND (\n      s.action = 'set'\n      OR (\n        (s.action::text LIKE '%\\_fail' OR s.action::text = ANY(:extraFailureActions::text[]))\n        AND EXISTS (\n          SELECT 1 FROM public.devices dv\n          WHERE dv.app_id = s.app_id\n            AND dv.device_id = s.device_id\n            AND dv.default_channel = :channelName::text\n        )\n      )\n    )\n  GROUP BY s.device_id\n) d\nWHERE d.first_fail IS NOT NULL\n",
  params: ["appId","versionName","startAt","endAt","extraFailureActions","channelName"],
  cardinality: "one",
  text: "SELECT\n  count(*) FILTER (WHERE d.last_set >= d.first_fail) AS recovered,\n  count(*) FILTER (WHERE d.last_set IS NULL OR d.last_set < d.first_fail) AS stuck\nFROM (\n  SELECT\n    s.device_id,\n    min(date_trunc('second', s.created_at)) FILTER (WHERE s.action <> 'set') AS first_fail,\n    max(date_trunc('second', s.created_at)) FILTER (WHERE s.action = 'set') AS last_set\n  FROM public.stats s\n  WHERE s.app_id = $1\n    AND s.version_name = $2\n    AND s.created_at >= $3::timestamptz\n    AND s.created_at < $4::timestamptz\n    AND (\n      s.action = 'set'\n      OR (\n        (s.action::text LIKE '%\\_fail' OR s.action::text = ANY($5::text[]))\n        AND EXISTS (\n          SELECT 1 FROM public.devices dv\n          WHERE dv.app_id = s.app_id\n            AND dv.device_id = s.device_id\n            AND dv.default_channel = $6::text\n        )\n      )\n    )\n  GROUP BY s.device_id\n) d\nWHERE d.first_fail IS NOT NULL",
  order: ["appId","versionName","startAt","endAt","extraFailureActions","channelName"],
  marks: [[411,413],[439,441],[466,468],[505,507],[628,630],[821,823]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"extraFailureActions":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"channelName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["recovered","int8"],["stuck","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "recovered": v[0], "stuck": v[1] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/queries/stats/get_release_live_failed_devices.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionName: string; startAt: string; endAt: string; extraFailureActions: string[]; channelName: string }, { recovered: bigint; stuck: bigint }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getReleaseLiveFailedDevices.StandardQuery;
};
export declare namespace getReleaseLiveFailedDevices {
  type Params = { appId: string; versionName: string; startAt: string; endAt: string; extraFailureActions: string[]; channelName: string };
  type Row = { recovered: bigint; stuck: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "recovered"; decode(value: string): bigint }, { readonly name: "stuck"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT s.action::text AS action, count(*) AS count
 * FROM public.stats s
 * WHERE s.app_id = :appId
 *   AND s.version_name = :versionName
 *   AND s.created_at >= :startAt::timestamptz
 *   AND s.created_at < :endAt::timestamptz
 *   AND s.action::text LIKE '%fail%'
 *   AND EXISTS (
 *     SELECT 1 FROM public.devices d
 *     WHERE d.app_id = s.app_id
 *       AND d.device_id = s.device_id
 *       AND d.default_channel = :channelName::text
 *   )
 * GROUP BY s.action
 * ORDER BY count DESC
 * LIMIT :limit::int
 * ```
 */
export const getReleaseLiveFailures = reylo.definePostgresQuery({
  sql: "SELECT s.action::text AS action, count(*) AS count\nFROM public.stats s\nWHERE s.app_id = :appId\n  AND s.version_name = :versionName\n  AND s.created_at >= :startAt::timestamptz\n  AND s.created_at < :endAt::timestamptz\n  AND s.action::text LIKE '%fail%'\n  AND EXISTS (\n    SELECT 1 FROM public.devices d\n    WHERE d.app_id = s.app_id\n      AND d.device_id = s.device_id\n      AND d.default_channel = :channelName::text\n  )\nGROUP BY s.action\nORDER BY count DESC\nLIMIT :limit::int\n",
  params: ["appId","versionName","startAt","endAt","channelName","limit"],
  cardinality: "many",
  text: "SELECT s.action::text AS action, count(*) AS count\nFROM public.stats s\nWHERE s.app_id = $1\n  AND s.version_name = $2\n  AND s.created_at >= $3::timestamptz\n  AND s.created_at < $4::timestamptz\n  AND s.action::text LIKE '%fail%'\n  AND EXISTS (\n    SELECT 1 FROM public.devices d\n    WHERE d.app_id = s.app_id\n      AND d.device_id = s.device_id\n      AND d.default_channel = $5::text\n  )\nGROUP BY s.action\nORDER BY count DESC\nLIMIT $6::int",
  order: ["appId","versionName","startAt","endAt","channelName","limit"],
  marks: [[88,90],[114,116],[139,141],[176,178],[373,375],[430,432]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"channelName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["action","text"],["count","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "action": v[0], "count": v[1] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/queries/stats/get_release_live_failures.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionName: string; startAt: string; endAt: string; channelName: string; limit: number }, { action: string; count: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getReleaseLiveFailures.StandardQuery;
};
export declare namespace getReleaseLiveFailures {
  type Params = { appId: string; versionName: string; startAt: string; endAt: string; channelName: string; limit: number };
  type Row = { action: string; count: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "action"; decode(value: string): string }, { readonly name: "count"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT id, name, created_at
 * FROM public.app_versions
 * WHERE app_id = :appId
 *   AND name = :versionName
 *   AND deleted = false
 *   AND name NOT IN ('builtin', 'unknown')
 * LIMIT 1
 * ```
 */
export const getReleaseLiveNamedBundle = reylo.definePostgresQuery({
  sql: "SELECT id, name, created_at\nFROM public.app_versions\nWHERE app_id = :appId\n  AND name = :versionName\n  AND deleted = false\n  AND name NOT IN ('builtin', 'unknown')\nLIMIT 1\n",
  params: ["appId","versionName"],
  cardinality: "maybeOne",
  text: "SELECT id, name, created_at\nFROM public.app_versions\nWHERE app_id = $1\n  AND name = $2\n  AND deleted = false\n  AND name NOT IN ('builtin', 'unknown')\nLIMIT 1",
  order: ["appId","versionName"],
  marks: [[68,70],[84,86]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["name","text"],["created_at","timestamptz"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "created_at": v[2] }),
  source: "supabase/functions/_backend/private/queries/stats/get_release_live_named_bundle.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionName: string }, { id: bigint; name: string; created_at: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getReleaseLiveNamedBundle.StandardQuery;
};
export declare namespace getReleaseLiveNamedBundle {
  type Params = { appId: string; versionName: string };
  type Row = { id: bigint; name: string; created_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   extract(epoch FROM date_bin(make_interval(mins => :bucketMinutes::int), vu.timestamp, TIMESTAMP '1970-01-01'))::bigint AS bucket,
 *   count(*) FILTER (WHERE vu.action = 'get') AS get,
 *   count(*) FILTER (WHERE vu.action = 'install') AS install,
 *   count(*) FILTER (WHERE vu.action = 'fail') AS fail
 * FROM public.version_usage vu
 * WHERE vu.app_id = :appId
 *   AND vu.version_name = :versionName
 *   AND vu.timestamp >= (:startAt::timestamptz AT TIME ZONE 'UTC')
 *   AND vu.timestamp < (:endAt::timestamptz AT TIME ZONE 'UTC')
 *   AND (
 *     vu.channel_id = :channelId::nullable(int8)
 *     OR (vu.channel_id IS NULL AND vu.channel_name = :channelName::nullable(text))
 *     OR (vu.action = 'get' AND vu.channel_id IS NULL AND vu.channel_name IS NULL)
 *   )
 * GROUP BY bucket
 * ORDER BY bucket
 * ```
 */
export const getReleaseLiveSeries = reylo.definePostgresQuery({
  sql: "SELECT\n  extract(epoch FROM date_bin(make_interval(mins => :bucketMinutes::int), vu.timestamp, TIMESTAMP '1970-01-01'))::bigint AS bucket,\n  count(*) FILTER (WHERE vu.action = 'get') AS get,\n  count(*) FILTER (WHERE vu.action = 'install') AS install,\n  count(*) FILTER (WHERE vu.action = 'fail') AS fail\nFROM public.version_usage vu\nWHERE vu.app_id = :appId\n  AND vu.version_name = :versionName\n  AND vu.timestamp >= (:startAt::timestamptz AT TIME ZONE 'UTC')\n  AND vu.timestamp < (:endAt::timestamptz AT TIME ZONE 'UTC')\n  AND (\n    vu.channel_id = :channelId::nullable(int8)\n    OR (vu.channel_id IS NULL AND vu.channel_name = :channelName::nullable(text))\n    OR (vu.action = 'get' AND vu.channel_id IS NULL AND vu.channel_name IS NULL)\n  )\nGROUP BY bucket\nORDER BY bucket\n",
  params: ["bucketMinutes","appId","versionName","startAt","endAt","channelId","channelName"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT\n  extract(epoch FROM date_bin(make_interval(mins => $1::int), vu.timestamp, TIMESTAMP '1970-01-01'))::bigint AS bucket,\n  count(*) FILTER (WHERE vu.action = 'get') AS get,\n  count(*) FILTER (WHERE vu.action = 'install') AS install,\n  count(*) FILTER (WHERE vu.action = 'fail') AS fail\nFROM public.version_usage vu\nWHERE vu.app_id = $2\n  AND vu.version_name = $3\n  AND vu.timestamp >= ($4::timestamptz AT TIME ZONE 'UTC')\n  AND vu.timestamp < ($5::timestamptz AT TIME ZONE 'UTC')\n  AND (\n    vu.channel_id = $6::int8\n    OR (vu.channel_id IS NULL AND vu.channel_name = $7::text)\n    OR (vu.action = 'get' AND vu.channel_id IS NULL AND vu.channel_name IS NULL)\n  )\nGROUP BY bucket\nORDER BY bucket",
  order: ["bucketMinutes","appId","versionName","startAt","endAt","channelId","channelName"],
  marks: [[59,61],[339,341],[366,368],[392,394],[450,452],[514,516],[575,577]],
  inputs: {"bucketMinutes":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"channelName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true}},
  columns: [["bucket","int8"],["get","int8"],["install","int8"],["fail","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "bucket": v[0], "get": v[1], "install": v[2], "fail": v[3] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/queries/stats/get_release_live_series.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ bucketMinutes: number; appId: string; versionName: string; startAt: string; endAt: string; channelId?: number | bigint | string | null; channelName?: string | null }, { bucket: bigint; get: bigint; install: bigint; fail: bigint }, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": getReleaseLiveSeries.StandardQuery;
};
export declare namespace getReleaseLiveSeries {
  type Params = { bucketMinutes: number; appId: string; versionName: string; startAt: string; endAt: string; channelId?: number | bigint | string | null; channelName?: string | null };
  type Row = { bucket: bigint; get: bigint; install: bigint; fail: bigint };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "bucket"; decode(value: string): bigint }, { readonly name: "get"; decode(value: string): bigint }, { readonly name: "install"; decode(value: string): bigint }, { readonly name: "fail"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT public.request_actor_email_adress() AS value
 * ```
 */
export const getRequestActorEmail = reylo.definePostgresQuery({
  sql: "SELECT public.request_actor_email_adress() AS value\n",
  params: [],
  cardinality: "one",
  text: "SELECT public.request_actor_email_adress() AS value",
  order: [],
  marks: [],
  inputs: {},
  columns: [["value","text"]],
  row: (v) => ({ "value": v[0] }),
  source: "supabase/functions/_backend/private/queries/cli/get_request_actor_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { value: string | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getRequestActorEmail.StandardQuery;
};
export declare namespace getRequestActorEmail {
  type Params = Record<never, never>;
  type Row = { value: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "value"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.request_actor_user_id() AS value
 * ```
 */
export const getRequestActorUserId = reylo.definePostgresQuery({
  sql: "SELECT public.request_actor_user_id() AS value\n",
  params: [],
  cardinality: "one",
  text: "SELECT public.request_actor_user_id() AS value",
  order: [],
  marks: [],
  inputs: {},
  columns: [["value","text"]],
  row: (v) => ({ "value": v[0] }),
  source: "supabase/functions/_backend/private/queries/cli/get_request_actor_user_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { value: string | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getRequestActorUserId.StandardQuery;
};
export declare namespace getRequestActorUserId {
  type Params = Record<never, never>;
  type Row = { value: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "value"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT status, past_due_at, billing_account
 * FROM public.stripe_info
 * WHERE customer_id = :customerId
 * ```
 */
export const getStripeInfoPastDue = reylo.definePostgresQuery({
  sql: "SELECT status, past_due_at, billing_account\nFROM public.stripe_info\nWHERE customer_id = :customerId\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT status, past_due_at, billing_account\nFROM public.stripe_info\nWHERE customer_id = $1",
  order: ["customerId"],
  marks: [[88,90]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["status","text"],["past_due_at","timestamptz"],["billing_account","text"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "status": v[0], "past_due_at": v[1], "billing_account": v[2] }),
  source: "supabase/functions/_backend/private/queries/billing/get_stripe_info_past_due.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, {
  status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
  /** Timestamp when the subscription entered the current Stripe past_due state. */
  past_due_at: string | null;
  /** Stripe account: ee (Capgo OÜ legacy) or us (CodepushGo LLC). */
  billing_account: "ee" | "us";
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getStripeInfoPastDue.StandardQuery;
};
export declare namespace getStripeInfoPastDue {
  type Params = { customerId: string };
  type Row = {
    status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
    /** Timestamp when the subscription entered the current Stripe past_due state. */
    past_due_at: string | null;
    /** Stripe account: ee (Capgo OÜ legacy) or us (CodepushGo LLC). */
    billing_account: "ee" | "us";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "past_due_at"; decode(value: string): string }, { readonly name: "billing_account"; decode(value: string): "ee" | "us" }] } }
}

/**
 * ```sql
 * SELECT product_id
 * FROM public.stripe_info
 * WHERE customer_id = :customerId
 * LIMIT 2
 * ```
 */
export const getStripeInfoProductId = reylo.definePostgresQuery({
  sql: "SELECT product_id\nFROM public.stripe_info\nWHERE customer_id = :customerId\nLIMIT 2\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT product_id\nFROM public.stripe_info\nWHERE customer_id = $1\nLIMIT 2",
  order: ["customerId"],
  marks: [[62,64]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["product_id","text"]],
  row: (v) => ({ "product_id": v[0] }),
  source: "supabase/functions/_backend/private/queries/credits/get_stripe_info_product_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, { product_id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getStripeInfoProductId.StandardQuery;
};
export declare namespace getStripeInfoProductId {
  type Params = { customerId: string };
  type Row = { product_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "product_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :startAt::timestamptz AS start_at
 * ),
 * scoped AS (
 *   SELECT
 *     s.app_id,
 *     s.device_id,
 *     COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,
 *     s.action,
 *     s.created_at,
 *     CASE
 *       WHEN s.metadata ? 'duration_ms'
 *         AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$'
 *         AND char_length(s.metadata ->> 'duration_ms') <= 15
 *         THEN (s.metadata ->> 'duration_ms')::double precision
 *       WHEN s.metadata ? 'duration'
 *         AND s.metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$'
 *         AND char_length(s.metadata ->> 'duration') <= 15
 *         THEN (s.metadata ->> 'duration')::double precision
 *       ELSE NULL
 *     END AS meta_duration_ms
 *   FROM public.stats s
 *   CROSS JOIN input
 *   WHERE s.created_at >= (input.start_at - INTERVAL '2 hours')
 *     AND s.created_at < :endExclusive::timestamptz
 *     AND s.action = ANY(:timingActions::public.stats_action[])
 *     AND s.app_id = :appId
 * ),
 * ends AS (
 *   SELECT s.*
 *   FROM scoped s
 *   CROSS JOIN input
 *   WHERE s.action = ANY(:endActions::public.stats_action[])
 *     AND s.created_at >= input.start_at
 * ),
 * starts AS (
 *   SELECT *
 *   FROM scoped
 *   WHERE action = ANY(:startActions::public.stats_action[])
 * ),
 * deliveries AS (
 *   SELECT
 *     to_char(date_trunc('day', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
 *     e.app_id,
 *     e.device_id,
 *     COALESCE(
 *       e.meta_duration_ms,
 *       EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000
 *     ) AS duration_ms
 *   FROM ends e
 *   LEFT JOIN LATERAL (
 *     SELECT s.created_at
 *     FROM starts s
 *     WHERE s.app_id = e.app_id
 *       AND s.device_id = e.device_id
 *       AND s.version_name = e.version_name
 *       AND s.created_at <= e.created_at
 *       AND s.created_at > e.created_at - INTERVAL '2 hours'
 *     ORDER BY s.created_at DESC
 *     LIMIT 1
 *   ) AS start_event ON TRUE
 *   WHERE COALESCE(
 *     e.meta_duration_ms,
 *     EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000
 *   ) IS NOT NULL
 *     AND COALESCE(
 *       e.meta_duration_ms,
 *       EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000
 *     ) >= 0
 *     AND COALESCE(
 *       e.meta_duration_ms,
 *       EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000
 *     ) <= 7200000
 * ),
 * daily AS (
 *   SELECT
 *     day,
 *     count(*)::integer AS samples,
 *     percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,
 *     percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,
 *     percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,
 *     percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms
 *   FROM deliveries
 *   GROUP BY day
 * ),
 * overview AS (
 *   SELECT
 *     count(*)::integer AS samples,
 *     count(DISTINCT (app_id, device_id))::integer AS devices,
 *     percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,
 *     percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,
 *     percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,
 *     percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms
 *   FROM deliveries
 * )
 * SELECT
 *   COALESCE(
 *     (SELECT json_agg(row_to_json(d) ORDER BY d.day) FROM daily d),
 *     '[]'::json
 *   ) AS daily,
 *   COALESCE(
 *     (SELECT row_to_json(o) FROM overview o),
 *     json_build_object(
 *       'samples', 0,
 *       'devices', 0,
 *       'p50_ms', null,
 *       'p75_ms', null,
 *       'p95_ms', null,
 *       'p99_ms', null
 *     )
 *   ) AS overview
 * ```
 */
export const getUpdateDeliveryStatsByApp = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :startAt::timestamptz AS start_at\n),\nscoped AS (\n  SELECT\n    s.app_id,\n    s.device_id,\n    COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,\n    s.action,\n    s.created_at,\n    CASE\n      WHEN s.metadata ? 'duration_ms'\n        AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration_ms') <= 15\n        THEN (s.metadata ->> 'duration_ms')::double precision\n      WHEN s.metadata ? 'duration'\n        AND s.metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration') <= 15\n        THEN (s.metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS meta_duration_ms\n  FROM public.stats s\n  CROSS JOIN input\n  WHERE s.created_at >= (input.start_at - INTERVAL '2 hours')\n    AND s.created_at < :endExclusive::timestamptz\n    AND s.action = ANY(:timingActions::public.stats_action[])\n    AND s.app_id = :appId\n),\nends AS (\n  SELECT s.*\n  FROM scoped s\n  CROSS JOIN input\n  WHERE s.action = ANY(:endActions::public.stats_action[])\n    AND s.created_at >= input.start_at\n),\nstarts AS (\n  SELECT *\n  FROM scoped\n  WHERE action = ANY(:startActions::public.stats_action[])\n),\ndeliveries AS (\n  SELECT\n    to_char(date_trunc('day', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    e.app_id,\n    e.device_id,\n    COALESCE(\n      e.meta_duration_ms,\n      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n    ) AS duration_ms\n  FROM ends e\n  LEFT JOIN LATERAL (\n    SELECT s.created_at\n    FROM starts s\n    WHERE s.app_id = e.app_id\n      AND s.device_id = e.device_id\n      AND s.version_name = e.version_name\n      AND s.created_at <= e.created_at\n      AND s.created_at > e.created_at - INTERVAL '2 hours'\n    ORDER BY s.created_at DESC\n    LIMIT 1\n  ) AS start_event ON TRUE\n  WHERE COALESCE(\n    e.meta_duration_ms,\n    EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n  ) IS NOT NULL\n    AND COALESCE(\n      e.meta_duration_ms,\n      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n    ) >= 0\n    AND COALESCE(\n      e.meta_duration_ms,\n      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n    ) <= 7200000\n),\ndaily AS (\n  SELECT\n    day,\n    count(*)::integer AS samples,\n    percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,\n    percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,\n    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,\n    percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms\n  FROM deliveries\n  GROUP BY day\n),\noverview AS (\n  SELECT\n    count(*)::integer AS samples,\n    count(DISTINCT (app_id, device_id))::integer AS devices,\n    percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,\n    percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,\n    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,\n    percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms\n  FROM deliveries\n)\nSELECT\n  COALESCE(\n    (SELECT json_agg(row_to_json(d) ORDER BY d.day) FROM daily d),\n    '[]'::json\n  ) AS daily,\n  COALESCE(\n    (SELECT row_to_json(o) FROM overview o),\n    json_build_object(\n      'samples', 0,\n      'devices', 0,\n      'p50_ms', null,\n      'p75_ms', null,\n      'p95_ms', null,\n      'p99_ms', null\n    )\n  ) AS overview\n",
  params: ["startAt","endExclusive","timingActions","appId","endActions","startActions"],
  cardinality: "one",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::timestamptz AS start_at\n),\nscoped AS (\n  SELECT\n    s.app_id,\n    s.device_id,\n    COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,\n    s.action,\n    s.created_at,\n    CASE\n      WHEN s.metadata ? 'duration_ms'\n        AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration_ms') <= 15\n        THEN (s.metadata ->> 'duration_ms')::double precision\n      WHEN s.metadata ? 'duration'\n        AND s.metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration') <= 15\n        THEN (s.metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS meta_duration_ms\n  FROM public.stats s\n  CROSS JOIN input\n  WHERE s.created_at >= (input.start_at - INTERVAL '2 hours')\n    AND s.created_at < $2::timestamptz\n    AND s.action = ANY($3::public.stats_action[])\n    AND s.app_id = $4\n),\nends AS (\n  SELECT s.*\n  FROM scoped s\n  CROSS JOIN input\n  WHERE s.action = ANY($5::public.stats_action[])\n    AND s.created_at >= input.start_at\n),\nstarts AS (\n  SELECT *\n  FROM scoped\n  WHERE action = ANY($6::public.stats_action[])\n),\ndeliveries AS (\n  SELECT\n    to_char(date_trunc('day', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    e.app_id,\n    e.device_id,\n    COALESCE(\n      e.meta_duration_ms,\n      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n    ) AS duration_ms\n  FROM ends e\n  LEFT JOIN LATERAL (\n    SELECT s.created_at\n    FROM starts s\n    WHERE s.app_id = e.app_id\n      AND s.device_id = e.device_id\n      AND s.version_name = e.version_name\n      AND s.created_at <= e.created_at\n      AND s.created_at > e.created_at - INTERVAL '2 hours'\n    ORDER BY s.created_at DESC\n    LIMIT 1\n  ) AS start_event ON TRUE\n  WHERE COALESCE(\n    e.meta_duration_ms,\n    EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n  ) IS NOT NULL\n    AND COALESCE(\n      e.meta_duration_ms,\n      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n    ) >= 0\n    AND COALESCE(\n      e.meta_duration_ms,\n      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n    ) <= 7200000\n),\ndaily AS (\n  SELECT\n    day,\n    count(*)::integer AS samples,\n    percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,\n    percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,\n    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,\n    percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms\n  FROM deliveries\n  GROUP BY day\n),\noverview AS (\n  SELECT\n    count(*)::integer AS samples,\n    count(DISTINCT (app_id, device_id))::integer AS devices,\n    percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,\n    percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,\n    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,\n    percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms\n  FROM deliveries\n)\nSELECT\n  COALESCE(\n    (SELECT json_agg(row_to_json(d) ORDER BY d.day) FROM daily d),\n    '[]'::json\n  ) AS daily,\n  COALESCE(\n    (SELECT row_to_json(o) FROM overview o),\n    json_build_object(\n      'samples', 0,\n      'devices', 0,\n      'p50_ms', null,\n      'p75_ms', null,\n      'p95_ms', null,\n      'p99_ms', null\n    )\n  ) AS overview",
  order: ["startAt","endExclusive","timingActions","appId","endActions","startActions"],
  marks: [[25,27],[826,828],[865,867],[911,913],[998,1000],[1125,1127]],
  inputs: {"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusive":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"timingActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"endActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"startActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false}},
  columns: [["daily","json"],["overview","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "daily": v[0], "overview": v[1] }),
  nonFinite: [{"items":false,"flat":true},null],
  jsonNumbers: reylo.jsonNumbers,
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/queries/stats/get_update_delivery_stats_by_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ startAt: string; endExclusive: string; timingActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; appId: string; endActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; startActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] }, { daily: { day: string | null; samples: number; p50_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p75_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p95_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p99_ms: number | "NaN" | "Infinity" | "-Infinity" | null }[]; overview: Json }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUpdateDeliveryStatsByApp.StandardQuery;
};
export declare namespace getUpdateDeliveryStatsByApp {
  type Params = { startAt: string; endExclusive: string; timingActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; appId: string; endActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; startActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] };
  type Row = { daily: { day: string | null; samples: number; p50_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p75_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p95_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p99_ms: number | "NaN" | "Infinity" | "-Infinity" | null }[]; overview: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "daily"; decode(value: string): { day: string | null; samples: number; p50_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p75_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p95_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p99_ms: number | "NaN" | "Infinity" | "-Infinity" | null }[] }, { readonly name: "overview"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :startAt::timestamptz AS start_at
 * ),
 * scoped AS (
 *   SELECT
 *     s.app_id,
 *     s.device_id,
 *     COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,
 *     s.action,
 *     s.created_at,
 *     CASE
 *       WHEN s.metadata ? 'duration_ms'
 *         AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$'
 *         AND char_length(s.metadata ->> 'duration_ms') <= 15
 *         THEN (s.metadata ->> 'duration_ms')::double precision
 *       WHEN s.metadata ? 'duration'
 *         AND s.metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$'
 *         AND char_length(s.metadata ->> 'duration') <= 15
 *         THEN (s.metadata ->> 'duration')::double precision
 *       ELSE NULL
 *     END AS meta_duration_ms
 *   FROM public.stats s
 *   CROSS JOIN input
 *   WHERE s.created_at >= (input.start_at - INTERVAL '2 hours')
 *     AND s.created_at < :endExclusive::timestamptz
 *     AND s.action = ANY(:timingActions::public.stats_action[])
 *     AND s.app_id IN (SELECT apps.app_id FROM public.apps WHERE apps.owner_org = :orgId::uuid)
 * ),
 * ends AS (
 *   SELECT s.*
 *   FROM scoped s
 *   CROSS JOIN input
 *   WHERE s.action = ANY(:endActions::public.stats_action[])
 *     AND s.created_at >= input.start_at
 * ),
 * starts AS (
 *   SELECT *
 *   FROM scoped
 *   WHERE action = ANY(:startActions::public.stats_action[])
 * ),
 * deliveries AS (
 *   SELECT
 *     to_char(date_trunc('day', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
 *     e.app_id,
 *     e.device_id,
 *     COALESCE(
 *       e.meta_duration_ms,
 *       EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000
 *     ) AS duration_ms
 *   FROM ends e
 *   LEFT JOIN LATERAL (
 *     SELECT s.created_at
 *     FROM starts s
 *     WHERE s.app_id = e.app_id
 *       AND s.device_id = e.device_id
 *       AND s.version_name = e.version_name
 *       AND s.created_at <= e.created_at
 *       AND s.created_at > e.created_at - INTERVAL '2 hours'
 *     ORDER BY s.created_at DESC
 *     LIMIT 1
 *   ) AS start_event ON TRUE
 *   WHERE COALESCE(
 *     e.meta_duration_ms,
 *     EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000
 *   ) IS NOT NULL
 *     AND COALESCE(
 *       e.meta_duration_ms,
 *       EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000
 *     ) >= 0
 *     AND COALESCE(
 *       e.meta_duration_ms,
 *       EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000
 *     ) <= 7200000
 * ),
 * daily AS (
 *   SELECT
 *     day,
 *     count(*)::integer AS samples,
 *     percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,
 *     percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,
 *     percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,
 *     percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms
 *   FROM deliveries
 *   GROUP BY day
 * ),
 * overview AS (
 *   SELECT
 *     count(*)::integer AS samples,
 *     count(DISTINCT (app_id, device_id))::integer AS devices,
 *     percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,
 *     percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,
 *     percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,
 *     percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms
 *   FROM deliveries
 * )
 * SELECT
 *   COALESCE(
 *     (SELECT json_agg(row_to_json(d) ORDER BY d.day) FROM daily d),
 *     '[]'::json
 *   ) AS daily,
 *   COALESCE(
 *     (SELECT row_to_json(o) FROM overview o),
 *     json_build_object(
 *       'samples', 0,
 *       'devices', 0,
 *       'p50_ms', null,
 *       'p75_ms', null,
 *       'p95_ms', null,
 *       'p99_ms', null
 *     )
 *   ) AS overview
 * ```
 */
export const getUpdateDeliveryStatsByOrg = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :startAt::timestamptz AS start_at\n),\nscoped AS (\n  SELECT\n    s.app_id,\n    s.device_id,\n    COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,\n    s.action,\n    s.created_at,\n    CASE\n      WHEN s.metadata ? 'duration_ms'\n        AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration_ms') <= 15\n        THEN (s.metadata ->> 'duration_ms')::double precision\n      WHEN s.metadata ? 'duration'\n        AND s.metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration') <= 15\n        THEN (s.metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS meta_duration_ms\n  FROM public.stats s\n  CROSS JOIN input\n  WHERE s.created_at >= (input.start_at - INTERVAL '2 hours')\n    AND s.created_at < :endExclusive::timestamptz\n    AND s.action = ANY(:timingActions::public.stats_action[])\n    AND s.app_id IN (SELECT apps.app_id FROM public.apps WHERE apps.owner_org = :orgId::uuid)\n),\nends AS (\n  SELECT s.*\n  FROM scoped s\n  CROSS JOIN input\n  WHERE s.action = ANY(:endActions::public.stats_action[])\n    AND s.created_at >= input.start_at\n),\nstarts AS (\n  SELECT *\n  FROM scoped\n  WHERE action = ANY(:startActions::public.stats_action[])\n),\ndeliveries AS (\n  SELECT\n    to_char(date_trunc('day', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    e.app_id,\n    e.device_id,\n    COALESCE(\n      e.meta_duration_ms,\n      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n    ) AS duration_ms\n  FROM ends e\n  LEFT JOIN LATERAL (\n    SELECT s.created_at\n    FROM starts s\n    WHERE s.app_id = e.app_id\n      AND s.device_id = e.device_id\n      AND s.version_name = e.version_name\n      AND s.created_at <= e.created_at\n      AND s.created_at > e.created_at - INTERVAL '2 hours'\n    ORDER BY s.created_at DESC\n    LIMIT 1\n  ) AS start_event ON TRUE\n  WHERE COALESCE(\n    e.meta_duration_ms,\n    EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n  ) IS NOT NULL\n    AND COALESCE(\n      e.meta_duration_ms,\n      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n    ) >= 0\n    AND COALESCE(\n      e.meta_duration_ms,\n      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n    ) <= 7200000\n),\ndaily AS (\n  SELECT\n    day,\n    count(*)::integer AS samples,\n    percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,\n    percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,\n    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,\n    percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms\n  FROM deliveries\n  GROUP BY day\n),\noverview AS (\n  SELECT\n    count(*)::integer AS samples,\n    count(DISTINCT (app_id, device_id))::integer AS devices,\n    percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,\n    percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,\n    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,\n    percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms\n  FROM deliveries\n)\nSELECT\n  COALESCE(\n    (SELECT json_agg(row_to_json(d) ORDER BY d.day) FROM daily d),\n    '[]'::json\n  ) AS daily,\n  COALESCE(\n    (SELECT row_to_json(o) FROM overview o),\n    json_build_object(\n      'samples', 0,\n      'devices', 0,\n      'p50_ms', null,\n      'p75_ms', null,\n      'p95_ms', null,\n      'p99_ms', null\n    )\n  ) AS overview\n",
  params: ["startAt","endExclusive","timingActions","orgId","endActions","startActions"],
  cardinality: "one",
  text: "WITH input AS (\n  SELECT $1::timestamptz AS start_at\n),\nscoped AS (\n  SELECT\n    s.app_id,\n    s.device_id,\n    COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,\n    s.action,\n    s.created_at,\n    CASE\n      WHEN s.metadata ? 'duration_ms'\n        AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration_ms') <= 15\n        THEN (s.metadata ->> 'duration_ms')::double precision\n      WHEN s.metadata ? 'duration'\n        AND s.metadata ->> 'duration' ~ '^[0-9]+(\\.[0-9]+)?$'\n        AND char_length(s.metadata ->> 'duration') <= 15\n        THEN (s.metadata ->> 'duration')::double precision\n      ELSE NULL\n    END AS meta_duration_ms\n  FROM public.stats s\n  CROSS JOIN input\n  WHERE s.created_at >= (input.start_at - INTERVAL '2 hours')\n    AND s.created_at < $2::timestamptz\n    AND s.action = ANY($3::public.stats_action[])\n    AND s.app_id IN (SELECT apps.app_id FROM public.apps WHERE apps.owner_org = $4::uuid)\n),\nends AS (\n  SELECT s.*\n  FROM scoped s\n  CROSS JOIN input\n  WHERE s.action = ANY($5::public.stats_action[])\n    AND s.created_at >= input.start_at\n),\nstarts AS (\n  SELECT *\n  FROM scoped\n  WHERE action = ANY($6::public.stats_action[])\n),\ndeliveries AS (\n  SELECT\n    to_char(date_trunc('day', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,\n    e.app_id,\n    e.device_id,\n    COALESCE(\n      e.meta_duration_ms,\n      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n    ) AS duration_ms\n  FROM ends e\n  LEFT JOIN LATERAL (\n    SELECT s.created_at\n    FROM starts s\n    WHERE s.app_id = e.app_id\n      AND s.device_id = e.device_id\n      AND s.version_name = e.version_name\n      AND s.created_at <= e.created_at\n      AND s.created_at > e.created_at - INTERVAL '2 hours'\n    ORDER BY s.created_at DESC\n    LIMIT 1\n  ) AS start_event ON TRUE\n  WHERE COALESCE(\n    e.meta_duration_ms,\n    EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n  ) IS NOT NULL\n    AND COALESCE(\n      e.meta_duration_ms,\n      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n    ) >= 0\n    AND COALESCE(\n      e.meta_duration_ms,\n      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000\n    ) <= 7200000\n),\ndaily AS (\n  SELECT\n    day,\n    count(*)::integer AS samples,\n    percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,\n    percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,\n    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,\n    percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms\n  FROM deliveries\n  GROUP BY day\n),\noverview AS (\n  SELECT\n    count(*)::integer AS samples,\n    count(DISTINCT (app_id, device_id))::integer AS devices,\n    percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,\n    percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,\n    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,\n    percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms\n  FROM deliveries\n)\nSELECT\n  COALESCE(\n    (SELECT json_agg(row_to_json(d) ORDER BY d.day) FROM daily d),\n    '[]'::json\n  ) AS daily,\n  COALESCE(\n    (SELECT row_to_json(o) FROM overview o),\n    json_build_object(\n      'samples', 0,\n      'devices', 0,\n      'p50_ms', null,\n      'p75_ms', null,\n      'p95_ms', null,\n      'p99_ms', null\n    )\n  ) AS overview",
  order: ["startAt","endExclusive","timingActions","orgId","endActions","startActions"],
  marks: [[25,27],[826,828],[865,867],[972,974],[1066,1068],[1193,1195]],
  inputs: {"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusive":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"timingActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"endActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false},"startActions":{"type":{"kind":"array","element":{"type":{"kind":"enum","type":{"kind":"text"},"values":[{"value":"delete"},{"value":"reset"},{"value":"set"},{"value":"get"},{"value":"set_fail"},{"value":"update_fail"},{"value":"download_fail"},{"value":"windows_path_fail"},{"value":"canonical_path_fail"},{"value":"directory_path_fail"},{"value":"unzip_fail"},{"value":"low_mem_fail"},{"value":"download_10"},{"value":"download_20"},{"value":"download_30"},{"value":"download_40"},{"value":"download_50"},{"value":"download_60"},{"value":"download_70"},{"value":"download_80"},{"value":"download_90"},{"value":"download_complete"},{"value":"decrypt_fail"},{"value":"app_moved_to_foreground"},{"value":"app_moved_to_background"},{"value":"uninstall"},{"value":"needPlanUpgrade"},{"value":"missingBundle"},{"value":"noNew"},{"value":"disablePlatformIos"},{"value":"disablePlatformAndroid"},{"value":"disableAutoUpdateToMajor"},{"value":"cannotUpdateViaPrivateChannel"},{"value":"disableAutoUpdateToMinor"},{"value":"disableAutoUpdateToPatch"},{"value":"channelMisconfigured"},{"value":"disableAutoUpdateMetadata"},{"value":"disableAutoUpdateUnderNative"},{"value":"disableDevBuild"},{"value":"disableEmulator"},{"value":"cannotGetBundle"},{"value":"checksum_fail"},{"value":"NoChannelOrOverride"},{"value":"setChannel"},{"value":"getChannel"},{"value":"rateLimited"},{"value":"disableAutoUpdate"},{"value":"keyMismatch"},{"value":"ping"},{"value":"InvalidIp"},{"value":"blocked_by_server_url"},{"value":"download_manifest_start"},{"value":"download_manifest_complete"},{"value":"download_zip_start"},{"value":"download_zip_complete"},{"value":"download_manifest_file_fail"},{"value":"download_manifest_checksum_fail"},{"value":"download_manifest_brotli_fail"},{"value":"backend_refusal"},{"value":"download_0"},{"value":"disableProdBuild"},{"value":"disableDevice"},{"value":"disablePlatformElectron"},{"value":"customIdBlocked"},{"value":"app_crash"},{"value":"app_crash_native"},{"value":"app_anr"},{"value":"app_killed_low_memory"},{"value":"app_killed_excessive_resource_usage"},{"value":"app_initialization_failure"},{"value":"app_memory_warning"},{"value":"webview_javascript_error"},{"value":"webview_unhandled_rejection"},{"value":"webview_resource_error"},{"value":"webview_security_policy_violation"},{"value":"webview_unclean_restart"},{"value":"webview_render_process_gone"},{"value":"webview_content_process_terminated"},{"value":"os_version_changed"},{"value":"native_app_version_changed"},{"value":"finish_download_fail"},{"value":"checksum_required"},{"value":"manifest_path_fail"},{"value":"rate_limit_reached"},{"value":"set_next"},{"value":"insufficient_disk_space"},{"value":"app_launch_start"},{"value":"app_launch_ready"},{"value":"app_launch_timeout"},{"value":"webview_dom_content_loaded"},{"value":"webview_page_loaded"},{"value":"app_nav"},{"value":"channelPaused"},{"value":"update_check_error"}],"label":"public.stats_action"},"nullable":true},"label":"public._stats_action"},"kind":"text[]","nullable":false}},
  columns: [["daily","json"],["overview","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "daily": v[0], "overview": v[1] }),
  nonFinite: [{"items":false,"flat":true},null],
  jsonNumbers: reylo.jsonNumbers,
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/queries/stats/get_update_delivery_stats_by_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ startAt: string; endExclusive: string; timingActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; orgId: string; endActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; startActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] }, { daily: { day: string | null; samples: number; p50_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p75_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p95_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p99_ms: number | "NaN" | "Infinity" | "-Infinity" | null }[]; overview: Json }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUpdateDeliveryStatsByOrg.StandardQuery;
};
export declare namespace getUpdateDeliveryStatsByOrg {
  type Params = { startAt: string; endExclusive: string; timingActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; orgId: string; endActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[]; startActions: ("delete" | "reset" | "set" | "get" | "set_fail" | "update_fail" | "download_fail" | "windows_path_fail" | "canonical_path_fail" | "directory_path_fail" | "unzip_fail" | "low_mem_fail" | "download_10" | "download_20" | "download_30" | "download_40" | "download_50" | "download_60" | "download_70" | "download_80" | "download_90" | "download_complete" | "decrypt_fail" | "app_moved_to_foreground" | "app_moved_to_background" | "uninstall" | "needPlanUpgrade" | "missingBundle" | "noNew" | "disablePlatformIos" | "disablePlatformAndroid" | "disableAutoUpdateToMajor" | "cannotUpdateViaPrivateChannel" | "disableAutoUpdateToMinor" | "disableAutoUpdateToPatch" | "channelMisconfigured" | "disableAutoUpdateMetadata" | "disableAutoUpdateUnderNative" | "disableDevBuild" | "disableEmulator" | "cannotGetBundle" | "checksum_fail" | "NoChannelOrOverride" | "setChannel" | "getChannel" | "rateLimited" | "disableAutoUpdate" | "keyMismatch" | "ping" | "InvalidIp" | "blocked_by_server_url" | "download_manifest_start" | "download_manifest_complete" | "download_zip_start" | "download_zip_complete" | "download_manifest_file_fail" | "download_manifest_checksum_fail" | "download_manifest_brotli_fail" | "backend_refusal" | "download_0" | "disableProdBuild" | "disableDevice" | "disablePlatformElectron" | "customIdBlocked" | "app_crash" | "app_crash_native" | "app_anr" | "app_killed_low_memory" | "app_killed_excessive_resource_usage" | "app_initialization_failure" | "app_memory_warning" | "webview_javascript_error" | "webview_unhandled_rejection" | "webview_resource_error" | "webview_security_policy_violation" | "webview_unclean_restart" | "webview_render_process_gone" | "webview_content_process_terminated" | "os_version_changed" | "native_app_version_changed" | "finish_download_fail" | "checksum_required" | "manifest_path_fail" | "rate_limit_reached" | "set_next" | "insufficient_disk_space" | "app_launch_start" | "app_launch_ready" | "app_launch_timeout" | "webview_dom_content_loaded" | "webview_page_loaded" | "app_nav" | "channelPaused" | "update_check_error")[] };
  type Row = { daily: { day: string | null; samples: number; p50_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p75_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p95_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p99_ms: number | "NaN" | "Infinity" | "-Infinity" | null }[]; overview: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "daily"; decode(value: string): { day: string | null; samples: number; p50_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p75_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p95_ms: number | "NaN" | "Infinity" | "-Infinity" | null; p99_ms: number | "NaN" | "Infinity" | "-Infinity" | null }[] }, { readonly name: "overview"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT total_credits, available_credits, next_expiration
 * FROM public.usage_credit_balances
 * WHERE org_id = :orgId::uuid
 * LIMIT 2
 * ```
 */
export const getUsageCreditBalance = reylo.definePostgresQuery({
  sql: "SELECT total_credits, available_credits, next_expiration\nFROM public.usage_credit_balances\nWHERE org_id = :orgId::uuid\nLIMIT 2\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT total_credits, available_credits, next_expiration\nFROM public.usage_credit_balances\nWHERE org_id = $1::uuid\nLIMIT 2",
  order: ["orgId"],
  marks: [[106,108]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["total_credits","decimal"],["available_credits","decimal"],["next_expiration","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "total_credits": v[0], "available_credits": v[1], "next_expiration": v[2] }),
  source: "supabase/functions/_backend/private/queries/credits/get_usage_credit_balance.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { total_credits: string; available_credits: string; next_expiration: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUsageCreditBalance.StandardQuery;
};
export declare namespace getUsageCreditBalance {
  type Params = { orgId: string };
  type Row = { total_credits: string; available_credits: string; next_expiration: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "total_credits"; decode(value: string): string }, { readonly name: "available_credits"; decode(value: string): string }, { readonly name: "next_expiration"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT email
 * FROM public.users
 * WHERE id = :userId::uuid
 * LIMIT 1
 * ```
 */
export const getUserEmailById = reylo.definePostgresQuery({
  sql: "SELECT email\nFROM public.users\nWHERE id = :userId::uuid\nLIMIT 1\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT email\nFROM public.users\nWHERE id = $1::uuid\nLIMIT 1",
  order: ["userId"],
  marks: [[42,44]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["email","text"]],
  row: (v) => ({ "email": v[0] }),
  source: "supabase/functions/_backend/private/queries/replay/get_user_email_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string }, { email: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUserEmailById.StandardQuery;
};
export declare namespace getUserEmailById {
  type Params = { userId: string };
  type Row = { email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "email"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, app_id, owner_org, public
 * FROM public.channels
 * WHERE app_id = :appId AND id = :channelId::int8
 * ```
 */
export const getWritableChannel = reylo.definePostgresQuery({
  sql: "SELECT id, app_id, owner_org, public\nFROM public.channels\nWHERE app_id = :appId AND id = :channelId::int8\n",
  params: ["appId","channelId"],
  cardinality: "maybeOne",
  text: "SELECT id, app_id, owner_org, public\nFROM public.channels\nWHERE app_id = $1 AND id = $2::int8",
  order: ["appId","channelId"],
  marks: [[73,75],[85,87]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["app_id","text"],["owner_org","text"],["public","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "app_id": v[1], "owner_org": v[2], "public": v[3] }),
  source: "supabase/functions/_backend/private/queries/channels/get_writable_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channelId: number | bigint | string }, { id: bigint; app_id: string; owner_org: string; public: boolean }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getWritableChannel.StandardQuery;
};
export declare namespace getWritableChannel {
  type Params = { appId: string; channelId: number | bigint | string };
  type Row = { id: bigint; app_id: string; owner_org: string; public: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "public"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT
 *   (SELECT pg_catalog.json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = dh.version_id) AS app_versions
 * FROM public.deploy_history dh
 * WHERE dh.channel_id = :channelId::int8 AND dh.app_id = :appId
 * LIMIT 1000
 * ```
 */
export const listBundleInstallDeployVersions = reylo.definePostgresQuery({
  sql: "SELECT\n  (SELECT pg_catalog.json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = dh.version_id) AS app_versions\nFROM public.deploy_history dh\nWHERE dh.channel_id = :channelId::int8 AND dh.app_id = :appId\nLIMIT 1000\n",
  params: ["channelId","appId"],
  cardinality: "many",
  text: "SELECT\n  (SELECT pg_catalog.json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = dh.version_id) AS app_versions\nFROM public.deploy_history dh\nWHERE dh.channel_id = $1::int8 AND dh.app_id = $2\nLIMIT 1000",
  order: ["channelId","appId"],
  marks: [[188,190],[213,215]],
  inputs: {"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_versions","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "app_versions": v[0] }),
  source: "supabase/functions/_backend/private/queries/stats/list_bundle_install_deploy_versions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ channelId: number | bigint | string; appId: string }, { app_versions: { name: string } | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listBundleInstallDeployVersions.StandardQuery;
};
export declare namespace listBundleInstallDeployVersions {
  type Params = { channelId: number | bigint | string; appId: string };
  type Row = { app_versions: { name: string } | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_versions"; decode(value: string): { name: string } }] } }
}

/**
 * ```sql
 * SELECT
 *   dh.version_id,
 *   dh.deployed_at,
 *   (SELECT pg_catalog.json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = dh.version_id) AS app_versions
 * FROM public.deploy_history dh
 * WHERE dh.channel_id = :channelId::int8 AND dh.app_id = :appId
 * ORDER BY dh.deployed_at ASC
 * LIMIT 1000
 * ```
 */
export const listChannelDeployHistory = reylo.definePostgresQuery({
  sql: "SELECT\n  dh.version_id,\n  dh.deployed_at,\n  (SELECT pg_catalog.json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = dh.version_id) AS app_versions\nFROM public.deploy_history dh\nWHERE dh.channel_id = :channelId::int8 AND dh.app_id = :appId\nORDER BY dh.deployed_at ASC\nLIMIT 1000\n",
  params: ["channelId","appId"],
  cardinality: "many",
  text: "SELECT\n  dh.version_id,\n  dh.deployed_at,\n  (SELECT pg_catalog.json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = dh.version_id) AS app_versions\nFROM public.deploy_history dh\nWHERE dh.channel_id = $1::int8 AND dh.app_id = $2\nORDER BY dh.deployed_at ASC\nLIMIT 1000",
  order: ["channelId","appId"],
  marks: [[223,225],[248,250]],
  inputs: {"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["version_id","int8"],["deployed_at","timestamptz"],["app_versions","json"]],
  readers: { int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "version_id": v[0], "deployed_at": v[1], "app_versions": v[2] }),
  source: "supabase/functions/_backend/private/queries/stats/list_channel_deploy_history.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ channelId: number | bigint | string; appId: string }, { version_id: bigint; deployed_at: string | null; app_versions: { name: string } | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listChannelDeployHistory.StandardQuery;
};
export declare namespace listChannelDeployHistory {
  type Params = { channelId: number | bigint | string; appId: string };
  type Row = { version_id: bigint; deployed_at: string | null; app_versions: { name: string } | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_id"; decode(value: string): bigint }, { readonly name: "deployed_at"; decode(value: string): string }, { readonly name: "app_versions"; decode(value: string): { name: string } }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT
 *     :name::nullable(text) AS name,
 *     :linkedVersionId::nullable(int8) AS linked_version_id
 * )
 * SELECT
 *   ch.*,
 *   (SELECT pg_catalog.to_json(v) FROM (SELECT av.id, av.name, av.deleted FROM public.app_versions av WHERE av.id = ch.version) v) AS version_info,
 *   (SELECT pg_catalog.to_json(v) FROM (SELECT av.id, av.name, av.deleted FROM public.app_versions av WHERE av.id = ch.rollout_version) v) AS rollout_version_info
 * FROM public.channels ch
 * CROSS JOIN input
 * WHERE ch.app_id = :appId
 *   AND (input.name IS NULL OR ch.name = input.name)
 *   AND (input.linked_version_id IS NULL OR ch.version = input.linked_version_id OR ch.rollout_version = input.linked_version_id)
 * ORDER BY ch.name, ch.id
 * LIMIT :limit::int
 * OFFSET :offset::int
 * ```
 */
export const listCliChannelsPage = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :name::nullable(text) AS name,\n    :linkedVersionId::nullable(int8) AS linked_version_id\n)\nSELECT\n  ch.*,\n  (SELECT pg_catalog.to_json(v) FROM (SELECT av.id, av.name, av.deleted FROM public.app_versions av WHERE av.id = ch.version) v) AS version_info,\n  (SELECT pg_catalog.to_json(v) FROM (SELECT av.id, av.name, av.deleted FROM public.app_versions av WHERE av.id = ch.rollout_version) v) AS rollout_version_info\nFROM public.channels ch\nCROSS JOIN input\nWHERE ch.app_id = :appId\n  AND (input.name IS NULL OR ch.name = input.name)\n  AND (input.linked_version_id IS NULL OR ch.version = input.linked_version_id OR ch.rollout_version = input.linked_version_id)\nORDER BY ch.name, ch.id\nLIMIT :limit::int\nOFFSET :offset::int\n",
  params: ["name","linkedVersionId","appId","limit","offset"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT\n    $1::text AS name,\n    $2::int8 AS linked_version_id\n)\nSELECT\n  ch.*,\n  (SELECT pg_catalog.to_json(v) FROM (SELECT av.id, av.name, av.deleted FROM public.app_versions av WHERE av.id = ch.version) v) AS version_info,\n  (SELECT pg_catalog.to_json(v) FROM (SELECT av.id, av.name, av.deleted FROM public.app_versions av WHERE av.id = ch.rollout_version) v) AS rollout_version_info\nFROM public.channels ch\nCROSS JOIN input\nWHERE ch.app_id = $3\n  AND (input.name IS NULL OR ch.name = input.name)\n  AND (input.linked_version_id IS NULL OR ch.version = input.linked_version_id OR ch.rollout_version = input.linked_version_id)\nORDER BY ch.name, ch.id\nLIMIT $4::int\nOFFSET $5::int",
  order: ["name","linkedVersionId","appId","limit","offset"],
  marks: [[29,31],[51,53],[464,466],[676,678],[691,693]],
  inputs: {"name":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"linkedVersionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"offset":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["id","int8"],["created_at","timestamptz"],["name","text"],["app_id","text"],["version","int8"],["updated_at","timestamptz"],["public","bool"],["disable_auto_update_under_native","bool"],["ios","bool"],["android","bool"],["allow_device_self_set","bool"],["allow_emulator","bool"],["allow_dev","bool"],["disable_auto_update","text"],["owner_org","text"],["created_by","text"],["allow_device","bool"],["allow_prod","bool"],["electron","bool"],["rbac_id","text"],["rollout_version","int8"],["rollout_percentage_bps","int"],["rollout_enabled","bool"],["rollout_id","text"],["rollout_paused_at","timestamptz"],["rollout_pause_reason","text"],["rollout_cache_ttl_seconds","int"],["auto_pause_enabled","bool"],["auto_pause_window_minutes","int"],["auto_pause_failure_rate_bps","int"],["auto_pause_confidence","decimal"],["auto_pause_min_attempts","int"],["auto_pause_min_failures","int"],["auto_pause_action","text"],["auto_pause_cooldown_minutes","int"],["auto_pause_last_triggered_at","timestamptz"],["auto_pause_last_checked_at","timestamptz"],["update_package","text"],["paused_at","timestamptz"],["bundle_alert_enabled","bool"],["version_info","json"],["rollout_version_info","json"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_at": v[1], "name": v[2], "app_id": v[3], "version": v[4], "updated_at": v[5], "public": v[6], "disable_auto_update_under_native": v[7], "ios": v[8], "android": v[9], "allow_device_self_set": v[10], "allow_emulator": v[11], "allow_dev": v[12], "disable_auto_update": v[13], "owner_org": v[14], "created_by": v[15], "allow_device": v[16], "allow_prod": v[17], "electron": v[18], "rbac_id": v[19], "rollout_version": v[20], "rollout_percentage_bps": v[21], "rollout_enabled": v[22], "rollout_id": v[23], "rollout_paused_at": v[24], "rollout_pause_reason": v[25], "rollout_cache_ttl_seconds": v[26], "auto_pause_enabled": v[27], "auto_pause_window_minutes": v[28], "auto_pause_failure_rate_bps": v[29], "auto_pause_confidence": v[30], "auto_pause_min_attempts": v[31], "auto_pause_min_failures": v[32], "auto_pause_action": v[33], "auto_pause_cooldown_minutes": v[34], "auto_pause_last_triggered_at": v[35], "auto_pause_last_checked_at": v[36], "update_package": v[37], "paused_at": v[38], "bundle_alert_enabled": v[39], "version_info": v[40], "rollout_version_info": v[41] }),
  nonFinite: [null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,{"keys":[["id","integer"]]},{"keys":[["id","integer"]]}],
  jsonNumbers: reylo.jsonNumbers,
  key: ["id"],
  ordered: true,
  source: "supabase/functions/_backend/private/queries/cli/list_cli_channels_page.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ name?: string | null; linkedVersionId?: number | bigint | string | null; appId: string; limit: number; offset: number }, {
  id: bigint;
  created_at: string;
  name: string;
  app_id: string;
  version: bigint | null;
  updated_at: string;
  public: boolean;
  disable_auto_update_under_native: boolean;
  ios: boolean;
  android: boolean;
  allow_device_self_set: boolean;
  allow_emulator: boolean;
  allow_dev: boolean;
  disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none";
  owner_org: string;
  created_by: string;
  allow_device: boolean;
  allow_prod: boolean;
  electron: boolean;
  /** Stable UUID to bind RBAC roles to channel scope. */
  rbac_id: string;
  rollout_version: bigint | null;
  rollout_percentage_bps: number;
  rollout_enabled: boolean;
  rollout_id: string;
  rollout_paused_at: string | null;
  rollout_pause_reason: string | null;
  rollout_cache_ttl_seconds: number;
  auto_pause_enabled: boolean;
  auto_pause_window_minutes: number;
  auto_pause_failure_rate_bps: number | null;
  auto_pause_confidence: string;
  auto_pause_min_attempts: number | null;
  auto_pause_min_failures: number | null;
  auto_pause_action: "pause" | "rollback" | "notify";
  auto_pause_cooldown_minutes: number;
  auto_pause_last_triggered_at: string | null;
  auto_pause_last_checked_at: string | null;
  /** How /updates serves the channel bundle: all (zip+delta), zip, delta, or zip/delta only when the device is still on the store builtin version. */
  update_package: "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin";
  /** When set, the channel is paused: /updates answers channel_paused and devices keep their current bundle. */
  paused_at: string | null;
  /** Override the app incompatible bundle email setting for this channel. NULL inherits the app setting. */
  bundle_alert_enabled: boolean | null;
  version_info: { id: number; name: string; deleted: boolean } | null;
  rollout_version_info: { id: number; name: string; deleted: boolean } | null;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listCliChannelsPage.StandardQuery;
};
export declare namespace listCliChannelsPage {
  type Params = { name?: string | null; linkedVersionId?: number | bigint | string | null; appId: string; limit: number; offset: number };
  type Row = {
    id: bigint;
    created_at: string;
    name: string;
    app_id: string;
    version: bigint | null;
    updated_at: string;
    public: boolean;
    disable_auto_update_under_native: boolean;
    ios: boolean;
    android: boolean;
    allow_device_self_set: boolean;
    allow_emulator: boolean;
    allow_dev: boolean;
    disable_auto_update: "major" | "minor" | "patch" | "version_number" | "none";
    owner_org: string;
    created_by: string;
    allow_device: boolean;
    allow_prod: boolean;
    electron: boolean;
    /** Stable UUID to bind RBAC roles to channel scope. */
    rbac_id: string;
    rollout_version: bigint | null;
    rollout_percentage_bps: number;
    rollout_enabled: boolean;
    rollout_id: string;
    rollout_paused_at: string | null;
    rollout_pause_reason: string | null;
    rollout_cache_ttl_seconds: number;
    auto_pause_enabled: boolean;
    auto_pause_window_minutes: number;
    auto_pause_failure_rate_bps: number | null;
    auto_pause_confidence: string;
    auto_pause_min_attempts: number | null;
    auto_pause_min_failures: number | null;
    auto_pause_action: "pause" | "rollback" | "notify";
    auto_pause_cooldown_minutes: number;
    auto_pause_last_triggered_at: string | null;
    auto_pause_last_checked_at: string | null;
    /** How /updates serves the channel bundle: all (zip+delta), zip, delta, or zip/delta only when the device is still on the store builtin version. */
    update_package: "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin";
    /** When set, the channel is paused: /updates answers channel_paused and devices keep their current bundle. */
    paused_at: string | null;
    /** Override the app incompatible bundle email setting for this channel. NULL inherits the app setting. */
    bundle_alert_enabled: boolean | null;
    version_info: { id: number; name: string; deleted: boolean } | null;
    rollout_version_info: { id: number; name: string; deleted: boolean } | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "version"; decode(value: string): bigint }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "disable_auto_update_under_native"; decode(value: string): boolean }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "allow_device_self_set"; decode(value: string): boolean }, { readonly name: "allow_emulator"; decode(value: string): boolean }, { readonly name: "allow_dev"; decode(value: string): boolean }, { readonly name: "disable_auto_update"; decode(value: string): "major" | "minor" | "patch" | "version_number" | "none" }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "allow_device"; decode(value: string): boolean }, { readonly name: "allow_prod"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "rbac_id"; decode(value: string): string }, { readonly name: "rollout_version"; decode(value: string): bigint }, { readonly name: "rollout_percentage_bps"; decode(value: string): number }, { readonly name: "rollout_enabled"; decode(value: string): boolean }, { readonly name: "rollout_id"; decode(value: string): string }, { readonly name: "rollout_paused_at"; decode(value: string): string }, { readonly name: "rollout_pause_reason"; decode(value: string): string }, { readonly name: "rollout_cache_ttl_seconds"; decode(value: string): number }, { readonly name: "auto_pause_enabled"; decode(value: string): boolean }, { readonly name: "auto_pause_window_minutes"; decode(value: string): number }, { readonly name: "auto_pause_failure_rate_bps"; decode(value: string): number }, { readonly name: "auto_pause_confidence"; decode(value: string): string }, { readonly name: "auto_pause_min_attempts"; decode(value: string): number }, { readonly name: "auto_pause_min_failures"; decode(value: string): number }, { readonly name: "auto_pause_action"; decode(value: string): "pause" | "rollback" | "notify" }, { readonly name: "auto_pause_cooldown_minutes"; decode(value: string): number }, { readonly name: "auto_pause_last_triggered_at"; decode(value: string): string }, { readonly name: "auto_pause_last_checked_at"; decode(value: string): string }, { readonly name: "update_package"; decode(value: string): "all" | "zip" | "delta" | "zip_from_builtin" | "delta_from_builtin" }, { readonly name: "paused_at"; decode(value: string): string }, { readonly name: "bundle_alert_enabled"; decode(value: string): boolean }, { readonly name: "version_info"; decode(value: string): { id: number; name: string; deleted: boolean } }, { readonly name: "rollout_version_info"; decode(value: string): { id: number; name: string; deleted: boolean } }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT file_name, file_hash
 * FROM public.version_manifest
 * WHERE app_version_id = :appVersionId::int8
 * ORDER BY id
 * LIMIT :limit::int
 * OFFSET :offset::int
 * ```
 */
export const listCliManifestPage = reylo.definePostgresQuery({
  sql: "SELECT file_name, file_hash\nFROM public.version_manifest\nWHERE app_version_id = :appVersionId::int8\nORDER BY id\nLIMIT :limit::int\nOFFSET :offset::int\n",
  params: ["appVersionId","limit","offset"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT file_name, file_hash\nFROM public.version_manifest\nWHERE app_version_id = $1::int8\nORDER BY id\nLIMIT $2::int\nOFFSET $3::int",
  order: ["appVersionId","limit","offset"],
  marks: [[80,82],[107,109],[122,124]],
  inputs: {"appVersionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"offset":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["file_name","text"],["file_hash","text"]],
  row: (v) => ({ "file_name": v[0], "file_hash": v[1] }),
  source: "supabase/functions/_backend/private/queries/cli/list_cli_manifest_page.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appVersionId: number | bigint | string; limit: number; offset: number }, { file_name: string; file_hash: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listCliManifestPage.StandardQuery;
};
export declare namespace listCliManifestPage {
  type Params = { appVersionId: number | bigint | string; limit: number; offset: number };
  type Row = { file_name: string; file_hash: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "file_name"; decode(value: string): string }, { readonly name: "file_hash"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.get_orgs_v7()
 * LIMIT 1000
 * ```
 */
export const listCliOrganizations = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_orgs_v7()\nLIMIT 1000\n",
  params: [],
  cardinality: "many",
  text: "SELECT *\nFROM public.get_orgs_v7()\nLIMIT 1000",
  order: [],
  marks: [],
  inputs: {},
  columns: [["gid","text"],["created_by","text"],["created_at","timestamptz"],["logo","text"],["website","text"],["name","text"],["role","text"],["is_invite","bool"],["paying","bool"],["trial_left","int"],["can_use_more","bool"],["is_canceled","bool"],["app_count","int8"],["subscription_start","timestamptz"],["subscription_end","timestamptz"],["management_email","text"],["is_yearly","bool"],["stats_updated_at","timestamp"],["stats_refresh_requested_at","timestamp"],["next_stats_update_at","timestamptz"],["credit_available","decimal"],["credit_total","decimal"],["credit_next_expiration","timestamptz"],["enforcing_2fa","bool"],["2fa_has_access","bool"],["enforce_hashed_api_keys","bool"],["password_policy_config","json"],["password_has_access","bool"],["require_apikey_expiration","bool"],["max_apikey_expiration_days","int"],["enforce_encrypted_bundles","bool"],["required_encryption_key","text"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamp: reylo.readTimestamp, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "gid": v[0], "created_by": v[1], "created_at": v[2], "logo": v[3], "website": v[4], "name": v[5], "role": v[6], "is_invite": v[7], "paying": v[8], "trial_left": v[9], "can_use_more": v[10], "is_canceled": v[11], "app_count": v[12], "subscription_start": v[13], "subscription_end": v[14], "management_email": v[15], "is_yearly": v[16], "stats_updated_at": v[17], "stats_refresh_requested_at": v[18], "next_stats_update_at": v[19], "credit_available": v[20], "credit_total": v[21], "credit_next_expiration": v[22], "enforcing_2fa": v[23], "2fa_has_access": v[24], "enforce_hashed_api_keys": v[25], "password_policy_config": v[26], "password_has_access": v[27], "require_apikey_expiration": v[28], "max_apikey_expiration_days": v[29], "enforce_encrypted_bundles": v[30], "required_encryption_key": v[31] }),
  source: "supabase/functions/_backend/private/queries/cli/list_cli_organizations.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { gid: string | null; created_by: string | null; created_at: string | null; logo: string | null; website: string | null; name: string | null; role: string | null; is_invite: boolean | null; paying: boolean | null; trial_left: number | null; can_use_more: boolean | null; is_canceled: boolean | null; app_count: bigint | null; subscription_start: string | null; subscription_end: string | null; management_email: string | null; is_yearly: boolean | null; stats_updated_at: string | null; stats_refresh_requested_at: string | null; next_stats_update_at: string | null; credit_available: string | null; credit_total: string | null; credit_next_expiration: string | null; enforcing_2fa: boolean | null; "2fa_has_access": boolean | null; enforce_hashed_api_keys: boolean | null; password_policy_config: Json; password_has_access: boolean | null; require_apikey_expiration: boolean | null; max_apikey_expiration_days: number | null; enforce_encrypted_bundles: boolean | null; required_encryption_key: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listCliOrganizations.StandardQuery;
};
export declare namespace listCliOrganizations {
  type Params = Record<never, never>;
  type Row = { gid: string | null; created_by: string | null; created_at: string | null; logo: string | null; website: string | null; name: string | null; role: string | null; is_invite: boolean | null; paying: boolean | null; trial_left: number | null; can_use_more: boolean | null; is_canceled: boolean | null; app_count: bigint | null; subscription_start: string | null; subscription_end: string | null; management_email: string | null; is_yearly: boolean | null; stats_updated_at: string | null; stats_refresh_requested_at: string | null; next_stats_update_at: string | null; credit_available: string | null; credit_total: string | null; credit_next_expiration: string | null; enforcing_2fa: boolean | null; "2fa_has_access": boolean | null; enforce_hashed_api_keys: boolean | null; password_policy_config: Json; password_has_access: boolean | null; require_apikey_expiration: boolean | null; max_apikey_expiration_days: number | null; enforce_encrypted_bundles: boolean | null; required_encryption_key: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "gid"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "logo"; decode(value: string): string }, { readonly name: "website"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "role"; decode(value: string): string }, { readonly name: "is_invite"; decode(value: string): boolean }, { readonly name: "paying"; decode(value: string): boolean }, { readonly name: "trial_left"; decode(value: string): number }, { readonly name: "can_use_more"; decode(value: string): boolean }, { readonly name: "is_canceled"; decode(value: string): boolean }, { readonly name: "app_count"; decode(value: string): bigint }, { readonly name: "subscription_start"; decode(value: string): string }, { readonly name: "subscription_end"; decode(value: string): string }, { readonly name: "management_email"; decode(value: string): string }, { readonly name: "is_yearly"; decode(value: string): boolean }, { readonly name: "stats_updated_at"; decode(value: string): string }, { readonly name: "stats_refresh_requested_at"; decode(value: string): string }, { readonly name: "next_stats_update_at"; decode(value: string): string }, { readonly name: "credit_available"; decode(value: string): string }, { readonly name: "credit_total"; decode(value: string): string }, { readonly name: "credit_next_expiration"; decode(value: string): string }, { readonly name: "enforcing_2fa"; decode(value: string): boolean }, { readonly name: "2fa_has_access"; decode(value: string): boolean }, { readonly name: "enforce_hashed_api_keys"; decode(value: string): boolean }, { readonly name: "password_policy_config"; decode(value: string): Json }, { readonly name: "password_has_access"; decode(value: string): boolean }, { readonly name: "require_apikey_expiration"; decode(value: string): boolean }, { readonly name: "max_apikey_expiration_days"; decode(value: string): number }, { readonly name: "enforce_encrypted_bundles"; decode(value: string): boolean }, { readonly name: "required_encryption_key"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :versionNames::nullable(text[]) AS version_names
 * )
 * SELECT dv.version_name, dv.install, dv.fail
 * FROM public.daily_version dv
 * CROSS JOIN input
 * WHERE dv.app_id = :appId
 *   AND dv.date >= :startDate::date
 *   AND dv.date <= :endDate::date
 *   AND (input.version_names IS NULL OR dv.version_name = ANY(input.version_names))
 * LIMIT 1000
 * ```
 */
export const listDailyVersionForBundleStats = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :versionNames::nullable(text[]) AS version_names\n)\nSELECT dv.version_name, dv.install, dv.fail\nFROM public.daily_version dv\nCROSS JOIN input\nWHERE dv.app_id = :appId\n  AND dv.date >= :startDate::date\n  AND dv.date <= :endDate::date\n  AND (input.version_names IS NULL OR dv.version_name = ANY(input.version_names))\nLIMIT 1000\n",
  params: ["versionNames","appId","startDate","endDate"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text[] AS version_names\n)\nSELECT dv.version_name, dv.install, dv.fail\nFROM public.daily_version dv\nCROSS JOIN input\nWHERE dv.app_id = $2\n  AND dv.date >= $3::date\n  AND dv.date <= $4::date\n  AND (input.version_names IS NULL OR dv.version_name = ANY(input.version_names))\nLIMIT 1000",
  order: ["versionNames","appId","startDate","endDate"],
  marks: [[25,27],[163,165],[183,185],[209,211]],
  inputs: {"versionNames":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":true},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false}},
  columns: [["version_name","text"],["install","int8"],["fail","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "version_name": v[0], "install": v[1], "fail": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/queries/stats/list_daily_version_for_bundle_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionNames?: string[] | null; appId: string; startDate: string; endDate: string }, { version_name: string; install: bigint | null; fail: bigint | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listDailyVersionForBundleStats.StandardQuery;
};
export declare namespace listDailyVersionForBundleStats {
  type Params = { versionNames?: string[] | null; appId: string; startDate: string; endDate: string };
  type Row = { version_name: string; install: bigint | null; fail: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_name"; decode(value: string): string }, { readonly name: "install"; decode(value: string): bigint }, { readonly name: "fail"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT file_name, file_hash, s3_path
 * FROM public.version_manifest
 * WHERE app_version_id = :appVersionId::int8
 * LIMIT 1000
 * ```
 */
export const listDownloadManifest = reylo.definePostgresQuery({
  sql: "SELECT file_name, file_hash, s3_path\nFROM public.version_manifest\nWHERE app_version_id = :appVersionId::int8\nLIMIT 1000\n",
  params: ["appVersionId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT file_name, file_hash, s3_path\nFROM public.version_manifest\nWHERE app_version_id = $1::int8\nLIMIT 1000",
  order: ["appVersionId"],
  marks: [[89,91]],
  inputs: {"appVersionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["file_name","text"],["file_hash","text"],["s3_path","text"]],
  row: (v) => ({ "file_name": v[0], "file_hash": v[1], "s3_path": v[2] }),
  source: "supabase/functions/_backend/private/queries/bundles/list_download_manifest.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appVersionId: number | bigint | string }, { file_name: string; file_hash: string | null; s3_path: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listDownloadManifest.StandardQuery;
};
export declare namespace listDownloadManifest {
  type Params = { appVersionId: number | bigint | string };
  type Row = { file_name: string; file_hash: string | null; s3_path: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "file_name"; decode(value: string): string }, { readonly name: "file_hash"; decode(value: string): string }, { readonly name: "s3_path"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.capgo_credits_steps
 * WHERE org_id IS NULL
 * LIMIT 1000
 * ```
 */
export const listGlobalCreditSteps = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.capgo_credits_steps\nWHERE org_id IS NULL\nLIMIT 1000\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.capgo_credits_steps\nWHERE org_id IS NULL\nLIMIT 1000",
  order: [],
  marks: [],
  inputs: {},
  columns: [["id","int8"],["step_min","int8"],["step_max","int8"],["price_per_unit","float"],["type","text"],["unit_factor","int8"],["created_at","timestamptz"],["updated_at","timestamptz"],["org_id","text"]],
  readers: { float: reylo.readNumber, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "step_min": v[1], "step_max": v[2], "price_per_unit": v[3], "type": v[4], "unit_factor": v[5], "created_at": v[6], "updated_at": v[7], "org_id": v[8] }),
  key: ["id"],
  source: "supabase/functions/_backend/private/queries/credits/list_global_credit_steps.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, {
  /** The unique identifier for the pricing tier */
  id: bigint;
  /** The minimum number of credits for this tier */
  step_min: bigint;
  /** The maximum number of credits for this tier */
  step_max: bigint;
  /** The price per token in this tier */
  price_per_unit: number;
  type: string;
  /** The unit conversion factor (e.g., bytes to GB = 1073741824) */
  unit_factor: bigint;
  /** Timestamp when the tier was created */
  created_at: string;
  /** Timestamp when the tier was last updated */
  updated_at: string;
  /** Optional organization owner for this pricing tier */
  org_id: string | null;
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listGlobalCreditSteps.StandardQuery;
};
export declare namespace listGlobalCreditSteps {
  type Params = Record<never, never>;
  type Row = {
    /** The unique identifier for the pricing tier */
    id: bigint;
    /** The minimum number of credits for this tier */
    step_min: bigint;
    /** The maximum number of credits for this tier */
    step_max: bigint;
    /** The price per token in this tier */
    price_per_unit: number;
    type: string;
    /** The unit conversion factor (e.g., bytes to GB = 1073741824) */
    unit_factor: bigint;
    /** Timestamp when the tier was created */
    created_at: string;
    /** Timestamp when the tier was last updated */
    updated_at: string;
    /** Optional organization owner for this pricing tier */
    org_id: string | null;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "step_min"; decode(value: string): bigint }, { readonly name: "step_max"; decode(value: string): bigint }, { readonly name: "price_per_unit"; decode(value: string): number }, { readonly name: "type"; decode(value: string): string }, { readonly name: "unit_factor"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   COALESCE(NULLIF(app_versions.name, ''), 'unknown') AS version_name,
 *   COALESCE(NULLIF(channels.name, ''), 'unknown') AS channel_name,
 *   deploy_history.deployed_at::text AS deployed_at
 * FROM public.deploy_history
 * INNER JOIN public.app_versions ON app_versions.id = deploy_history.version_id
 * INNER JOIN public.channels ON channels.id = deploy_history.channel_id
 * WHERE deploy_history.app_id = :appId
 *   AND deploy_history.deployed_at >= :startAt::timestamptz
 *   AND deploy_history.deployed_at < :endExclusive::timestamptz
 *   AND NOT (deploy_history.channel_id = ANY(:deniedChannelIds::bigint[]))
 * ORDER BY deploy_history.deployed_at DESC
 * LIMIT 20
 * ```
 */
export const listNativeObserveReleaseMarkers = reylo.definePostgresQuery({
  sql: "SELECT\n  COALESCE(NULLIF(app_versions.name, ''), 'unknown') AS version_name,\n  COALESCE(NULLIF(channels.name, ''), 'unknown') AS channel_name,\n  deploy_history.deployed_at::text AS deployed_at\nFROM public.deploy_history\nINNER JOIN public.app_versions ON app_versions.id = deploy_history.version_id\nINNER JOIN public.channels ON channels.id = deploy_history.channel_id\nWHERE deploy_history.app_id = :appId\n  AND deploy_history.deployed_at >= :startAt::timestamptz\n  AND deploy_history.deployed_at < :endExclusive::timestamptz\n  AND NOT (deploy_history.channel_id = ANY(:deniedChannelIds::bigint[]))\nORDER BY deploy_history.deployed_at DESC\nLIMIT 20\n",
  params: ["appId","startAt","endExclusive","deniedChannelIds"],
  cardinality: "many",
  text: "SELECT\n  COALESCE(NULLIF(app_versions.name, ''), 'unknown') AS version_name,\n  COALESCE(NULLIF(channels.name, ''), 'unknown') AS channel_name,\n  deploy_history.deployed_at::text AS deployed_at\nFROM public.deploy_history\nINNER JOIN public.app_versions ON app_versions.id = deploy_history.version_id\nINNER JOIN public.channels ON channels.id = deploy_history.channel_id\nWHERE deploy_history.app_id = $1\n  AND deploy_history.deployed_at >= $2::timestamptz\n  AND deploy_history.deployed_at < $3::timestamptz\n  AND NOT (deploy_history.channel_id = ANY($4::bigint[]))\nORDER BY deploy_history.deployed_at DESC\nLIMIT 20",
  order: ["appId","startAt","endExclusive","deniedChannelIds"],
  marks: [[398,400],[437,439],[488,490],[547,549]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusive":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"deniedChannelIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["version_name","text"],["channel_name","text"],["deployed_at","text"]],
  row: (v) => ({ "version_name": v[0], "channel_name": v[1], "deployed_at": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/private/queries/stats/list_native_observe_release_markers.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; startAt: string; endExclusive: string; deniedChannelIds: (number | bigint | string)[] }, { version_name: string; channel_name: string; deployed_at: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listNativeObserveReleaseMarkers.StandardQuery;
};
export declare namespace listNativeObserveReleaseMarkers {
  type Params = { appId: string; startAt: string; endExclusive: string; deniedChannelIds: (number | bigint | string)[] };
  type Row = { version_name: string; channel_name: string; deployed_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_name"; decode(value: string): string }, { readonly name: "channel_name"; decode(value: string): string }, { readonly name: "deployed_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT app_id
 * FROM public.apps
 * WHERE owner_org = :orgId::uuid
 * ```
 */
export const listOrgAppIds = reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.apps\nWHERE owner_org = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT app_id\nFROM public.apps\nWHERE owner_org = $1::uuid",
  order: ["orgId"],
  marks: [[49,51]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  key: ["app_id"],
  source: "supabase/functions/_backend/private/queries/stats/list_org_app_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { app_id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listOrgAppIds.StandardQuery;
};
export declare namespace listOrgAppIds {
  type Params = { orgId: string };
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.capgo_credits_steps
 * WHERE org_id = :orgId::uuid
 * LIMIT 1000
 * ```
 */
export const listOrgCreditSteps = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.capgo_credits_steps\nWHERE org_id = :orgId::uuid\nLIMIT 1000\n",
  params: ["orgId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.capgo_credits_steps\nWHERE org_id = $1::uuid\nLIMIT 1000",
  order: ["orgId"],
  marks: [[56,58]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["step_min","int8"],["step_max","int8"],["price_per_unit","float"],["type","text"],["unit_factor","int8"],["created_at","timestamptz"],["updated_at","timestamptz"],["org_id","text"]],
  readers: { float: reylo.readNumber, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "step_min": v[1], "step_max": v[2], "price_per_unit": v[3], "type": v[4], "unit_factor": v[5], "created_at": v[6], "updated_at": v[7], "org_id": v[8] }),
  key: ["id"],
  source: "supabase/functions/_backend/private/queries/credits/list_org_credit_steps.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, {
  /** The unique identifier for the pricing tier */
  id: bigint;
  /** The minimum number of credits for this tier */
  step_min: bigint;
  /** The maximum number of credits for this tier */
  step_max: bigint;
  /** The price per token in this tier */
  price_per_unit: number;
  type: string;
  /** The unit conversion factor (e.g., bytes to GB = 1073741824) */
  unit_factor: bigint;
  /** Timestamp when the tier was created */
  created_at: string;
  /** Timestamp when the tier was last updated */
  updated_at: string;
  /** Optional organization owner for this pricing tier */
  org_id: string;
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listOrgCreditSteps.StandardQuery;
};
export declare namespace listOrgCreditSteps {
  type Params = { orgId: string };
  type Row = {
    /** The unique identifier for the pricing tier */
    id: bigint;
    /** The minimum number of credits for this tier */
    step_min: bigint;
    /** The maximum number of credits for this tier */
    step_max: bigint;
    /** The price per token in this tier */
    price_per_unit: number;
    type: string;
    /** The unit conversion factor (e.g., bytes to GB = 1073741824) */
    unit_factor: bigint;
    /** Timestamp when the tier was created */
    created_at: string;
    /** Timestamp when the tier was last updated */
    updated_at: string;
    /** Optional organization owner for this pricing tier */
    org_id: string;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "step_min"; decode(value: string): bigint }, { readonly name: "step_max"; decode(value: string): bigint }, { readonly name: "price_per_unit"; decode(value: string): number }, { readonly name: "type"; decode(value: string): string }, { readonly name: "unit_factor"; decode(value: string): bigint }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT
 *     :channelId::nullable(int8) AS channel_id,
 *     :deviceIds::nullable(text[]) AS device_ids
 * )
 * SELECT cd.device_id
 * FROM public.channel_devices cd
 * CROSS JOIN input
 * WHERE cd.app_id = :appId
 *   AND (input.channel_id IS NULL OR cd.channel_id = input.channel_id)
 *   AND (input.device_ids IS NULL OR cd.device_id = ANY(input.device_ids))
 * ORDER BY cd.device_id
 * LIMIT :limit::int
 * ```
 */
export const listOverrideDeviceIds = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :channelId::nullable(int8) AS channel_id,\n    :deviceIds::nullable(text[]) AS device_ids\n)\nSELECT cd.device_id\nFROM public.channel_devices cd\nCROSS JOIN input\nWHERE cd.app_id = :appId\n  AND (input.channel_id IS NULL OR cd.channel_id = input.channel_id)\n  AND (input.device_ids IS NULL OR cd.device_id = ANY(input.device_ids))\nORDER BY cd.device_id\nLIMIT :limit::int\n",
  params: ["channelId","deviceIds","appId","limit"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT\n    $1::int8 AS channel_id,\n    $2::text[] AS device_ids\n)\nSELECT cd.device_id\nFROM public.channel_devices cd\nCROSS JOIN input\nWHERE cd.app_id = $3\n  AND (input.channel_id IS NULL OR cd.channel_id = input.channel_id)\n  AND (input.device_ids IS NULL OR cd.device_id = ANY(input.device_ids))\nORDER BY cd.device_id\nLIMIT $4::int",
  order: ["channelId","deviceIds","appId","limit"],
  marks: [[29,31],[57,59],[170,172],[343,345]],
  inputs: {"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"deviceIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":true},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["device_id","text"]],
  row: (v) => ({ "device_id": v[0] }),
  key: ["device_id"],
  ordered: true,
  source: "supabase/functions/_backend/private/queries/devices/list_override_device_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ channelId?: number | bigint | string | null; deviceIds?: string[] | null; appId: string; limit: number }, { device_id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listOverrideDeviceIds.StandardQuery;
};
export declare namespace listOverrideDeviceIds {
  type Params = { channelId?: number | bigint | string | null; deviceIds?: string[] | null; appId: string; limit: number };
  type Row = { device_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT stripe_id, stripe_id_us, price_m_id, price_y_id, price_m_id_us, price_y_id_us, regional_price_ids
 * FROM public.plans
 * ```
 */
export const listPlanPriceIds = reylo.definePostgresQuery({
  sql: "SELECT stripe_id, stripe_id_us, price_m_id, price_y_id, price_m_id_us, price_y_id_us, regional_price_ids\nFROM public.plans\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT stripe_id, stripe_id_us, price_m_id, price_y_id, price_m_id_us, price_y_id_us, regional_price_ids\nFROM public.plans",
  order: [],
  marks: [],
  inputs: {},
  columns: [["stripe_id","text"],["stripe_id_us","text"],["price_m_id","text"],["price_y_id","text"],["price_m_id_us","text"],["price_y_id_us","text"],["regional_price_ids","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "stripe_id": v[0], "stripe_id_us": v[1], "price_m_id": v[2], "price_y_id": v[3], "price_m_id_us": v[4], "price_y_id_us": v[5], "regional_price_ids": v[6] }),
  key: ["stripe_id"],
  source: "supabase/functions/_backend/private/queries/plans/list_plan_price_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, {
  stripe_id: string;
  /** Stripe product id on the US Stripe account. */
  stripe_id_us: string | null;
  price_m_id: string;
  price_y_id: string;
  /** Monthly Stripe price id on the US Stripe account. */
  price_m_id_us: string | null;
  /** Yearly Stripe price id on the US Stripe account. */
  price_y_id_us: string | null;
  /** Stripe prices per regional price tier: {"<tier>": {"price_m_id", "price_y_id", "price_m_id_us", "price_y_id_us"}}. Tiers absent here sell the full price. */
  regional_price_ids: Record<string, Json>;
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listPlanPriceIds.StandardQuery;
};
export declare namespace listPlanPriceIds {
  type Params = Record<never, never>;
  type Row = {
    stripe_id: string;
    /** Stripe product id on the US Stripe account. */
    stripe_id_us: string | null;
    price_m_id: string;
    price_y_id: string;
    /** Monthly Stripe price id on the US Stripe account. */
    price_m_id_us: string | null;
    /** Yearly Stripe price id on the US Stripe account. */
    price_y_id_us: string | null;
    /** Stripe prices per regional price tier: {"<tier>": {"price_m_id", "price_y_id", "price_m_id_us", "price_y_id_us"}}. Tiers absent here sell the full price. */
    regional_price_ids: Record<string, Json>;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "stripe_id"; decode(value: string): string }, { readonly name: "stripe_id_us"; decode(value: string): string }, { readonly name: "price_m_id"; decode(value: string): string }, { readonly name: "price_y_id"; decode(value: string): string }, { readonly name: "price_m_id_us"; decode(value: string): string }, { readonly name: "price_y_id_us"; decode(value: string): string }, { readonly name: "regional_price_ids"; decode(value: string): Record<string, Json> }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.plans
 * ORDER BY price_m
 * ```
 */
export const listPlansOrderedByPrice = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.plans\nORDER BY price_m\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.plans\nORDER BY price_m",
  order: [],
  marks: [],
  inputs: {},
  columns: [["created_at","timestamptz"],["updated_at","timestamptz"],["name","text"],["description","text"],["price_m","int8"],["price_y","int8"],["stripe_id","text"],["id","text"],["price_m_id","text"],["price_y_id","text"],["storage","int8"],["bandwidth","int8"],["mau","int8"],["market_desc","text"],["build_time_unit","int8"],["credit_id","text"],["native_build_concurrency","int"],["stripe_id_us","text"],["price_m_id_us","text"],["price_y_id_us","text"],["credit_id_us","text"],["alt_price_m_ids","text[]"],["alt_price_y_ids","text[]"],["regional_price_ids","json"],["native_build_queue_priority","int"],["observe_events","int8"],["price_amounts","json"],["terminal_time_unit","int8"],["terminal_concurrency","int"],["terminal_max_session_minutes","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "updated_at": v[1], "name": v[2], "description": v[3], "price_m": v[4], "price_y": v[5], "stripe_id": v[6], "id": v[7], "price_m_id": v[8], "price_y_id": v[9], "storage": v[10], "bandwidth": v[11], "mau": v[12], "market_desc": v[13], "build_time_unit": v[14], "credit_id": v[15], "native_build_concurrency": v[16], "stripe_id_us": v[17], "price_m_id_us": v[18], "price_y_id_us": v[19], "credit_id_us": v[20], "alt_price_m_ids": v[21], "alt_price_y_ids": v[22], "regional_price_ids": v[23], "native_build_queue_priority": v[24], "observe_events": v[25], "price_amounts": v[26], "terminal_time_unit": v[27], "terminal_concurrency": v[28], "terminal_max_session_minutes": v[29] }),
  dimensions: reylo.arrayDimensions,
  key: ["stripe_id"],
  source: "supabase/functions/_backend/private/queries/plans/list_plans_ordered_by_price.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, {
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
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listPlansOrderedByPrice.StandardQuery;
};
export declare namespace listPlansOrderedByPrice {
  type Params = Record<never, never>;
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

/**
 * ```sql
 * SELECT
 *   ch.id,
 *   ch.name,
 *   ch.public,
 *   ch.rollout_enabled,
 *   ch.rollout_percentage_bps,
 *   ch.rollout_paused_at,
 *   ch.rollout_pause_reason,
 *   (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name, 'created_at', av.created_at) FROM public.app_versions av WHERE av.id = ch.version) AS version,
 *   (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name, 'created_at', av.created_at) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_version_info,
 *   COALESCE((
 *     SELECT pg_catalog.json_agg(pg_catalog.json_build_object(
 *       'deployed_at', d.deployed_at,
 *       'app_versions', (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = d.version_id)
 *     ) ORDER BY d.deployed_at DESC)
 *     FROM (
 *       SELECT dh.deployed_at, dh.version_id FROM public.deploy_history dh
 *       WHERE dh.channel_id = ch.id
 *       ORDER BY dh.deployed_at DESC
 *       LIMIT :deployHistoryLimit::int
 *     ) d
 *   ), '[]'::json) AS deploy_history
 * FROM public.channels ch
 * WHERE ch.app_id = :appId
 * ORDER BY ch.name ASC, ch.id ASC
 * LIMIT 1000
 * ```
 */
export const listReleaseLiveCandidates = reylo.definePostgresQuery({
  sql: "SELECT\n  ch.id,\n  ch.name,\n  ch.public,\n  ch.rollout_enabled,\n  ch.rollout_percentage_bps,\n  ch.rollout_paused_at,\n  ch.rollout_pause_reason,\n  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name, 'created_at', av.created_at) FROM public.app_versions av WHERE av.id = ch.version) AS version,\n  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name, 'created_at', av.created_at) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_version_info,\n  COALESCE((\n    SELECT pg_catalog.json_agg(pg_catalog.json_build_object(\n      'deployed_at', d.deployed_at,\n      'app_versions', (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = d.version_id)\n    ) ORDER BY d.deployed_at DESC)\n    FROM (\n      SELECT dh.deployed_at, dh.version_id FROM public.deploy_history dh\n      WHERE dh.channel_id = ch.id\n      ORDER BY dh.deployed_at DESC\n      LIMIT :deployHistoryLimit::int\n    ) d\n  ), '[]'::json) AS deploy_history\nFROM public.channels ch\nWHERE ch.app_id = :appId\nORDER BY ch.name ASC, ch.id ASC\nLIMIT 1000\n",
  params: ["deployHistoryLimit","appId"],
  cardinality: "many",
  text: "SELECT\n  ch.id,\n  ch.name,\n  ch.public,\n  ch.rollout_enabled,\n  ch.rollout_percentage_bps,\n  ch.rollout_paused_at,\n  ch.rollout_pause_reason,\n  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name, 'created_at', av.created_at) FROM public.app_versions av WHERE av.id = ch.version) AS version,\n  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name, 'created_at', av.created_at) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_version_info,\n  COALESCE((\n    SELECT pg_catalog.json_agg(pg_catalog.json_build_object(\n      'deployed_at', d.deployed_at,\n      'app_versions', (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = d.version_id)\n    ) ORDER BY d.deployed_at DESC)\n    FROM (\n      SELECT dh.deployed_at, dh.version_id FROM public.deploy_history dh\n      WHERE dh.channel_id = ch.id\n      ORDER BY dh.deployed_at DESC\n      LIMIT $1::int\n    ) d\n  ), '[]'::json) AS deploy_history\nFROM public.channels ch\nWHERE ch.app_id = $2\nORDER BY ch.name ASC, ch.id ASC\nLIMIT 1000",
  order: ["deployHistoryLimit","appId"],
  marks: [[946,948],[1039,1041]],
  inputs: {"deployHistoryLimit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"],["name","text"],["public","bool"],["rollout_enabled","bool"],["rollout_percentage_bps","int"],["rollout_paused_at","timestamptz"],["rollout_pause_reason","text"],["version","json"],["rollout_version_info","json"],["deploy_history","json"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "public": v[2], "rollout_enabled": v[3], "rollout_percentage_bps": v[4], "rollout_paused_at": v[5], "rollout_pause_reason": v[6], "version": v[7], "rollout_version_info": v[8], "deploy_history": v[9] }),
  nonFinite: [null,null,null,null,null,null,null,{"keys":[["id","integer"]]},{"keys":[["id","integer"]]},{"items":{"keys":[["app_versions",{"keys":[["id","integer"]]}]]},"flat":true}],
  jsonNumbers: reylo.jsonNumbers,
  key: ["id"],
  ordered: true,
  source: "supabase/functions/_backend/private/queries/stats/list_release_live_candidates.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deployHistoryLimit: number; appId: string }, { id: bigint; name: string; public: boolean; rollout_enabled: boolean; rollout_percentage_bps: number; rollout_paused_at: string | null; rollout_pause_reason: string | null; version: { id: number; name: string; created_at: string | null } | null; rollout_version_info: { id: number; name: string; created_at: string | null } | null; deploy_history: { deployed_at: string | null; app_versions: { id: number; name: string } | null }[] }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listReleaseLiveCandidates.StandardQuery;
};
export declare namespace listReleaseLiveCandidates {
  type Params = { deployHistoryLimit: number; appId: string };
  type Row = { id: bigint; name: string; public: boolean; rollout_enabled: boolean; rollout_percentage_bps: number; rollout_paused_at: string | null; rollout_pause_reason: string | null; version: { id: number; name: string; created_at: string | null } | null; rollout_version_info: { id: number; name: string; created_at: string | null } | null; deploy_history: { deployed_at: string | null; app_versions: { id: number; name: string } | null }[] };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "rollout_enabled"; decode(value: string): boolean }, { readonly name: "rollout_percentage_bps"; decode(value: string): number }, { readonly name: "rollout_paused_at"; decode(value: string): string }, { readonly name: "rollout_pause_reason"; decode(value: string): string }, { readonly name: "version"; decode(value: string): { id: number; name: string; created_at: string | null } }, { readonly name: "rollout_version_info"; decode(value: string): { id: number; name: string; created_at: string | null } }, { readonly name: "deploy_history"; decode(value: string): { deployed_at: string | null; app_versions: { id: number; name: string } | null }[] }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT a.app_id, a.name, c.id AS channel_id, c.name AS channel_name
 * FROM public.apps a
 * JOIN public.channels c ON c.app_id = a.app_id AND c.allow_device_self_set
 * WHERE a.owner_org = :orgId::uuid
 * ORDER BY a.app_id, c.name
 * LIMIT :limit::int
 * ```
 */
export const listSelfSetChannelsForOrg = reylo.definePostgresQuery({
  sql: "SELECT a.app_id, a.name, c.id AS channel_id, c.name AS channel_name\nFROM public.apps a\nJOIN public.channels c ON c.app_id = a.app_id AND c.allow_device_self_set\nWHERE a.owner_org = :orgId::uuid\nORDER BY a.app_id, c.name\nLIMIT :limit::int\n",
  params: ["orgId","limit"],
  cardinality: "many",
  text: "SELECT a.app_id, a.name, c.id AS channel_id, c.name AS channel_name\nFROM public.apps a\nJOIN public.channels c ON c.app_id = a.app_id AND c.allow_device_self_set\nWHERE a.owner_org = $1::uuid\nORDER BY a.app_id, c.name\nLIMIT $2::int",
  order: ["orgId","limit"],
  marks: [[181,183],[222,224]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["app_id","text"],["name","text"],["channel_id","int8"],["channel_name","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "app_id": v[0], "name": v[1], "channel_id": v[2], "channel_name": v[3] }),
  key: ["channel_id"],
  ordered: true,
  source: "supabase/functions/_backend/private/queries/channels/list_self_set_channels_for_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; limit: number }, { app_id: string; name: string | null; channel_id: bigint; channel_name: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listSelfSetChannelsForOrg.StandardQuery;
};
export declare namespace listSelfSetChannelsForOrg {
  type Params = { orgId: string; limit: number };
  type Row = { app_id: string; name: string | null; channel_id: bigint; channel_name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "channel_name"; decode(value: string): string }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT provider_id, provider_route_id
 * FROM public.org_custom_domains
 * WHERE org_id = :orgId::uuid
 * FOR UPDATE
 * ```
 */
export const lockOrgCustomDomainForDelete = reylo.definePostgresQuery({
  sql: "SELECT provider_id, provider_route_id\nFROM public.org_custom_domains\nWHERE org_id = :orgId::uuid\nFOR UPDATE\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT provider_id, provider_route_id\nFROM public.org_custom_domains\nWHERE org_id = $1::uuid\nFOR UPDATE",
  order: ["orgId"],
  marks: [[84,86]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["provider_id","text"],["provider_route_id","text"]],
  row: (v) => ({ "provider_id": v[0], "provider_route_id": v[1] }),
  source: "supabase/functions/_backend/private/queries/custom_domains/lock_org_custom_domain_for_delete.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { provider_id: string | null; provider_route_id: string | null }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": lockOrgCustomDomainForDelete.StandardQuery;
};
export declare namespace lockOrgCustomDomainForDelete {
  type Params = { orgId: string };
  type Row = { provider_id: string | null; provider_route_id: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "provider_id"; decode(value: string): string }, { readonly name: "provider_route_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.orgs
 * WHERE id = :orgId::uuid
 * FOR UPDATE
 * ```
 */
export const lockOrgForCustomDomain = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.orgs\nWHERE id = :orgId::uuid\nFOR UPDATE\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT id\nFROM public.orgs\nWHERE id = $1::uuid\nFOR UPDATE",
  order: ["orgId"],
  marks: [[38,40]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/private/queries/custom_domains/lock_org_for_custom_domain.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": lockOrgForCustomDomain.StandardQuery;
};
export declare namespace lockOrgForCustomDomain {
  type Params = { orgId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   COALESCE((
 *     SELECT json_agg(json_build_object(
 *       'table_name', c.relname,
 *       'column_name', a.attname,
 *       'udt', t.typname
 *     ))
 *     FROM pg_catalog.pg_attribute AS a
 *     JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid
 *     JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
 *     JOIN pg_catalog.pg_type AS t ON t.oid = a.atttypid
 *     WHERE n.nspname = 'public'
 *       AND c.relkind IN ('r', 'p', 'v')
 *       AND a.attnum > 0
 *       AND NOT a.attisdropped
 *   ), '[]'::json) AS columns,
 *   COALESCE((
 *     SELECT json_agg(json_build_object(
 *       'name', con.conname,
 *       'sourceTable', src.relname,
 *       'sourceColumn', sa.attname,
 *       'targetTable', dst.relname,
 *       'targetColumn', da.attname,
 *       'unique', EXISTS (
 *         SELECT 1
 *         FROM pg_catalog.pg_constraint AS uniq
 *         WHERE uniq.conrelid = con.conrelid
 *           AND uniq.contype IN ('u', 'p')
 *           AND uniq.conkey = con.conkey
 *       )
 *     ))
 *     FROM pg_catalog.pg_constraint AS con
 *     JOIN pg_catalog.pg_class AS src ON src.oid = con.conrelid
 *     JOIN pg_catalog.pg_namespace AS sn ON sn.oid = src.relnamespace
 *     JOIN pg_catalog.pg_class AS dst ON dst.oid = con.confrelid
 *     JOIN pg_catalog.pg_namespace AS dn ON dn.oid = dst.relnamespace
 *     JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS sk(attnum, ord) ON true
 *     JOIN pg_catalog.pg_attribute AS sa ON sa.attrelid = src.oid AND sa.attnum = sk.attnum
 *     JOIN LATERAL unnest(con.confkey) WITH ORDINALITY AS dk(attnum, ord) ON dk.ord = sk.ord
 *     JOIN pg_catalog.pg_attribute AS da ON da.attrelid = dst.oid AND da.attnum = dk.attnum
 *     WHERE con.contype = 'f'
 *       AND sn.nspname = 'public'
 *       AND dn.nspname = 'public'
 *       AND cardinality(con.conkey) = 1
 *   ), '[]'::json) AS foreign_keys,
 *   COALESCE((
 *     SELECT json_agg(json_build_object(
 *       'name', p.proname,
 *       'returns_set', p.proretset,
 *       'arg_count', p.pronargs,
 *       'default_count', p.pronargdefaults,
 *       'arg_names', p.proargnames,
 *       'arg_modes', p.proargmodes,
 *       'return_kind', ret.typtype,
 *       'arg_types', ARRAY(
 *         SELECT typ.typname::text
 *         FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY AS args(oid, ord)
 *         JOIN pg_catalog.pg_type AS typ ON typ.oid = args.oid
 *         ORDER BY args.ord
 *       )
 *     ))
 *     FROM pg_catalog.pg_proc AS p
 *     JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
 *     JOIN pg_catalog.pg_type AS ret ON ret.oid = p.prorettype
 *     WHERE n.nspname = 'public'
 *       AND p.proname = ANY(:rpcNames::text[])
 *   ), '[]'::json) AS functions
 * ```
 */
export const readConsoleQueryCatalog = reylo.definePostgresQuery({
  sql: "SELECT\n  COALESCE((\n    SELECT json_agg(json_build_object(\n      'table_name', c.relname,\n      'column_name', a.attname,\n      'udt', t.typname\n    ))\n    FROM pg_catalog.pg_attribute AS a\n    JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid\n    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace\n    JOIN pg_catalog.pg_type AS t ON t.oid = a.atttypid\n    WHERE n.nspname = 'public'\n      AND c.relkind IN ('r', 'p', 'v')\n      AND a.attnum > 0\n      AND NOT a.attisdropped\n  ), '[]'::json) AS columns,\n  COALESCE((\n    SELECT json_agg(json_build_object(\n      'name', con.conname,\n      'sourceTable', src.relname,\n      'sourceColumn', sa.attname,\n      'targetTable', dst.relname,\n      'targetColumn', da.attname,\n      'unique', EXISTS (\n        SELECT 1\n        FROM pg_catalog.pg_constraint AS uniq\n        WHERE uniq.conrelid = con.conrelid\n          AND uniq.contype IN ('u', 'p')\n          AND uniq.conkey = con.conkey\n      )\n    ))\n    FROM pg_catalog.pg_constraint AS con\n    JOIN pg_catalog.pg_class AS src ON src.oid = con.conrelid\n    JOIN pg_catalog.pg_namespace AS sn ON sn.oid = src.relnamespace\n    JOIN pg_catalog.pg_class AS dst ON dst.oid = con.confrelid\n    JOIN pg_catalog.pg_namespace AS dn ON dn.oid = dst.relnamespace\n    JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS sk(attnum, ord) ON true\n    JOIN pg_catalog.pg_attribute AS sa ON sa.attrelid = src.oid AND sa.attnum = sk.attnum\n    JOIN LATERAL unnest(con.confkey) WITH ORDINALITY AS dk(attnum, ord) ON dk.ord = sk.ord\n    JOIN pg_catalog.pg_attribute AS da ON da.attrelid = dst.oid AND da.attnum = dk.attnum\n    WHERE con.contype = 'f'\n      AND sn.nspname = 'public'\n      AND dn.nspname = 'public'\n      AND cardinality(con.conkey) = 1\n  ), '[]'::json) AS foreign_keys,\n  COALESCE((\n    SELECT json_agg(json_build_object(\n      'name', p.proname,\n      'returns_set', p.proretset,\n      'arg_count', p.pronargs,\n      'default_count', p.pronargdefaults,\n      'arg_names', p.proargnames,\n      'arg_modes', p.proargmodes,\n      'return_kind', ret.typtype,\n      'arg_types', ARRAY(\n        SELECT typ.typname::text\n        FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY AS args(oid, ord)\n        JOIN pg_catalog.pg_type AS typ ON typ.oid = args.oid\n        ORDER BY args.ord\n      )\n    ))\n    FROM pg_catalog.pg_proc AS p\n    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace\n    JOIN pg_catalog.pg_type AS ret ON ret.oid = p.prorettype\n    WHERE n.nspname = 'public'\n      AND p.proname = ANY(:rpcNames::text[])\n  ), '[]'::json) AS functions\n",
  params: ["rpcNames"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT\n  COALESCE((\n    SELECT json_agg(json_build_object(\n      'table_name', c.relname,\n      'column_name', a.attname,\n      'udt', t.typname\n    ))\n    FROM pg_catalog.pg_attribute AS a\n    JOIN pg_catalog.pg_class AS c ON c.oid = a.attrelid\n    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace\n    JOIN pg_catalog.pg_type AS t ON t.oid = a.atttypid\n    WHERE n.nspname = 'public'\n      AND c.relkind IN ('r', 'p', 'v')\n      AND a.attnum > 0\n      AND NOT a.attisdropped\n  ), '[]'::json) AS columns,\n  COALESCE((\n    SELECT json_agg(json_build_object(\n      'name', con.conname,\n      'sourceTable', src.relname,\n      'sourceColumn', sa.attname,\n      'targetTable', dst.relname,\n      'targetColumn', da.attname,\n      'unique', EXISTS (\n        SELECT 1\n        FROM pg_catalog.pg_constraint AS uniq\n        WHERE uniq.conrelid = con.conrelid\n          AND uniq.contype IN ('u', 'p')\n          AND uniq.conkey = con.conkey\n      )\n    ))\n    FROM pg_catalog.pg_constraint AS con\n    JOIN pg_catalog.pg_class AS src ON src.oid = con.conrelid\n    JOIN pg_catalog.pg_namespace AS sn ON sn.oid = src.relnamespace\n    JOIN pg_catalog.pg_class AS dst ON dst.oid = con.confrelid\n    JOIN pg_catalog.pg_namespace AS dn ON dn.oid = dst.relnamespace\n    JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS sk(attnum, ord) ON true\n    JOIN pg_catalog.pg_attribute AS sa ON sa.attrelid = src.oid AND sa.attnum = sk.attnum\n    JOIN LATERAL unnest(con.confkey) WITH ORDINALITY AS dk(attnum, ord) ON dk.ord = sk.ord\n    JOIN pg_catalog.pg_attribute AS da ON da.attrelid = dst.oid AND da.attnum = dk.attnum\n    WHERE con.contype = 'f'\n      AND sn.nspname = 'public'\n      AND dn.nspname = 'public'\n      AND cardinality(con.conkey) = 1\n  ), '[]'::json) AS foreign_keys,\n  COALESCE((\n    SELECT json_agg(json_build_object(\n      'name', p.proname,\n      'returns_set', p.proretset,\n      'arg_count', p.pronargs,\n      'default_count', p.pronargdefaults,\n      'arg_names', p.proargnames,\n      'arg_modes', p.proargmodes,\n      'return_kind', ret.typtype,\n      'arg_types', ARRAY(\n        SELECT typ.typname::text\n        FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY AS args(oid, ord)\n        JOIN pg_catalog.pg_type AS typ ON typ.oid = args.oid\n        ORDER BY args.ord\n      )\n    ))\n    FROM pg_catalog.pg_proc AS p\n    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace\n    JOIN pg_catalog.pg_type AS ret ON ret.oid = p.prorettype\n    WHERE n.nspname = 'public'\n      AND p.proname = ANY($1::text[])\n  ), '[]'::json) AS functions",
  order: ["rpcNames"],
  marks: [[2511,2513]],
  inputs: {"rpcNames":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["columns","json"],["foreign_keys","json"],["functions","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "columns": v[0], "foreign_keys": v[1], "functions": v[2] }),
  nonFinite: [{"items":false,"flat":true},{"items":false,"flat":true},{"items":{"keys":[["arg_names",{"items":false,"flat":true}],["arg_modes",{"items":false,"flat":true}]]},"flat":true}],
  jsonNumbers: reylo.jsonNumbers,
  source: "supabase/functions/_backend/private/queries/console/read_console_query_catalog.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ rpcNames: string[] }, { columns: { table_name: string; column_name: string; udt: string }[]; foreign_keys: { name: string; sourceTable: string; sourceColumn: string; targetTable: string; targetColumn: string; unique: Json }[]; functions: { name: string; returns_set: boolean; arg_count: number; default_count: number; arg_names: (string | null)[] | null; arg_modes: (string | null)[] | null; return_kind: string; arg_types: Json }[] }, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": readConsoleQueryCatalog.StandardQuery;
};
export declare namespace readConsoleQueryCatalog {
  type Params = { rpcNames: string[] };
  type Row = { columns: { table_name: string; column_name: string; udt: string }[]; foreign_keys: { name: string; sourceTable: string; sourceColumn: string; targetTable: string; targetColumn: string; unique: Json }[]; functions: { name: string; returns_set: boolean; arg_count: number; default_count: number; arg_names: (string | null)[] | null; arg_modes: (string | null)[] | null; return_kind: string; arg_types: Json }[] };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "columns"; decode(value: string): { table_name: string; column_name: string; udt: string }[] }, { readonly name: "foreign_keys"; decode(value: string): { name: string; sourceTable: string; sourceColumn: string; targetTable: string; targetColumn: string; unique: Json }[] }, { readonly name: "functions"; decode(value: string): { name: string; returns_set: boolean; arg_count: number; default_count: number; arg_names: (string | null)[] | null; arg_modes: (string | null)[] | null; return_kind: string; arg_types: Json }[] }] } }
}

/**
 * ```sql
 * INSERT INTO public.org_custom_domains (org_id, hostname)
 * VALUES (:orgId::uuid, :hostname)
 * ON CONFLICT DO NOTHING
 * RETURNING org_id
 * ```
 */
export const reserveOrgCustomDomain = reylo.definePostgresQuery({
  sql: "INSERT INTO public.org_custom_domains (org_id, hostname)\nVALUES (:orgId::uuid, :hostname)\nON CONFLICT DO NOTHING\nRETURNING org_id\n",
  params: ["orgId","hostname"],
  cardinality: "maybeOne",
  text: "INSERT INTO public.org_custom_domains (org_id, hostname)\nVALUES ($1::uuid, $2)\nON CONFLICT DO NOTHING\nRETURNING org_id",
  order: ["orgId","hostname"],
  marks: [[65,67],[75,77]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"hostname":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["org_id","text"]],
  row: (v) => ({ "org_id": v[0] }),
  source: "supabase/functions/_backend/private/queries/custom_domains/reserve_org_custom_domain.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; hostname: string }, { org_id: string }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "created_at" | "hostname" | "org_id"; table: "org_custom_domains" };
  "23503": { constraint: "org_custom_domains_org_id_fkey"; table: "org_custom_domains" | "orgs" };
  "23505": { constraint: "org_custom_domains_hostname_key" | "org_custom_domains_pkey" | "org_custom_domains_provider_id_key" | "org_custom_domains_provider_route_id_key"; table: "org_custom_domains" };
  "23514": { constraint: "org_custom_domains_hostname"; table: "org_custom_domains" };
}>> & {
  readonly source: string;
  readonly "~standard": reserveOrgCustomDomain.StandardQuery;
};
export declare namespace reserveOrgCustomDomain {
  type Params = { orgId: string; hostname: string };
  type Row = { org_id: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "hostname" | "org_id"; table: "org_custom_domains" };
    "23503": { constraint: "org_custom_domains_org_id_fkey"; table: "org_custom_domains" | "orgs" };
    "23505": { constraint: "org_custom_domains_hostname_key" | "org_custom_domains_pkey" | "org_custom_domains_provider_id_key" | "org_custom_domains_provider_route_id_key"; table: "org_custom_domains" };
    "23514": { constraint: "org_custom_domains_hostname"; table: "org_custom_domains" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.app_versions
 * SET r2_path = :r2Path
 * WHERE id = :versionId::int8
 * ```
 */
export const setAppVersionR2Path = reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions\nSET r2_path = :r2Path\nWHERE id = :versionId::int8\n",
  params: ["r2Path","versionId"],
  cardinality: "none",
  text: "UPDATE public.app_versions\nSET r2_path = $1\nWHERE id = $2::int8",
  order: ["r2Path","versionId"],
  marks: [[41,43],[55,57]],
  inputs: {"r2Path":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/queries/bundles/set_app_version_r2_path.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ r2Path?: string | null; versionId: number | bigint | string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": setAppVersionR2Path.StandardQuery;
};
export declare namespace setAppVersionR2Path {
  type Params = { r2Path?: string | null; versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.app_versions
 * SET deleted = :deleted::boolean
 * WHERE app_id = :appId
 *   AND deleted = :previousDeleted::boolean
 *   AND name = ANY(:names::text[])
 * RETURNING name
 * ```
 */
export const setCliBundlesDeleted = reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions\nSET deleted = :deleted::boolean\nWHERE app_id = :appId\n  AND deleted = :previousDeleted::boolean\n  AND name = ANY(:names::text[])\nRETURNING name\n",
  params: ["deleted","appId","previousDeleted","names"],
  cardinality: "many",
  text: "UPDATE public.app_versions\nSET deleted = $1::boolean\nWHERE app_id = $2\n  AND deleted = $3::boolean\n  AND name = ANY($4::text[])\nRETURNING name",
  order: ["deleted","appId","previousDeleted","names"],
  marks: [[41,43],[68,70],[87,89],[116,118]],
  inputs: {"deleted":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"previousDeleted":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"names":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["name","text"]],
  row: (v) => ({ "name": v[0] }),
  source: "supabase/functions/_backend/private/queries/cli/set_cli_bundles_deleted.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deleted: boolean; appId: string; previousDeleted: boolean; names: string[] }, { name: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": setCliBundlesDeleted.StandardQuery;
};
export declare namespace setCliBundlesDeleted {
  type Params = { deleted: boolean; appId: string; previousDeleted: boolean; names: string[] };
  type Row = { name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.org_custom_domains
 * SET provider_id = :providerId,
 *     provider_route_id = :providerRouteId::nullable(text)
 * WHERE org_id = :orgId::uuid
 * ```
 */
export const setOrgCustomDomainProvider = reylo.definePostgresQuery({
  sql: "UPDATE public.org_custom_domains\nSET provider_id = :providerId,\n    provider_route_id = :providerRouteId::nullable(text)\nWHERE org_id = :orgId::uuid\n",
  params: ["providerId","providerRouteId","orgId"],
  cardinality: "none",
  text: "UPDATE public.org_custom_domains\nSET provider_id = $1,\n    provider_route_id = $2::text\nWHERE org_id = $3::uuid",
  order: ["providerId","providerRouteId","orgId"],
  marks: [[51,53],[79,81],[103,105]],
  inputs: {"providerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"providerRouteId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/queries/custom_domains/set_org_custom_domain_provider.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ providerId?: string | null; providerRouteId?: string | null; orgId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "created_at" | "hostname" | "org_id"; table: "org_custom_domains" };
  "23503": { constraint: "org_custom_domains_org_id_fkey"; table: "org_custom_domains" | "orgs" };
  "23505": { constraint: "org_custom_domains_hostname_key" | "org_custom_domains_pkey" | "org_custom_domains_provider_id_key" | "org_custom_domains_provider_route_id_key"; table: "org_custom_domains" };
  "23514": { constraint: "org_custom_domains_hostname"; table: "org_custom_domains" };
}>> & {
  readonly source: string;
  readonly "~standard": setOrgCustomDomainProvider.StandardQuery;
};
export declare namespace setOrgCustomDomainProvider {
  type Params = { providerId?: string | null; providerRouteId?: string | null; orgId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "hostname" | "org_id"; table: "org_custom_domains" };
    "23503": { constraint: "org_custom_domains_org_id_fkey"; table: "org_custom_domains" | "orgs" };
    "23505": { constraint: "org_custom_domains_hostname_key" | "org_custom_domains_pkey" | "org_custom_domains_provider_id_key" | "org_custom_domains_provider_route_id_key"; table: "org_custom_domains" };
    "23514": { constraint: "org_custom_domains_hostname"; table: "org_custom_domains" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.top_up_usage_credits(
 *   p_org_id => :orgId::uuid,
 *   p_amount => :amount,
 *   p_source => :source,
 *   p_notes => :notes,
 *   p_source_ref => :sourceRef::jsonb
 * )
 * LIMIT 2
 * ```
 */
export const topUpUsageCredits = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.top_up_usage_credits(\n  p_org_id => :orgId::uuid,\n  p_amount => :amount,\n  p_source => :source,\n  p_notes => :notes,\n  p_source_ref => :sourceRef::jsonb\n)\nLIMIT 2\n",
  params: ["orgId","amount","source","notes","sourceRef"],
  cardinality: "many",
  text: "SELECT *\nFROM public.top_up_usage_credits(\n  p_org_id => $1::uuid,\n  p_amount => $2,\n  p_source => $3,\n  p_notes => $4,\n  p_source_ref => $5::jsonb\n)\nLIMIT 2",
  order: ["orgId","amount","source","notes","sourceRef"],
  marks: [[57,59],[81,83],[99,101],[116,118],[138,140]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"amount":{"type":{"kind":"decimal","min_scale":0,"max_scale":16383,"exclusive_min":"-1e131072","exclusive_max":"1e131072","infinity":true,"nan":true,"label":"numeric"},"kind":"decimal","nullable":false},"source":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"notes":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"sourceRef":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["grant_id","text"],["transaction_id","int8"],["available_credits","decimal"],["total_credits","decimal"],["next_expiration","timestamptz"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "grant_id": v[0], "transaction_id": v[1], "available_credits": v[2], "total_credits": v[3], "next_expiration": v[4] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/private/queries/credits/top_up_usage_credits.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; amount: string; source: string; notes: string; sourceRef: JsonInput }, { grant_id: string | null; transaction_id: bigint | null; available_credits: string | null; total_credits: string | null; next_expiration: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": topUpUsageCredits.StandardQuery;
};
export declare namespace topUpUsageCredits {
  type Params = { orgId: string; amount: string; source: string; notes: string; sourceRef: JsonInput };
  type Row = { grant_id: string | null; transaction_id: bigint | null; available_credits: string | null; total_credits: string | null; next_expiration: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "grant_id"; decode(value: string): string }, { readonly name: "transaction_id"; decode(value: string): bigint }, { readonly name: "available_credits"; decode(value: string): string }, { readonly name: "total_credits"; decode(value: string): string }, { readonly name: "next_expiration"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.orgs
 * SET management_email = :email
 * WHERE id = :orgId::uuid
 * RETURNING id
 * ```
 */
export const updateOrgManagementEmail = reylo.definePostgresQuery({
  sql: "UPDATE public.orgs\nSET management_email = :email\nWHERE id = :orgId::uuid\nRETURNING id\n",
  params: ["email","orgId"],
  cardinality: "maybeOne",
  text: "UPDATE public.orgs\nSET management_email = $1\nWHERE id = $2::uuid\nRETURNING id",
  order: ["email","orgId"],
  marks: [[42,44],[56,58]],
  inputs: {"email":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/private/queries/billing/update_org_management_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ email: string; orgId: string }, { id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": updateOrgManagementEmail.StandardQuery;
};
export declare namespace updateOrgManagementEmail {
  type Params = { email: string; orgId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.users
 * SET email_preferences = :emailPreferences::jsonb,
 *     enable_notifications = :enableNotifications::boolean,
 *     opt_for_newsletters = :optForNewsletters::boolean
 * WHERE id = :userId::uuid
 * RETURNING id, email, enable_notifications, opt_for_newsletters, email_preferences
 * ```
 */
export const updateUserEmailPreferences = reylo.definePostgresQuery({
  sql: "UPDATE public.users\nSET email_preferences = :emailPreferences::jsonb,\n    enable_notifications = :enableNotifications::boolean,\n    opt_for_newsletters = :optForNewsletters::boolean\nWHERE id = :userId::uuid\nRETURNING id, email, enable_notifications, opt_for_newsletters, email_preferences\n",
  params: ["emailPreferences","enableNotifications","optForNewsletters","userId"],
  cardinality: "maybeOne",
  text: "UPDATE public.users\nSET email_preferences = $1::jsonb,\n    enable_notifications = $2::boolean,\n    opt_for_newsletters = $3::boolean\nWHERE id = $4::uuid\nRETURNING id, email, enable_notifications, opt_for_newsletters, email_preferences",
  order: ["emailPreferences","enableNotifications","optForNewsletters","userId"],
  marks: [[44,46],[82,84],[121,123],[144,146]],
  inputs: {"emailPreferences":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"enableNotifications":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"optForNewsletters":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["email","text"],["enable_notifications","bool"],["opt_for_newsletters","bool"],["email_preferences","json"]],
  readers: { bool: reylo.readBool, json: reylo.readJson },
  row: (v) => ({ "id": v[0], "email": v[1], "enable_notifications": v[2], "opt_for_newsletters": v[3], "email_preferences": v[4] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/private/queries/email_preferences/update_user_email_preferences.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  /** Per-user email notification preferences. Keys: usage_limit, credit_usage, onboarding, builder_onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected, cli_realtime_feed, bundle_incompatible, security_updates. Values are booleans. security_updates defaults false (opt-in). */
  emailPreferences: JsonInput;
  enableNotifications: boolean;
  optForNewsletters: boolean;
  userId: string;
}, {
  id: string;
  email: string;
  enable_notifications: boolean;
  opt_for_newsletters: boolean;
  /** Per-user email notification preferences. Keys: usage_limit, credit_usage, onboarding, builder_onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected, cli_realtime_feed, bundle_incompatible, security_updates. Values are booleans. security_updates defaults false (opt-in). */
  email_preferences: Json;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": updateUserEmailPreferences.StandardQuery;
};
export declare namespace updateUserEmailPreferences {
  type Params = {
    /** Per-user email notification preferences. Keys: usage_limit, credit_usage, onboarding, builder_onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected, cli_realtime_feed, bundle_incompatible, security_updates. Values are booleans. security_updates defaults false (opt-in). */
    emailPreferences: JsonInput;
    enableNotifications: boolean;
    optForNewsletters: boolean;
    userId: string;
  };
  type Row = {
    id: string;
    email: string;
    enable_notifications: boolean;
    opt_for_newsletters: boolean;
    /** Per-user email notification preferences. Keys: usage_limit, credit_usage, onboarding, builder_onboarding, weekly_stats, monthly_stats, billing_period_stats, deploy_stats_24h, bundle_created, bundle_deployed, device_error, channel_self_rejected, cli_realtime_feed, bundle_incompatible, security_updates. Values are booleans. security_updates defaults false (opt-in). */
    email_preferences: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "enable_notifications"; decode(value: string): boolean }, { readonly name: "opt_for_newsletters"; decode(value: string): boolean }, { readonly name: "email_preferences"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * INSERT INTO public.channel_devices (app_id, channel_id, device_id, owner_org, is_self_set)
 * VALUES (:appId, :channelId::int8, :deviceId, :ownerOrg::uuid, :isSelfSet::boolean)
 * ON CONFLICT (app_id, device_id) DO UPDATE SET
 *   app_id = EXCLUDED.app_id,
 *   channel_id = EXCLUDED.channel_id,
 *   device_id = EXCLUDED.device_id,
 *   owner_org = EXCLUDED.owner_org,
 *   is_self_set = EXCLUDED.is_self_set
 * ```
 */
export const upsertChannelDeviceOverride = reylo.definePostgresQuery({
  sql: "INSERT INTO public.channel_devices (app_id, channel_id, device_id, owner_org, is_self_set)\nVALUES (:appId, :channelId::int8, :deviceId, :ownerOrg::uuid, :isSelfSet::boolean)\nON CONFLICT (app_id, device_id) DO UPDATE SET\n  app_id = EXCLUDED.app_id,\n  channel_id = EXCLUDED.channel_id,\n  device_id = EXCLUDED.device_id,\n  owner_org = EXCLUDED.owner_org,\n  is_self_set = EXCLUDED.is_self_set\n",
  params: ["appId","channelId","deviceId","ownerOrg","isSelfSet"],
  cardinality: "none",
  text: "INSERT INTO public.channel_devices (app_id, channel_id, device_id, owner_org, is_self_set)\nVALUES ($1, $2::int8, $3, $4::uuid, $5::boolean)\nON CONFLICT (app_id, device_id) DO UPDATE SET\n  app_id = EXCLUDED.app_id,\n  channel_id = EXCLUDED.channel_id,\n  device_id = EXCLUDED.device_id,\n  owner_org = EXCLUDED.owner_org,\n  is_self_set = EXCLUDED.is_self_set",
  order: ["appId","channelId","deviceId","ownerOrg","isSelfSet"],
  marks: [[99,101],[103,105],[113,115],[117,119],[127,129]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"deviceId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"isSelfSet":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/private/queries/channels/upsert_channel_device_override.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  appId: string;
  channelId: number | bigint | string;
  deviceId: string;
  ownerOrg: string;
  /** Written by the device through /channel_self. Only these rows expire (cleanup_old_channel_devices); console/API overrides never expire. */
  isSelfSet: boolean;
}, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": upsertChannelDeviceOverride.StandardQuery;
};
export declare namespace upsertChannelDeviceOverride {
  type Params = {
    appId: string;
    channelId: number | bigint | string;
    deviceId: string;
    ownerOrg: string;
    /** Written by the device through /channel_self. Only these rows expire (cleanup_old_channel_devices); console/API overrides never expire. */
    isSelfSet: boolean;
  };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}
