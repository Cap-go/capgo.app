// Written by `reylo generate typescript` from backend/functions/_backend/triggers/queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, JsonInput, Query, QueryColumns } from "reylo";

export const ackPluginStateGc = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.ack_plugin_state_gc(:leaseToken::uuid, :cursor::nullable(text), :complete::boolean)\n",
  params: ["leaseToken","cursor","complete"],
  cardinality: "one",
  value: true,
  text: "SELECT public.ack_plugin_state_gc($1::uuid, $2::text, $3::boolean)",
  order: ["leaseToken","cursor","complete"],
  marks: [[34,36],[44,46],[54,56]],
  inputs: {"leaseToken":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"cursor":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"complete":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["ack_plugin_state_gc","text"]],
  row: (v) => ({ "ack_plugin_state_gc": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/ack_plugin_state_gc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<ackPluginStateGc.Params, ackPluginStateGc.Row, "one", "postgres", ackPluginStateGc.QueryError> & QueryColumns<ackPluginStateGc.Row> & {
  readonly source: string;
  readonly "~standard": ackPluginStateGc.StandardQuery;
};
export declare namespace ackPluginStateGc {
  type Params = { leaseToken: string; cursor?: string | null; complete: boolean };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ack_plugin_state_gc"; decode(value: string): string }] } }
}

export const ackPluginStateSyncProgress = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.ack_plugin_state_sync_progress(\n  p_lease_token => :leaseToken::uuid,\n  p_done => :done::text[],\n  p_failed => :failed::text[],\n  p_deferred => :deferred::text[],\n  p_retry_after_seconds => :retryAfterSeconds::integer,\n  p_full_done => :fullDone::text[],\n  p_removed => :removed::text[],\n  p_versions_changed => :versionsChanged::text[],\n  p_changed_apps => :changedApps::text[],\n  p_continuations => :continuations::jsonb,\n  p_app_published => :appPublished::text[],\n  p_completed => :completed::jsonb\n)\n",
  params: ["leaseToken","done","failed","deferred","retryAfterSeconds","fullDone","removed","versionsChanged","changedApps","continuations","appPublished","completed"],
  cardinality: "one",
  value: true,
  text: "SELECT public.ack_plugin_state_sync_progress(\n  p_lease_token => $1::uuid,\n  p_done => $2::text[],\n  p_failed => $3::text[],\n  p_deferred => $4::text[],\n  p_retry_after_seconds => $5::integer,\n  p_full_done => $6::text[],\n  p_removed => $7::text[],\n  p_versions_changed => $8::text[],\n  p_changed_apps => $9::text[],\n  p_continuations => $10::jsonb,\n  p_app_published => $11::text[],\n  p_completed => $12::jsonb\n)",
  order: ["leaseToken","done","failed","deferred","retryAfterSeconds","fullDone","removed","versionsChanged","changedApps","continuations","appPublished","completed"],
  marks: [[65,67],[87,89],[113,115],[141,143],[180,182],[210,212],[237,239],[273,275],[305,307],[338,341],[371,374],[401,404]],
  inputs: {"leaseToken":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"done":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"failed":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"deferred":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"retryAfterSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"fullDone":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"removed":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"versionsChanged":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"changedApps":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"continuations":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"appPublished":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"completed":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["ack_plugin_state_sync_progress","text"]],
  row: (v) => ({ "ack_plugin_state_sync_progress": v[0] }),
  jsonWriter: reylo.jsonWriter,
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/ack_plugin_state_sync_progress.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<ackPluginStateSyncProgress.Params, ackPluginStateSyncProgress.Row, "one", "postgres", ackPluginStateSyncProgress.QueryError> & QueryColumns<ackPluginStateSyncProgress.Row> & {
  readonly source: string;
  readonly "~standard": ackPluginStateSyncProgress.StandardQuery;
};
export declare namespace ackPluginStateSyncProgress {
  type Params = { leaseToken: string; done: string[]; failed: string[]; deferred: string[]; retryAfterSeconds: number; fullDone: string[]; removed: string[]; versionsChanged: string[]; changedApps: string[]; continuations: JsonInput; appPublished: string[]; completed: JsonInput };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ack_plugin_state_sync_progress"; decode(value: string): string }] } }
}

export const ackServingPolicySync = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.ack_serving_policy_sync(:token::uuid, :ok, :changed)\n",
  params: ["token","ok","changed"],
  cardinality: "one",
  value: true,
  text: "SELECT public.ack_serving_policy_sync($1::uuid, $2, $3)",
  order: ["token","ok","changed"],
  marks: [[38,40],[48,50],[52,54]],
  inputs: {"token":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"ok":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"changed":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["ack_serving_policy_sync","text"]],
  row: (v) => ({ "ack_serving_policy_sync": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/ack_serving_policy_sync.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<ackServingPolicySync.Params, ackServingPolicySync.Row, "one", "postgres", ackServingPolicySync.QueryError> & QueryColumns<ackServingPolicySync.Row> & {
  readonly source: string;
  readonly "~standard": ackServingPolicySync.StandardQuery;
};
export declare namespace ackServingPolicySync {
  type Params = { token: string; ok: boolean; changed: boolean };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ack_serving_policy_sync"; decode(value: string): string }] } }
}

export const ackUpdatesCachePurge = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.ack_updates_cache_purge(\n  p_lease_token => :leaseToken::uuid,\n  p_success => :success::boolean,\n  p_retry_after_seconds => :retryAfterSeconds::integer\n) AS result\n",
  params: ["leaseToken","success","retryAfterSeconds"],
  cardinality: "one",
  text: "SELECT public.ack_updates_cache_purge(\n  p_lease_token => $1::uuid,\n  p_success => $2::boolean,\n  p_retry_after_seconds => $3::integer\n) AS result",
  order: ["leaseToken","success","retryAfterSeconds"],
  marks: [[58,60],[83,85],[123,125]],
  inputs: {"leaseToken":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"success":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"retryAfterSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["result","text"]],
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/updates_cache_purge/ack_updates_cache_purge.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<ackUpdatesCachePurge.Params, ackUpdatesCachePurge.Row, "one", "postgres", ackUpdatesCachePurge.QueryError> & QueryColumns<ackUpdatesCachePurge.Row> & {
  readonly source: string;
  readonly "~standard": ackUpdatesCachePurge.StandardQuery;
};
export declare namespace ackUpdatesCachePurge {
  type Params = { leaseToken: string; success: boolean; retryAfterSeconds: number };
  type Row = { result: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): string }] } }
}

export const applyStripeInfoInvoicePayment = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :occurredAt::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET status = 'succeeded',\n  paid_at = COALESCE(paid_at, input.occurred_at),\n  past_due_at = NULL,\n  churn_reason = NULL,\n  is_good_plan = true,\n  mau_exceeded = false,\n  storage_exceeded = false,\n  bandwidth_exceeded = false,\n  build_time_exceeded = false,\n  terminal_time_exceeded = false,\n  extra_mau = COALESCE(:invoiceExtraMau::nullable(integer), extra_mau),\n  last_stripe_event_at = GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)\nFROM input\nWHERE customer_id = :customerId\n",
  params: ["occurredAt","invoiceExtraMau","customerId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET status = 'succeeded',\n  paid_at = COALESCE(paid_at, input.occurred_at),\n  past_due_at = NULL,\n  churn_reason = NULL,\n  is_good_plan = true,\n  mau_exceeded = false,\n  storage_exceeded = false,\n  bandwidth_exceeded = false,\n  build_time_exceeded = false,\n  terminal_time_exceeded = false,\n  extra_mau = COALESCE($2::integer, extra_mau),\n  last_stripe_event_at = GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)\nFROM input\nWHERE customer_id = $3",
  order: ["occurredAt","invoiceExtraMau","customerId"],
  marks: [[25,27],[398,400],[558,560]],
  inputs: {"occurredAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"invoiceExtraMau":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/stripe_event/apply_stripe_info_invoice_payment.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<applyStripeInfoInvoicePayment.Params, applyStripeInfoInvoicePayment.Row, "none", "postgres", applyStripeInfoInvoicePayment.QueryError> & QueryColumns<applyStripeInfoInvoicePayment.Row> & {
  readonly source: string;
  readonly "~standard": applyStripeInfoInvoicePayment.StandardQuery;
};
export declare namespace applyStripeInfoInvoicePayment {
  type Params = { occurredAt: string; invoiceExtraMau?: number | null; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const archivePgmqQueueMessages = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pgmq.archive(:queueName, :msgIds::bigint[])\n",
  params: ["queueName","msgIds"],
  cardinality: "many",
  value: true,
  text: "SELECT pgmq.archive($1, $2::bigint[])",
  order: ["queueName","msgIds"],
  marks: [[20,22],[24,26]],
  inputs: {"queueName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"msgIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["archive","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "archive": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/queue_consumer/archive_pgmq_queue_messages.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<archivePgmqQueueMessages.Params, archivePgmqQueueMessages.Row, "many", "postgres", archivePgmqQueueMessages.QueryError> & QueryColumns<archivePgmqQueueMessages.Row> & {
  readonly source: string;
  readonly "~standard": archivePgmqQueueMessages.StandardQuery;
};
export declare namespace archivePgmqQueueMessages {
  type Params = { queueName: string; msgIds: (number | bigint | string)[] };
  type Row = bigint | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "archive"; decode(value: string): bigint }] } }
}

export const autoResolveCompatibilityEventsBatch = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.compatibility_events AS ce\nSET\n  resolved_at = COALESCE(ce.resolved_at, :resolvedAt::timestamptz),\n  resolved_by = NULL,\n  resolution_kind = 'auto_compatible',\n  resolution_note = v.note\nFROM unnest(:eventIds::bigint[], :notes::text[]) AS v(id, note)\nWHERE ce.id = v.id AND ce.resolved_at IS NULL\n",
  params: ["resolvedAt","eventIds","notes"],
  cardinality: "none",
  text: "UPDATE public.compatibility_events AS ce\nSET\n  resolved_at = COALESCE(ce.resolved_at, $1::timestamptz),\n  resolved_by = NULL,\n  resolution_kind = 'auto_compatible',\n  resolution_note = v.note\nFROM unnest($2::bigint[], $3::text[]) AS v(id, note)\nWHERE ce.id = v.id AND ce.resolved_at IS NULL",
  order: ["resolvedAt","eventIds","notes"],
  marks: [[86,88],[204,206],[218,220]],
  inputs: {"resolvedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"eventIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false},"notes":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/on_channel_update/auto_resolve_compatibility_events_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<autoResolveCompatibilityEventsBatch.Params, autoResolveCompatibilityEventsBatch.Row, "none", "postgres", autoResolveCompatibilityEventsBatch.QueryError> & QueryColumns<autoResolveCompatibilityEventsBatch.Row> & {
  readonly source: string;
  readonly "~standard": autoResolveCompatibilityEventsBatch.StandardQuery;
};
export declare namespace autoResolveCompatibilityEventsBatch {
  type Params = { resolvedAt: string; eventIds: (number | bigint | string)[]; notes: string[] };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const beginAppStorageCleanupPass = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.begin_app_storage_cleanup_pass(\n  :appId::text,\n  :ownerOrg::uuid,\n  :pass::integer,\n  :leaseSeconds::integer,\n  :record::jsonb\n) AS claim\n",
  params: ["appId","ownerOrg","pass","leaseSeconds","record"],
  cardinality: "one",
  text: "SELECT public.begin_app_storage_cleanup_pass(\n  $1::text,\n  $2::uuid,\n  $3::integer,\n  $4::integer,\n  $5::jsonb\n) AS claim",
  order: ["appId","ownerOrg","pass","leaseSeconds","record"],
  marks: [[48,50],[60,62],[72,74],[87,89],[102,104]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"pass":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"leaseSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"record":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["claim","text"]],
  row: (v) => ({ "claim": v[0] }),
  jsonWriter: reylo.jsonWriter,
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_app_delete/begin_app_storage_cleanup_pass.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<beginAppStorageCleanupPass.Params, beginAppStorageCleanupPass.Row, "one", "postgres", beginAppStorageCleanupPass.QueryError> & QueryColumns<beginAppStorageCleanupPass.Row> & {
  readonly source: string;
  readonly "~standard": beginAppStorageCleanupPass.StandardQuery;
};
export declare namespace beginAppStorageCleanupPass {
  type Params = { appId: string; ownerOrg: string; pass: number; leaseSeconds: number; record: JsonInput };
  type Row = { claim: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "claim"; decode(value: string): string }] } }
}

export const checkBankTransferInvoiceCommitted = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.processed_stripe_events\nSET customer_id = customer_id\nWHERE event_id = :eventId\n  AND customer_id = :customerId\nRETURNING event_id\n",
  params: ["eventId","customerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.processed_stripe_events\nSET customer_id = customer_id\nWHERE event_id = $1\n  AND customer_id = $2\nRETURNING event_id",
  order: ["eventId","customerId"],
  marks: [[85,87],[108,110]],
  inputs: {"eventId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["event_id","text"]],
  row: (v) => ({ "event_id": v[0] }),
  source: "backend/functions/_backend/triggers/queries/stripe_event/check_bank_transfer_invoice_committed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkBankTransferInvoiceCommitted.Params, checkBankTransferInvoiceCommitted.Row, "maybeOne", "postgres", checkBankTransferInvoiceCommitted.QueryError> & QueryColumns<checkBankTransferInvoiceCommitted.Row> & {
  readonly source: string;
  readonly "~standard": checkBankTransferInvoiceCommitted.StandardQuery;
};
export declare namespace checkBankTransferInvoiceCommitted {
  type Params = { eventId: string; customerId: string };
  type Row = { event_id: string };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "customer_id" | "date_id" | "event_id"; table: "processed_stripe_events" };
    "23505": { constraint: "processed_stripe_events_pkey"; table: "processed_stripe_events" };
    "23514": { table: "processed_stripe_events" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "event_id"; decode(value: string): string }] } }
}

export const checkPluginStateAppExists = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT 1 AS found\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT 1 AS found\nFROM public.apps\nWHERE app_id = $1\nLIMIT 1",
  order: ["appId"],
  marks: [[50,52]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["found","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "found": v[0] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/check_plugin_state_app_exists.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkPluginStateAppExists.Params, checkPluginStateAppExists.Row, "maybeOne", "postgres", checkPluginStateAppExists.QueryError> & QueryColumns<checkPluginStateAppExists.Row> & {
  readonly source: string;
  readonly "~standard": checkPluginStateAppExists.StandardQuery;
};
export declare namespace checkPluginStateAppExists {
  type Params = { appId: string };
  type Row = { found: 1 };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "found"; decode(value: string): 1 }] } }
}

export const checkReplicaCommitMarkerLocal = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT committed_at >= :requiredCommitAt::timestamptz AS ready\nFROM public.read_replica_commit_marker\nWHERE id = 1\n",
  params: ["requiredCommitAt"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT committed_at >= $1::timestamptz AS ready\nFROM public.read_replica_commit_marker\nWHERE id = 1",
  order: ["requiredCommitAt"],
  marks: [[23,25]],
  inputs: {"requiredCommitAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["ready","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "ready": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/check_replica_commit_marker_local.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkReplicaCommitMarkerLocal.Params, checkReplicaCommitMarkerLocal.Row, "maybeOne", "postgres", checkReplicaCommitMarkerLocal.QueryError> & QueryColumns<checkReplicaCommitMarkerLocal.Row> & {
  readonly source: string;
  readonly "~standard": checkReplicaCommitMarkerLocal.StandardQuery;
};
export declare namespace checkReplicaCommitMarkerLocal {
  type Params = { requiredCommitAt: string };
  type Row = { ready: boolean };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ready"; decode(value: string): boolean }] } }
}

export const checkReplicaCommitMarkerSubscription = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT committed_at >= :requiredCommitAt::timestamptz AND (pg_catalog.pg_is_in_recovery() OR EXISTS (\n  SELECT 1 FROM pg_catalog.pg_subscription_rel marker_rel\n  WHERE marker_rel.srrelid = 'public.read_replica_commit_marker'::regclass AND marker_rel.srsubstate = 'r'\n    AND (SELECT count(*) FROM pg_catalog.pg_subscription_rel source_rel\n      JOIN pg_catalog.pg_class source_table ON source_table.oid = source_rel.srrelid\n      JOIN pg_catalog.pg_namespace source_schema ON source_schema.oid = source_table.relnamespace\n      WHERE source_rel.srsubid = marker_rel.srsubid AND source_rel.srsubstate = 'r'\n        AND source_schema.nspname = 'public'\n        AND source_table.relname = ANY (ARRAY['apps', 'orgs', 'stripe_info', 'channels', 'channel_devices',\n          'app_versions', 'version_files', 'delta_files', 'delta_sessions', 'read_replica_commit_marker']::text[])) = 10\n)) AS ready\nFROM public.read_replica_commit_marker\nWHERE id = 1\n",
  params: ["requiredCommitAt"],
  cardinality: "maybeOne",
  text: "SELECT committed_at >= $1::timestamptz AND (pg_catalog.pg_is_in_recovery() OR EXISTS (\n  SELECT 1 FROM pg_catalog.pg_subscription_rel marker_rel\n  WHERE marker_rel.srrelid = 'public.read_replica_commit_marker'::regclass AND marker_rel.srsubstate = 'r'\n    AND (SELECT count(*) FROM pg_catalog.pg_subscription_rel source_rel\n      JOIN pg_catalog.pg_class source_table ON source_table.oid = source_rel.srrelid\n      JOIN pg_catalog.pg_namespace source_schema ON source_schema.oid = source_table.relnamespace\n      WHERE source_rel.srsubid = marker_rel.srsubid AND source_rel.srsubstate = 'r'\n        AND source_schema.nspname = 'public'\n        AND source_table.relname = ANY (ARRAY['apps', 'orgs', 'stripe_info', 'channels', 'channel_devices',\n          'app_versions', 'version_files', 'delta_files', 'delta_sessions', 'read_replica_commit_marker']::text[])) = 10\n)) AS ready\nFROM public.read_replica_commit_marker\nWHERE id = 1",
  order: ["requiredCommitAt"],
  marks: [[23,25]],
  inputs: {"requiredCommitAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["ready","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "ready": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/check_replica_commit_marker_subscription.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<checkReplicaCommitMarkerSubscription.Params, checkReplicaCommitMarkerSubscription.Row, "maybeOne", "postgres", checkReplicaCommitMarkerSubscription.QueryError> & QueryColumns<checkReplicaCommitMarkerSubscription.Row> & {
  readonly source: string;
  readonly "~standard": checkReplicaCommitMarkerSubscription.StandardQuery;
};
export declare namespace checkReplicaCommitMarkerSubscription {
  type Params = { requiredCommitAt: string };
  type Row = { ready: boolean | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ready"; decode(value: string): boolean }] } }
}

export const claimPluginStateGc = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.claim_plugin_state_gc() AS result\n",
  params: [],
  cardinality: "one",
  text: "SELECT public.claim_plugin_state_gc() AS result",
  order: [],
  marks: [],
  inputs: {},
  columns: [["result","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/claim_plugin_state_gc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<claimPluginStateGc.Params, claimPluginStateGc.Row, "one", "postgres", claimPluginStateGc.QueryError> & QueryColumns<claimPluginStateGc.Row> & {
  readonly source: string;
  readonly "~standard": claimPluginStateGc.StandardQuery;
};
export declare namespace claimPluginStateGc {
  type Params = Record<string, never>;
  type Row = { result: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): Json }] } }
}

export const claimPluginStateSync = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.claim_plugin_state_sync(p_limit => :limit::integer) AS result\n",
  params: ["limit"],
  cardinality: "one",
  text: "SELECT public.claim_plugin_state_sync(p_limit => $1::integer) AS result",
  order: ["limit"],
  marks: [[49,51]],
  inputs: {"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["result","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/claim_plugin_state_sync.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<claimPluginStateSync.Params, claimPluginStateSync.Row, "one", "postgres", claimPluginStateSync.QueryError> & QueryColumns<claimPluginStateSync.Row> & {
  readonly source: string;
  readonly "~standard": claimPluginStateSync.StandardQuery;
};
export declare namespace claimPluginStateSync {
  type Params = { limit: number };
  type Row = { result: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): Json }] } }
}

export const claimServingPolicySyncSource = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.claim_serving_policy_sync_source()\n",
  params: [],
  cardinality: "many",
  text: "SELECT *\nFROM public.claim_serving_policy_sync_source()",
  order: [],
  marks: [],
  inputs: {},
  columns: [["token","text"],["generation","text"],["app_id","text"],["active_epoch","text"],["required_commit_at","text"],["attempts","int"],["purge_required","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber },
  row: (v) => ({ "token": v[0], "generation": v[1], "app_id": v[2], "active_epoch": v[3], "required_commit_at": v[4], "attempts": v[5], "purge_required": v[6] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/claim_serving_policy_sync_source.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<claimServingPolicySyncSource.Params, claimServingPolicySyncSource.Row, "many", "postgres", claimServingPolicySyncSource.QueryError> & QueryColumns<claimServingPolicySyncSource.Row> & {
  readonly source: string;
  readonly "~standard": claimServingPolicySyncSource.StandardQuery;
};
export declare namespace claimServingPolicySyncSource {
  type Params = Record<string, never>;
  type Row = { token: string | null; generation: string | null; app_id: string | null; active_epoch: string | null; required_commit_at: string | null; attempts: number | null; purge_required: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "token"; decode(value: string): string }, { readonly name: "generation"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "active_epoch"; decode(value: string): string }, { readonly name: "required_commit_at"; decode(value: string): string }, { readonly name: "attempts"; decode(value: string): number }, { readonly name: "purge_required"; decode(value: string): boolean }] } }
}

export const claimUpdatesCachePurge = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.claim_updates_cache_purge(p_limit => :limit::integer) AS result\n",
  params: ["limit"],
  cardinality: "one",
  text: "SELECT public.claim_updates_cache_purge(p_limit => $1::integer) AS result",
  order: ["limit"],
  marks: [[51,53]],
  inputs: {"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["result","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "result": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/updates_cache_purge/claim_updates_cache_purge.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<claimUpdatesCachePurge.Params, claimUpdatesCachePurge.Row, "one", "postgres", claimUpdatesCachePurge.QueryError> & QueryColumns<claimUpdatesCachePurge.Row> & {
  readonly source: string;
  readonly "~standard": claimUpdatesCachePurge.StandardQuery;
};
export declare namespace claimUpdatesCachePurge {
  type Params = { limit: number };
  type Row = { result: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): Json }] } }
}

