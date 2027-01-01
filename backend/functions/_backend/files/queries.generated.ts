// Written by `reylo generate typescript` from backend/functions/_backend/files/queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Query, QueryColumns } from "reylo";

export const findDeletedAttachmentVersion = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT deleted, deleted_at\nFROM public.app_versions\nWHERE r2_path = :r2Path\n  AND (COALESCE(deleted, false) = true OR deleted_at IS NOT NULL)\nLIMIT 1\n",
  params: ["r2Path"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT deleted, deleted_at\nFROM public.app_versions\nWHERE r2_path = $1\n  AND (COALESCE(deleted, false) = true OR deleted_at IS NOT NULL)\nLIMIT 1",
  order: ["r2Path"],
  marks: [[68,70]],
  inputs: {"r2Path":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["deleted","bool"],["deleted_at","timestamptz"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "deleted": v[0], "deleted_at": v[1] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/files/queries/find_deleted_attachment_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findDeletedAttachmentVersion.Params, findDeletedAttachmentVersion.Row, "maybeOne", "postgres", findDeletedAttachmentVersion.QueryError> & QueryColumns<findDeletedAttachmentVersion.Row> & {
  readonly source: string;
  readonly "~standard": findDeletedAttachmentVersion.StandardQuery;
};
export declare namespace findDeletedAttachmentVersion {
  type Params = { r2Path: string };
  type Row = { deleted: boolean; deleted_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "deleted"; decode(value: string): boolean }, { readonly name: "deleted_at"; decode(value: string): string }] } }
}

export const findPreviewManifestEntry = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT s3_path, file_name\nFROM public.version_manifest\nWHERE app_version_id = :versionId AND file_name = ANY(:fileNames::text[])\nLIMIT 1\n",
  params: ["versionId","fileNames"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT s3_path, file_name\nFROM public.version_manifest\nWHERE app_version_id = $1 AND file_name = ANY($2::text[])\nLIMIT 1",
  order: ["versionId","fileNames"],
  marks: [[78,80],[101,103]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"fileNames":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["s3_path","text"],["file_name","text"]],
  row: (v) => ({ "s3_path": v[0], "file_name": v[1] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/files/queries/find_preview_manifest_entry.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findPreviewManifestEntry.Params, findPreviewManifestEntry.Row, "maybeOne", "postgres", findPreviewManifestEntry.QueryError> & QueryColumns<findPreviewManifestEntry.Row> & {
  readonly source: string;
  readonly "~standard": findPreviewManifestEntry.StandardQuery;
};
export declare namespace findPreviewManifestEntry {
  type Params = { versionId: number | bigint | string; fileNames: string[] };
  type Row = { s3_path: string | null; file_name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "s3_path"; decode(value: string): string }, { readonly name: "file_name"; decode(value: string): string }] } }
}

export const findReadyBundleByPath = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.app_versions\nWHERE owner_org = :ownerOrg\n  AND app_id = :appId\n  AND r2_path = :r2Path\n  AND COALESCE(deleted, false) = false\n  AND storage_provider IS DISTINCT FROM 'r2-direct'\nLIMIT 1\n",
  params: ["ownerOrg","appId","r2Path"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id\nFROM public.app_versions\nWHERE owner_org = $1\n  AND app_id = $2\n  AND r2_path = $3\n  AND COALESCE(deleted, false) = false\n  AND storage_provider IS DISTINCT FROM 'r2-direct'\nLIMIT 1",
  order: ["ownerOrg","appId","r2Path"],
  marks: [[53,55],[71,73],[90,92]],
  inputs: {"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"r2Path":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/files/queries/find_ready_bundle_by_path.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findReadyBundleByPath.Params, findReadyBundleByPath.Row, "maybeOne", "postgres", findReadyBundleByPath.QueryError> & QueryColumns<findReadyBundleByPath.Row> & {
  readonly source: string;
  readonly "~standard": findReadyBundleByPath.StandardQuery;
};
export declare namespace findReadyBundleByPath {
  type Params = { ownerOrg: string; appId: string; r2Path: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

export const getAppPreviewById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id, allow_preview\nFROM public.apps\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT app_id, allow_preview\nFROM public.apps\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[61,63]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["allow_preview","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "app_id": v[0], "allow_preview": v[1] }),
  outer: {},
  source: "backend/functions/_backend/files/queries/get_app_preview_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAppPreviewById.Params, getAppPreviewById.Row, "maybeOne", "postgres", getAppPreviewById.QueryError> & QueryColumns<getAppPreviewById.Row> & {
  readonly source: string;
  readonly "~standard": getAppPreviewById.StandardQuery;
};
export declare namespace getAppPreviewById {
  type Params = { appId: string };
  type Row = {
    app_id: string;
    /** When true, bundle preview is enabled for this app */
    allow_preview: boolean;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "allow_preview"; decode(value: string): boolean }] } }
}

export const getAppPreviewByIdIlike = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id, allow_preview\nFROM public.apps\nWHERE pg_catalog.lower(app_id) = pg_catalog.lower(:appId)\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT app_id, allow_preview\nFROM public.apps\nWHERE pg_catalog.lower(app_id) = pg_catalog.lower($1)\nLIMIT 1",
  order: ["appId"],
  marks: [[96,98]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["app_id","text"],["allow_preview","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "app_id": v[0], "allow_preview": v[1] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/files/queries/get_app_preview_by_id_ilike.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAppPreviewByIdIlike.Params, getAppPreviewByIdIlike.Row, "maybeOne", "postgres", getAppPreviewByIdIlike.QueryError> & QueryColumns<getAppPreviewByIdIlike.Row> & {
  readonly source: string;
  readonly "~standard": getAppPreviewByIdIlike.StandardQuery;
};
export declare namespace getAppPreviewByIdIlike {
  type Params = { appId: string };
  type Row = {
    app_id: string;
    /** When true, bundle preview is enabled for this app */
    allow_preview: boolean;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "allow_preview"; decode(value: string): boolean }] } }
}