export const clearDunningEmails = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET dunning_emails = ARRAY(\n  SELECT e\n  FROM unnest(COALESCE(dunning_emails, '{}'::text[])) AS e\n  WHERE NOT (e = ANY(:sentEmails::text[]))\n)\nWHERE customer_id = :customerId\n  AND cardinality(COALESCE(dunning_emails, '{}'::text[])) > 0\n",
  params: ["sentEmails","customerId"],
  cardinality: "none",
  text: "UPDATE public.stripe_info\nSET dunning_emails = ARRAY(\n  SELECT e\n  FROM unnest(COALESCE(dunning_emails, '{}'::text[])) AS e\n  WHERE NOT (e = ANY($1::text[]))\n)\nWHERE customer_id = $2\n  AND cardinality(COALESCE(dunning_emails, '{}'::text[])) > 0",
  order: ["sentEmails","customerId"],
  marks: [[145,147],[180,182]],
  inputs: {"sentEmails":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/stripe_event/clear_dunning_emails.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<clearDunningEmails.Params, clearDunningEmails.Row, "none", "postgres", clearDunningEmails.QueryError> & QueryColumns<clearDunningEmails.Row> & {
  readonly source: string;
  readonly "~standard": clearDunningEmails.StandardQuery;
};
export declare namespace clearDunningEmails {
  type Params = { sentEmails: string[]; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const clearStripeInfoCanceledAt = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET canceled_at = NULL\nWHERE customer_id = :customerId\n",
  params: ["customerId"],
  cardinality: "none",
  text: "UPDATE public.stripe_info\nSET canceled_at = NULL\nWHERE customer_id = $1",
  order: ["customerId"],
  marks: [[69,71]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/stripe_event/clear_stripe_info_canceled_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<clearStripeInfoCanceledAt.Params, clearStripeInfoCanceledAt.Row, "none", "postgres", clearStripeInfoCanceledAt.QueryError> & QueryColumns<clearStripeInfoCanceledAt.Row> & {
  readonly source: string;
  readonly "~standard": clearStripeInfoCanceledAt.StandardQuery;
};
export declare namespace clearStripeInfoCanceledAt {
  type Params = { customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const clearStripeInfoPastDueOnInvoicePayment = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :occurredAt::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET past_due_at = NULL,\n  is_good_plan = true,\n  mau_exceeded = false,\n  storage_exceeded = false,\n  bandwidth_exceeded = false,\n  build_time_exceeded = false,\n  terminal_time_exceeded = false,\n  last_stripe_event_at = GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)\nFROM input\nWHERE customer_id = :customerId\n",
  params: ["occurredAt","customerId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET past_due_at = NULL,\n  is_good_plan = true,\n  mau_exceeded = false,\n  storage_exceeded = false,\n  bandwidth_exceeded = false,\n  build_time_exceeded = false,\n  terminal_time_exceeded = false,\n  last_stripe_event_at = GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)\nFROM input\nWHERE customer_id = $2",
  order: ["occurredAt","customerId"],
  marks: [[25,27],[413,415]],
  inputs: {"occurredAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/stripe_event/clear_stripe_info_past_due_on_invoice_payment.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<clearStripeInfoPastDueOnInvoicePayment.Params, clearStripeInfoPastDueOnInvoicePayment.Row, "none", "postgres", clearStripeInfoPastDueOnInvoicePayment.QueryError> & QueryColumns<clearStripeInfoPastDueOnInvoicePayment.Row> & {
  readonly source: string;
  readonly "~standard": clearStripeInfoPastDueOnInvoicePayment.StandardQuery;
};
export declare namespace clearStripeInfoPastDueOnInvoicePayment {
  type Params = { occurredAt: string; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const closeVersionStorageLifetime = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :removedAt::nullable(timestamptz) AS removed_at\n)\nINSERT INTO public.version_meta (timestamp, app_id, version_id, size, lifetime)\nSELECT\n  GREATEST(added.timestamp, pg_catalog.timezone('UTC', LEAST(COALESCE(input.removed_at, pg_catalog.now()), pg_catalog.now()))),\n  added.app_id, added.version_id, -added.size, added.lifetime\nFROM public.version_meta added\nCROSS JOIN input\nWHERE added.app_id = :appId\n  AND added.version_id = :versionId\n  AND added.size > 0\n  AND NOT EXISTS (\n    SELECT 1 FROM public.version_meta removed\n    WHERE removed.app_id = added.app_id\n      AND removed.version_id = added.version_id\n      AND removed.lifetime = added.lifetime\n      AND removed.size < 0\n  )\n  AND (added.lifetime = 0 OR input.removed_at IS NULL OR added.timestamp <= pg_catalog.timezone('UTC', input.removed_at))\n  AND NOT EXISTS (\n    SELECT 1 FROM public.app_versions live\n    WHERE live.id = added.version_id\n      AND NOT live.deleted\n  )\nON CONFLICT DO NOTHING\n",
  params: ["removedAt","appId","versionId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::timestamptz AS removed_at\n)\nINSERT INTO public.version_meta (timestamp, app_id, version_id, size, lifetime)\nSELECT\n  GREATEST(added.timestamp, pg_catalog.timezone('UTC', LEAST(COALESCE(input.removed_at, pg_catalog.now()), pg_catalog.now()))),\n  added.app_id, added.version_id, -added.size, added.lifetime\nFROM public.version_meta added\nCROSS JOIN input\nWHERE added.app_id = $2\n  AND added.version_id = $3\n  AND added.size > 0\n  AND NOT EXISTS (\n    SELECT 1 FROM public.version_meta removed\n    WHERE removed.app_id = added.app_id\n      AND removed.version_id = added.version_id\n      AND removed.lifetime = added.lifetime\n      AND removed.size < 0\n  )\n  AND (added.lifetime = 0 OR input.removed_at IS NULL OR added.timestamp <= pg_catalog.timezone('UTC', input.removed_at))\n  AND NOT EXISTS (\n    SELECT 1 FROM public.app_versions live\n    WHERE live.id = added.version_id\n      AND NOT live.deleted\n  )\nON CONFLICT DO NOTHING",
  order: ["removedAt","appId","versionId"],
  marks: [[25,27],[403,405],[431,433]],
  inputs: {"removedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/on_version_update/close_version_storage_lifetime.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<closeVersionStorageLifetime.Params, closeVersionStorageLifetime.Row, "none", "postgres", closeVersionStorageLifetime.QueryError> & QueryColumns<closeVersionStorageLifetime.Row> & {
  readonly source: string;
  readonly "~standard": closeVersionStorageLifetime.StandardQuery;
};
export declare namespace closeVersionStorageLifetime {
  type Params = { removedAt?: string | null; appId: string; versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const commitPluginStateInventory = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.commit_plugin_state_inventory(\n  :kind,\n  :after::nullable(text),\n  :requiredCommitAt::timestamptz,\n  :epoch::nullable(text),\n  :appIds::text[]\n)\n",
  params: ["kind","after","requiredCommitAt","epoch","appIds"],
  cardinality: "one",
  value: true,
  text: "SELECT public.commit_plugin_state_inventory(\n  $1,\n  $2::text,\n  $3::timestamptz,\n  $4::text,\n  $5::text[]\n)",
  order: ["kind","after","requiredCommitAt","epoch","appIds"],
  marks: [[47,49],[53,55],[65,67],[84,86],[96,98]],
  inputs: {"kind":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"after":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"requiredCommitAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"epoch":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["commit_plugin_state_inventory","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "commit_plugin_state_inventory": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/commit_plugin_state_inventory.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<commitPluginStateInventory.Params, commitPluginStateInventory.Row, "one", "postgres", commitPluginStateInventory.QueryError> & QueryColumns<commitPluginStateInventory.Row> & {
  readonly source: string;
  readonly "~standard": commitPluginStateInventory.StandardQuery;
};
export declare namespace commitPluginStateInventory {
  type Params = { kind: string; after?: string | null; requiredCommitAt: string; epoch?: string | null; appIds: string[] };
  type Row = boolean | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "commit_plugin_state_inventory"; decode(value: string): boolean }] } }
}

export const consumeDeployReportClaim = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.deploy_history dh\nSET install_stats_email_sent_at = clock_timestamp()\nFROM public.apps a, public.channels c, public.app_versions v\nWHERE dh.id = :deployId AND dh.app_id = :appId\n  AND dh.install_stats_email_sent_at = :reportClaimedAt::timestamptz\n  AND dh.deployed_at <= now() - interval '24 hours'\n  AND dh.deployed_at > now() - interval '48 hours'\n  AND a.app_id = dh.app_id AND a.owner_org = dh.owner_org\n  AND c.id = dh.channel_id AND c.app_id = dh.app_id AND c.owner_org = dh.owner_org\n  AND c.public AND (c.ios OR c.android) AND c.paused_at IS NULL\n  AND c.version = dh.version_id\n  AND v.id = dh.version_id AND v.app_id = dh.app_id AND v.owner_org = dh.owner_org\n  AND NOT v.deleted AND v.deleted_at IS NULL\n  AND NOT EXISTS (\n    SELECT 1 FROM public.deploy_history newer\n    JOIN public.channels nc ON nc.id = newer.channel_id\n    WHERE newer.app_id = dh.app_id\n      AND (newer.deployed_at, newer.id) > (dh.deployed_at, dh.id)\n      AND nc.public AND (nc.ios OR nc.android)\n      AND CASE WHEN nc.ios AND NOT nc.android THEN 'ios' WHEN nc.android AND NOT nc.ios THEN 'android' ELSE 'all' END\n        = CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END\n  )\n  AND dh.version_id = :versionId AND v.name = :versionName AND dh.owner_org = :ownerOrg::uuid\n  AND dh.deployed_at = :deployedAt::timestamptz\nRETURNING\n  dh.id, dh.app_id, dh.owner_org, dh.version_id, dh.channel_id,\n  dh.deployed_at, v.name AS version_name, c.name AS channel_name,\n  a.name AS app_name,\n  CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END AS platform\n",
  params: ["deployId","appId","reportClaimedAt","versionId","versionName","ownerOrg","deployedAt"],
  cardinality: "maybeOne",
  text: "UPDATE public.deploy_history dh\nSET install_stats_email_sent_at = clock_timestamp()\nFROM public.apps a, public.channels c, public.app_versions v\nWHERE dh.id = $1 AND dh.app_id = $2\n  AND dh.install_stats_email_sent_at = $3::timestamptz\n  AND dh.deployed_at <= now() - interval '24 hours'\n  AND dh.deployed_at > now() - interval '48 hours'\n  AND a.app_id = dh.app_id AND a.owner_org = dh.owner_org\n  AND c.id = dh.channel_id AND c.app_id = dh.app_id AND c.owner_org = dh.owner_org\n  AND c.public AND (c.ios OR c.android) AND c.paused_at IS NULL\n  AND c.version = dh.version_id\n  AND v.id = dh.version_id AND v.app_id = dh.app_id AND v.owner_org = dh.owner_org\n  AND NOT v.deleted AND v.deleted_at IS NULL\n  AND NOT EXISTS (\n    SELECT 1 FROM public.deploy_history newer\n    JOIN public.channels nc ON nc.id = newer.channel_id\n    WHERE newer.app_id = dh.app_id\n      AND (newer.deployed_at, newer.id) > (dh.deployed_at, dh.id)\n      AND nc.public AND (nc.ios OR nc.android)\n      AND CASE WHEN nc.ios AND NOT nc.android THEN 'ios' WHEN nc.android AND NOT nc.ios THEN 'android' ELSE 'all' END\n        = CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END\n  )\n  AND dh.version_id = $4 AND v.name = $5 AND dh.owner_org = $6::uuid\n  AND dh.deployed_at = $7::timestamptz\nRETURNING\n  dh.id, dh.app_id, dh.owner_org, dh.version_id, dh.channel_id,\n  dh.deployed_at, v.name AS version_name, c.name AS channel_name,\n  a.name AS app_name,\n  CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END AS platform",
  order: ["deployId","appId","reportClaimedAt","versionId","versionName","ownerOrg","deployedAt"],
  marks: [[159,161],[178,180],[220,222],[1231,1233],[1247,1249],[1269,1271],[1301,1303]],
  inputs: {"deployId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"reportClaimedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"versionName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"deployedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["id","int8"],["app_id","text"],["owner_org","text"],["version_id","int8"],["channel_id","int8"],["deployed_at","timestamptz"],["version_name","text"],["channel_name","text"],["app_name","text"],["platform","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "app_id": v[1], "owner_org": v[2], "version_id": v[3], "channel_id": v[4], "deployed_at": v[5], "version_name": v[6], "channel_name": v[7], "app_name": v[8], "platform": v[9] }),
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/cron_email/consume_deploy_report_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<consumeDeployReportClaim.Params, consumeDeployReportClaim.Row, "maybeOne", "postgres", consumeDeployReportClaim.QueryError> & QueryColumns<consumeDeployReportClaim.Row> & {
  readonly source: string;
  readonly "~standard": consumeDeployReportClaim.StandardQuery;
};
export declare namespace consumeDeployReportClaim {
  type Params = { deployId: number | bigint | string; appId: string; reportClaimedAt: string; versionId: number | bigint | string; versionName: string; ownerOrg: string; deployedAt: string };
  type Row = { id: bigint; app_id: string; owner_org: string; version_id: bigint; channel_id: bigint; deployed_at: string; version_name: string; channel_name: string; app_name: string | null; platform: "ios" | "android" | "all" };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "version_id"; decode(value: string): bigint }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "deployed_at"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }, { readonly name: "channel_name"; decode(value: string): string }, { readonly name: "app_name"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" | "all" }] } }
}

export const countMonthlyAppVersions = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS count\nFROM public.app_versions\nWHERE app_id = :appId AND created_at >= :startIso AND created_at < :endExclusiveIso\n",
  params: ["appId","startIso","endExclusiveIso"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT count(*)::int AS count\nFROM public.app_versions\nWHERE app_id = $1 AND created_at >= $2 AND created_at < $3",
  order: ["appId","startIso","endExclusiveIso"],
  marks: [[70,72],[91,93],[111,113]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusiveIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_email/count_monthly_app_versions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<countMonthlyAppVersions.Params, countMonthlyAppVersions.Row, "one", "postgres", countMonthlyAppVersions.QueryError> & QueryColumns<countMonthlyAppVersions.Row> & {
  readonly source: string;
  readonly "~standard": countMonthlyAppVersions.StandardQuery;
};
export declare namespace countMonthlyAppVersions {
  type Params = { appId: string; startIso: string; endExclusiveIso: string };
  type Row = { count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

export const countMonthlyDeployHistory = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS count\nFROM public.deploy_history\nWHERE app_id = :appId AND deployed_at >= :startIso AND deployed_at < :endExclusiveIso\n",
  params: ["appId","startIso","endExclusiveIso"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT count(*)::int AS count\nFROM public.deploy_history\nWHERE app_id = $1 AND deployed_at >= $2 AND deployed_at < $3",
  order: ["appId","startIso","endExclusiveIso"],
  marks: [[72,74],[94,96],[115,117]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusiveIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_email/count_monthly_deploy_history.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<countMonthlyDeployHistory.Params, countMonthlyDeployHistory.Row, "one", "postgres", countMonthlyDeployHistory.QueryError> & QueryColumns<countMonthlyDeployHistory.Row> & {
  readonly source: string;
  readonly "~standard": countMonthlyDeployHistory.StandardQuery;
};
export declare namespace countMonthlyDeployHistory {
  type Params = { appId: string; startIso: string; endExclusiveIso: string };
  type Row = { count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

export const deferServingPolicySync = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.defer_serving_policy_sync(:token::uuid)\n",
  params: ["token"],
  cardinality: "one",
  value: true,
  text: "SELECT public.defer_serving_policy_sync($1::uuid)",
  order: ["token"],
  marks: [[40,42]],
  inputs: {"token":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["defer_serving_policy_sync","text"]],
  row: (v) => ({ "defer_serving_policy_sync": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/defer_serving_policy_sync.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deferServingPolicySync.Params, deferServingPolicySync.Row, "one", "postgres", deferServingPolicySync.QueryError> & QueryColumns<deferServingPolicySync.Row> & {
  readonly source: string;
  readonly "~standard": deferServingPolicySync.StandardQuery;
};
export declare namespace deferServingPolicySync {
  type Params = { token: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "defer_serving_policy_sync"; decode(value: string): string }] } }
}

export const delayCronBandwidthZoneQueueMessages = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.delay_cron_bandwidth_zone_queue_messages(:msgIds::bigint[], :delaySeconds::integer)\n",
  params: ["msgIds","delaySeconds"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delay_cron_bandwidth_zone_queue_messages($1::bigint[], $2::integer)",
  order: ["msgIds","delaySeconds"],
  marks: [[55,57],[69,71]],
  inputs: {"msgIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false},"delaySeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["delay_cron_bandwidth_zone_queue_messages","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "delay_cron_bandwidth_zone_queue_messages": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/queue_consumer/delay_cron_bandwidth_zone_queue_messages.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<delayCronBandwidthZoneQueueMessages.Params, delayCronBandwidthZoneQueueMessages.Row, "one", "postgres", delayCronBandwidthZoneQueueMessages.QueryError> & QueryColumns<delayCronBandwidthZoneQueueMessages.Row> & {
  readonly source: string;
  readonly "~standard": delayCronBandwidthZoneQueueMessages.StandardQuery;
};
export declare namespace delayCronBandwidthZoneQueueMessages {
  type Params = { msgIds: (number | bigint | string)[]; delaySeconds: number };
  type Row = number | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delay_cron_bandwidth_zone_queue_messages"; decode(value: string): number }] } }
}

export const deleteAppVersionById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.app_versions\nWHERE id = :versionId\n",
  params: ["versionId"],
  cardinality: "none",
  text: "DELETE FROM public.app_versions\nWHERE id = $1",
  order: ["versionId"],
  marks: [[43,45]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/cron_clear_versions/delete_app_version_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteAppVersionById.Params, deleteAppVersionById.Row, "none", "postgres", deleteAppVersionById.QueryError> & QueryColumns<deleteAppVersionById.Row> & {
  readonly source: string;
  readonly "~standard": deleteAppVersionById.StandardQuery;
};
export declare namespace deleteAppVersionById {
  type Params = { versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deletePgmqQueueMessages = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pgmq.delete(:queueName, :msgIds::bigint[])\n",
  params: ["queueName","msgIds"],
  cardinality: "many",
  value: true,
  text: "SELECT pgmq.delete($1, $2::bigint[])",
  order: ["queueName","msgIds"],
  marks: [[19,21],[23,25]],
  inputs: {"queueName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"msgIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["delete","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "delete": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/queue_consumer/delete_pgmq_queue_messages.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deletePgmqQueueMessages.Params, deletePgmqQueueMessages.Row, "many", "postgres", deletePgmqQueueMessages.QueryError> & QueryColumns<deletePgmqQueueMessages.Row> & {
  readonly source: string;
  readonly "~standard": deletePgmqQueueMessages.StandardQuery;
};
export declare namespace deletePgmqQueueMessages {
  type Params = { queueName: string; msgIds: (number | bigint | string)[] };
  type Row = bigint | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delete"; decode(value: string): bigint }] } }
}

export const deleteProcessedStripeEvent = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "DELETE FROM public.processed_stripe_events\nWHERE event_id = :eventId\n",
  params: ["eventId"],
  cardinality: "none",
  text: "DELETE FROM public.processed_stripe_events\nWHERE event_id = $1",
  order: ["eventId"],
  marks: [[60,62]],
  inputs: {"eventId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/stripe_event/delete_processed_stripe_event.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deleteProcessedStripeEvent.Params, deleteProcessedStripeEvent.Row, "none", "postgres", deleteProcessedStripeEvent.QueryError> & QueryColumns<deleteProcessedStripeEvent.Row> & {
  readonly source: string;
  readonly "~standard": deleteProcessedStripeEvent.StandardQuery;
};
export declare namespace deleteProcessedStripeEvent {
  type Params = { eventId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "customer_id" | "date_id" | "event_id"; table: "processed_stripe_events" };
    "23505": { constraint: "processed_stripe_events_pkey"; table: "processed_stripe_events" };
    "23514": { table: "processed_stripe_events" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deltaGcBeginDelete = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT private.delta_gc_bind_backup(public.delta_gc_begin_delete(:appId, :paths::text[], :leaseMs), :backupId::uuid) AS paths\n",
  params: ["appId","paths","leaseMs","backupId"],
  cardinality: "one",
  text: "SELECT private.delta_gc_bind_backup(public.delta_gc_begin_delete($1, $2::text[], $3), $4::uuid) AS paths",
  order: ["appId","paths","leaseMs","backupId"],
  marks: [[65,67],[69,71],[81,83],[86,88]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"paths":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"leaseMs":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"backupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["paths","text[]"]],
  row: (v) => ({ "paths": v[0] }),
  dimensions: reylo.arrayDimensions,
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_begin_delete.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcBeginDelete.Params, deltaGcBeginDelete.Row, "one", "postgres", deltaGcBeginDelete.QueryError> & QueryColumns<deltaGcBeginDelete.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcBeginDelete.StandardQuery;
};
export declare namespace deltaGcBeginDelete {
  type Params = { appId: string; paths: string[]; leaseMs: number; backupId: string };
  type Row = { paths: (string | null)[] | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "paths"; decode(value: string): (string | null)[] }] } }
}

export const deltaGcBeginOrphanDelete = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT private.delta_gc_bind_backup(public.delta_gc_begin_orphan_delete(:prefix, :paths::text[], :leaseMs), :backupId::uuid) AS paths\n",
  params: ["prefix","paths","leaseMs","backupId"],
  cardinality: "one",
  text: "SELECT private.delta_gc_bind_backup(public.delta_gc_begin_orphan_delete($1, $2::text[], $3), $4::uuid) AS paths",
  order: ["prefix","paths","leaseMs","backupId"],
  marks: [[72,74],[76,78],[88,90],[93,95]],
  inputs: {"prefix":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"paths":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"leaseMs":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"backupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["paths","text[]"]],
  row: (v) => ({ "paths": v[0] }),
  dimensions: reylo.arrayDimensions,
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_begin_orphan_delete.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcBeginOrphanDelete.Params, deltaGcBeginOrphanDelete.Row, "one", "postgres", deltaGcBeginOrphanDelete.QueryError> & QueryColumns<deltaGcBeginOrphanDelete.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcBeginOrphanDelete.StandardQuery;
};
export declare namespace deltaGcBeginOrphanDelete {
  type Params = { prefix: string; paths: string[]; leaseMs: number; backupId: string };
  type Row = { paths: (string | null)[] | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "paths"; decode(value: string): (string | null)[] }] } }
}

export const deltaGcClaim = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.delta_gc_claim(:limit)\n",
  params: ["limit"],
  cardinality: "many",
  text: "SELECT *\nFROM public.delta_gc_claim($1)",
  order: ["limit"],
  marks: [[36,38]],
  inputs: {"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["app_id","text"],["list_org","text"],["list_cursor","text"]],
  row: (v) => ({ "app_id": v[0], "list_org": v[1], "list_cursor": v[2] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcClaim.Params, deltaGcClaim.Row, "many", "postgres", deltaGcClaim.QueryError> & QueryColumns<deltaGcClaim.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcClaim.StandardQuery;
};
export declare namespace deltaGcClaim {
  type Params = { limit: number };
  type Row = { app_id: string | null; list_org: string | null; list_cursor: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "list_org"; decode(value: string): string }, { readonly name: "list_cursor"; decode(value: string): string }] } }
}

export const deltaGcClaimOrphanPrefixes = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.delta_gc_claim_orphan_prefixes(:limit)\n",
  params: ["limit"],
  cardinality: "many",
  text: "SELECT *\nFROM public.delta_gc_claim_orphan_prefixes($1)",
  order: ["limit"],
  marks: [[52,54]],
  inputs: {"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["prefix","text"],["list_cursor","text"]],
  row: (v) => ({ "prefix": v[0], "list_cursor": v[1] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_claim_orphan_prefixes.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcClaimOrphanPrefixes.Params, deltaGcClaimOrphanPrefixes.Row, "many", "postgres", deltaGcClaimOrphanPrefixes.QueryError> & QueryColumns<deltaGcClaimOrphanPrefixes.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcClaimOrphanPrefixes.StandardQuery;
};
export declare namespace deltaGcClaimOrphanPrefixes {
  type Params = { limit: number };
  type Row = { prefix: string | null; list_cursor: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "prefix"; decode(value: string): string }, { readonly name: "list_cursor"; decode(value: string): string }] } }
}

export const deltaGcClaimUnsettled = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM private.delta_gc_claim_unsettled(:limit, true)\n",
  params: ["limit"],
  cardinality: "many",
  text: "SELECT *\nFROM private.delta_gc_claim_unsettled($1, true)",
  order: ["limit"],
  marks: [[47,49]],
  inputs: {"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["path","text"],["referenced","bool"],["backup_id","text"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "path": v[0], "referenced": v[1], "backup_id": v[2] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_claim_unsettled.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcClaimUnsettled.Params, deltaGcClaimUnsettled.Row, "many", "postgres", deltaGcClaimUnsettled.QueryError> & QueryColumns<deltaGcClaimUnsettled.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcClaimUnsettled.StandardQuery;
};
export declare namespace deltaGcClaimUnsettled {
  type Params = { limit: number };
  type Row = { path: string | null; referenced: boolean | null; backup_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "path"; decode(value: string): string }, { readonly name: "referenced"; decode(value: string): boolean }, { readonly name: "backup_id"; decode(value: string): string }] } }
}

export const deltaGcConfirmDeleted = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT private.delta_gc_confirm_deleted(:paths::text[], :backupId::uuid)\n",
  params: ["paths","backupId"],
  cardinality: "one",
  value: true,
  text: "SELECT private.delta_gc_confirm_deleted($1::text[], $2::uuid)",
  order: ["paths","backupId"],
  marks: [[40,42],[52,54]],
  inputs: {"paths":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"backupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["delta_gc_confirm_deleted","text"]],
  row: (v) => ({ "delta_gc_confirm_deleted": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_confirm_deleted.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcConfirmDeleted.Params, deltaGcConfirmDeleted.Row, "one", "postgres", deltaGcConfirmDeleted.QueryError> & QueryColumns<deltaGcConfirmDeleted.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcConfirmDeleted.StandardQuery;
};
export declare namespace deltaGcConfirmDeleted {
  type Params = { paths: string[]; backupId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_confirm_deleted"; decode(value: string): string }] } }
}

export const deltaGcDeferApp = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.delta_gc_state\nSET next_run_at = now() + interval '1 day'\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "none",
  text: "UPDATE public.delta_gc_state\nSET next_run_at = now() + interval '1 day'\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[87,89]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_defer_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcDeferApp.Params, deltaGcDeferApp.Row, "none", "postgres", deltaGcDeferApp.QueryError> & QueryColumns<deltaGcDeferApp.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcDeferApp.StandardQuery;
};
export declare namespace deltaGcDeferApp {
  type Params = { appId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "known_orgs" | "known_orgs_synced" | "next_run_at"; table: "delta_gc_state" };
    "23503": { constraint: "delta_gc_state_app_id_fkey"; table: "apps" | "delta_gc_state" };
    "23505": { constraint: "delta_gc_state_pkey"; table: "delta_gc_state" };
    "23514": { table: "delta_gc_state" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deltaGcDeferOrphan = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.delta_gc_orphan_prefixes\nSET claimed_until = now() + interval '1 day'\nWHERE prefix = :prefix\n",
  params: ["prefix"],
  cardinality: "none",
  text: "UPDATE public.delta_gc_orphan_prefixes\nSET claimed_until = now() + interval '1 day'\nWHERE prefix = $1",
  order: ["prefix"],
  marks: [[99,101]],
  inputs: {"prefix":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_defer_orphan.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcDeferOrphan.Params, deltaGcDeferOrphan.Row, "none", "postgres", deltaGcDeferOrphan.QueryError> & QueryColumns<deltaGcDeferOrphan.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcDeferOrphan.StandardQuery;
};
export declare namespace deltaGcDeferOrphan {
  type Params = { prefix: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "app_id" | "created_at" | "org" | "prefix"; table: "delta_gc_orphan_prefixes" };
    "23505": { constraint: "delta_gc_orphan_prefixes_pkey"; table: "delta_gc_orphan_prefixes" };
    "23514": { table: "delta_gc_orphan_prefixes" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const deltaGcEndDelete = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_end_delete(:appId)\n",
  params: ["appId"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delta_gc_end_delete($1)",
  order: ["appId"],
  marks: [[34,36]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["delta_gc_end_delete","text"]],
  row: (v) => ({ "delta_gc_end_delete": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_end_delete.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcEndDelete.Params, deltaGcEndDelete.Row, "one", "postgres", deltaGcEndDelete.QueryError> & QueryColumns<deltaGcEndDelete.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcEndDelete.StandardQuery;
};
export declare namespace deltaGcEndDelete {
  type Params = { appId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_end_delete"; decode(value: string): string }] } }
}

export const deltaGcEndOrphanDelete = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_end_orphan_delete(:prefix)\n",
  params: ["prefix"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delta_gc_end_orphan_delete($1)",
  order: ["prefix"],
  marks: [[41,43]],
  inputs: {"prefix":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["delta_gc_end_orphan_delete","text"]],
  row: (v) => ({ "delta_gc_end_orphan_delete": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_end_orphan_delete.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcEndOrphanDelete.Params, deltaGcEndOrphanDelete.Row, "one", "postgres", deltaGcEndOrphanDelete.QueryError> & QueryColumns<deltaGcEndOrphanDelete.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcEndOrphanDelete.StandardQuery;
};
export declare namespace deltaGcEndOrphanDelete {
  type Params = { prefix: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_end_orphan_delete"; decode(value: string): string }] } }
}

export const deltaGcFinish = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_finish(:appId, :nextCursor::nullable(text), :errorMessage::nullable(text), :pageDone)\n",
  params: ["appId","nextCursor","errorMessage","pageDone"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delta_gc_finish($1, $2::text, $3::text, $4)",
  order: ["appId","nextCursor","errorMessage","pageDone"],
  marks: [[30,32],[34,36],[44,46],[54,56]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"nextCursor":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"errorMessage":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"pageDone":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["delta_gc_finish","text"]],
  row: (v) => ({ "delta_gc_finish": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_finish.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcFinish.Params, deltaGcFinish.Row, "one", "postgres", deltaGcFinish.QueryError> & QueryColumns<deltaGcFinish.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcFinish.StandardQuery;
};
export declare namespace deltaGcFinish {
  type Params = { appId: string; nextCursor?: string | null; errorMessage?: string | null; pageDone: boolean };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_finish"; decode(value: string): string }] } }
}

export const deltaGcFinishError = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_finish(:appId, NULL, :errorMessage)\n",
  params: ["appId","errorMessage"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delta_gc_finish($1, NULL, $2)",
  order: ["appId","errorMessage"],
  marks: [[30,32],[40,42]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"errorMessage":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["delta_gc_finish","text"]],
  row: (v) => ({ "delta_gc_finish": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_finish_error.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcFinishError.Params, deltaGcFinishError.Row, "one", "postgres", deltaGcFinishError.QueryError> & QueryColumns<deltaGcFinishError.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcFinishError.StandardQuery;
};
export declare namespace deltaGcFinishError {
  type Params = { appId: string; errorMessage: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_finish"; decode(value: string): string }] } }
}

export const deltaGcFinishOrphanPrefix = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_finish_orphan_prefix(:prefix, :nextCursor::nullable(text), :pageDone)\n",
  params: ["prefix","nextCursor","pageDone"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delta_gc_finish_orphan_prefix($1, $2::text, $3)",
  order: ["prefix","nextCursor","pageDone"],
  marks: [[44,46],[48,50],[58,60]],
  inputs: {"prefix":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"nextCursor":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"pageDone":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["delta_gc_finish_orphan_prefix","text"]],
  row: (v) => ({ "delta_gc_finish_orphan_prefix": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_finish_orphan_prefix.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcFinishOrphanPrefix.Params, deltaGcFinishOrphanPrefix.Row, "one", "postgres", deltaGcFinishOrphanPrefix.QueryError> & QueryColumns<deltaGcFinishOrphanPrefix.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcFinishOrphanPrefix.StandardQuery;
};
export declare namespace deltaGcFinishOrphanPrefix {
  type Params = { prefix: string; nextCursor?: string | null; pageDone: boolean };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_finish_orphan_prefix"; decode(value: string): string }] } }
}

export const deltaGcSettle = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT private.delta_gc_settle(:path, :referenced, :backupId::nullable(uuid))\n",
  params: ["path","referenced","backupId"],
  cardinality: "one",
  value: true,
  text: "SELECT private.delta_gc_settle($1, $2, $3::uuid)",
  order: ["path","referenced","backupId"],
  marks: [[31,33],[35,37],[39,41]],
  inputs: {"path":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"referenced":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"backupId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true}},
  columns: [["delta_gc_settle","text"]],
  row: (v) => ({ "delta_gc_settle": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_settle.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcSettle.Params, deltaGcSettle.Row, "one", "postgres", deltaGcSettle.QueryError> & QueryColumns<deltaGcSettle.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcSettle.StandardQuery;
};
export declare namespace deltaGcSettle {
  type Params = { path: string; referenced: boolean; backupId?: string | null };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_settle"; decode(value: string): string }] } }
}

export const deltaGcUnreferencedPaths = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_unreferenced_paths(:paths::text[]) AS paths\n",
  params: ["paths"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.delta_gc_unreferenced_paths($1::text[]) AS paths",
  order: ["paths"],
  marks: [[42,44]],
  inputs: {"paths":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["paths","text[]"]],
  row: (v) => ({ "paths": v[0] }),
  dimensions: reylo.arrayDimensions,
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_unreferenced_paths.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<deltaGcUnreferencedPaths.Params, deltaGcUnreferencedPaths.Row, "one", "postgres", deltaGcUnreferencedPaths.QueryError> & QueryColumns<deltaGcUnreferencedPaths.Row> & {
  readonly source: string;
  readonly "~standard": deltaGcUnreferencedPaths.StandardQuery;
};
export declare namespace deltaGcUnreferencedPaths {
  type Params = { paths: string[] };
  type Row = { paths: (string | null)[] | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "paths"; decode(value: string): (string | null)[] }] } }
}

export const demoteCompetingPublicChannels = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.channels\nSET public = false\nWHERE app_id = :appId\n  AND id <> :channelId\n  AND public = true\n  AND (\n    (:demoteIos::boolean AND ios = true)\n    OR (:demoteAndroid::boolean AND android = true)\n    OR (:demoteElectron::boolean AND electron = true)\n  )\n",
  params: ["appId","channelId","demoteIos","demoteAndroid","demoteElectron"],
  cardinality: "none",
  text: "UPDATE public.channels\nSET public = false\nWHERE app_id = $1\n  AND id <> $2\n  AND public = true\n  AND (\n    ($3::boolean AND ios = true)\n    OR ($4::boolean AND android = true)\n    OR ($5::boolean AND electron = true)\n  )",
  order: ["appId","channelId","demoteIos","demoteAndroid","demoteElectron"],
  marks: [[57,59],[72,74],[108,110],[144,146],[184,186]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"demoteIos":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"demoteAndroid":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"demoteElectron":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/on_channel_update/demote_competing_public_channels.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<demoteCompetingPublicChannels.Params, demoteCompetingPublicChannels.Row, "none", "postgres", demoteCompetingPublicChannels.QueryError> & QueryColumns<demoteCompetingPublicChannels.Row> & {
  readonly source: string;
  readonly "~standard": demoteCompetingPublicChannels.StandardQuery;
};
export declare namespace demoteCompetingPublicChannels {
  type Params = { appId: string; channelId: number | bigint | string; demoteIos: boolean; demoteAndroid: boolean; demoteElectron: boolean };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const enqueuePluginStateFullSync = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.enqueue_plugin_state_full_sync(:appIds::text[])\n",
  params: ["appIds"],
  cardinality: "one",
  value: true,
  text: "SELECT public.enqueue_plugin_state_full_sync($1::text[])",
  order: ["appIds"],
  marks: [[45,47]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["enqueue_plugin_state_full_sync","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "enqueue_plugin_state_full_sync": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/enqueue_plugin_state_full_sync.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<enqueuePluginStateFullSync.Params, enqueuePluginStateFullSync.Row, "one", "postgres", enqueuePluginStateFullSync.QueryError> & QueryColumns<enqueuePluginStateFullSync.Row> & {
  readonly source: string;
  readonly "~standard": enqueuePluginStateFullSync.StandardQuery;
};
export declare namespace enqueuePluginStateFullSync {
  type Params = { appIds: string[] };
  type Row = number | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "enqueue_plugin_state_full_sync"; decode(value: string): number }] } }
}

export const findAppOwnershipForStats = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT apps.owner_org, apps.id, apps.created_at, pg_catalog.to_jsonb(apps.transfer_history) AS transfer_history\nFROM public.apps\nWHERE apps.app_id = :appId\nLIMIT 2\n",
  params: ["appId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT apps.owner_org, apps.id, apps.created_at, pg_catalog.to_jsonb(apps.transfer_history) AS transfer_history\nFROM public.apps\nWHERE apps.app_id = $1\nLIMIT 2",
  order: ["appId"],
  marks: [[149,151]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"],["id","text"],["created_at","timestamptz"],["transfer_history","json"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "owner_org": v[0], "id": v[1], "created_at": v[2], "transfer_history": v[3] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/triggers/queries/cron_stat_app/find_app_ownership_for_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findAppOwnershipForStats.Params, findAppOwnershipForStats.Row, "maybeOne", "postgres", findAppOwnershipForStats.QueryError> & QueryColumns<findAppOwnershipForStats.Row> & {
  readonly source: string;
  readonly "~standard": findAppOwnershipForStats.StandardQuery;
};
export declare namespace findAppOwnershipForStats {
  type Params = { appId: string };
  type Row = {
    owner_org: string;
    /** UUID scope id for RBAC (app-level roles reference this id). */
    id: string | null;
    created_at: string | null;
    transfer_history: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }, { readonly name: "id"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "transfer_history"; decode(value: string): Json }] } }
}

export const findUserForOpenaiFirstPayment = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT u.id, u.email, u.first_name, u.last_name, u.country, a.raw_user_meta_data->'oppref' AS oppref\nFROM public.users u\nLEFT JOIN auth_cf.users a ON a.id = u.id\nWHERE u.id = :userId\nLIMIT 2\n",
  params: ["userId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT u.id, u.email, u.first_name, u.last_name, u.country, a.raw_user_meta_data->'oppref' AS oppref\nFROM public.users u\nLEFT JOIN auth_cf.users a ON a.id = u.id\nWHERE u.id = $1\nLIMIT 2",
  order: ["userId"],
  marks: [[175,177]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["email","text"],["first_name","text"],["last_name","text"],["country","text"],["oppref","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "id": v[0], "email": v[1], "first_name": v[2], "last_name": v[3], "country": v[4], "oppref": v[5] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/triggers/queries/stripe_event/find_user_for_openai_first_payment.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<findUserForOpenaiFirstPayment.Params, findUserForOpenaiFirstPayment.Row, "maybeOne", "postgres", findUserForOpenaiFirstPayment.QueryError> & QueryColumns<findUserForOpenaiFirstPayment.Row> & {
  readonly source: string;
  readonly "~standard": findUserForOpenaiFirstPayment.StandardQuery;
};
export declare namespace findUserForOpenaiFirstPayment {
  type Params = { userId: string };
  type Row = { id: string; email: string; first_name: string | null; last_name: string | null; country: string | null; oppref: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }, { readonly name: "country"; decode(value: string): string }, { readonly name: "oppref"; decode(value: string): Json }] } }
}

export const finishAppStorageCleanupPass = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.finish_app_storage_cleanup_pass(\n  :appId::text,\n  :ownerOrg::uuid,\n  :pass::integer,\n  :done::boolean,\n  :requeueDelaySeconds::integer,\n  :leaseSeconds::integer\n) AS msg_id\n",
  params: ["appId","ownerOrg","pass","done","requeueDelaySeconds","leaseSeconds"],
  cardinality: "one",
  text: "SELECT public.finish_app_storage_cleanup_pass(\n  $1::text,\n  $2::uuid,\n  $3::integer,\n  $4::boolean,\n  $5::integer,\n  $6::integer\n) AS msg_id",
  order: ["appId","ownerOrg","pass","done","requeueDelaySeconds","leaseSeconds"],
  marks: [[49,51],[61,63],[73,75],[88,90],[103,105],[118,120]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"pass":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"done":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"requeueDelaySeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"leaseSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["msg_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "msg_id": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_app_delete/finish_app_storage_cleanup_pass.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<finishAppStorageCleanupPass.Params, finishAppStorageCleanupPass.Row, "one", "postgres", finishAppStorageCleanupPass.QueryError> & QueryColumns<finishAppStorageCleanupPass.Row> & {
  readonly source: string;
  readonly "~standard": finishAppStorageCleanupPass.StandardQuery;
};
export declare namespace finishAppStorageCleanupPass {
  type Params = { appId: string; ownerOrg: string; pass: number; done: boolean; requeueDelaySeconds: number; leaseSeconds: number };
  type Row = { msg_id: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "msg_id"; decode(value: string): bigint }] } }
}

export const getAppVersionMetaSizeById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT size\nFROM public.app_versions_meta\nWHERE id = :versionId\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT size\nFROM public.app_versions_meta\nWHERE id = $1",
  order: ["versionId"],
  marks: [[53,55]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["size","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "size": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_version_update/get_app_version_meta_size_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getAppVersionMetaSizeById.Params, getAppVersionMetaSizeById.Row, "maybeOne", "postgres", getAppVersionMetaSizeById.QueryError> & QueryColumns<getAppVersionMetaSizeById.Row> & {
  readonly source: string;
  readonly "~standard": getAppVersionMetaSizeById.StandardQuery;
};
export declare namespace getAppVersionMetaSizeById {
  type Params = { versionId: number | bigint | string };
  type Row = { size: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "size"; decode(value: string): bigint }] } }
}

export const getCompatibilityBundlesByIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, name, native_packages\nFROM public.app_versions\nWHERE id = ANY(:versionIds::bigint[])\n",
  params: ["versionIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, name, native_packages\nFROM public.app_versions\nWHERE id = ANY($1::bigint[])",
  order: ["versionIds"],
  marks: [[73,75]],
  inputs: {"versionIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["id","int8"],["name","text"],["native_packages","json[]"]],
  readers: { int8: reylo.readInt8, json: reylo.readJson },
  row: (v) => ({ "id": v[0], "name": v[1], "native_packages": v[2] }),
  dimensions: reylo.arrayDimensions,
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_channel_update/get_compatibility_bundles_by_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getCompatibilityBundlesByIds.Params, getCompatibilityBundlesByIds.Row, "many", "postgres", getCompatibilityBundlesByIds.QueryError> & QueryColumns<getCompatibilityBundlesByIds.Row> & {
  readonly source: string;
  readonly "~standard": getCompatibilityBundlesByIds.StandardQuery;
};
export declare namespace getCompatibilityBundlesByIds {
  type Params = { versionIds: (number | bigint | string)[] };
  type Row = { id: bigint; name: string; native_packages: Json[] | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "native_packages"; decode(value: string): Json[] }] } }
}

export const getCycleInfoOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.get_cycle_info_org(orgid => :orgId)\n",
  params: ["orgId"],
  cardinality: "many",
  text: "SELECT *\nFROM public.get_cycle_info_org(orgid => $1)",
  order: ["orgId"],
  marks: [[49,51]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["subscription_anchor_start","timestamptz"],["subscription_anchor_end","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "subscription_anchor_start": v[0], "subscription_anchor_end": v[1] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/shared/get_cycle_info_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getCycleInfoOrg.Params, getCycleInfoOrg.Row, "many", "postgres", getCycleInfoOrg.QueryError> & QueryColumns<getCycleInfoOrg.Row> & {
  readonly source: string;
  readonly "~standard": getCycleInfoOrg.StandardQuery;
};
export declare namespace getCycleInfoOrg {
  type Params = { orgId: string };
  type Row = { subscription_anchor_start: string | null; subscription_anchor_end: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "subscription_anchor_start"; decode(value: string): string }, { readonly name: "subscription_anchor_end"; decode(value: string): string }] } }
}

export const getDeltaFileSizeAndPath = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  delta_file.id,\n  delta_file.file_size,\n  CASE\n    WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text\n    ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name\n  END AS s3_path\nFROM public.delta_files AS delta_file\nLEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id\nWHERE delta_file.id = ANY(:ids::bigint[])\n",
  params: ["ids"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT\n  delta_file.id,\n  delta_file.file_size,\n  CASE\n    WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text\n    ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name\n  END AS s3_path\nFROM public.delta_files AS delta_file\nLEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id\nWHERE delta_file.id = ANY($1::bigint[])",
  order: ["ids"],
  marks: [[580,582]],
  inputs: {"ids":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["id","int8"],["file_size","int8"],["s3_path","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "file_size": v[1], "s3_path": v[2] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_manifest_create/get_delta_file_size_and_path.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getDeltaFileSizeAndPath.Params, getDeltaFileSizeAndPath.Row, "many", "postgres", getDeltaFileSizeAndPath.QueryError> & QueryColumns<getDeltaFileSizeAndPath.Row> & {
  readonly source: string;
  readonly "~standard": getDeltaFileSizeAndPath.StandardQuery;
};
export declare namespace getDeltaFileSizeAndPath {
  type Params = { ids: (number | bigint | string)[] };
  type Row = { id: bigint; file_size: bigint; s3_path: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "file_size"; decode(value: string): bigint }, { readonly name: "s3_path"; decode(value: string): string }] } }
}

export const getOrgBillingPeriodMetrics = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :orgId::uuid AS org_id, :startDate::date AS start_date\n)\nSELECT\n  metrics.mau,\n  metrics.bandwidth,\n  metrics.build_time_unit,\n  public.get_org_storage_billable_bytes(p_org_id => input.org_id, p_start_date => input.start_date, p_end_date => :endExclusiveDate::date) AS storage\nFROM input\nCROSS JOIN LATERAL public.get_total_metrics(org_id => input.org_id, start_date => input.start_date, end_date => :endInclusiveDate::date) AS metrics\n",
  params: ["orgId","startDate","endExclusiveDate","endInclusiveDate"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT $1::uuid AS org_id, $2::date AS start_date\n)\nSELECT\n  metrics.mau,\n  metrics.bandwidth,\n  metrics.build_time_unit,\n  public.get_org_storage_billable_bytes(p_org_id => input.org_id, p_start_date => input.start_date, p_end_date => $3::date) AS storage\nFROM input\nCROSS JOIN LATERAL public.get_total_metrics(org_id => input.org_id, start_date => input.start_date, end_date => $4::date) AS metrics",
  order: ["orgId","startDate","endExclusiveDate","endInclusiveDate"],
  marks: [[25,27],[45,47],[254,256],[398,400]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endExclusiveDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endInclusiveDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false}},
  columns: [["mau","int8"],["bandwidth","int8"],["build_time_unit","int8"],["storage","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "mau": v[0], "bandwidth": v[1], "build_time_unit": v[2], "storage": v[3] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_email/get_org_billing_period_metrics.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgBillingPeriodMetrics.Params, getOrgBillingPeriodMetrics.Row, "many", "postgres", getOrgBillingPeriodMetrics.QueryError> & QueryColumns<getOrgBillingPeriodMetrics.Row> & {
  readonly source: string;
  readonly "~standard": getOrgBillingPeriodMetrics.StandardQuery;
};
export declare namespace getOrgBillingPeriodMetrics {
  type Params = { orgId: string; startDate: string; endExclusiveDate: string; endInclusiveDate: string };
  type Row = { mau: bigint | null; bandwidth: bigint | null; build_time_unit: bigint | null; storage: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "mau"; decode(value: string): bigint }, { readonly name: "bandwidth"; decode(value: string): bigint }, { readonly name: "build_time_unit"; decode(value: string): bigint }, { readonly name: "storage"; decode(value: string): bigint }] } }
}

export const getOrgCreditsUsedInPeriod = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.get_org_credits_used_in_period(\n  p_org_id => :orgId,\n  p_start => :startTs::timestamptz,\n  p_end => :endTs::timestamptz\n) AS credits\n",
  params: ["orgId","startTs","endTs"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.get_org_credits_used_in_period(\n  p_org_id => $1,\n  p_start => $2::timestamptz,\n  p_end => $3::timestamptz\n) AS credits",
  order: ["orgId","startTs","endTs"],
  marks: [[60,62],[77,79],[105,107]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"startTs":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endTs":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["credits","decimal"]],
  row: (v) => ({ "credits": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_email/get_org_credits_used_in_period.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgCreditsUsedInPeriod.Params, getOrgCreditsUsedInPeriod.Row, "one", "postgres", getOrgCreditsUsedInPeriod.QueryError> & QueryColumns<getOrgCreditsUsedInPeriod.Row> & {
  readonly source: string;
  readonly "~standard": getOrgCreditsUsedInPeriod.StandardQuery;
};
export declare namespace getOrgCreditsUsedInPeriod {
  type Params = { orgId: string; startTs: string; endTs: string };
  type Row = { credits: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "credits"; decode(value: string): string }] } }
}

export const getOrgOnboardingById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT name, website, onboarding\nFROM public.orgs\nWHERE id = :orgId\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT name, website, onboarding\nFROM public.orgs\nWHERE id = $1",
  order: ["orgId"],
  marks: [[61,63]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["name","text"],["website","text"],["onboarding","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "name": v[0], "website": v[1], "onboarding": v[2] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_app_create/get_org_onboarding_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getOrgOnboardingById.Params, getOrgOnboardingById.Row, "maybeOne", "postgres", getOrgOnboardingById.QueryError> & QueryColumns<getOrgOnboardingById.Row> & {
  readonly source: string;
  readonly "~standard": getOrgOnboardingById.StandardQuery;
};
export declare namespace getOrgOnboardingById {
  type Params = { orgId: string };
  type Row = {
    name: string;
    website: string | null;
    /** Onboarding answers (extensible JSONB). Currently: {"intent": unknown|ota|builder|both|exploring|publish, "starting_out": boolean, "development_environment": hosted_builder|ai_assistant|hand_coded|other|local_project|exploring|skipped}. Used for segmentation and to tailor the org experience. */
    onboarding: Json;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "website"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }] } }
}

export const getPluginStateManifestVersion = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT av.id, av.app_id, av.deleted, vf.app_version_id IS NOT NULL AS has_version_files\nFROM public.app_versions av\nLEFT JOIN public.version_files vf ON vf.app_version_id = av.id\nWHERE av.id = :versionId::bigint\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT av.id, av.app_id, av.deleted, vf.app_version_id IS NOT NULL AS has_version_files\nFROM public.app_versions av\nLEFT JOIN public.version_files vf ON vf.app_version_id = av.id\nWHERE av.id = $1::bigint",
  order: ["versionId"],
  marks: [[193,195]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["app_id","text"],["deleted","bool"],["has_version_files","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "app_id": v[1], "deleted": v[2], "has_version_files": v[3] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/get_plugin_state_manifest_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getPluginStateManifestVersion.Params, getPluginStateManifestVersion.Row, "maybeOne", "postgres", getPluginStateManifestVersion.QueryError> & QueryColumns<getPluginStateManifestVersion.Row> & {
  readonly source: string;
  readonly "~standard": getPluginStateManifestVersion.StandardQuery;
};
export declare namespace getPluginStateManifestVersion {
  type Params = { versionId: number | bigint | string };
  type Row = { id: bigint; app_id: string; deleted: boolean; has_version_files: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }, { readonly name: "has_version_files"; decode(value: string): boolean }] } }
}

export const getPluginStateServingRegions = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT serving_regions, serving_region_mode\nFROM public.apps\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT serving_regions, serving_region_mode\nFROM public.apps\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[76,78]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["serving_regions","text[]"],["serving_region_mode","text"]],
  row: (v) => ({ "serving_regions": v[0], "serving_region_mode": v[1] }),
  dimensions: reylo.arrayDimensions,
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/get_plugin_state_serving_regions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getPluginStateServingRegions.Params, getPluginStateServingRegions.Row, "maybeOne", "postgres", getPluginStateServingRegions.QueryError> & QueryColumns<getPluginStateServingRegions.Row> & {
  readonly source: string;
  readonly "~standard": getPluginStateServingRegions.StandardQuery;
};
export declare namespace getPluginStateServingRegions {
  type Params = { appId: string };
  type Row = {
    /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
    serving_regions: (string | null)[];
    /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
    serving_region_mode: "route" | "block";
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "serving_regions"; decode(value: string): (string | null)[] }, { readonly name: "serving_region_mode"; decode(value: string): "route" | "block" }] } }
}

export const getUsageCreditTransactionById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.usage_credit_transactions\nWHERE id = :id\n",
  params: ["id"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT *\nFROM public.usage_credit_transactions\nWHERE id = $1",
  order: ["id"],
  marks: [[58,60]],
  inputs: {"id":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["org_id","text"],["grant_id","text"],["transaction_type","text"],["amount","decimal"],["balance_after","decimal"],["occurred_at","timestamptz"],["description","text"],["source_ref","json"]],
  readers: { int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "grant_id": v[2], "transaction_type": v[3], "amount": v[4], "balance_after": v[5], "occurred_at": v[6], "description": v[7], "source_ref": v[8] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/credit_usage_posthog/get_usage_credit_transaction_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getUsageCreditTransactionById.Params, getUsageCreditTransactionById.Row, "maybeOne", "postgres", getUsageCreditTransactionById.QueryError> & QueryColumns<getUsageCreditTransactionById.Row> & {
  readonly source: string;
  readonly "~standard": getUsageCreditTransactionById.StandardQuery;
};
export declare namespace getUsageCreditTransactionById {
  type Params = { id: number | bigint | string };
  type Row = { id: bigint; org_id: string; grant_id: string | null; transaction_type: "grant" | "purchase" | "manual_grant" | "deduction" | "expiry" | "refund"; amount: string; balance_after: string | null; occurred_at: string; description: string | null; source_ref: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "grant_id"; decode(value: string): string }, { readonly name: "transaction_type"; decode(value: string): "grant" | "purchase" | "manual_grant" | "deduction" | "expiry" | "refund" }, { readonly name: "amount"; decode(value: string): string }, { readonly name: "balance_after"; decode(value: string): string }, { readonly name: "occurred_at"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "source_ref"; decode(value: string): Json }] } }
}

export const getUsageOverageEventById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.usage_overage_events\nWHERE id = :id\n",
  params: ["id"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT *\nFROM public.usage_overage_events\nWHERE id = $1",
  order: ["id"],
  marks: [[53,55]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["metric","text"],["overage_amount","decimal"],["credits_estimated","decimal"],["credits_debited","decimal"],["credit_step_id","int8"],["billing_cycle_start","date"],["billing_cycle_end","date"],["created_at","timestamptz"],["details","json"]],
  readers: { date: reylo.readDate, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "metric": v[2], "overage_amount": v[3], "credits_estimated": v[4], "credits_debited": v[5], "credit_step_id": v[6], "billing_cycle_start": v[7], "billing_cycle_end": v[8], "created_at": v[9], "details": v[10] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/credit_usage_posthog/get_usage_overage_event_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getUsageOverageEventById.Params, getUsageOverageEventById.Row, "maybeOne", "postgres", getUsageOverageEventById.QueryError> & QueryColumns<getUsageOverageEventById.Row> & {
  readonly source: string;
  readonly "~standard": getUsageOverageEventById.StandardQuery;
};
export declare namespace getUsageOverageEventById {
  type Params = { id: string };
  type Row = { id: string; org_id: string; metric: "mau" | "bandwidth" | "storage" | "build_time" | "terminal_time"; overage_amount: string; credits_estimated: string; credits_debited: string; credit_step_id: bigint | null; billing_cycle_start: string | null; billing_cycle_end: string | null; created_at: string; details: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "metric"; decode(value: string): "mau" | "bandwidth" | "storage" | "build_time" | "terminal_time" }, { readonly name: "overage_amount"; decode(value: string): string }, { readonly name: "credits_estimated"; decode(value: string): string }, { readonly name: "credits_debited"; decode(value: string): string }, { readonly name: "credit_step_id"; decode(value: string): bigint }, { readonly name: "billing_cycle_start"; decode(value: string): string }, { readonly name: "billing_cycle_end"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "details"; decode(value: string): Json }] } }
}

export const getUserEmailById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT email\nFROM public.users\nWHERE id = :userId\n",
  params: ["userId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT email\nFROM public.users\nWHERE id = $1",
  order: ["userId"],
  marks: [[42,44]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["email","text"]],
  row: (v) => ({ "email": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/shared/get_user_email_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getUserEmailById.Params, getUserEmailById.Row, "maybeOne", "postgres", getUserEmailById.QueryError> & QueryColumns<getUserEmailById.Row> & {
  readonly source: string;
  readonly "~standard": getUserEmailById.StandardQuery;
};
export declare namespace getUserEmailById {
  type Params = { userId: string };
  type Row = { email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "email"; decode(value: string): string }] } }
}

export const getWeeklyInstallStats = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  COALESCE(SUM(install), 0) AS all_updates,\n  COALESCE(SUM(fail), 0) AS failed_updates,\n  COALESCE(SUM(get), 0) AS update_checks\nFROM public.daily_version\nWHERE app_id = :appId AND date >= :startDate::date AND date < :endDate::date\n",
  params: ["appId","startDate","endDate"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT\n  COALESCE(SUM(install), 0) AS all_updates,\n  COALESCE(SUM(fail), 0) AS failed_updates,\n  COALESCE(SUM(get), 0) AS update_checks\nFROM public.daily_version\nWHERE app_id = $1 AND date >= $2::date AND date < $3::date",
  order: ["appId","startDate","endDate"],
  marks: [[177,179],[192,194],[212,214]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false}},
  columns: [["all_updates","decimal"],["failed_updates","decimal"],["update_checks","decimal"]],
  row: (v) => ({ "all_updates": v[0], "failed_updates": v[1], "update_checks": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_email/get_weekly_install_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<getWeeklyInstallStats.Params, getWeeklyInstallStats.Row, "one", "postgres", getWeeklyInstallStats.QueryError> & QueryColumns<getWeeklyInstallStats.Row> & {
  readonly source: string;
  readonly "~standard": getWeeklyInstallStats.StandardQuery;
};
export declare namespace getWeeklyInstallStats {
  type Params = { appId: string; startDate: string; endDate: string };
  type Row = { all_updates: string; failed_updates: string; update_checks: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "all_updates"; decode(value: string): string }, { readonly name: "failed_updates"; decode(value: string): string }, { readonly name: "update_checks"; decode(value: string): string }] } }
}

export const hasAppVersionManifestById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT (manifest IS NOT NULL) AS has_manifest\nFROM public.app_versions\nWHERE id = :versionId\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT (manifest IS NOT NULL) AS has_manifest\nFROM public.app_versions\nWHERE id = $1",
  order: ["versionId"],
  marks: [[82,84]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["has_manifest","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "has_manifest": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_version_update/has_app_version_manifest_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<hasAppVersionManifestById.Params, hasAppVersionManifestById.Row, "maybeOne", "postgres", hasAppVersionManifestById.QueryError> & QueryColumns<hasAppVersionManifestById.Row> & {
  readonly source: string;
  readonly "~standard": hasAppVersionManifestById.StandardQuery;
};
export declare namespace hasAppVersionManifestById {
  type Params = { versionId: number | bigint | string };
  type Row = { has_manifest: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "has_manifest"; decode(value: string): boolean }] } }
}

export const insertOrgStatsRefreshState = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.org_stats_refresh_state (org_id)\nVALUES (:orgId::uuid)\nON CONFLICT (org_id) DO NOTHING\n",
  params: ["orgId"],
  cardinality: "none",
  text: "INSERT INTO public.org_stats_refresh_state (org_id)\nVALUES ($1::uuid)\nON CONFLICT (org_id) DO NOTHING",
  order: ["orgId"],
  marks: [[60,62]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/stripe_event/insert_org_stats_refresh_state.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertOrgStatsRefreshState.Params, insertOrgStatsRefreshState.Row, "none", "postgres", insertOrgStatsRefreshState.QueryError> & QueryColumns<insertOrgStatsRefreshState.Row> & {
  readonly source: string;
  readonly "~standard": insertOrgStatsRefreshState.StandardQuery;
};
export declare namespace insertOrgStatsRefreshState {
  type Params = { orgId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "org_id"; table: "org_stats_refresh_state" };
    "23503": { constraint: "org_stats_refresh_state_org_id_fkey"; table: "org_stats_refresh_state" | "orgs" };
    "23505": { constraint: "org_stats_refresh_state_pkey"; table: "org_stats_refresh_state" };
    "23514": { table: "org_stats_refresh_state" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const insertProcessedStripeEvent = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.processed_stripe_events (\n  event_id,\n  customer_id,\n  date_id\n)\nVALUES (:eventId, :customerId, :dateId)\nON CONFLICT (event_id) DO NOTHING\nRETURNING 1 AS ok\n",
  params: ["eventId","customerId","dateId"],
  cardinality: "maybeOne",
  text: "INSERT INTO public.processed_stripe_events (\n  event_id,\n  customer_id,\n  date_id\n)\nVALUES ($1, $2, $3)\nON CONFLICT (event_id) DO NOTHING\nRETURNING 1 AS ok",
  order: ["eventId","customerId","dateId"],
  marks: [[92,94],[96,98],[100,102]],
  inputs: {"eventId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"dateId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  source: "backend/functions/_backend/triggers/queries/stripe_event/insert_processed_stripe_event.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<insertProcessedStripeEvent.Params, insertProcessedStripeEvent.Row, "maybeOne", "postgres", insertProcessedStripeEvent.QueryError> & QueryColumns<insertProcessedStripeEvent.Row> & {
  readonly source: string;
  readonly "~standard": insertProcessedStripeEvent.StandardQuery;
};
export declare namespace insertProcessedStripeEvent {
  type Params = { eventId: string; customerId: string; dateId: string };
  type Row = { ok: 1 };
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "created_at" | "customer_id" | "date_id" | "event_id"; table: "processed_stripe_events" };
    "23505": { constraint: "processed_stripe_events_pkey"; table: "processed_stripe_events" };
    "23514": { table: "processed_stripe_events" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ok"; decode(value: string): 1 }] } }
}

export const listAppPublicAndTargetChannels = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, app_id, public, ios, android, electron, version, updated_at, created_at\nFROM public.channels\nWHERE app_id = :appId AND (public = true OR id = :channelId)\nORDER BY updated_at DESC, created_at DESC, id DESC\n",
  params: ["appId","channelId"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, app_id, public, ios, android, electron, version, updated_at, created_at\nFROM public.channels\nWHERE app_id = $1 AND (public = true OR id = $2)\nORDER BY updated_at DESC, created_at DESC, id DESC",
  order: ["appId","channelId"],
  marks: [[119,121],[149,151]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["app_id","text"],["public","bool"],["ios","bool"],["android","bool"],["electron","bool"],["version","int8"],["updated_at","timestamptz"],["created_at","timestamptz"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "app_id": v[1], "public": v[2], "ios": v[3], "android": v[4], "electron": v[5], "version": v[6], "updated_at": v[7], "created_at": v[8] }),
  key: ["id"],
  ordered: true,
  outer: {"order":true},
  source: "backend/functions/_backend/triggers/queries/on_channel_update/list_app_public_and_target_channels.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listAppPublicAndTargetChannels.Params, listAppPublicAndTargetChannels.Row, "many", "postgres", listAppPublicAndTargetChannels.QueryError> & QueryColumns<listAppPublicAndTargetChannels.Row> & {
  readonly source: string;
  readonly "~standard": listAppPublicAndTargetChannels.StandardQuery;
};
export declare namespace listAppPublicAndTargetChannels {
  type Params = { appId: string; channelId: number | bigint | string };
  type Row = { id: bigint; app_id: string; public: boolean; ios: boolean; android: boolean; electron: boolean; version: bigint | null; updated_at: string; created_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "version"; decode(value: string): bigint }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }]; readonly ordered: true } }
}

export const listAutoPauseChannels = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  ch.id,\n  ch.name,\n  ch.app_id,\n  ch.owner_org,\n  ch.rollout_version,\n  ch.auto_pause_enabled,\n  ch.auto_pause_window_minutes,\n  ch.auto_pause_failure_rate_bps,\n  ch.auto_pause_confidence,\n  ch.auto_pause_min_attempts,\n  ch.auto_pause_min_failures,\n  ch.auto_pause_action,\n  ch.auto_pause_cooldown_minutes,\n  ch.auto_pause_last_checked_at,\n  ch.auto_pause_last_triggered_at,\n  ch.rollout_paused_at,\n  (SELECT pg_catalog.current_setting('statement_timeout') = '0'\n       AND COALESCE(pg_catalog.current_setting('transaction_timeout', true), '0') = '0') AS can_batch_stats,\n  (SELECT json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_version_info\nFROM public.channels ch\nLEFT JOIN public.channel_auto_pause_attempts attempt ON attempt.channel_id = ch.id\nWHERE ch.rollout_enabled = true\n  AND ch.auto_pause_enabled = true\n  AND ch.rollout_percentage_bps > 0\n  AND ch.rollout_version IS NOT NULL\n  AND ch.rollout_paused_at IS NULL\nORDER BY GREATEST(ch.auto_pause_last_checked_at, attempt.failed_at) ASC NULLS FIRST, ch.id ASC\nLIMIT :limit\n",
  params: ["limit"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT\n  ch.id,\n  ch.name,\n  ch.app_id,\n  ch.owner_org,\n  ch.rollout_version,\n  ch.auto_pause_enabled,\n  ch.auto_pause_window_minutes,\n  ch.auto_pause_failure_rate_bps,\n  ch.auto_pause_confidence,\n  ch.auto_pause_min_attempts,\n  ch.auto_pause_min_failures,\n  ch.auto_pause_action,\n  ch.auto_pause_cooldown_minutes,\n  ch.auto_pause_last_checked_at,\n  ch.auto_pause_last_triggered_at,\n  ch.rollout_paused_at,\n  (SELECT pg_catalog.current_setting('statement_timeout') = '0'\n       AND COALESCE(pg_catalog.current_setting('transaction_timeout', true), '0') = '0') AS can_batch_stats,\n  (SELECT json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_version_info\nFROM public.channels ch\nLEFT JOIN public.channel_auto_pause_attempts attempt ON attempt.channel_id = ch.id\nWHERE ch.rollout_enabled = true\n  AND ch.auto_pause_enabled = true\n  AND ch.rollout_percentage_bps > 0\n  AND ch.rollout_version IS NOT NULL\n  AND ch.rollout_paused_at IS NULL\nORDER BY GREATEST(ch.auto_pause_last_checked_at, attempt.failed_at) ASC NULLS FIRST, ch.id ASC\nLIMIT $1",
  order: ["limit"],
  marks: [[1094,1096]],
  inputs: {"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["name","text"],["app_id","text"],["owner_org","text"],["rollout_version","int8"],["auto_pause_enabled","bool"],["auto_pause_window_minutes","int"],["auto_pause_failure_rate_bps","int"],["auto_pause_confidence","decimal"],["auto_pause_min_attempts","int"],["auto_pause_min_failures","int"],["auto_pause_action","text"],["auto_pause_cooldown_minutes","int"],["auto_pause_last_checked_at","timestamptz"],["auto_pause_last_triggered_at","timestamptz"],["rollout_paused_at","timestamptz"],["can_batch_stats","bool"],["rollout_version_info","json"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "app_id": v[2], "owner_org": v[3], "rollout_version": v[4], "auto_pause_enabled": v[5], "auto_pause_window_minutes": v[6], "auto_pause_failure_rate_bps": v[7], "auto_pause_confidence": v[8], "auto_pause_min_attempts": v[9], "auto_pause_min_failures": v[10], "auto_pause_action": v[11], "auto_pause_cooldown_minutes": v[12], "auto_pause_last_checked_at": v[13], "auto_pause_last_triggered_at": v[14], "rollout_paused_at": v[15], "can_batch_stats": v[16], "rollout_version_info": v[17] }),
  key: ["id"],
  ordered: true,
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/triggers/queries/cron_rollout_auto_pause/list_auto_pause_channels.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listAutoPauseChannels.Params, listAutoPauseChannels.Row, "many", "postgres", listAutoPauseChannels.QueryError> & QueryColumns<listAutoPauseChannels.Row> & {
  readonly source: string;
  readonly "~standard": listAutoPauseChannels.StandardQuery;
};
export declare namespace listAutoPauseChannels {
  type Params = { limit: number | bigint | string };
  type Row = { id: bigint; name: string; app_id: string; owner_org: string; rollout_version: bigint; auto_pause_enabled: boolean; auto_pause_window_minutes: number; auto_pause_failure_rate_bps: number | null; auto_pause_confidence: string; auto_pause_min_attempts: number | null; auto_pause_min_failures: number | null; auto_pause_action: "pause" | "rollback" | "notify"; auto_pause_cooldown_minutes: number; auto_pause_last_checked_at: string | null; auto_pause_last_triggered_at: string | null; rollout_paused_at: string | null; can_batch_stats: boolean; rollout_version_info: { name: string } | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "rollout_version"; decode(value: string): bigint }, { readonly name: "auto_pause_enabled"; decode(value: string): boolean }, { readonly name: "auto_pause_window_minutes"; decode(value: string): number }, { readonly name: "auto_pause_failure_rate_bps"; decode(value: string): number }, { readonly name: "auto_pause_confidence"; decode(value: string): string }, { readonly name: "auto_pause_min_attempts"; decode(value: string): number }, { readonly name: "auto_pause_min_failures"; decode(value: string): number }, { readonly name: "auto_pause_action"; decode(value: string): "pause" | "rollback" | "notify" }, { readonly name: "auto_pause_cooldown_minutes"; decode(value: string): number }, { readonly name: "auto_pause_last_checked_at"; decode(value: string): string }, { readonly name: "auto_pause_last_triggered_at"; decode(value: string): string }, { readonly name: "rollout_paused_at"; decode(value: string): string }, { readonly name: "can_batch_stats"; decode(value: string): boolean }, { readonly name: "rollout_version_info"; decode(value: string): { name: string } }]; readonly ordered: true } }
}

export const listDirectRbacSuperAdminBindings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT rb.org_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'user' AND rb.principal_id = :userId AND rb.scope_type = 'org' AND r.name = ANY(:roleNames::text[])\n",
  params: ["userId","roleNames"],
  cardinality: "many",
  text: "SELECT rb.org_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'user' AND rb.principal_id = $1 AND rb.scope_type = 'org' AND r.name = ANY($2::text[])",
  order: ["userId","roleNames"],
  marks: [[157,159],[203,205]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"roleNames":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["org_id","text"],["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "org_id": v[0], "expires_at": v[1] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_user_delete/list_direct_rbac_super_admin_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listDirectRbacSuperAdminBindings.Params, listDirectRbacSuperAdminBindings.Row, "many", "postgres", listDirectRbacSuperAdminBindings.QueryError> & QueryColumns<listDirectRbacSuperAdminBindings.Row> & {
  readonly source: string;
  readonly "~standard": listDirectRbacSuperAdminBindings.StandardQuery;
};
export declare namespace listDirectRbacSuperAdminBindings {
  type Params = { userId: string; roleNames: string[] };
  type Row = { org_id: string | null; expires_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

export const listExistingAppsByIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.apps\nWHERE app_id = ANY(:appIds::varchar[])\n",
  params: ["appIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app_id\nFROM public.apps\nWHERE app_id = ANY($1::varchar[])",
  order: ["appIds"],
  marks: [[50,52]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  key: ["app_id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_clean_orphan_images/list_existing_apps_by_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listExistingAppsByIds.Params, listExistingAppsByIds.Row, "many", "postgres", listExistingAppsByIds.QueryError> & QueryColumns<listExistingAppsByIds.Row> & {
  readonly source: string;
  readonly "~standard": listExistingAppsByIds.StandardQuery;
};
export declare namespace listExistingAppsByIds {
  type Params = { appIds: string[] };
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

export const listExistingOrgsLogoByIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, logo\nFROM public.orgs\nWHERE id = ANY(:orgIds::uuid[])\n",
  params: ["orgIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, logo\nFROM public.orgs\nWHERE id = ANY($1::uuid[])",
  order: ["orgIds"],
  marks: [[48,50]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"],["logo","text"]],
  row: (v) => ({ "id": v[0], "logo": v[1] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_clean_orphan_images/list_existing_orgs_logo_by_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listExistingOrgsLogoByIds.Params, listExistingOrgsLogoByIds.Row, "many", "postgres", listExistingOrgsLogoByIds.QueryError> & QueryColumns<listExistingOrgsLogoByIds.Row> & {
  readonly source: string;
  readonly "~standard": listExistingOrgsLogoByIds.StandardQuery;
};
export declare namespace listExistingOrgsLogoByIds {
  type Params = { orgIds: string[] };
  type Row = { id: string; logo: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "logo"; decode(value: string): string }] } }
}

export const listExistingUsersImageUrlByIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, image_url\nFROM public.users\nWHERE id = ANY(:userIds::uuid[])\n",
  params: ["userIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, image_url\nFROM public.users\nWHERE id = ANY($1::uuid[])",
  order: ["userIds"],
  marks: [[54,56]],
  inputs: {"userIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"],["image_url","text"]],
  row: (v) => ({ "id": v[0], "image_url": v[1] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_clean_orphan_images/list_existing_users_image_url_by_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listExistingUsersImageUrlByIds.Params, listExistingUsersImageUrlByIds.Row, "many", "postgres", listExistingUsersImageUrlByIds.QueryError> & QueryColumns<listExistingUsersImageUrlByIds.Row> & {
  readonly source: string;
  readonly "~standard": listExistingUsersImageUrlByIds.StandardQuery;
};
export declare namespace listExistingUsersImageUrlByIds {
  type Params = { userIds: string[] };
  type Row = { id: string; image_url: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "image_url"; decode(value: string): string }] } }
}

export const listGroupMembersByGroupIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT group_id, user_id\nFROM public.group_members\nWHERE group_id = ANY(:groupIds::uuid[])\n",
  params: ["groupIds"],
  cardinality: "many",
  text: "SELECT group_id, user_id\nFROM public.group_members\nWHERE group_id = ANY($1::uuid[])",
  order: ["groupIds"],
  marks: [[72,74]],
  inputs: {"groupIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["group_id","text"],["user_id","text"]],
  row: (v) => ({ "group_id": v[0], "user_id": v[1] }),
  key: ["group_id","user_id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_user_delete/list_group_members_by_group_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listGroupMembersByGroupIds.Params, listGroupMembersByGroupIds.Row, "many", "postgres", listGroupMembersByGroupIds.QueryError> & QueryColumns<listGroupMembersByGroupIds.Row> & {
  readonly source: string;
  readonly "~standard": listGroupMembersByGroupIds.StandardQuery;
};
export declare namespace listGroupMembersByGroupIds {
  type Params = { groupIds: string[] };
  type Row = { group_id: string; user_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "group_id"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }] } }
}

export const listGroupRbacSuperAdminBindings = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT rb.org_id, rb.principal_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'group' AND rb.scope_type = 'org' AND rb.principal_id = ANY(:groupIds::uuid[]) AND r.name = ANY(:roleNames::text[])\n",
  params: ["groupIds","roleNames"],
  cardinality: "many",
  text: "SELECT rb.org_id, rb.principal_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'group' AND rb.scope_type = 'org' AND rb.principal_id = ANY($1::uuid[]) AND r.name = ANY($2::text[])",
  order: ["groupIds","roleNames"],
  marks: [[205,207],[234,236]],
  inputs: {"groupIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"roleNames":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["org_id","text"],["principal_id","text"],["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "org_id": v[0], "principal_id": v[1], "expires_at": v[2] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_user_delete/list_group_rbac_super_admin_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listGroupRbacSuperAdminBindings.Params, listGroupRbacSuperAdminBindings.Row, "many", "postgres", listGroupRbacSuperAdminBindings.QueryError> & QueryColumns<listGroupRbacSuperAdminBindings.Row> & {
  readonly source: string;
  readonly "~standard": listGroupRbacSuperAdminBindings.StandardQuery;
};
export declare namespace listGroupRbacSuperAdminBindings {
  type Params = { groupIds: string[]; roleNames: string[] };
  type Row = { org_id: string | null; principal_id: string; expires_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

export const listMonthlyCreateStatsBatch = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :startIso::timestamptz AS start_iso, :endExclusiveIso::timestamptz AS end_exclusive_iso\n)\nSELECT\n  a.app_id,\n  a.owner_org,\n  (SELECT count(*)::int FROM public.app_versions av\n    WHERE av.app_id = a.app_id AND av.created_at >= input.start_iso AND av.created_at < input.end_exclusive_iso) AS bundle_count,\n  (SELECT count(*)::int FROM public.deploy_history dh\n    WHERE dh.app_id = a.app_id AND dh.deployed_at >= input.start_iso AND dh.deployed_at < input.end_exclusive_iso) AS publish_count\nFROM input\nCROSS JOIN public.apps a\nWHERE a.app_id = ANY(:appIds::text[]) AND a.owner_org IS NOT NULL\n",
  params: ["startIso","endExclusiveIso","appIds"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::timestamptz AS start_iso, $2::timestamptz AS end_exclusive_iso\n)\nSELECT\n  a.app_id,\n  a.owner_org,\n  (SELECT count(*)::int FROM public.app_versions av\n    WHERE av.app_id = a.app_id AND av.created_at >= input.start_iso AND av.created_at < input.end_exclusive_iso) AS bundle_count,\n  (SELECT count(*)::int FROM public.deploy_history dh\n    WHERE dh.app_id = a.app_id AND dh.deployed_at >= input.start_iso AND dh.deployed_at < input.end_exclusive_iso) AS publish_count\nFROM input\nCROSS JOIN public.apps a\nWHERE a.app_id = ANY($3::text[]) AND a.owner_org IS NOT NULL",
  order: ["startIso","endExclusiveIso","appIds"],
  marks: [[25,27],[55,57],[553,555]],
  inputs: {"startIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusiveIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"],["bundle_count","int"],["publish_count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "bundle_count": v[2], "publish_count": v[3] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["app_id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_email/list_monthly_create_stats_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listMonthlyCreateStatsBatch.Params, listMonthlyCreateStatsBatch.Row, "many", "postgres", listMonthlyCreateStatsBatch.QueryError> & QueryColumns<listMonthlyCreateStatsBatch.Row> & {
  readonly source: string;
  readonly "~standard": listMonthlyCreateStatsBatch.StandardQuery;
};
export declare namespace listMonthlyCreateStatsBatch {
  type Params = { startIso: string; endExclusiveIso: string; appIds: string[] };
  type Row = { app_id: string; owner_org: string; bundle_count: number; publish_count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "bundle_count"; decode(value: string): number }, { readonly name: "publish_count"; decode(value: string): number }] } }
}

export const listOrgRbacGroupAdmins = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT rb.org_id, rb.principal_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'group' AND rb.scope_type = 'org' AND rb.org_id = ANY(:orgIds::uuid[]) AND r.name = ANY(:roleNames::text[])\n",
  params: ["orgIds","roleNames"],
  cardinality: "many",
  text: "SELECT rb.org_id, rb.principal_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'group' AND rb.scope_type = 'org' AND rb.org_id = ANY($1::uuid[]) AND r.name = ANY($2::text[])",
  order: ["orgIds","roleNames"],
  marks: [[199,201],[228,230]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"roleNames":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["org_id","text"],["principal_id","text"],["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "org_id": v[0], "principal_id": v[1], "expires_at": v[2] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_user_delete/list_org_rbac_group_admins.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgRbacGroupAdmins.Params, listOrgRbacGroupAdmins.Row, "many", "postgres", listOrgRbacGroupAdmins.QueryError> & QueryColumns<listOrgRbacGroupAdmins.Row> & {
  readonly source: string;
  readonly "~standard": listOrgRbacGroupAdmins.StandardQuery;
};
export declare namespace listOrgRbacGroupAdmins {
  type Params = { orgIds: string[]; roleNames: string[] };
  type Row = { org_id: string; principal_id: string; expires_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

export const listOrgRbacUserAdmins = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT rb.org_id, rb.principal_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'user' AND rb.scope_type = 'org' AND rb.org_id = ANY(:orgIds::uuid[]) AND r.name = ANY(:roleNames::text[])\n",
  params: ["orgIds","roleNames"],
  cardinality: "many",
  text: "SELECT rb.org_id, rb.principal_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'user' AND rb.scope_type = 'org' AND rb.org_id = ANY($1::uuid[]) AND r.name = ANY($2::text[])",
  order: ["orgIds","roleNames"],
  marks: [[198,200],[227,229]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"roleNames":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["org_id","text"],["principal_id","text"],["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "org_id": v[0], "principal_id": v[1], "expires_at": v[2] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_user_delete/list_org_rbac_user_admins.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgRbacUserAdmins.Params, listOrgRbacUserAdmins.Row, "many", "postgres", listOrgRbacUserAdmins.QueryError> & QueryColumns<listOrgRbacUserAdmins.Row> & {
  readonly source: string;
  readonly "~standard": listOrgRbacUserAdmins.StandardQuery;
};
export declare namespace listOrgRbacUserAdmins {
  type Params = { orgIds: string[]; roleNames: string[] };
  type Row = { org_id: string; principal_id: string; expires_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

export const listOrgsForUserDeleteCleanup = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, customer_id, management_email\nFROM public.orgs\nWHERE id = ANY(:orgIds::uuid[])\n",
  params: ["orgIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, customer_id, management_email\nFROM public.orgs\nWHERE id = ANY($1::uuid[])",
  order: ["orgIds"],
  marks: [[73,75]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"],["customer_id","text"],["management_email","text"]],
  row: (v) => ({ "id": v[0], "customer_id": v[1], "management_email": v[2] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_user_delete/list_orgs_for_user_delete_cleanup.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listOrgsForUserDeleteCleanup.Params, listOrgsForUserDeleteCleanup.Row, "many", "postgres", listOrgsForUserDeleteCleanup.QueryError> & QueryColumns<listOrgsForUserDeleteCleanup.Row> & {
  readonly source: string;
  readonly "~standard": listOrgsForUserDeleteCleanup.StandardQuery;
};
export declare namespace listOrgsForUserDeleteCleanup {
  type Params = { orgIds: string[] };
  type Row = { id: string; customer_id: string | null; management_email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "management_email"; decode(value: string): string }] } }
}

export const listPlanNames = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT name\nFROM public.plans\n",
  params: [],
  cardinality: "many",
  readOnly: true,
  text: "SELECT name\nFROM public.plans",
  order: [],
  marks: [],
  inputs: {},
  columns: [["name","text"]],
  row: (v) => ({ "name": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_user_create/list_plan_names.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listPlanNames.Params, listPlanNames.Row, "many", "postgres", listPlanNames.QueryError> & QueryColumns<listPlanNames.Row> & {
  readonly source: string;
  readonly "~standard": listPlanNames.StandardQuery;
};
export declare namespace listPlanNames {
  type Params = Record<string, never>;
  type Row = { name: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }] } }
}

export const listPlansByProductIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :productIds::varchar[] AS product_ids\n)\nSELECT p.name, p.stripe_id, p.stripe_id_us, p.price_y_id, p.price_y_id_us, p.alt_price_y_ids\nFROM input\nCROSS JOIN public.plans p\nWHERE p.stripe_id = ANY(input.product_ids) OR p.stripe_id_us = ANY(input.product_ids)\n",
  params: ["productIds"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::varchar[] AS product_ids\n)\nSELECT p.name, p.stripe_id, p.stripe_id_us, p.price_y_id, p.price_y_id_us, p.alt_price_y_ids\nFROM input\nCROSS JOIN public.plans p\nWHERE p.stripe_id = ANY(input.product_ids) OR p.stripe_id_us = ANY(input.product_ids)",
  order: ["productIds"],
  marks: [[25,27]],
  inputs: {"productIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["name","text"],["stripe_id","text"],["stripe_id_us","text"],["price_y_id","text"],["price_y_id_us","text"],["alt_price_y_ids","text[]"]],
  row: (v) => ({ "name": v[0], "stripe_id": v[1], "stripe_id_us": v[2], "price_y_id": v[3], "price_y_id_us": v[4], "alt_price_y_ids": v[5] }),
  dimensions: reylo.arrayDimensions,
  key: ["stripe_id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/stripe_event/list_plans_by_product_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listPlansByProductIds.Params, listPlansByProductIds.Row, "many", "postgres", listPlansByProductIds.QueryError> & QueryColumns<listPlansByProductIds.Row> & {
  readonly source: string;
  readonly "~standard": listPlansByProductIds.StandardQuery;
};
export declare namespace listPlansByProductIds {
  type Params = { productIds: string[] };
  type Row = {
    name: string;
    stripe_id: string;
    /** Stripe product id on the US Stripe account. */
    stripe_id_us: string | null;
    price_y_id: string;
    /** Yearly Stripe price id on the US Stripe account. */
    price_y_id_us: string | null;
    /** Every other yearly Stripe price ID (EE and US) billed as this plan: regional tiers and replaced prices. */
    alt_price_y_ids: (string | null)[];
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "stripe_id"; decode(value: string): string }, { readonly name: "stripe_id_us"; decode(value: string): string }, { readonly name: "price_y_id"; decode(value: string): string }, { readonly name: "price_y_id_us"; decode(value: string): string }, { readonly name: "alt_price_y_ids"; decode(value: string): (string | null)[] }] } }
}

export const listPluginStateDevicePage = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :after::nullable(text) AS after_cursor\n)\nSELECT cd.device_id, cd.channel_id\nFROM input\nCROSS JOIN public.channel_devices cd\nWHERE cd.app_id = :appId AND (input.after_cursor IS NULL OR cd.device_id > input.after_cursor)\nORDER BY cd.device_id\nLIMIT :limit\n",
  params: ["after","appId","limit"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text AS after_cursor\n)\nSELECT cd.device_id, cd.channel_id\nFROM input\nCROSS JOIN public.channel_devices cd\nWHERE cd.app_id = $2 AND (input.after_cursor IS NULL OR cd.device_id > input.after_cursor)\nORDER BY cd.device_id\nLIMIT $3",
  order: ["after","appId","limit"],
  marks: [[25,27],[153,155],[254,256]],
  inputs: {"after":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["device_id","text"],["channel_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "device_id": v[0], "channel_id": v[1] }),
  key: ["device_id"],
  ordered: true,
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_device_page.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listPluginStateDevicePage.Params, listPluginStateDevicePage.Row, "many", "postgres", listPluginStateDevicePage.QueryError> & QueryColumns<listPluginStateDevicePage.Row> & {
  readonly source: string;
  readonly "~standard": listPluginStateDevicePage.StandardQuery;
};
export declare namespace listPluginStateDevicePage {
  type Params = { after?: string | null; appId: string; limit: number | bigint | string };
  type Row = { device_id: string; channel_id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }]; readonly ordered: true } }
}

export const listPluginStateInventoryApps = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT inventory.app_id FROM (\n  (SELECT app_id FROM public.apps WHERE app_id > :after ORDER BY app_id LIMIT :innerLimit)\n  UNION SELECT known.app_id FROM pg_catalog.unnest(:knownIds::text[]) AS known(app_id)\n) inventory ORDER BY inventory.app_id LIMIT :outerLimit\n",
  params: ["after","innerLimit","knownIds","outerLimit"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT inventory.app_id FROM (\n  (SELECT app_id FROM public.apps WHERE app_id > $1 ORDER BY app_id LIMIT $2)\n  UNION SELECT known.app_id FROM pg_catalog.unnest($3::text[]) AS known(app_id)\n) inventory ORDER BY inventory.app_id LIMIT $4",
  order: ["after","innerLimit","knownIds","outerLimit"],
  marks: [[80,82],[105,107],[160,162],[233,235]],
  inputs: {"after":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"innerLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"knownIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"outerLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_inventory_apps.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listPluginStateInventoryApps.Params, listPluginStateInventoryApps.Row, "many", "postgres", listPluginStateInventoryApps.QueryError> & QueryColumns<listPluginStateInventoryApps.Row> & {
  readonly source: string;
  readonly "~standard": listPluginStateInventoryApps.StandardQuery;
};
export declare namespace listPluginStateInventoryApps {
  type Params = { after: string; innerLimit: number | bigint | string; knownIds: string[]; outerLimit: number | bigint | string };
  type Row = { app_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

export const listPluginStateKnownDevices = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT cd.device_id\nFROM public.channel_devices cd\nWHERE cd.app_id = :appId AND cd.device_id = ANY (:deviceIds::text[])\n",
  params: ["appId","deviceIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT cd.device_id\nFROM public.channel_devices cd\nWHERE cd.app_id = $1 AND cd.device_id = ANY ($2::text[])",
  order: ["appId","deviceIds"],
  marks: [[69,71],[96,98]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["device_id","text"]],
  row: (v) => ({ "device_id": v[0] }),
  key: ["device_id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_known_devices.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listPluginStateKnownDevices.Params, listPluginStateKnownDevices.Row, "many", "postgres", listPluginStateKnownDevices.QueryError> & QueryColumns<listPluginStateKnownDevices.Row> & {
  readonly source: string;
  readonly "~standard": listPluginStateKnownDevices.StandardQuery;
};
export declare namespace listPluginStateKnownDevices {
  type Params = { appId: string; deviceIds: string[] };
  type Row = { device_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }] } }
}

export const listPluginStateKnownVersions = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT av.name\nFROM public.app_versions av\nWHERE av.app_id = :appId AND av.name = ANY (:names::text[])\n",
  params: ["appId","names"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT av.name\nFROM public.app_versions av\nWHERE av.app_id = $1 AND av.name = ANY ($2::text[])",
  order: ["appId","names"],
  marks: [[61,63],[83,85]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"names":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["name","text"]],
  row: (v) => ({ "name": v[0] }),
  key: ["name"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_known_versions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listPluginStateKnownVersions.Params, listPluginStateKnownVersions.Row, "many", "postgres", listPluginStateKnownVersions.QueryError> & QueryColumns<listPluginStateKnownVersions.Row> & {
  readonly source: string;
  readonly "~standard": listPluginStateKnownVersions.StandardQuery;
};
export declare namespace listPluginStateKnownVersions {
  type Params = { appId: string; names: string[] };
  type Row = { name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }] } }
}

export const listPluginStateMatchingDevices = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT cd.device_id, cd.channel_id\nFROM public.channel_devices cd\nWHERE cd.app_id = :appId AND cd.device_id = ANY (:deviceIds::text[])\n",
  params: ["appId","deviceIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT cd.device_id, cd.channel_id\nFROM public.channel_devices cd\nWHERE cd.app_id = $1 AND cd.device_id = ANY ($2::text[])",
  order: ["appId","deviceIds"],
  marks: [[84,86],[111,113]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["device_id","text"],["channel_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "device_id": v[0], "channel_id": v[1] }),
  key: ["device_id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_matching_devices.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listPluginStateMatchingDevices.Params, listPluginStateMatchingDevices.Row, "many", "postgres", listPluginStateMatchingDevices.QueryError> & QueryColumns<listPluginStateMatchingDevices.Row> & {
  readonly source: string;
  readonly "~standard": listPluginStateMatchingDevices.StandardQuery;
};
export declare namespace listPluginStateMatchingDevices {
  type Params = { appId: string; deviceIds: string[] };
  type Row = { device_id: string; channel_id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }] } }
}

export const listPluginStateMatchingVersions = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT av.id, av.owner_org, av.name, av.deleted\nFROM public.app_versions av\nWHERE av.app_id = :appId AND av.name = ANY (:names::text[])\n",
  params: ["appId","names"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT av.id, av.owner_org, av.name, av.deleted\nFROM public.app_versions av\nWHERE av.app_id = $1 AND av.name = ANY ($2::text[])",
  order: ["appId","names"],
  marks: [[94,96],[116,118]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"names":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["id","int8"],["owner_org","text"],["name","text"],["deleted","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "owner_org": v[1], "name": v[2], "deleted": v[3] }),
  key: ["id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_matching_versions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listPluginStateMatchingVersions.Params, listPluginStateMatchingVersions.Row, "many", "postgres", listPluginStateMatchingVersions.QueryError> & QueryColumns<listPluginStateMatchingVersions.Row> & {
  readonly source: string;
  readonly "~standard": listPluginStateMatchingVersions.StandardQuery;
};
export declare namespace listPluginStateMatchingVersions {
  type Params = { appId: string; names: string[] };
  type Row = { id: bigint; owner_org: string; name: string; deleted: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }] } }
}

export const listPluginStateVersionPage = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :after::nullable(text) AS after_cursor\n)\nSELECT av.id, av.owner_org, av.name, av.deleted\nFROM input\nCROSS JOIN public.app_versions av\nWHERE av.app_id = :appId AND (input.after_cursor IS NULL OR av.name > input.after_cursor)\nORDER BY av.name\nLIMIT :limit\n",
  params: ["after","appId","limit"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::text AS after_cursor\n)\nSELECT av.id, av.owner_org, av.name, av.deleted\nFROM input\nCROSS JOIN public.app_versions av\nWHERE av.app_id = $2 AND (input.after_cursor IS NULL OR av.name > input.after_cursor)\nORDER BY av.name\nLIMIT $3",
  order: ["after","appId","limit"],
  marks: [[25,27],[163,165],[254,256]],
  inputs: {"after":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["owner_org","text"],["name","text"],["deleted","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "owner_org": v[1], "name": v[2], "deleted": v[3] }),
  key: ["id"],
  ordered: true,
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_version_page.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listPluginStateVersionPage.Params, listPluginStateVersionPage.Row, "many", "postgres", listPluginStateVersionPage.QueryError> & QueryColumns<listPluginStateVersionPage.Row> & {
  readonly source: string;
  readonly "~standard": listPluginStateVersionPage.StandardQuery;
};
export declare namespace listPluginStateVersionPage {
  type Params = { after?: string | null; appId: string; limit: number | bigint | string };
  type Row = { id: bigint; owner_org: string; name: string; deleted: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }]; readonly ordered: true } }
}

export const listUnresolvedCompatibilityEventsForApp = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id\nFROM public.compatibility_events\nWHERE app_id = :appId AND resolved_at IS NULL\nORDER BY id DESC\nLIMIT :scanLimit\n",
  params: ["appId","scanLimit"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id\nFROM public.compatibility_events\nWHERE app_id = $1 AND resolved_at IS NULL\nORDER BY id DESC\nLIMIT $2",
  order: ["appId","scanLimit"],
  marks: [[144,146],[194,196]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"scanLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["platform","text"],["channel_id","int8"],["previous_version_id","int8"],["previous_version_name","text"],["current_version_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "platform": v[1], "channel_id": v[2], "previous_version_id": v[3], "previous_version_name": v[4], "current_version_id": v[5] }),
  key: ["id"],
  ordered: true,
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/triggers/queries/on_channel_update/list_unresolved_compatibility_events_for_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listUnresolvedCompatibilityEventsForApp.Params, listUnresolvedCompatibilityEventsForApp.Row, "many", "postgres", listUnresolvedCompatibilityEventsForApp.QueryError> & QueryColumns<listUnresolvedCompatibilityEventsForApp.Row> & {
  readonly source: string;
  readonly "~standard": listUnresolvedCompatibilityEventsForApp.StandardQuery;
};
export declare namespace listUnresolvedCompatibilityEventsForApp {
  type Params = { appId: string; scanLimit: number | bigint | string };
  type Row = { id: bigint; platform: string; channel_id: bigint | null; previous_version_id: bigint | null; previous_version_name: string; current_version_id: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "platform"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "previous_version_id"; decode(value: string): bigint }, { readonly name: "previous_version_name"; decode(value: string): string }, { readonly name: "current_version_id"; decode(value: string): bigint }]; readonly ordered: true } }
}

export const listUnresolvedCompatibilityEventsForChannel = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id\nFROM public.compatibility_events\nWHERE app_id = :appId AND channel_id = :channelId AND resolved_at IS NULL\nORDER BY id DESC\nLIMIT :scanLimit\n",
  params: ["appId","channelId","scanLimit"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id\nFROM public.compatibility_events\nWHERE app_id = $1 AND channel_id = $2 AND resolved_at IS NULL\nORDER BY id DESC\nLIMIT $3",
  order: ["appId","channelId","scanLimit"],
  marks: [[144,146],[164,166],[214,216]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"scanLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["platform","text"],["channel_id","int8"],["previous_version_id","int8"],["previous_version_name","text"],["current_version_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "platform": v[1], "channel_id": v[2], "previous_version_id": v[3], "previous_version_name": v[4], "current_version_id": v[5] }),
  key: ["id"],
  ordered: true,
  outer: {"order":true,"limit":true},
  source: "backend/functions/_backend/triggers/queries/on_channel_update/list_unresolved_compatibility_events_for_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listUnresolvedCompatibilityEventsForChannel.Params, listUnresolvedCompatibilityEventsForChannel.Row, "many", "postgres", listUnresolvedCompatibilityEventsForChannel.QueryError> & QueryColumns<listUnresolvedCompatibilityEventsForChannel.Row> & {
  readonly source: string;
  readonly "~standard": listUnresolvedCompatibilityEventsForChannel.StandardQuery;
};
export declare namespace listUnresolvedCompatibilityEventsForChannel {
  type Params = { appId: string; channelId: number | bigint | string; scanLimit: number | bigint | string };
  type Row = { id: bigint; platform: string; channel_id: bigint; previous_version_id: bigint | null; previous_version_name: string; current_version_id: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "platform"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "previous_version_id"; decode(value: string): bigint }, { readonly name: "previous_version_name"; decode(value: string): string }, { readonly name: "current_version_id"; decode(value: string): bigint }]; readonly ordered: true } }
}

export const listUserGroupIds = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT group_id\nFROM public.group_members\nWHERE user_id = :userId\n",
  params: ["userId"],
  cardinality: "many",
  text: "SELECT group_id\nFROM public.group_members\nWHERE user_id = $1",
  order: ["userId"],
  marks: [[58,60]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["group_id","text"]],
  row: (v) => ({ "group_id": v[0] }),
  key: ["group_id"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_user_delete/list_user_group_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listUserGroupIds.Params, listUserGroupIds.Row, "many", "postgres", listUserGroupIds.QueryError> & QueryColumns<listUserGroupIds.Row> & {
  readonly source: string;
  readonly "~standard": listUserGroupIds.StandardQuery;
};
export declare namespace listUserGroupIds {
  type Params = { userId: string };
  type Row = { group_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "group_id"; decode(value: string): string }] } }
}

export const listWeeklyInstallStatsBatch = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  a.app_id,\n  a.owner_org,\n  COALESCE(SUM(dv.install), 0) AS all_updates,\n  COALESCE(SUM(dv.fail), 0) AS failed_updates,\n  COALESCE(SUM(dv.get), 0) AS update_checks\nFROM public.apps a\nLEFT JOIN public.daily_version dv\n  ON dv.app_id = a.app_id AND dv.date >= :startDate::date AND dv.date < :endDate::date\nWHERE a.app_id = ANY(:appIds::text[]) AND a.owner_org IS NOT NULL\nGROUP BY a.app_id, a.owner_org\n",
  params: ["startDate","endDate","appIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT\n  a.app_id,\n  a.owner_org,\n  COALESCE(SUM(dv.install), 0) AS all_updates,\n  COALESCE(SUM(dv.fail), 0) AS failed_updates,\n  COALESCE(SUM(dv.get), 0) AS update_checks\nFROM public.apps a\nLEFT JOIN public.daily_version dv\n  ON dv.app_id = a.app_id AND dv.date >= $1::date AND dv.date < $2::date\nWHERE a.app_id = ANY($3::text[]) AND a.owner_org IS NOT NULL\nGROUP BY a.app_id, a.owner_org",
  order: ["startDate","endDate","appIds"],
  marks: [[266,268],[289,291],[319,321]],
  inputs: {"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"],["all_updates","decimal"],["failed_updates","decimal"],["update_checks","decimal"]],
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "all_updates": v[2], "failed_updates": v[3], "update_checks": v[4] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["app_id","owner_org"],
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_email/list_weekly_install_stats_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<listWeeklyInstallStatsBatch.Params, listWeeklyInstallStatsBatch.Row, "many", "postgres", listWeeklyInstallStatsBatch.QueryError> & QueryColumns<listWeeklyInstallStatsBatch.Row> & {
  readonly source: string;
  readonly "~standard": listWeeklyInstallStatsBatch.StandardQuery;
};
export declare namespace listWeeklyInstallStatsBatch {
  type Params = { startDate: string; endDate: string; appIds: string[] };
  type Row = { app_id: string; owner_org: string; all_updates: string; failed_updates: string; update_checks: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "all_updates"; decode(value: string): string }, { readonly name: "failed_updates"; decode(value: string): string }, { readonly name: "update_checks"; decode(value: string): string }] } }
}