export const getChannelPreviewVersion = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT version\nFROM public.channels\nWHERE app_id = :appId AND id = :channelId\n",
  params: ["appId","channelId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT version\nFROM public.channels\nWHERE app_id = $1 AND id = $2",
  order: ["appId","channelId"],
  marks: [[51,53],[63,65]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["version","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "version": v[0] }),
  outer: {},
  source: "backend/functions/_backend/files/queries/get_channel_preview_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getChannelPreviewVersion.Params, getChannelPreviewVersion.Row, "maybeOne", "postgres", getChannelPreviewVersion.QueryError> & QueryColumns<getChannelPreviewVersion.Row> & {
  readonly source: string;
  readonly "~standard": getChannelPreviewVersion.StandardQuery;
};
export declare namespace getChannelPreviewVersion {
  type Params = { appId: string; channelId: number | bigint | string };
  type Row = { version: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version"; decode(value: string): bigint }] } }
}

export const getPreviewBundleInfo = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, session_key, manifest_count\nFROM public.app_versions\nWHERE app_id = :appId AND id = :versionId\n",
  params: ["appId","versionId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, session_key, manifest_count\nFROM public.app_versions\nWHERE app_id = $1 AND id = $2",
  order: ["appId","versionId"],
  marks: [[79,81],[91,93]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["session_key","text"],["manifest_count","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "session_key": v[1], "manifest_count": v[2] }),
  outer: {},
  source: "backend/functions/_backend/files/queries/get_preview_bundle_info.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getPreviewBundleInfo.Params, getPreviewBundleInfo.Row, "maybeOne", "postgres", getPreviewBundleInfo.QueryError> & QueryColumns<getPreviewBundleInfo.Row> & {
  readonly source: string;
  readonly "~standard": getPreviewBundleInfo.StandardQuery;
};
export declare namespace getPreviewBundleInfo {
  type Params = { appId: string; versionId: number | bigint | string };
  type Row = { id: bigint; session_key: string | null; manifest_count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "session_key"; decode(value: string): string }, { readonly name: "manifest_count"; decode(value: string): number }] } }
}

export const getPreviewBundlePayload = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, name, checksum, session_key, manifest_count, r2_path, external_url\nFROM public.app_versions\nWHERE app_id = :appId AND id = :versionId\n",
  params: ["appId","versionId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT id, name, checksum, session_key, manifest_count, r2_path, external_url\nFROM public.app_versions\nWHERE app_id = $1 AND id = $2",
  order: ["appId","versionId"],
  marks: [[118,120],[130,132]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["name","text"],["checksum","text"],["session_key","text"],["manifest_count","int"],["r2_path","text"],["external_url","text"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "name": v[1], "checksum": v[2], "session_key": v[3], "manifest_count": v[4], "r2_path": v[5], "external_url": v[6] }),
  outer: {},
  source: "backend/functions/_backend/files/queries/get_preview_bundle_payload.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getPreviewBundlePayload.Params, getPreviewBundlePayload.Row, "maybeOne", "postgres", getPreviewBundlePayload.QueryError> & QueryColumns<getPreviewBundlePayload.Row> & {
  readonly source: string;
  readonly "~standard": getPreviewBundlePayload.StandardQuery;
};
export declare namespace getPreviewBundlePayload {
  type Params = { appId: string; versionId: number | bigint | string };
  type Row = { id: bigint; name: string; checksum: string | null; session_key: string | null; manifest_count: number; r2_path: string | null; external_url: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "checksum"; decode(value: string): string }, { readonly name: "session_key"; decode(value: string): string }, { readonly name: "manifest_count"; decode(value: string): number }, { readonly name: "r2_path"; decode(value: string): string }, { readonly name: "external_url"; decode(value: string): string }] } }
}

export const listBundleVersionsByUploadPath = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.app_versions\nWHERE owner_org = :ownerOrg\n  AND app_id = :appId\n  AND (name = :bundleName OR r2_path = :r2Path)\n  AND COALESCE(deleted, false) = false\n",
  params: ["ownerOrg","appId","bundleName","r2Path"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id\nFROM public.app_versions\nWHERE owner_org = $1\n  AND app_id = $2\n  AND (name = $3 OR r2_path = $4)\n  AND COALESCE(deleted, false) = false",
  order: ["ownerOrg","appId","bundleName","r2Path"],
  marks: [[53,55],[71,73],[88,90],[104,106]],
  inputs: {"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"bundleName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"r2Path":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/files/queries/list_bundle_versions_by_upload_path.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listBundleVersionsByUploadPath.Params, listBundleVersionsByUploadPath.Row, "many", "postgres", listBundleVersionsByUploadPath.QueryError> & QueryColumns<listBundleVersionsByUploadPath.Row> & {
  readonly source: string;
  readonly "~standard": listBundleVersionsByUploadPath.StandardQuery;
};
export declare namespace listBundleVersionsByUploadPath {
  type Params = { ownerOrg: string; appId: string; bundleName: string; r2Path: string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}