export const lockStripeInfoForInvoicePayment = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT last_stripe_event_at, past_due_at, status, subscription_id, price_id, paid_at\nFROM public.stripe_info\nWHERE customer_id = :customerId\nFOR UPDATE\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT last_stripe_event_at, past_due_at, status, subscription_id, price_id, paid_at\nFROM public.stripe_info\nWHERE customer_id = $1\nFOR UPDATE",
  order: ["customerId"],
  marks: [[129,131]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["last_stripe_event_at","timestamptz"],["past_due_at","timestamptz"],["status","text"],["subscription_id","text"],["price_id","text"],["paid_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "last_stripe_event_at": v[0], "past_due_at": v[1], "status": v[2], "subscription_id": v[3], "price_id": v[4], "paid_at": v[5] }),
  outer: {"lock":true},
  source: "backend/functions/_backend/triggers/queries/stripe_event/lock_stripe_info_for_invoice_payment.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockStripeInfoForInvoicePayment.Params, lockStripeInfoForInvoicePayment.Row, "maybeOne", "postgres", lockStripeInfoForInvoicePayment.QueryError> & QueryColumns<lockStripeInfoForInvoicePayment.Row> & {
  readonly source: string;
  readonly "~standard": lockStripeInfoForInvoicePayment.StandardQuery;
};
export declare namespace lockStripeInfoForInvoicePayment {
  type Params = { customerId: string };
  type Row = {
    /** Timestamp of the most recent Stripe event applied to this row, used for webhook ordering checks. */
    last_stripe_event_at: string | null;
    /** Timestamp when the subscription entered the current Stripe past_due state. */
    past_due_at: string | null;
    status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
    subscription_id: string | null;
    price_id: string | null;
    /** Timestamp when the org first became a paying customer */
    paid_at: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "last_stripe_event_at"; decode(value: string): string }, { readonly name: "past_due_at"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "subscription_id"; decode(value: string): string }, { readonly name: "price_id"; decode(value: string): string }, { readonly name: "paid_at"; decode(value: string): string }] } }
}

export const lockStripeInfoForRevenueMovement = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT last_stripe_event_at, past_due_at, status, paid_at, subscription_anchor_end, subscription_id\nFROM public.stripe_info\nWHERE customer_id = :customerId\nFOR UPDATE\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT last_stripe_event_at, past_due_at, status, paid_at, subscription_anchor_end, subscription_id\nFROM public.stripe_info\nWHERE customer_id = $1\nFOR UPDATE",
  order: ["customerId"],
  marks: [[144,146]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["last_stripe_event_at","timestamptz"],["past_due_at","timestamptz"],["status","text"],["paid_at","timestamptz"],["subscription_anchor_end","timestamptz"],["subscription_id","text"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "last_stripe_event_at": v[0], "past_due_at": v[1], "status": v[2], "paid_at": v[3], "subscription_anchor_end": v[4], "subscription_id": v[5] }),
  outer: {"lock":true},
  source: "backend/functions/_backend/triggers/queries/stripe_event/lock_stripe_info_for_revenue_movement.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<lockStripeInfoForRevenueMovement.Params, lockStripeInfoForRevenueMovement.Row, "maybeOne", "postgres", lockStripeInfoForRevenueMovement.QueryError> & QueryColumns<lockStripeInfoForRevenueMovement.Row> & {
  readonly source: string;
  readonly "~standard": lockStripeInfoForRevenueMovement.StandardQuery;
};
export declare namespace lockStripeInfoForRevenueMovement {
  type Params = { customerId: string };
  type Row = {
    /** Timestamp of the most recent Stripe event applied to this row, used for webhook ordering checks. */
    last_stripe_event_at: string | null;
    /** Timestamp when the subscription entered the current Stripe past_due state. */
    past_due_at: string | null;
    status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
    /** Timestamp when the org first became a paying customer */
    paid_at: string | null;
    subscription_anchor_end: string;
    subscription_id: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "last_stripe_event_at"; decode(value: string): string }, { readonly name: "past_due_at"; decode(value: string): string }, { readonly name: "status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "paid_at"; decode(value: string): string }, { readonly name: "subscription_anchor_end"; decode(value: string): string }, { readonly name: "subscription_id"; decode(value: string): string }] } }
}

export const markAppStatsRefreshed = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.to_json(public.mark_app_stats_refreshed(p_app_id => :appId)) AS refreshed_at\n",
  params: ["appId"],
  cardinality: "one",
  text: "SELECT pg_catalog.to_json(public.mark_app_stats_refreshed(p_app_id => $1)) AS refreshed_at",
  order: ["appId"],
  marks: [[70,72]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["refreshed_at","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "refreshed_at": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_stat_app/mark_app_stats_refreshed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<markAppStatsRefreshed.Params, markAppStatsRefreshed.Row, "one", "postgres", markAppStatsRefreshed.QueryError> & QueryColumns<markAppStatsRefreshed.Row> & {
  readonly source: string;
  readonly "~standard": markAppStatsRefreshed.StandardQuery;
};
export declare namespace markAppStatsRefreshed {
  type Params = { appId: string };
  type Row = { refreshed_at: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "refreshed_at"; decode(value: string): Json }] } }
}

export const markOrgStatsRefreshed = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.mark_org_stats_refreshed(:orgId, :statsTargetAt::nullable(timestamp without time zone))\n",
  params: ["orgId","statsTargetAt"],
  cardinality: "one",
  value: true,
  text: "SELECT public.mark_org_stats_refreshed($1, $2::timestamp without time zone)",
  order: ["orgId","statsTargetAt"],
  marks: [[39,41],[43,45]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"statsTargetAt":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":true}},
  columns: [["mark_org_stats_refreshed","timestamp"]],
  readers: { timestamp: reylo.readTimestamp },
  row: (v) => ({ "mark_org_stats_refreshed": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_stat_org/mark_org_stats_refreshed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<markOrgStatsRefreshed.Params, markOrgStatsRefreshed.Row, "one", "postgres", markOrgStatsRefreshed.QueryError> & QueryColumns<markOrgStatsRefreshed.Row> & {
  readonly source: string;
  readonly "~standard": markOrgStatsRefreshed.StandardQuery;
};
export declare namespace markOrgStatsRefreshed {
  type Params = { orgId: string; statsTargetAt?: string | null };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "mark_org_stats_refreshed"; decode(value: string): string }] } }
}

export const notifyUpdatesEdgeCachePurge = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.notify_updates_edge_cache_purge(:appIds::text[], :scope::text)\n",
  params: ["appIds","scope"],
  cardinality: "one",
  value: true,
  text: "SELECT public.notify_updates_edge_cache_purge($1::text[], $2::text)",
  order: ["appIds","scope"],
  marks: [[46,48],[58,60]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"scope":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["notify_updates_edge_cache_purge","text"]],
  row: (v) => ({ "notify_updates_edge_cache_purge": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/shared/notify_updates_edge_cache_purge.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<notifyUpdatesEdgeCachePurge.Params, notifyUpdatesEdgeCachePurge.Row, "one", "postgres", notifyUpdatesEdgeCachePurge.QueryError> & QueryColumns<notifyUpdatesEdgeCachePurge.Row> & {
  readonly source: string;
  readonly "~standard": notifyUpdatesEdgeCachePurge.StandardQuery;
};
export declare namespace notifyUpdatesEdgeCachePurge {
  type Params = { appIds: string[]; scope: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "notify_updates_edge_cache_purge"; decode(value: string): string }] } }
}

export const pluginStateSyncEnabled = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.plugin_state_sync_enabled() AS enabled\n",
  params: [],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.plugin_state_sync_enabled() AS enabled",
  order: [],
  marks: [],
  inputs: {},
  columns: [["enabled","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "enabled": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/plugin_state_sync_enabled.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<pluginStateSyncEnabled.Params, pluginStateSyncEnabled.Row, "one", "postgres", pluginStateSyncEnabled.QueryError> & QueryColumns<pluginStateSyncEnabled.Row> & {
  readonly source: string;
  readonly "~standard": pluginStateSyncEnabled.StandardQuery;
};
export declare namespace pluginStateSyncEnabled {
  type Params = Record<string, never>;
  type Row = { enabled: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "enabled"; decode(value: string): boolean }] } }
}

export const preparePluginStateInventory = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.prepare_plugin_state_inventory(:kind) AS page\n",
  params: ["kind"],
  cardinality: "one",
  text: "SELECT public.prepare_plugin_state_inventory($1) AS page",
  order: ["kind"],
  marks: [[45,47]],
  inputs: {"kind":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["page","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "page": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/prepare_plugin_state_inventory.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<preparePluginStateInventory.Params, preparePluginStateInventory.Row, "one", "postgres", preparePluginStateInventory.QueryError> & QueryColumns<preparePluginStateInventory.Row> & {
  readonly source: string;
  readonly "~standard": preparePluginStateInventory.StandardQuery;
};
export declare namespace preparePluginStateInventory {
  type Params = { kind: string };
  type Row = { page: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "page"; decode(value: string): Json }] } }
}

export const queueCronStatOrgForOrg = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.queue_cron_stat_org_for_org(:orgId::uuid, :customerId::text)\n",
  params: ["orgId","customerId"],
  cardinality: "one",
  value: true,
  text: "SELECT public.queue_cron_stat_org_for_org($1::uuid, $2::text)",
  order: ["orgId","customerId"],
  marks: [[42,44],[52,54]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["queue_cron_stat_org_for_org","text"]],
  row: (v) => ({ "queue_cron_stat_org_for_org": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/stripe_event/queue_cron_stat_org_for_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<queueCronStatOrgForOrg.Params, queueCronStatOrgForOrg.Row, "one", "postgres", queueCronStatOrgForOrg.QueryError> & QueryColumns<queueCronStatOrgForOrg.Row> & {
  readonly source: string;
  readonly "~standard": queueCronStatOrgForOrg.StandardQuery;
};
export declare namespace queueCronStatOrgForOrg {
  type Params = { orgId: string; customerId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "queue_cron_stat_org_for_org"; decode(value: string): string }] } }
}

export const readLiveDunningEmails = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET dunning_emails = dunning_emails\nWHERE customer_id = :customerId\n  AND cardinality(COALESCE(dunning_emails, '{}'::text[])) > 0\nRETURNING dunning_emails\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.stripe_info\nSET dunning_emails = dunning_emails\nWHERE customer_id = $1\n  AND cardinality(COALESCE(dunning_emails, '{}'::text[])) > 0\nRETURNING dunning_emails",
  order: ["customerId"],
  marks: [[82,84]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["dunning_emails","text[]"]],
  row: (v) => ({ "dunning_emails": v[0] }),
  dimensions: reylo.arrayDimensions,
  source: "backend/functions/_backend/triggers/queries/stripe_event/read_live_dunning_emails.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readLiveDunningEmails.Params, readLiveDunningEmails.Row, "maybeOne", "postgres", readLiveDunningEmails.QueryError> & QueryColumns<readLiveDunningEmails.Row> & {
  readonly source: string;
  readonly "~standard": readLiveDunningEmails.StandardQuery;
};
export declare namespace readLiveDunningEmails {
  type Params = { customerId: string };
  type Row = {
    /** Normalized lowercase email addresses sent org:failed_payment for this customer; cleared after org:charge_succeeded is accepted for them. */
    dunning_emails: (string | null)[];
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "dunning_emails"; decode(value: string): (string | null)[] }] } }
}

export const readOrgBillingCycleBefore = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT cycle.cycle_start, cycle.cycle_end\nFROM public.orgs o\nLEFT JOIN public.stripe_info si ON si.customer_id = o.customer_id\nCROSS JOIN LATERAL public.billing_cycle_for_anchor(\n  si.subscription_anchor_start,\n  si.subscription_anchor_end,\n  :beforeTs::timestamptz - interval '1 second'\n) AS cycle\nWHERE o.id = :orgId::uuid\nLIMIT 1\n",
  params: ["beforeTs","orgId"],
  cardinality: "maybeOne",
  text: "SELECT cycle.cycle_start, cycle.cycle_end\nFROM public.orgs o\nLEFT JOIN public.stripe_info si ON si.customer_id = o.customer_id\nCROSS JOIN LATERAL public.billing_cycle_for_anchor(\n  si.subscription_anchor_start,\n  si.subscription_anchor_end,\n  $1::timestamptz - interval '1 second'\n) AS cycle\nWHERE o.id = $2::uuid\nLIMIT 1",
  order: ["beforeTs","orgId"],
  marks: [[243,245],[305,307]],
  inputs: {"beforeTs":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["cycle_start","timestamptz"],["cycle_end","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "cycle_start": v[0], "cycle_end": v[1] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {"limit":true},
  source: "backend/functions/_backend/triggers/queries/cron_stat_app/read_org_billing_cycle_before.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readOrgBillingCycleBefore.Params, readOrgBillingCycleBefore.Row, "maybeOne", "postgres", readOrgBillingCycleBefore.QueryError> & QueryColumns<readOrgBillingCycleBefore.Row> & {
  readonly source: string;
  readonly "~standard": readOrgBillingCycleBefore.StandardQuery;
};
export declare namespace readOrgBillingCycleBefore {
  type Params = { beforeTs: string; orgId: string };
  type Row = { cycle_start: string | null; cycle_end: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "cycle_start"; decode(value: string): string }, { readonly name: "cycle_end"; decode(value: string): string }] } }
}

export const readPgmqQueue = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT msg_id, message, read_ct\nFROM pgmq.read(:queueName, :visibilityTimeout, :batchSize)\n",
  params: ["queueName","visibilityTimeout","batchSize"],
  cardinality: "many",
  text: "SELECT msg_id, message, read_ct\nFROM pgmq.read($1, $2, $3)",
  order: ["queueName","visibilityTimeout","batchSize"],
  marks: [[47,49],[51,53],[55,57]],
  inputs: {"queueName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"visibilityTimeout":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"batchSize":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["msg_id","int8"],["message","json"],["read_ct","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson },
  row: (v) => ({ "msg_id": v[0], "message": v[1], "read_ct": v[2] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/queue_consumer/read_pgmq_queue.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readPgmqQueue.Params, readPgmqQueue.Row, "many", "postgres", readPgmqQueue.QueryError> & QueryColumns<readPgmqQueue.Row> & {
  readonly source: string;
  readonly "~standard": readPgmqQueue.StandardQuery;
};
export declare namespace readPgmqQueue {
  type Params = { queueName: string; visibilityTimeout: number; batchSize: number };
  type Row = { msg_id: bigint | null; message: Json; read_ct: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "msg_id"; decode(value: string): bigint }, { readonly name: "message"; decode(value: string): Json }, { readonly name: "read_ct"; decode(value: string): number }] } }
}

export const readPluginStateInlineOverrides = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT cd.device_id, cd.channel_id\nFROM public.channel_devices cd\nWHERE cd.app_id = :appId\nLIMIT :limit\n",
  params: ["appId","limit"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT cd.device_id, cd.channel_id\nFROM public.channel_devices cd\nWHERE cd.app_id = $1\nLIMIT $2",
  order: ["appId","limit"],
  marks: [[84,86],[93,95]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["device_id","text"],["channel_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "device_id": v[0], "channel_id": v[1] }),
  key: ["device_id"],
  outer: {"limit":true},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/read_plugin_state_inline_overrides.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readPluginStateInlineOverrides.Params, readPluginStateInlineOverrides.Row, "many", "postgres", readPluginStateInlineOverrides.QueryError> & QueryColumns<readPluginStateInlineOverrides.Row> & {
  readonly source: string;
  readonly "~standard": readPluginStateInlineOverrides.StandardQuery;
};
export declare namespace readPluginStateInlineOverrides {
  type Params = { appId: string; limit: number | bigint | string };
  type Row = { device_id: string; channel_id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }] } }
}

export const readPluginStateManifestRows = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "-- plugin_state_sync.ts discards any manifest where files.length !== expected,\n-- so partially pruned versions are never stored with entries in KV. For every\n-- complete manifest, cardinality(file_ids) * 128 + 4096 is a strict lower bound.\nWITH vf_meta AS MATERIALIZED (\n  SELECT\n    pg_catalog.cardinality(vf.file_ids) AS expected,\n    (pg_catalog.cardinality(vf.file_ids)::bigint * 128 + 4096) AS min_estimated_bytes\n  FROM public.version_files AS vf\n  WHERE vf.app_version_id = :versionId::bigint\n),\nmanifest AS MATERIALIZED (\n  SELECT\n    entry.ord,\n    delta_file.file_name,\n    CASE WHEN delta_file.file_hash_bin IS NULL THEN delta_file.file_hash::text ELSE pg_catalog.encode(delta_file.file_hash_bin, 'hex') END AS file_hash,\n    CASE WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name END AS s3_path,\n    delta_file.file_size,\n    vf_meta.expected\n  FROM public.version_files AS version_file\n  INNER JOIN vf_meta\n    ON vf_meta.min_estimated_bytes <= :limitBytes\n  CROSS JOIN LATERAL pg_catalog.unnest(version_file.file_ids) WITH ORDINALITY AS entry (file_id, ord)\n  INNER JOIN public.delta_files AS delta_file ON delta_file.id = entry.file_id\n  LEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id\n  WHERE version_file.app_version_id = :versionId::bigint\n    AND (delta_file.path_session_id IS NULL OR delta_session.id IS NOT NULL)\n),\nest AS MATERIALIZED (\n  SELECT COALESCE(\n    (SELECT vf_meta.min_estimated_bytes FROM vf_meta WHERE vf_meta.min_estimated_bytes > :limitBytes),\n    (\n      SELECT COALESCE(SUM(\n        pg_catalog.octet_length(pg_catalog.to_json(manifest.file_name)::text)::bigint\n        + pg_catalog.octet_length(pg_catalog.to_json(manifest.s3_path)::text)::bigint\n        + 2 * pg_catalog.octet_length(pg_catalog.to_json(manifest.file_hash)::text)::bigint\n        + COALESCE(pg_catalog.octet_length(pg_catalog.to_json(manifest.file_size)::text), 4)::bigint\n        + 128\n      ), 0)::bigint + 4096\n      FROM manifest\n    )\n  )::bigint AS estimated_bytes\n)\nSELECT\n  est.estimated_bytes,\n  manifest.file_name,\n  manifest.file_hash,\n  manifest.s3_path,\n  manifest.file_size,\n  manifest.expected\nFROM est\nLEFT JOIN manifest\n  ON est.estimated_bytes <= :limitBytes\nORDER BY manifest.ord\n",
  params: ["versionId","limitBytes"],
  cardinality: "many",
  readOnly: true,
  text: "-- plugin_state_sync.ts discards any manifest where files.length !== expected,\n-- so partially pruned versions are never stored with entries in KV. For every\n-- complete manifest, cardinality(file_ids) * 128 + 4096 is a strict lower bound.\nWITH vf_meta AS MATERIALIZED (\n  SELECT\n    pg_catalog.cardinality(vf.file_ids) AS expected,\n    (pg_catalog.cardinality(vf.file_ids)::bigint * 128 + 4096) AS min_estimated_bytes\n  FROM public.version_files AS vf\n  WHERE vf.app_version_id = $1::bigint\n),\nmanifest AS MATERIALIZED (\n  SELECT\n    entry.ord,\n    delta_file.file_name,\n    CASE WHEN delta_file.file_hash_bin IS NULL THEN delta_file.file_hash::text ELSE pg_catalog.encode(delta_file.file_hash_bin, 'hex') END AS file_hash,\n    CASE WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name END AS s3_path,\n    delta_file.file_size,\n    vf_meta.expected\n  FROM public.version_files AS version_file\n  INNER JOIN vf_meta\n    ON vf_meta.min_estimated_bytes <= $2\n  CROSS JOIN LATERAL pg_catalog.unnest(version_file.file_ids) WITH ORDINALITY AS entry (file_id, ord)\n  INNER JOIN public.delta_files AS delta_file ON delta_file.id = entry.file_id\n  LEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id\n  WHERE version_file.app_version_id = $1::bigint\n    AND (delta_file.path_session_id IS NULL OR delta_session.id IS NOT NULL)\n),\nest AS MATERIALIZED (\n  SELECT COALESCE(\n    (SELECT vf_meta.min_estimated_bytes FROM vf_meta WHERE vf_meta.min_estimated_bytes > $2),\n    (\n      SELECT COALESCE(SUM(\n        pg_catalog.octet_length(pg_catalog.to_json(manifest.file_name)::text)::bigint\n        + pg_catalog.octet_length(pg_catalog.to_json(manifest.s3_path)::text)::bigint\n        + 2 * pg_catalog.octet_length(pg_catalog.to_json(manifest.file_hash)::text)::bigint\n        + COALESCE(pg_catalog.octet_length(pg_catalog.to_json(manifest.file_size)::text), 4)::bigint\n        + 128\n      ), 0)::bigint + 4096\n      FROM manifest\n    )\n  )::bigint AS estimated_bytes\n)\nSELECT\n  est.estimated_bytes,\n  manifest.file_name,\n  manifest.file_hash,\n  manifest.s3_path,\n  manifest.file_size,\n  manifest.expected\nFROM est\nLEFT JOIN manifest\n  ON est.estimated_bytes <= $2\nORDER BY manifest.ord",
  order: ["versionId","limitBytes"],
  marks: [[481,483],[1238,1240],[1560,1562],[1781,1783],[2476,2478]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"limitBytes":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["estimated_bytes","int8"],["file_name","text"],["file_hash","text"],["s3_path","text"],["file_size","int8"],["expected","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "estimated_bytes": v[0], "file_name": v[1], "file_hash": v[2], "s3_path": v[3], "file_size": v[4], "expected": v[5] }),
  outer: {"order":true},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/read_plugin_state_manifest_rows.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readPluginStateManifestRows.Params, readPluginStateManifestRows.Row, "many", "postgres", readPluginStateManifestRows.QueryError> & QueryColumns<readPluginStateManifestRows.Row> & {
  readonly source: string;
  readonly "~standard": readPluginStateManifestRows.StandardQuery;
};
export declare namespace readPluginStateManifestRows {
  type Params = { versionId: number | bigint | string; limitBytes: number | bigint | string };
  type Row = { estimated_bytes: bigint | null; file_name: string | null; file_hash: string | null; s3_path: string | null; file_size: bigint | null; expected: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "estimated_bytes"; decode(value: string): bigint }, { readonly name: "file_name"; decode(value: string): string }, { readonly name: "file_hash"; decode(value: string): string }, { readonly name: "s3_path"; decode(value: string): string }, { readonly name: "file_size"; decode(value: string): bigint }, { readonly name: "expected"; decode(value: string): number }] } }
}

export const readPluginStateOrgPlan = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT o.customer_id, COALESCE((pg_catalog.to_jsonb(o) ->> 'has_usage_credits')::boolean, false) AS has_credits\nFROM public.orgs o\nWHERE o.id = :ownerOrg::uuid\n",
  params: ["ownerOrg"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT o.customer_id, COALESCE((pg_catalog.to_jsonb(o) ->> 'has_usage_credits')::boolean, false) AS has_credits\nFROM public.orgs o\nWHERE o.id = $1::uuid",
  order: ["ownerOrg"],
  marks: [[144,146]],
  inputs: {"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["customer_id","text"],["has_credits","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "customer_id": v[0], "has_credits": v[1] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/read_plugin_state_org_plan.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readPluginStateOrgPlan.Params, readPluginStateOrgPlan.Row, "maybeOne", "postgres", readPluginStateOrgPlan.QueryError> & QueryColumns<readPluginStateOrgPlan.Row> & {
  readonly source: string;
  readonly "~standard": readPluginStateOrgPlan.StandardQuery;
};
export declare namespace readPluginStateOrgPlan {
  type Params = { ownerOrg: string };
  type Row = { customer_id: string | null; has_credits: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }, { readonly name: "has_credits"; decode(value: string): boolean }] } }
}

export const readPluginStateStripeInfo = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT s.status, s.trial_at::text AS trial_at, (s.trial_at::date)::text AS trial_date,\n  s.mau_exceeded, s.storage_exceeded, s.bandwidth_exceeded\nFROM public.stripe_info s\nWHERE s.customer_id = :customerId\nLIMIT 1\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT s.status, s.trial_at::text AS trial_at, (s.trial_at::date)::text AS trial_date,\n  s.mau_exceeded, s.storage_exceeded, s.bandwidth_exceeded\nFROM public.stripe_info s\nWHERE s.customer_id = $1\nLIMIT 1",
  order: ["customerId"],
  marks: [[194,196]],
  inputs: {"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["status","text"],["trial_at","text"],["trial_date","text"],["mau_exceeded","bool"],["storage_exceeded","bool"],["bandwidth_exceeded","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "status": v[0], "trial_at": v[1], "trial_date": v[2], "mau_exceeded": v[3], "storage_exceeded": v[4], "bandwidth_exceeded": v[5] }),
  outer: {"limit":true},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/read_plugin_state_stripe_info.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readPluginStateStripeInfo.Params, readPluginStateStripeInfo.Row, "maybeOne", "postgres", readPluginStateStripeInfo.QueryError> & QueryColumns<readPluginStateStripeInfo.Row> & {
  readonly source: string;
  readonly "~standard": readPluginStateStripeInfo.StandardQuery;
};
export declare namespace readPluginStateStripeInfo {
  type Params = { customerId: string };
  type Row = { status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null; trial_at: string; trial_date: string; mau_exceeded: boolean | null; storage_exceeded: boolean | null; bandwidth_exceeded: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "trial_at"; decode(value: string): string }, { readonly name: "trial_date"; decode(value: string): string }, { readonly name: "mau_exceeded"; decode(value: string): boolean }, { readonly name: "storage_exceeded"; decode(value: string): boolean }, { readonly name: "bandwidth_exceeded"; decode(value: string): boolean }] } }
}

export const readPluginStateSyncStatuses = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT app.app_id,\n  EXISTS (SELECT 1 FROM public.plugin_state_sync_apps s WHERE s.app_id = app.app_id AND s.full_synced_at IS NOT NULL) AS fully_synced,\n  EXISTS (SELECT 1 FROM public.plugin_state_sync_pending p WHERE p.app_id = app.app_id AND p.kind = 'full') AS pending_full,\n  EXISTS (SELECT 1 FROM public.plugin_state_sync_failed f WHERE f.app_id = app.app_id AND f.kind = 'full') AS archived_full\nFROM pg_catalog.unnest(:appIds::text[]) AS app(app_id)\n",
  params: ["appIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app.app_id,\n  EXISTS (SELECT 1 FROM public.plugin_state_sync_apps s WHERE s.app_id = app.app_id AND s.full_synced_at IS NOT NULL) AS fully_synced,\n  EXISTS (SELECT 1 FROM public.plugin_state_sync_pending p WHERE p.app_id = app.app_id AND p.kind = 'full') AS pending_full,\n  EXISTS (SELECT 1 FROM public.plugin_state_sync_failed f WHERE f.app_id = app.app_id AND f.kind = 'full') AS archived_full\nFROM pg_catalog.unnest($1::text[]) AS app(app_id)",
  order: ["appIds"],
  marks: [[426,428]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["fully_synced","bool"],["pending_full","bool"],["archived_full","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "app_id": v[0], "fully_synced": v[1], "pending_full": v[2], "archived_full": v[3] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/plugin_state_sync/read_plugin_state_sync_statuses.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readPluginStateSyncStatuses.Params, readPluginStateSyncStatuses.Row, "many", "postgres", readPluginStateSyncStatuses.QueryError> & QueryColumns<readPluginStateSyncStatuses.Row> & {
  readonly source: string;
  readonly "~standard": readPluginStateSyncStatuses.StandardQuery;
};
export declare namespace readPluginStateSyncStatuses {
  type Params = { appIds: string[] };
  type Row = { app_id: string | null; fully_synced: boolean; pending_full: boolean; archived_full: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "fully_synced"; decode(value: string): boolean }, { readonly name: "pending_full"; decode(value: string): boolean }, { readonly name: "archived_full"; decode(value: string): boolean }] } }
}

export const readStorageHourlyRefreshedAt = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT refresh.calculated_until\nFROM public.daily_storage_hourly_refreshes refresh\nCROSS JOIN LATERAL (\n  SELECT pg_catalog.timezone('UTC', refresh.written_at) - interval '1 hour' AS recorded_after\n) cutoff\nWHERE refresh.app_id = :appId\n  AND refresh.owner_org = :ownerOrg::uuid\n  AND refresh.cycle_start = :cycleStartDay::date\n  AND refresh.segment_start = :segmentStart::timestamptz\n  AND NOT EXISTS (\n    WITH candidates AS NOT MATERIALIZED (\n      SELECT event.timestamp, event.recorded_at\n      FROM public.version_meta event\n      WHERE event.app_id = refresh.app_id\n        AND event.timestamp < pg_catalog.timezone('UTC', :coversUntil::timestamptz)\n        AND event.recorded_at > cutoff.recorded_after\n    )\n    -- Probe the event-time index first. Any candidate at or before this\n    -- lower bound was recorded more than an hour late and is in the\n    -- partial index. Overlap is harmless because we only check existence.\n    SELECT 1 FROM candidates\n    WHERE \"timestamp\" > cutoff.recorded_after - interval '1 hour'\n    UNION ALL\n    SELECT 1 FROM candidates\n    WHERE \"timestamp\" < recorded_at - interval '1 hour'\n  )\n",
  params: ["appId","ownerOrg","cycleStartDay","segmentStart","coversUntil"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT refresh.calculated_until\nFROM public.daily_storage_hourly_refreshes refresh\nCROSS JOIN LATERAL (\n  SELECT pg_catalog.timezone('UTC', refresh.written_at) - interval '1 hour' AS recorded_after\n) cutoff\nWHERE refresh.app_id = $1\n  AND refresh.owner_org = $2::uuid\n  AND refresh.cycle_start = $3::date\n  AND refresh.segment_start = $4::timestamptz\n  AND NOT EXISTS (\n    WITH candidates AS NOT MATERIALIZED (\n      SELECT event.timestamp, event.recorded_at\n      FROM public.version_meta event\n      WHERE event.app_id = refresh.app_id\n        AND event.timestamp < pg_catalog.timezone('UTC', $5::timestamptz)\n        AND event.recorded_at > cutoff.recorded_after\n    )\n    -- Probe the event-time index first. Any candidate at or before this\n    -- lower bound was recorded more than an hour late and is in the\n    -- partial index. Overlap is harmless because we only check existence.\n    SELECT 1 FROM candidates\n    WHERE \"timestamp\" > cutoff.recorded_after - interval '1 hour'\n    UNION ALL\n    SELECT 1 FROM candidates\n    WHERE \"timestamp\" < recorded_at - interval '1 hour'\n  )",
  order: ["appId","ownerOrg","cycleStartDay","segmentStart","coversUntil"],
  marks: [[230,232],[259,261],[296,298],[335,337],[596,598]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"cycleStartDay":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"segmentStart":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"coversUntil":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["calculated_until","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "calculated_until": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_stat_app/read_storage_hourly_refreshed_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readStorageHourlyRefreshedAt.Params, readStorageHourlyRefreshedAt.Row, "maybeOne", "postgres", readStorageHourlyRefreshedAt.QueryError> & QueryColumns<readStorageHourlyRefreshedAt.Row> & {
  readonly source: string;
  readonly "~standard": readStorageHourlyRefreshedAt.StandardQuery;
};
export declare namespace readStorageHourlyRefreshedAt {
  type Params = { appId: string; ownerOrg: string; cycleStartDay: string; segmentStart: string; coversUntil: string };
  type Row = { calculated_until: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "calculated_until"; decode(value: string): string }] } }
}

export const readVersionStorageLifetimes = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  vm.version_id,\n  pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size > 0) AS added_at,\n  (pg_catalog.array_agg(vm.size ORDER BY vm.timestamp, vm.size DESC) FILTER (WHERE vm.size > 0))[1] AS size,\n  pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size < 0) AS removed_at\nFROM public.version_meta vm\nWHERE vm.app_id = :appId\n  AND vm.timestamp < :calculationEnd::timestamp\nGROUP BY vm.version_id, vm.lifetime\nHAVING NOT (\n  pg_catalog.bool_or(vm.size > 0)\n  AND COALESCE(pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size < 0) < :earliestCycleStart::timestamp - INTERVAL '1 day', false)\n)\n",
  params: ["appId","calculationEnd","earliestCycleStart"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT\n  vm.version_id,\n  pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size > 0) AS added_at,\n  (pg_catalog.array_agg(vm.size ORDER BY vm.timestamp, vm.size DESC) FILTER (WHERE vm.size > 0))[1] AS size,\n  pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size < 0) AS removed_at\nFROM public.version_meta vm\nWHERE vm.app_id = $1\n  AND vm.timestamp < $2::timestamp\nGROUP BY vm.version_id, vm.lifetime\nHAVING NOT (\n  pg_catalog.bool_or(vm.size > 0)\n  AND COALESCE(pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size < 0) < $3::timestamp - INTERVAL '1 day', false)\n)",
  order: ["appId","calculationEnd","earliestCycleStart"],
  marks: [[322,324],[346,348],[516,518]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"calculationEnd":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false},"earliestCycleStart":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false}},
  columns: [["version_id","int8"],["added_at","timestamp"],["size","int8"],["removed_at","timestamp"]],
  readers: { int8: reylo.readInt8, timestamp: reylo.readTimestamp },
  row: (v) => ({ "version_id": v[0], "added_at": v[1], "size": v[2], "removed_at": v[3] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_stat_app/read_version_storage_lifetimes.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<readVersionStorageLifetimes.Params, readVersionStorageLifetimes.Row, "many", "postgres", readVersionStorageLifetimes.QueryError> & QueryColumns<readVersionStorageLifetimes.Row> & {
  readonly source: string;
  readonly "~standard": readVersionStorageLifetimes.StandardQuery;
};
export declare namespace readVersionStorageLifetimes {
  type Params = { appId: string; calculationEnd: string; earliestCycleStart: string };
  type Row = { version_id: bigint; added_at: string | null; size: bigint | null; removed_at: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_id"; decode(value: string): bigint }, { readonly name: "added_at"; decode(value: string): string }, { readonly name: "size"; decode(value: string): bigint }, { readonly name: "removed_at"; decode(value: string): string }] } }
}

export const recordAppDeletionOnce = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.record_app_deletion_once(\n  :appId::text,\n  :ownerOrg::nullable(uuid),\n  :createdAt::nullable(timestamptz),\n  :transferHistory::jsonb\n)\n",
  params: ["appId","ownerOrg","createdAt","transferHistory"],
  cardinality: "one",
  value: true,
  text: "SELECT public.record_app_deletion_once(\n  $1::text,\n  $2::uuid,\n  $3::timestamptz,\n  $4::jsonb\n)",
  order: ["appId","ownerOrg","createdAt","transferHistory"],
  marks: [[42,44],[54,56],[66,68],[85,87]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"createdAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"transferHistory":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["record_app_deletion_once","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "record_app_deletion_once": v[0] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/on_app_delete/record_app_deletion_once.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<recordAppDeletionOnce.Params, recordAppDeletionOnce.Row, "one", "postgres", recordAppDeletionOnce.QueryError> & QueryColumns<recordAppDeletionOnce.Row> & {
  readonly source: string;
  readonly "~standard": recordAppDeletionOnce.StandardQuery;
};
export declare namespace recordAppDeletionOnce {
  type Params = { appId: string; ownerOrg?: string | null; createdAt?: string | null; transferHistory: JsonInput };
  type Row = boolean | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "record_app_deletion_once"; decode(value: string): boolean }] } }
}

export const recordDunningEmails = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET dunning_emails = ARRAY(\n  SELECT DISTINCT e\n  FROM unnest(COALESCE(dunning_emails, '{}'::text[]) || :emails::text[]) AS e\n  WHERE e IS NOT NULL AND e <> ''\n  ORDER BY e\n)\nWHERE customer_id = :customerId\n",
  params: ["emails","customerId"],
  cardinality: "none",
  text: "UPDATE public.stripe_info\nSET dunning_emails = ARRAY(\n  SELECT DISTINCT e\n  FROM unnest(COALESCE(dunning_emails, '{}'::text[]) || $1::text[]) AS e\n  WHERE e IS NOT NULL AND e <> ''\n  ORDER BY e\n)\nWHERE customer_id = $2",
  order: ["emails","customerId"],
  marks: [[130,132],[216,218]],
  inputs: {"emails":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/stripe_event/record_dunning_emails.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<recordDunningEmails.Params, recordDunningEmails.Row, "none", "postgres", recordDunningEmails.QueryError> & QueryColumns<recordDunningEmails.Row> & {
  readonly source: string;
  readonly "~standard": recordDunningEmails.StandardQuery;
};
export declare namespace recordDunningEmails {
  type Params = { emails: string[]; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const releaseDeployReportClaim = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.deploy_history\nSET install_stats_email_sent_at = NULL\nWHERE id = :deployId AND app_id = :appId AND install_stats_email_sent_at = :reportClaimedAt::timestamptz\n",
  params: ["deployId","appId","reportClaimedAt"],
  cardinality: "none",
  text: "UPDATE public.deploy_history\nSET install_stats_email_sent_at = NULL\nWHERE id = $1 AND app_id = $2 AND install_stats_email_sent_at = $3::timestamptz",
  order: ["deployId","appId","reportClaimedAt"],
  marks: [[79,81],[95,97],[132,134]],
  inputs: {"deployId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"reportClaimedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/cron_email/release_deploy_report_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<releaseDeployReportClaim.Params, releaseDeployReportClaim.Row, "none", "postgres", releaseDeployReportClaim.QueryError> & QueryColumns<releaseDeployReportClaim.Row> & {
  readonly source: string;
  readonly "~standard": releaseDeployReportClaim.StandardQuery;
};
export declare namespace releaseDeployReportClaim {
  type Params = { deployId: number | bigint | string; appId: string; reportClaimedAt: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const replaceAppStorageHourly = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.replace_app_storage_hourly(\n  p_app_id => :appId::varchar,\n  p_owner_org => :ownerOrg::uuid,\n  p_cycle_start_day => :cycleStartDay::date,\n  p_cycle_end_day => :cycleEndDay::date,\n  p_end_exclusive_day => :endExclusiveDay::date,\n  p_segment_start => :segmentStart::timestamptz,\n  p_rows => :rows::jsonb,\n  p_written_at => :writtenAt::timestamptz,\n  p_require_current_owner => :requireCurrentOwner::boolean,\n  p_app_uuid => :appUuid::nullable(uuid),\n  p_calculated_until => :calculatedUntil::timestamptz,\n  p_transfer_count => :transferCount::nullable(integer)\n)\n",
  params: ["appId","ownerOrg","cycleStartDay","cycleEndDay","endExclusiveDay","segmentStart","rows","writtenAt","requireCurrentOwner","appUuid","calculatedUntil","transferCount"],
  cardinality: "one",
  value: true,
  text: "SELECT public.replace_app_storage_hourly(\n  p_app_id => $1::varchar,\n  p_owner_org => $2::uuid,\n  p_cycle_start_day => $3::date,\n  p_cycle_end_day => $4::date,\n  p_end_exclusive_day => $5::date,\n  p_segment_start => $6::timestamptz,\n  p_rows => $7::jsonb,\n  p_written_at => $8::timestamptz,\n  p_require_current_owner => $9::boolean,\n  p_app_uuid => $10::uuid,\n  p_calculated_until => $11::timestamptz,\n  p_transfer_count => $12::integer\n)",
  order: ["appId","ownerOrg","cycleStartDay","cycleEndDay","endExclusiveDay","segmentStart","rows","writtenAt","requireCurrentOwner","appUuid","calculatedUntil","transferCount"],
  marks: [[56,58],[86,88],[119,121],[150,152],[185,187],[216,218],[245,247],[274,276],[320,322],[349,352],[384,387],[424,427]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"cycleStartDay":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"cycleEndDay":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endExclusiveDay":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"segmentStart":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"rows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"writtenAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"requireCurrentOwner":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"appUuid":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"calculatedUntil":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"transferCount":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true}},
  columns: [["replace_app_storage_hourly","text"]],
  row: (v) => ({ "replace_app_storage_hourly": v[0] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_stat_app/replace_app_storage_hourly.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<replaceAppStorageHourly.Params, replaceAppStorageHourly.Row, "one", "postgres", replaceAppStorageHourly.QueryError> & QueryColumns<replaceAppStorageHourly.Row> & {
  readonly source: string;
  readonly "~standard": replaceAppStorageHourly.StandardQuery;
};
export declare namespace replaceAppStorageHourly {
  type Params = { appId: string; ownerOrg: string; cycleStartDay: string; cycleEndDay: string; endExclusiveDay: string; segmentStart: string; rows: JsonInput; writtenAt: string; requireCurrentOwner: boolean; appUuid?: string | null; calculatedUntil: string; transferCount?: number | null };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "replace_app_storage_hourly"; decode(value: string): string }] } }
}

export const selectDeployReportEligible = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT\n  dh.id, dh.app_id, dh.owner_org, dh.version_id, dh.channel_id,\n  dh.deployed_at, v.name AS version_name, c.name AS channel_name,\n  a.name AS app_name,\n  CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END AS platform\nFROM public.deploy_history dh, public.apps a, public.channels c, public.app_versions v\nWHERE dh.id = :deployId AND dh.app_id = :appId\n  AND dh.install_stats_email_sent_at = :reportClaimedAt::timestamptz\n  AND dh.deployed_at <= now() - interval '24 hours'\n  AND dh.deployed_at > now() - interval '48 hours'\n  AND a.app_id = dh.app_id AND a.owner_org = dh.owner_org\n  AND c.id = dh.channel_id AND c.app_id = dh.app_id AND c.owner_org = dh.owner_org\n  AND c.public AND (c.ios OR c.android) AND c.paused_at IS NULL\n  AND c.version = dh.version_id\n  AND v.id = dh.version_id AND v.app_id = dh.app_id AND v.owner_org = dh.owner_org\n  AND NOT v.deleted AND v.deleted_at IS NULL\n  AND NOT EXISTS (\n    SELECT 1 FROM public.deploy_history newer\n    JOIN public.channels nc ON nc.id = newer.channel_id\n    WHERE newer.app_id = dh.app_id\n      AND (newer.deployed_at, newer.id) > (dh.deployed_at, dh.id)\n      AND nc.public AND (nc.ios OR nc.android)\n      AND CASE WHEN nc.ios AND NOT nc.android THEN 'ios' WHEN nc.android AND NOT nc.ios THEN 'android' ELSE 'all' END\n        = CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END\n  )\n",
  params: ["deployId","appId","reportClaimedAt"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT\n  dh.id, dh.app_id, dh.owner_org, dh.version_id, dh.channel_id,\n  dh.deployed_at, v.name AS version_name, c.name AS channel_name,\n  a.name AS app_name,\n  CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END AS platform\nFROM public.deploy_history dh, public.apps a, public.channels c, public.app_versions v\nWHERE dh.id = $1 AND dh.app_id = $2\n  AND dh.install_stats_email_sent_at = $3::timestamptz\n  AND dh.deployed_at <= now() - interval '24 hours'\n  AND dh.deployed_at > now() - interval '48 hours'\n  AND a.app_id = dh.app_id AND a.owner_org = dh.owner_org\n  AND c.id = dh.channel_id AND c.app_id = dh.app_id AND c.owner_org = dh.owner_org\n  AND c.public AND (c.ios OR c.android) AND c.paused_at IS NULL\n  AND c.version = dh.version_id\n  AND v.id = dh.version_id AND v.app_id = dh.app_id AND v.owner_org = dh.owner_org\n  AND NOT v.deleted AND v.deleted_at IS NULL\n  AND NOT EXISTS (\n    SELECT 1 FROM public.deploy_history newer\n    JOIN public.channels nc ON nc.id = newer.channel_id\n    WHERE newer.app_id = dh.app_id\n      AND (newer.deployed_at, newer.id) > (dh.deployed_at, dh.id)\n      AND nc.public AND (nc.ios OR nc.android)\n      AND CASE WHEN nc.ios AND NOT nc.android THEN 'ios' WHEN nc.android AND NOT nc.ios THEN 'android' ELSE 'all' END\n        = CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END\n  )",
  order: ["deployId","appId","reportClaimedAt"],
  marks: [[378,380],[397,399],[439,441]],
  inputs: {"deployId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"reportClaimedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["id","int8"],["app_id","text"],["owner_org","text"],["version_id","int8"],["channel_id","int8"],["deployed_at","timestamptz"],["version_name","text"],["channel_name","text"],["app_name","text"],["platform","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "app_id": v[1], "owner_org": v[2], "version_id": v[3], "channel_id": v[4], "deployed_at": v[5], "version_name": v[6], "channel_name": v[7], "app_name": v[8], "platform": v[9] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_email/select_deploy_report_eligible.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<selectDeployReportEligible.Params, selectDeployReportEligible.Row, "maybeOne", "postgres", selectDeployReportEligible.QueryError> & QueryColumns<selectDeployReportEligible.Row> & {
  readonly source: string;
  readonly "~standard": selectDeployReportEligible.StandardQuery;
};
export declare namespace selectDeployReportEligible {
  type Params = { deployId: number | bigint | string; appId: string; reportClaimedAt: string };
  type Row = { id: bigint; app_id: string; owner_org: string; version_id: bigint; channel_id: bigint; deployed_at: string; version_name: string; channel_name: string; app_name: string | null; platform: "ios" | "android" | "all" };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "version_id"; decode(value: string): bigint }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "deployed_at"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }, { readonly name: "channel_name"; decode(value: string): string }, { readonly name: "app_name"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" | "all" }] } }
}

export const setStripeInfoCanceledAt = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET canceled_at = :canceledAt\nWHERE customer_id = :customerId\n",
  params: ["canceledAt","customerId"],
  cardinality: "none",
  text: "UPDATE public.stripe_info\nSET canceled_at = $1\nWHERE customer_id = $2",
  order: ["canceledAt","customerId"],
  marks: [[44,46],[67,69]],
  inputs: {"canceledAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/stripe_event/set_stripe_info_canceled_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<setStripeInfoCanceledAt.Params, setStripeInfoCanceledAt.Row, "none", "postgres", setStripeInfoCanceledAt.QueryError> & QueryColumns<setStripeInfoCanceledAt.Row> & {
  readonly source: string;
  readonly "~standard": setStripeInfoCanceledAt.StandardQuery;
};
export declare namespace setStripeInfoCanceledAt {
  type Params = { canceledAt?: string | null; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const stampCheckedRolloutChannels = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.channels ch\nSET auto_pause_last_checked_at = :checkedAt::timestamptz\nFROM ROWS FROM (pg_catalog.unnest(:channelIds::bigint[]), pg_catalog.unnest(:rolloutVersions::bigint[])) AS checked(id, rollout_version)\nWHERE ch.id = checked.id\n  AND ch.rollout_version = checked.rollout_version\n  AND ch.rollout_enabled = true\n  AND ch.rollout_percentage_bps > 0\n  AND ch.rollout_paused_at IS NULL\nRETURNING ch.id\n",
  params: ["checkedAt","channelIds","rolloutVersions"],
  cardinality: "many",
  text: "UPDATE public.channels ch\nSET auto_pause_last_checked_at = $1::timestamptz\nFROM ROWS FROM (pg_catalog.unnest($2::bigint[]), pg_catalog.unnest($3::bigint[])) AS checked(id, rollout_version)\nWHERE ch.id = checked.id\n  AND ch.rollout_version = checked.rollout_version\n  AND ch.rollout_enabled = true\n  AND ch.rollout_percentage_bps > 0\n  AND ch.rollout_paused_at IS NULL\nRETURNING ch.id",
  order: ["checkedAt","channelIds","rolloutVersions"],
  marks: [[59,61],[109,111],[142,144]],
  inputs: {"checkedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"channelIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false},"rolloutVersions":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/cron_rollout_auto_pause/stamp_checked_rollout_channels.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<stampCheckedRolloutChannels.Params, stampCheckedRolloutChannels.Row, "many", "postgres", stampCheckedRolloutChannels.QueryError> & QueryColumns<stampCheckedRolloutChannels.Row> & {
  readonly source: string;
  readonly "~standard": stampCheckedRolloutChannels.StandardQuery;
};
export declare namespace stampCheckedRolloutChannels {
  type Params = { checkedAt: string; channelIds: (number | bigint | string)[]; rolloutVersions: (number | bigint | string)[] };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

export const topUpUsageCredits = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.top_up_usage_credits(\n  p_org_id => :orgId,\n  p_amount => :amount,\n  p_source => :source,\n  p_notes => :notes,\n  p_source_ref => :sourceRef::jsonb\n)\n",
  params: ["orgId","amount","source","notes","sourceRef"],
  cardinality: "many",
  text: "SELECT *\nFROM public.top_up_usage_credits(\n  p_org_id => $1,\n  p_amount => $2,\n  p_source => $3,\n  p_notes => $4,\n  p_source_ref => $5::jsonb\n)",
  order: ["orgId","amount","source","notes","sourceRef"],
  marks: [[57,59],[75,77],[93,95],[110,112],[132,134]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"amount":{"type":{"kind":"decimal","min_scale":0,"max_scale":16383,"exclusive_min":"-1e131072","exclusive_max":"1e131072","infinity":true,"nan":true,"label":"numeric"},"kind":"decimal","nullable":false},"source":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"notes":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"sourceRef":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["grant_id","text"],["transaction_id","int8"],["available_credits","decimal"],["total_credits","decimal"],["next_expiration","timestamptz"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "grant_id": v[0], "transaction_id": v[1], "available_credits": v[2], "total_credits": v[3], "next_expiration": v[4] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/stripe_event/top_up_usage_credits.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<topUpUsageCredits.Params, topUpUsageCredits.Row, "many", "postgres", topUpUsageCredits.QueryError> & QueryColumns<topUpUsageCredits.Row> & {
  readonly source: string;
  readonly "~standard": topUpUsageCredits.StandardQuery;
};
export declare namespace topUpUsageCredits {
  type Params = { orgId: string; amount: string; source: string; notes: string; sourceRef: JsonInput };
  type Row = { grant_id: string | null; transaction_id: bigint | null; available_credits: string | null; total_credits: string | null; next_expiration: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "grant_id"; decode(value: string): string }, { readonly name: "transaction_id"; decode(value: string): bigint }, { readonly name: "available_credits"; decode(value: string): string }, { readonly name: "total_credits"; decode(value: string): string }, { readonly name: "next_expiration"; decode(value: string): string }] } }
}

export const touchOrgStatsRefreshRequested = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.org_stats_refresh_state\nSET stats_refresh_requested_at = timezone('UTC', clock_timestamp())\nWHERE org_id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "none",
  text: "UPDATE public.org_stats_refresh_state\nSET stats_refresh_requested_at = timezone('UTC', clock_timestamp())\nWHERE org_id = $1::uuid",
  order: ["orgId"],
  marks: [[121,123]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/stripe_event/touch_org_stats_refresh_requested.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<touchOrgStatsRefreshRequested.Params, touchOrgStatsRefreshRequested.Row, "none", "postgres", touchOrgStatsRefreshRequested.QueryError> & QueryColumns<touchOrgStatsRefreshRequested.Row> & {
  readonly source: string;
  readonly "~standard": touchOrgStatsRefreshRequested.StandardQuery;
};
export declare namespace touchOrgStatsRefreshRequested {
  type Params = { orgId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "org_id"; table: "org_stats_refresh_state" };
    "23503": { constraint: "org_stats_refresh_state_org_id_fkey"; table: "org_stats_refresh_state" | "orgs" };
    "23505": { constraint: "org_stats_refresh_state_pkey"; table: "org_stats_refresh_state" };
    "23514": { table: "org_stats_refresh_state" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const unlinkChannelsByVersion = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.channels\nSET version = NULL\nWHERE version = :versionId\n",
  params: ["versionId"],
  cardinality: "none",
  text: "UPDATE public.channels\nSET version = NULL\nWHERE version = $1",
  order: ["versionId"],
  marks: [[58,60]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/cron_clear_versions/unlink_channels_by_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<unlinkChannelsByVersion.Params, unlinkChannelsByVersion.Row, "none", "postgres", unlinkChannelsByVersion.QueryError> & QueryColumns<unlinkChannelsByVersion.Row> & {
  readonly source: string;
  readonly "~standard": unlinkChannelsByVersion.StandardQuery;
};
export declare namespace unlinkChannelsByVersion {
  type Params = { versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const unlinkChannelsRolloutVersionForApp = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.channels\nSET rollout_version = NULL, updated_at = :updatedAt\nWHERE app_id = :appId AND rollout_version = :versionId\n",
  params: ["updatedAt","appId","versionId"],
  cardinality: "none",
  text: "UPDATE public.channels\nSET rollout_version = NULL, updated_at = $1\nWHERE app_id = $2 AND rollout_version = $3",
  order: ["updatedAt","appId","versionId"],
  marks: [[64,66],[82,84],[107,109]],
  inputs: {"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/on_version_update/unlink_channels_rollout_version_for_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<unlinkChannelsRolloutVersionForApp.Params, unlinkChannelsRolloutVersionForApp.Row, "none", "postgres", unlinkChannelsRolloutVersionForApp.QueryError> & QueryColumns<unlinkChannelsRolloutVersionForApp.Row> & {
  readonly source: string;
  readonly "~standard": unlinkChannelsRolloutVersionForApp.StandardQuery;
};
export declare namespace unlinkChannelsRolloutVersionForApp {
  type Params = { updatedAt: string; appId: string; versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const unlinkChannelsVersionForApp = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.channels\nSET version = NULL, updated_at = :updatedAt\nWHERE app_id = :appId AND version = :versionId\n",
  params: ["updatedAt","appId","versionId"],
  cardinality: "none",
  text: "UPDATE public.channels\nSET version = NULL, updated_at = $1\nWHERE app_id = $2 AND version = $3",
  order: ["updatedAt","appId","versionId"],
  marks: [[56,58],[74,76],[91,93]],
  inputs: {"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/on_version_update/unlink_channels_version_for_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<unlinkChannelsVersionForApp.Params, unlinkChannelsVersionForApp.Row, "none", "postgres", unlinkChannelsVersionForApp.QueryError> & QueryColumns<unlinkChannelsVersionForApp.Row> & {
  readonly source: string;
  readonly "~standard": unlinkChannelsVersionForApp.StandardQuery;
};
export declare namespace unlinkChannelsVersionForApp {
  type Params = { updatedAt: string; appId: string; versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateAppLastVersion = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.apps\nSET last_version = :lastVersion\nWHERE app_id = :appId AND owner_org = :ownerOrg\n",
  params: ["lastVersion","appId","ownerOrg"],
  cardinality: "none",
  text: "UPDATE public.apps\nSET last_version = $1\nWHERE app_id = $2 AND owner_org = $3",
  order: ["lastVersion","appId","ownerOrg"],
  marks: [[38,40],[56,58],[75,77]],
  inputs: {"lastVersion":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/on_version_create/update_app_last_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateAppLastVersion.Params, updateAppLastVersion.Row, "none", "postgres", updateAppLastVersion.QueryError> & QueryColumns<updateAppLastVersion.Row> & {
  readonly source: string;
  readonly "~standard": updateAppLastVersion.StandardQuery;
};
export declare namespace updateAppLastVersion {
  type Params = { lastVersion?: string | null; appId: string; ownerOrg: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateBuildRequestIfStatus = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.build_requests SET\n  status = :status,\n  last_error = :lastError,\n  runner_wait_seconds = CASE WHEN :hasRunnerWait::boolean THEN :runnerWaitSeconds::nullable(bigint) ELSE runner_wait_seconds END,\n  started_at = COALESCE(:startedAt::nullable(timestamptz), started_at),\n  completed_at = COALESCE(:completedAt::nullable(timestamptz), completed_at),\n  xcode_version = COALESCE(:xcodeVersion::nullable(text), xcode_version),\n  updated_at = :updatedAt::timestamptz\nWHERE id = :id AND status = :previousStatus\nRETURNING id\n",
  params: ["status","lastError","hasRunnerWait","runnerWaitSeconds","startedAt","completedAt","xcodeVersion","updatedAt","id","previousStatus"],
  cardinality: "maybeOne",
  text: "UPDATE public.build_requests SET\n  status = $1,\n  last_error = $2,\n  runner_wait_seconds = CASE WHEN $3::boolean THEN $4::bigint ELSE runner_wait_seconds END,\n  started_at = COALESCE($5::timestamptz, started_at),\n  completed_at = COALESCE($6::timestamptz, completed_at),\n  xcode_version = COALESCE($7::text, xcode_version),\n  updated_at = $8::timestamptz\nWHERE id = $9 AND status = $10\nRETURNING id",
  order: ["status","lastError","hasRunnerWait","runnerWaitSeconds","startedAt","completedAt","xcodeVersion","updatedAt","id","previousStatus"],
  marks: [[44,46],[63,65],[101,103],[118,120],[183,185],[239,241],[298,300],[339,341],[366,368],[382,385]],
  inputs: {"status":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"lastError":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"hasRunnerWait":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"runnerWaitSeconds":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"startedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"completedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"xcodeVersion":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"previousStatus":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/cron_reconcile_build_status/update_build_request_if_status.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateBuildRequestIfStatus.Params, updateBuildRequestIfStatus.Row, "maybeOne", "postgres", updateBuildRequestIfStatus.QueryError> & QueryColumns<updateBuildRequestIfStatus.Row> & {
  readonly source: string;
  readonly "~standard": updateBuildRequestIfStatus.StandardQuery;
};
export declare namespace updateBuildRequestIfStatus {
  type Params = { status: string; lastError?: string | null; hasRunnerWait: boolean; runnerWaitSeconds?: number | bigint | string | null; startedAt?: string | null; completedAt?: string | null; xcodeVersion?: string | null; updatedAt: string; id: string; previousStatus: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const updateDeltaFileSize = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :ids::bigint[] AS ids,\n    :sizes::bigint[] AS sizes\n),\nlocked AS MATERIALIZED (\n  SELECT df.id\n  FROM public.delta_files AS df\n  CROSS JOIN input\n  WHERE df.id = ANY(input.ids) AND df.file_size = 0\n  ORDER BY df.entry_key\n  FOR NO KEY UPDATE\n)\nUPDATE public.delta_files AS df\nSET file_size = v.file_size\nFROM input,\n  unnest(input.ids, input.sizes) AS v(id, file_size)\nINNER JOIN locked ON locked.id = v.id\nWHERE df.id = v.id AND df.file_size = 0\n",
  params: ["ids","sizes"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT\n    $1::bigint[] AS ids,\n    $2::bigint[] AS sizes\n),\nlocked AS MATERIALIZED (\n  SELECT df.id\n  FROM public.delta_files AS df\n  CROSS JOIN input\n  WHERE df.id = ANY(input.ids) AND df.file_size = 0\n  ORDER BY df.entry_key\n  FOR NO KEY UPDATE\n)\nUPDATE public.delta_files AS df\nSET file_size = v.file_size\nFROM input,\n  unnest(input.ids, input.sizes) AS v(id, file_size)\nINNER JOIN locked ON locked.id = v.id\nWHERE df.id = v.id AND df.file_size = 0",
  order: ["ids","sizes"],
  marks: [[29,31],[54,56]],
  inputs: {"ids":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false},"sizes":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/on_manifest_create/update_delta_file_size.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateDeltaFileSize.Params, updateDeltaFileSize.Row, "none", "postgres", updateDeltaFileSize.QueryError> & QueryColumns<updateDeltaFileSize.Row> & {
  readonly source: string;
  readonly "~standard": updateDeltaFileSize.StandardQuery;
};
export declare namespace updateDeltaFileSize {
  type Params = { ids: (number | bigint | string)[]; sizes: (number | bigint | string)[] };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const updateOrgManagementEmail = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.orgs\nSET management_email = :managementEmail\nWHERE id = :orgId AND customer_id = :customerId\nRETURNING id\n",
  params: ["managementEmail","orgId","customerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.orgs\nSET management_email = $1\nWHERE id = $2 AND customer_id = $3\nRETURNING id",
  order: ["managementEmail","orgId","customerId"],
  marks: [[42,44],[56,58],[77,79]],
  inputs: {"managementEmail":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "backend/functions/_backend/triggers/queries/stripe_event/update_org_management_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateOrgManagementEmail.Params, updateOrgManagementEmail.Row, "maybeOne", "postgres", updateOrgManagementEmail.QueryError> & QueryColumns<updateOrgManagementEmail.Row> & {
  readonly source: string;
  readonly "~standard": updateOrgManagementEmail.StandardQuery;
};
export declare namespace updateOrgManagementEmail {
  type Params = { managementEmail: string; orgId: string; customerId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

export const updateOrgSignupPlugin = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.orgs\nSET signup_plugin = :signupPlugin\nWHERE id = :orgId\n",
  params: ["signupPlugin","orgId"],
  cardinality: "none",
  text: "UPDATE public.orgs\nSET signup_plugin = $1\nWHERE id = $2",
  order: ["signupPlugin","orgId"],
  marks: [[39,41],[53,55]],
  inputs: {"signupPlugin":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/on_organization_create/update_org_signup_plugin.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<updateOrgSignupPlugin.Params, updateOrgSignupPlugin.Row, "none", "postgres", updateOrgSignupPlugin.QueryError> & QueryColumns<updateOrgSignupPlugin.Row> & {
  readonly source: string;
  readonly "~standard": updateOrgSignupPlugin.StandardQuery;
};
export declare namespace updateOrgSignupPlugin {
  type Params = {
    /** Plugin name from signup ref=plugin_<name> for SQL attribution. No PII. */
    signupPlugin?: string | null;
    orgId: string;
  };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertAppVersionsMetaClear = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.app_versions_meta (id, app_id, checksum, size, owner_org)\nVALUES (:id, :appId, :checksum, :size, :ownerOrg)\nON CONFLICT (id) DO UPDATE SET\n  app_id = EXCLUDED.app_id,\n  checksum = EXCLUDED.checksum,\n  size = EXCLUDED.size,\n  owner_org = EXCLUDED.owner_org\n",
  params: ["id","appId","checksum","size","ownerOrg"],
  cardinality: "none",
  text: "INSERT INTO public.app_versions_meta (id, app_id, checksum, size, owner_org)\nVALUES ($1, $2, $3, $4, $5)\nON CONFLICT (id) DO UPDATE SET\n  app_id = EXCLUDED.app_id,\n  checksum = EXCLUDED.checksum,\n  size = EXCLUDED.size,\n  owner_org = EXCLUDED.owner_org",
  order: ["id","appId","checksum","size","ownerOrg"],
  marks: [[85,87],[89,91],[93,95],[97,99],[101,103]],
  inputs: {"id":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"checksum":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"size":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/cron_clear_versions/upsert_app_versions_meta_clear.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertAppVersionsMetaClear.Params, upsertAppVersionsMetaClear.Row, "none", "postgres", upsertAppVersionsMetaClear.QueryError> & QueryColumns<upsertAppVersionsMetaClear.Row> & {
  readonly source: string;
  readonly "~standard": upsertAppVersionsMetaClear.StandardQuery;
};
export declare namespace upsertAppVersionsMetaClear {
  type Params = { id: number | bigint | string; appId: string; checksum: string; size: number | bigint | string; ownerOrg: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertAppVersionsMetaPreservePositive = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.app_versions_meta (id, app_id, owner_org, size, checksum)\nVALUES (:id, :appId, :ownerOrg, :size, :checksum)\nON CONFLICT (id) DO UPDATE SET\n  app_id = EXCLUDED.app_id,\n  owner_org = EXCLUDED.owner_org,\n  size = CASE\n    WHEN EXCLUDED.size > 0 THEN EXCLUDED.size\n    WHEN public.app_versions_meta.size > 0 THEN public.app_versions_meta.size\n    ELSE EXCLUDED.size\n  END,\n  checksum = COALESCE(NULLIF(EXCLUDED.checksum, ''), public.app_versions_meta.checksum)\n",
  params: ["id","appId","ownerOrg","size","checksum"],
  cardinality: "none",
  text: "INSERT INTO public.app_versions_meta (id, app_id, owner_org, size, checksum)\nVALUES ($1, $2, $3, $4, $5)\nON CONFLICT (id) DO UPDATE SET\n  app_id = EXCLUDED.app_id,\n  owner_org = EXCLUDED.owner_org,\n  size = CASE\n    WHEN EXCLUDED.size > 0 THEN EXCLUDED.size\n    WHEN public.app_versions_meta.size > 0 THEN public.app_versions_meta.size\n    ELSE EXCLUDED.size\n  END,\n  checksum = COALESCE(NULLIF(EXCLUDED.checksum, ''), public.app_versions_meta.checksum)",
  order: ["id","appId","ownerOrg","size","checksum"],
  marks: [[85,87],[89,91],[93,95],[97,99],[101,103]],
  inputs: {"id":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"size":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"checksum":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/on_version_update/upsert_app_versions_meta_preserve_positive.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertAppVersionsMetaPreservePositive.Params, upsertAppVersionsMetaPreservePositive.Row, "none", "postgres", upsertAppVersionsMetaPreservePositive.QueryError> & QueryColumns<upsertAppVersionsMetaPreservePositive.Row> & {
  readonly source: string;
  readonly "~standard": upsertAppVersionsMetaPreservePositive.StandardQuery;
};
export declare namespace upsertAppVersionsMetaPreservePositive {
  type Params = { id: number | bigint | string; appId: string; ownerOrg: string; size: number | bigint | string; checksum: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertCompatibilityEventsBatch = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.compatibility_events (\n  org_id, app_id, source, platform, channel_id, channel_name, current_version_id, current_version_name,\n  previous_version_id, previous_version_name, offenders, change_occurred_at\n)\nSELECT\n  :orgId::uuid,\n  :appId::text,\n  v.source,\n  v.platform,\n  :channelId::bigint,\n  :channelName::text,\n  :currentVersionId::bigint,\n  :currentVersionName::text,\n  v.previous_version_id,\n  v.previous_version_name,\n  v.offenders::jsonb,\n  :changeOccurredAt::timestamptz\nFROM unnest(\n  :sources::text[],\n  :platforms::text[],\n  :previousVersionIds::bigint[],\n  :previousVersionNames::text[],\n  :offendersList::text[]\n) AS v(source, platform, previous_version_id, previous_version_name, offenders)\nON CONFLICT (app_id, channel_id, platform, current_version_id, previous_version_id, change_occurred_at) DO UPDATE SET\n  org_id = EXCLUDED.org_id,\n  source = EXCLUDED.source,\n  channel_name = EXCLUDED.channel_name,\n  current_version_name = EXCLUDED.current_version_name,\n  previous_version_name = EXCLUDED.previous_version_name,\n  offenders = EXCLUDED.offenders\n",
  params: ["orgId","appId","channelId","channelName","currentVersionId","currentVersionName","changeOccurredAt","sources","platforms","previousVersionIds","previousVersionNames","offendersList"],
  cardinality: "none",
  text: "INSERT INTO public.compatibility_events (\n  org_id, app_id, source, platform, channel_id, channel_name, current_version_id, current_version_name,\n  previous_version_id, previous_version_name, offenders, change_occurred_at\n)\nSELECT\n  $1::uuid,\n  $2::text,\n  v.source,\n  v.platform,\n  $3::bigint,\n  $4::text,\n  $5::bigint,\n  $6::text,\n  v.previous_version_id,\n  v.previous_version_name,\n  v.offenders::jsonb,\n  $7::timestamptz\nFROM unnest(\n  $8::text[],\n  $9::text[],\n  $10::bigint[],\n  $11::text[],\n  $12::text[]\n) AS v(source, platform, previous_version_id, previous_version_name, offenders)\nON CONFLICT (app_id, channel_id, platform, current_version_id, previous_version_id, change_occurred_at) DO UPDATE SET\n  org_id = EXCLUDED.org_id,\n  source = EXCLUDED.source,\n  channel_name = EXCLUDED.channel_name,\n  current_version_name = EXCLUDED.current_version_name,\n  previous_version_name = EXCLUDED.previous_version_name,\n  offenders = EXCLUDED.offenders",
  order: ["orgId","appId","channelId","channelName","currentVersionId","currentVersionName","changeOccurredAt","sources","platforms","previousVersionIds","previousVersionNames","offendersList"],
  marks: [[233,235],[245,247],[283,285],[297,299],[309,311],[323,325],[409,411],[440,442],[454,456],[468,471],[485,488],[500,503]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"channelName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"currentVersionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"currentVersionName":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"changeOccurredAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"sources":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"platforms":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"previousVersionIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false},"previousVersionNames":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"offendersList":{"type":{"kind":"array","element":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/on_channel_update/upsert_compatibility_events_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertCompatibilityEventsBatch.Params, upsertCompatibilityEventsBatch.Row, "none", "postgres", upsertCompatibilityEventsBatch.QueryError> & QueryColumns<upsertCompatibilityEventsBatch.Row> & {
  readonly source: string;
  readonly "~standard": upsertCompatibilityEventsBatch.StandardQuery;
};
export declare namespace upsertCompatibilityEventsBatch {
  type Params = { orgId: string; appId: string; channelId: number | bigint | string; channelName: string; currentVersionId: number | bigint | string; currentVersionName: string; changeOccurredAt: string; sources: string[]; platforms: string[]; previousVersionIds: (number | bigint | string)[]; previousVersionNames: string[]; offendersList: string[] };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertDailyMauBatch = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.daily_mau (app_id, date, mau)\nSELECT\n    r.app_id,\n    r.date,\n    r.mau\nFROM\n    pg_catalog.jsonb_to_recordset(:rows::jsonb)\n        AS r (\n            app_id varchar,\n            date date,\n            mau bigint\n        )\nWHERE\n    NOT EXISTS (\n        SELECT 1\n        FROM public.daily_mau AS d\n        WHERE\n            d.app_id = r.app_id\n            AND d.date = r.date\n            AND d.mau IS NOT DISTINCT FROM r.mau\n    )\nON CONFLICT (\n    app_id, date) DO UPDATE SET mau = excluded.mau\nWHERE public.daily_mau.mau IS DISTINCT FROM excluded.mau\n",
  params: ["rows"],
  cardinality: "none",
  text: "INSERT INTO public.daily_mau (app_id, date, mau)\nSELECT\n    r.app_id,\n    r.date,\n    r.mau\nFROM\n    pg_catalog.jsonb_to_recordset($1::jsonb)\n        AS r (\n            app_id varchar,\n            date date,\n            mau bigint\n        )\nWHERE\n    NOT EXISTS (\n        SELECT 1\n        FROM public.daily_mau AS d\n        WHERE\n            d.app_id = r.app_id\n            AND d.date = r.date\n            AND d.mau IS NOT DISTINCT FROM r.mau\n    )\nON CONFLICT (\n    app_id, date) DO UPDATE SET mau = excluded.mau\nWHERE public.daily_mau.mau IS DISTINCT FROM excluded.mau",
  order: ["rows"],
  marks: [[131,133]],
  inputs: {"rows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "backend/functions/_backend/triggers/queries/cron_stat_app/upsert_daily_mau_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertDailyMauBatch.Params, upsertDailyMauBatch.Row, "none", "postgres", upsertDailyMauBatch.QueryError> & QueryColumns<upsertDailyMauBatch.Row> & {
  readonly source: string;
  readonly "~standard": upsertDailyMauBatch.StandardQuery;
};
export declare namespace upsertDailyMauBatch {
  type Params = { rows: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertDailyVersionBatch = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO\n    public.daily_version (\n        app_id,\n        date,\n        version_name,\n        get,\n        fail,\n        install,\n        uninstall\n    )\nSELECT\n    r.app_id,\n    r.date,\n    r.version_name,\n    r.get,\n    r.fail,\n    r.install,\n    r.uninstall\nFROM\n    pg_catalog.jsonb_to_recordset(:rows::jsonb)\n        AS r (\n            app_id varchar,\n            date date,\n            version_name varchar,\n            get bigint,\n            fail bigint,\n            install bigint,\n            uninstall bigint\n        )\nWHERE\n    NOT EXISTS (\n        SELECT 1\n        FROM public.daily_version AS d\n        WHERE\n            d.app_id = r.app_id\n            AND d.date = r.date\n            AND d.version_name = r.version_name\n            AND (d.get, d.fail, d.install, d.uninstall)\n            IS NOT DISTINCT FROM (r.get, r.fail, r.install, r.uninstall)\n    )\nON CONFLICT (app_id, date, version_name) DO UPDATE SET\n    get = excluded.get,\n    fail = excluded.fail,\n    install = excluded.install,\n    uninstall = excluded.uninstall\nWHERE (\n    public.daily_version.get,\n    public.daily_version.fail,\n    public.daily_version.install,\n    public.daily_version.uninstall\n) IS DISTINCT FROM (\n    excluded.get,\n    excluded.fail,\n    excluded.install,\n    excluded.uninstall\n)\n",
  params: ["rows"],
  cardinality: "none",
  text: "INSERT INTO\n    public.daily_version (\n        app_id,\n        date,\n        version_name,\n        get,\n        fail,\n        install,\n        uninstall\n    )\nSELECT\n    r.app_id,\n    r.date,\n    r.version_name,\n    r.get,\n    r.fail,\n    r.install,\n    r.uninstall\nFROM\n    pg_catalog.jsonb_to_recordset($1::jsonb)\n        AS r (\n            app_id varchar,\n            date date,\n            version_name varchar,\n            get bigint,\n            fail bigint,\n            install bigint,\n            uninstall bigint\n        )\nWHERE\n    NOT EXISTS (\n        SELECT 1\n        FROM public.daily_version AS d\n        WHERE\n            d.app_id = r.app_id\n            AND d.date = r.date\n            AND d.version_name = r.version_name\n            AND (d.get, d.fail, d.install, d.uninstall)\n            IS NOT DISTINCT FROM (r.get, r.fail, r.install, r.uninstall)\n    )\nON CONFLICT (app_id, date, version_name) DO UPDATE SET\n    get = excluded.get,\n    fail = excluded.fail,\n    install = excluded.install,\n    uninstall = excluded.uninstall\nWHERE (\n    public.daily_version.get,\n    public.daily_version.fail,\n    public.daily_version.install,\n    public.daily_version.uninstall\n) IS DISTINCT FROM (\n    excluded.get,\n    excluded.fail,\n    excluded.install,\n    excluded.uninstall\n)",
  order: ["rows"],
  marks: [[305,307]],
  inputs: {"rows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "backend/functions/_backend/triggers/queries/cron_stat_app/upsert_daily_version_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertDailyVersionBatch.Params, upsertDailyVersionBatch.Row, "none", "postgres", upsertDailyVersionBatch.QueryError> & QueryColumns<upsertDailyVersionBatch.Row> & {
  readonly source: string;
  readonly "~standard": upsertDailyVersionBatch.StandardQuery;
};
export declare namespace upsertDailyVersionBatch {
  type Params = { rows: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertFailedAutoPauseAttempts = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "INSERT INTO public.channel_auto_pause_attempts (channel_id, failed_at)\nSELECT failed.id, :failedAt::timestamptz\nFROM pg_catalog.unnest(:channelIds::bigint[]) AS failed(id)\nON CONFLICT (channel_id) DO UPDATE SET failed_at = EXCLUDED.failed_at\n",
  params: ["failedAt","channelIds"],
  cardinality: "none",
  text: "INSERT INTO public.channel_auto_pause_attempts (channel_id, failed_at)\nSELECT failed.id, $1::timestamptz\nFROM pg_catalog.unnest($2::bigint[]) AS failed(id)\nON CONFLICT (channel_id) DO UPDATE SET failed_at = EXCLUDED.failed_at",
  order: ["failedAt","channelIds"],
  marks: [[89,91],[128,130]],
  inputs: {"failedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"channelIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/cron_rollout_auto_pause/upsert_failed_auto_pause_attempts.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertFailedAutoPauseAttempts.Params, upsertFailedAutoPauseAttempts.Row, "none", "postgres", upsertFailedAutoPauseAttempts.QueryError> & QueryColumns<upsertFailedAutoPauseAttempts.Row> & {
  readonly source: string;
  readonly "~standard": upsertFailedAutoPauseAttempts.StandardQuery;
};
export declare namespace upsertFailedAutoPauseAttempts {
  type Params = { failedAt: string; channelIds: (number | bigint | string)[] };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "channel_id" | "failed_at"; table: "channel_auto_pause_attempts" };
    "23503": { constraint: "channel_auto_pause_attempts_channel_id_fkey"; table: "channel_auto_pause_attempts" | "channels" };
    "23505": { constraint: "channel_auto_pause_attempts_pkey"; table: "channel_auto_pause_attempts" };
    "23514": { table: "channel_auto_pause_attempts" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const upsertVersionMetaStorageEvent = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.upsert_version_meta(\n  p_app_id => :appId::varchar,\n  p_version_id => :versionId::bigint,\n  p_size => :size::bigint,\n  p_timestamp => :timestamp::nullable(timestamptz)\n)\n",
  params: ["appId","versionId","size","timestamp"],
  cardinality: "one",
  value: true,
  text: "SELECT public.upsert_version_meta(\n  p_app_id => $1::varchar,\n  p_version_id => $2::bigint,\n  p_size => $3::bigint,\n  p_timestamp => $4::timestamptz\n)",
  order: ["appId","versionId","size","timestamp"],
  marks: [[49,51],[80,82],[104,106],[133,135]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"size":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"timestamp":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true}},
  columns: [["upsert_version_meta","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "upsert_version_meta": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_clear_versions/upsert_version_meta_storage_event.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<upsertVersionMetaStorageEvent.Params, upsertVersionMetaStorageEvent.Row, "one", "postgres", upsertVersionMetaStorageEvent.QueryError> & QueryColumns<upsertVersionMetaStorageEvent.Row> & {
  readonly source: string;
  readonly "~standard": upsertVersionMetaStorageEvent.StandardQuery;
};
export declare namespace upsertVersionMetaStorageEvent {
  type Params = { appId: string; versionId: number | bigint | string; size: number | bigint | string; timestamp?: string | null };
  type Row = boolean | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "upsert_version_meta"; decode(value: string): boolean }] } }
}

export const validateAndClearPastDueOnPaidInvoice = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :occurredAt::timestamptz AS occurred_at\n),\nprior AS (\n  SELECT target.customer_id,\n    (target.status = 'succeeded' AND target.past_due_at IS NOT NULL AND target.past_due_at <= input.occurred_at) AS cleared_past_due\n  FROM public.stripe_info AS target, input\n  WHERE target.customer_id = :customerId\n    AND target.subscription_id = :subscriptionId\n    AND (\n      (target.status = 'succeeded' AND (target.past_due_at IS NULL OR target.past_due_at <= input.occurred_at) AND (:needsRecoveryValidation::boolean OR target.past_due_at IS NOT NULL))\n      OR target.status = 'failed'\n    )\n  FOR UPDATE OF target\n)\nUPDATE public.stripe_info AS si\nSET past_due_at = CASE\n    WHEN prior.cleared_past_due THEN NULL\n    ELSE si.past_due_at\n  END,\n  is_good_plan = CASE\n    WHEN prior.cleared_past_due THEN true\n    ELSE si.is_good_plan\n  END,\n  mau_exceeded = CASE\n    WHEN prior.cleared_past_due THEN false\n    ELSE si.mau_exceeded\n  END,\n  storage_exceeded = CASE\n    WHEN prior.cleared_past_due THEN false\n    ELSE si.storage_exceeded\n  END,\n  bandwidth_exceeded = CASE\n    WHEN prior.cleared_past_due THEN false\n    ELSE si.bandwidth_exceeded\n  END,\n  build_time_exceeded = CASE\n    WHEN prior.cleared_past_due THEN false\n    ELSE si.build_time_exceeded\n  END,\n  terminal_time_exceeded = CASE\n    WHEN prior.cleared_past_due THEN false\n    ELSE si.terminal_time_exceeded\n  END,\n  last_stripe_event_at = CASE\n    WHEN prior.cleared_past_due\n      THEN GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)\n    ELSE si.last_stripe_event_at\n  END\nFROM input, prior\nWHERE si.customer_id = prior.customer_id\nRETURNING si.status, prior.cleared_past_due\n",
  params: ["occurredAt","customerId","subscriptionId","needsRecoveryValidation"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT $1::timestamptz AS occurred_at\n),\nprior AS (\n  SELECT target.customer_id,\n    (target.status = 'succeeded' AND target.past_due_at IS NOT NULL AND target.past_due_at <= input.occurred_at) AS cleared_past_due\n  FROM public.stripe_info AS target, input\n  WHERE target.customer_id = $2\n    AND target.subscription_id = $3\n    AND (\n      (target.status = 'succeeded' AND (target.past_due_at IS NULL OR target.past_due_at <= input.occurred_at) AND ($4::boolean OR target.past_due_at IS NOT NULL))\n      OR target.status = 'failed'\n    )\n  FOR UPDATE OF target\n)\nUPDATE public.stripe_info AS si\nSET past_due_at = CASE\n    WHEN prior.cleared_past_due THEN NULL\n    ELSE si.past_due_at\n  END,\n  is_good_plan = CASE\n    WHEN prior.cleared_past_due THEN true\n    ELSE si.is_good_plan\n  END,\n  mau_exceeded = CASE\n    WHEN prior.cleared_past_due THEN false\n    ELSE si.mau_exceeded\n  END,\n  storage_exceeded = CASE\n    WHEN prior.cleared_past_due THEN false\n    ELSE si.storage_exceeded\n  END,\n  bandwidth_exceeded = CASE\n    WHEN prior.cleared_past_due THEN false\n    ELSE si.bandwidth_exceeded\n  END,\n  build_time_exceeded = CASE\n    WHEN prior.cleared_past_due THEN false\n    ELSE si.build_time_exceeded\n  END,\n  terminal_time_exceeded = CASE\n    WHEN prior.cleared_past_due THEN false\n    ELSE si.terminal_time_exceeded\n  END,\n  last_stripe_event_at = CASE\n    WHEN prior.cleared_past_due\n      THEN GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)\n    ELSE si.last_stripe_event_at\n  END\nFROM input, prior\nWHERE si.customer_id = prior.customer_id\nRETURNING si.status, prior.cleared_past_due",
  order: ["occurredAt","customerId","subscriptionId","needsRecoveryValidation"],
  marks: [[25,27],[304,306],[340,342],[469,471]],
  inputs: {"occurredAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"subscriptionId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"needsRecoveryValidation":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["status","text"],["cleared_past_due","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "status": v[0], "cleared_past_due": v[1] }),
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/stripe_event/validate_and_clear_past_due_on_paid_invoice.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<validateAndClearPastDueOnPaidInvoice.Params, validateAndClearPastDueOnPaidInvoice.Row, "many", "postgres", validateAndClearPastDueOnPaidInvoice.QueryError> & QueryColumns<validateAndClearPastDueOnPaidInvoice.Row> & {
  readonly source: string;
  readonly "~standard": validateAndClearPastDueOnPaidInvoice.StandardQuery;
};
export declare namespace validateAndClearPastDueOnPaidInvoice {
  type Params = { occurredAt: string; customerId: string; subscriptionId: string; needsRecoveryValidation: boolean };
  type Row = { status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null; cleared_past_due: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "cleared_past_due"; decode(value: string): boolean }] } }
}

export const wakeOrgStatsRefresh = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "SELECT public.wake_org_stats_refresh(p_app_id => :appId)\n",
  params: ["appId"],
  cardinality: "one",
  value: true,
  text: "SELECT public.wake_org_stats_refresh(p_app_id => $1)",
  order: ["appId"],
  marks: [[49,51]],
  inputs: {"appId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["wake_org_stats_refresh","text"]],
  row: (v) => ({ "wake_org_stats_refresh": v[0] }),
  outer: {},
  source: "backend/functions/_backend/triggers/queries/cron_stat_app/wake_org_stats_refresh.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<wakeOrgStatsRefresh.Params, wakeOrgStatsRefresh.Row, "one", "postgres", wakeOrgStatsRefresh.QueryError> & QueryColumns<wakeOrgStatsRefresh.Row> & {
  readonly source: string;
  readonly "~standard": wakeOrgStatsRefresh.StandardQuery;
};
export declare namespace wakeOrgStatsRefresh {
  type Params = { appId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "wake_org_stats_refresh"; decode(value: string): string }] } }
}

export const writeStripeInfoPaidAt = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :occurredAt::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET paid_at = LEAST(COALESCE(paid_at, input.occurred_at), input.occurred_at)\nFROM input\nWHERE customer_id = :customerId\n",
  params: ["occurredAt","customerId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET paid_at = LEAST(COALESCE(paid_at, input.occurred_at), input.occurred_at)\nFROM input\nWHERE customer_id = $2",
  order: ["occurredAt","customerId"],
  marks: [[25,27],[192,194]],
  inputs: {"occurredAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"customerId":{"type":{"kind":"string","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "backend/functions/_backend/triggers/queries/stripe_event/write_stripe_info_paid_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<writeStripeInfoPaidAt.Params, writeStripeInfoPaidAt.Row, "none", "postgres", writeStripeInfoPaidAt.QueryError> & QueryColumns<writeStripeInfoPaidAt.Row> & {
  readonly source: string;
  readonly "~standard": writeStripeInfoPaidAt.StandardQuery;
};
export declare namespace writeStripeInfoPaidAt {
  type Params = { occurredAt: string; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

export const zeroAppVersionMetaSizeById = /*#__PURE__*/ reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions_meta\nSET size = 0\nWHERE id = :versionId\n",
  params: ["versionId"],
  cardinality: "none",
  text: "UPDATE public.app_versions_meta\nSET size = 0\nWHERE id = $1",
  order: ["versionId"],
  marks: [[56,58]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "backend/functions/_backend/triggers/queries/on_version_update/zero_app_version_meta_size_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<zeroAppVersionMetaSizeById.Params, zeroAppVersionMetaSizeById.Row, "none", "postgres", zeroAppVersionMetaSizeById.QueryError> & QueryColumns<zeroAppVersionMetaSizeById.Row> & {
  readonly source: string;
  readonly "~standard": zeroAppVersionMetaSizeById.StandardQuery;
};
export declare namespace zeroAppVersionMetaSizeById {
  type Params = { versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}
