// Written by `reylo generate typescript` from queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Json, JsonInput, Query } from "reylo";

/**
 * ```sql
 * SELECT public.ack_plugin_state_gc(:leaseToken::uuid, :cursor::nullable(text), :complete::boolean)
 * ```
 */
export const ackPluginStateGc = reylo.definePostgresQuery({
  sql: "SELECT public.ack_plugin_state_gc(:leaseToken::uuid, :cursor::nullable(text), :complete::boolean)\n",
  params: ["leaseToken","cursor","complete"],
  cardinality: "one",
  value: true,
  text: "SELECT public.ack_plugin_state_gc($1::uuid, $2::text, $3::boolean)",
  order: ["leaseToken","cursor","complete"],
  marks: [[34,36],[44,46],[54,56]],
  inputs: {"leaseToken":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"cursor":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"complete":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["ack_plugin_state_gc","text"]],
  row: (v) => ({ "ack_plugin_state_gc": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/ack_plugin_state_gc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ leaseToken: string; cursor?: string | null; complete: boolean }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": ackPluginStateGc.StandardQuery;
};
export declare namespace ackPluginStateGc {
  type Params = { leaseToken: string; cursor?: string | null; complete: boolean };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ack_plugin_state_gc"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.ack_plugin_state_sync_progress(
 *   p_lease_token => :leaseToken::uuid,
 *   p_done => :done::text[],
 *   p_failed => :failed::text[],
 *   p_deferred => :deferred::text[],
 *   p_retry_after_seconds => :retryAfterSeconds::integer,
 *   p_full_done => :fullDone::text[],
 *   p_removed => :removed::text[],
 *   p_versions_changed => :versionsChanged::text[],
 *   p_changed_apps => :changedApps::text[],
 *   p_continuations => :continuations::jsonb,
 *   p_app_published => :appPublished::text[],
 *   p_completed => :completed::jsonb
 * )
 * ```
 */
export const ackPluginStateSyncProgress = reylo.definePostgresQuery({
  sql: "SELECT public.ack_plugin_state_sync_progress(\n  p_lease_token => :leaseToken::uuid,\n  p_done => :done::text[],\n  p_failed => :failed::text[],\n  p_deferred => :deferred::text[],\n  p_retry_after_seconds => :retryAfterSeconds::integer,\n  p_full_done => :fullDone::text[],\n  p_removed => :removed::text[],\n  p_versions_changed => :versionsChanged::text[],\n  p_changed_apps => :changedApps::text[],\n  p_continuations => :continuations::jsonb,\n  p_app_published => :appPublished::text[],\n  p_completed => :completed::jsonb\n)\n",
  params: ["leaseToken","done","failed","deferred","retryAfterSeconds","fullDone","removed","versionsChanged","changedApps","continuations","appPublished","completed"],
  cardinality: "one",
  value: true,
  text: "SELECT public.ack_plugin_state_sync_progress(\n  p_lease_token => $1::uuid,\n  p_done => $2::text[],\n  p_failed => $3::text[],\n  p_deferred => $4::text[],\n  p_retry_after_seconds => $5::integer,\n  p_full_done => $6::text[],\n  p_removed => $7::text[],\n  p_versions_changed => $8::text[],\n  p_changed_apps => $9::text[],\n  p_continuations => $10::jsonb,\n  p_app_published => $11::text[],\n  p_completed => $12::jsonb\n)",
  order: ["leaseToken","done","failed","deferred","retryAfterSeconds","fullDone","removed","versionsChanged","changedApps","continuations","appPublished","completed"],
  marks: [[65,67],[87,89],[113,115],[141,143],[180,182],[210,212],[237,239],[273,275],[305,307],[338,341],[371,374],[401,404]],
  inputs: {"leaseToken":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"done":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"failed":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"deferred":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"retryAfterSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"fullDone":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"removed":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"versionsChanged":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"changedApps":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"continuations":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"appPublished":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"completed":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["ack_plugin_state_sync_progress","text"]],
  row: (v) => ({ "ack_plugin_state_sync_progress": v[0] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/ack_plugin_state_sync_progress.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ leaseToken: string; done: string[]; failed: string[]; deferred: string[]; retryAfterSeconds: number; fullDone: string[]; removed: string[]; versionsChanged: string[]; changedApps: string[]; continuations: JsonInput; appPublished: string[]; completed: JsonInput }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": ackPluginStateSyncProgress.StandardQuery;
};
export declare namespace ackPluginStateSyncProgress {
  type Params = { leaseToken: string; done: string[]; failed: string[]; deferred: string[]; retryAfterSeconds: number; fullDone: string[]; removed: string[]; versionsChanged: string[]; changedApps: string[]; continuations: JsonInput; appPublished: string[]; completed: JsonInput };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ack_plugin_state_sync_progress"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.ack_serving_policy_sync(:token::uuid, :ok, :changed)
 * ```
 */
export const ackServingPolicySync = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/ack_serving_policy_sync.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ token: string; ok: boolean; changed: boolean }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": ackServingPolicySync.StandardQuery;
};
export declare namespace ackServingPolicySync {
  type Params = { token: string; ok: boolean; changed: boolean };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ack_serving_policy_sync"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.ack_updates_cache_purge(
 *   p_lease_token => :leaseToken::uuid,
 *   p_success => :success::boolean,
 *   p_retry_after_seconds => :retryAfterSeconds::integer
 * ) AS result
 * ```
 */
export const ackUpdatesCachePurge = reylo.definePostgresQuery({
  sql: "SELECT public.ack_updates_cache_purge(\n  p_lease_token => :leaseToken::uuid,\n  p_success => :success::boolean,\n  p_retry_after_seconds => :retryAfterSeconds::integer\n) AS result\n",
  params: ["leaseToken","success","retryAfterSeconds"],
  cardinality: "one",
  text: "SELECT public.ack_updates_cache_purge(\n  p_lease_token => $1::uuid,\n  p_success => $2::boolean,\n  p_retry_after_seconds => $3::integer\n) AS result",
  order: ["leaseToken","success","retryAfterSeconds"],
  marks: [[58,60],[83,85],[123,125]],
  inputs: {"leaseToken":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"success":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"retryAfterSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["result","text"]],
  row: (v) => ({ "result": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/updates_cache_purge/ack_updates_cache_purge.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ leaseToken: string; success: boolean; retryAfterSeconds: number }, { result: string | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": ackUpdatesCachePurge.StandardQuery;
};
export declare namespace ackUpdatesCachePurge {
  type Params = { leaseToken: string; success: boolean; retryAfterSeconds: number };
  type Row = { result: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :occurredAt::timestamptz AS occurred_at
 * )
 * UPDATE public.stripe_info
 * SET status = 'succeeded',
 *   paid_at = COALESCE(paid_at, input.occurred_at),
 *   past_due_at = NULL,
 *   churn_reason = NULL,
 *   extra_mau = COALESCE(:invoiceExtraMau::nullable(integer), extra_mau),
 *   last_stripe_event_at = GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)
 * FROM input
 * WHERE customer_id = :customerId
 * ```
 */
export const applyStripeInfoInvoicePayment = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :occurredAt::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET status = 'succeeded',\n  paid_at = COALESCE(paid_at, input.occurred_at),\n  past_due_at = NULL,\n  churn_reason = NULL,\n  extra_mau = COALESCE(:invoiceExtraMau::nullable(integer), extra_mau),\n  last_stripe_event_at = GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)\nFROM input\nWHERE customer_id = :customerId\n",
  params: ["occurredAt","invoiceExtraMau","customerId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET status = 'succeeded',\n  paid_at = COALESCE(paid_at, input.occurred_at),\n  past_due_at = NULL,\n  churn_reason = NULL,\n  extra_mau = COALESCE($2::integer, extra_mau),\n  last_stripe_event_at = GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)\nFROM input\nWHERE customer_id = $3",
  order: ["occurredAt","invoiceExtraMau","customerId"],
  marks: [[25,27],[228,230],[388,390]],
  inputs: {"occurredAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"invoiceExtraMau":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true},"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/stripe_event/apply_stripe_info_invoice_payment.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ occurredAt: string; invoiceExtraMau?: number | null; customerId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": applyStripeInfoInvoicePayment.StandardQuery;
};
export declare namespace applyStripeInfoInvoicePayment {
  type Params = { occurredAt: string; invoiceExtraMau?: number | null; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT pgmq.archive(:queueName, :msgIds::bigint[])
 * ```
 */
export const archivePgmqQueueMessages = reylo.definePostgresQuery({
  sql: "SELECT pgmq.archive(:queueName, :msgIds::bigint[])\n",
  params: ["queueName","msgIds"],
  cardinality: "many",
  value: true,
  text: "SELECT pgmq.archive($1, $2::bigint[])",
  order: ["queueName","msgIds"],
  marks: [[20,22],[24,26]],
  inputs: {"queueName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"msgIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["archive","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "archive": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/queue_consumer/archive_pgmq_queue_messages.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ queueName: string; msgIds: (number | bigint | string)[] }, bigint | null, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": archivePgmqQueueMessages.StandardQuery;
};
export declare namespace archivePgmqQueueMessages {
  type Params = { queueName: string; msgIds: (number | bigint | string)[] };
  type Row = bigint | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "archive"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * UPDATE public.compatibility_events
 * SET resolved_at = :resolvedAt, resolved_by = NULL, resolution_kind = 'auto_compatible', resolution_note = :resolutionNote
 * WHERE id = :eventId AND resolved_at IS NULL
 * ```
 */
export const autoResolveCompatibilityEvent = reylo.definePostgresQuery({
  sql: "UPDATE public.compatibility_events\nSET resolved_at = :resolvedAt, resolved_by = NULL, resolution_kind = 'auto_compatible', resolution_note = :resolutionNote\nWHERE id = :eventId AND resolved_at IS NULL\n",
  params: ["resolvedAt","resolutionNote","eventId"],
  cardinality: "none",
  text: "UPDATE public.compatibility_events\nSET resolved_at = $1, resolved_by = NULL, resolution_kind = 'auto_compatible', resolution_note = $2\nWHERE id = $3 AND resolved_at IS NULL",
  order: ["resolvedAt","resolutionNote","eventId"],
  marks: [[53,55],[132,134],[146,148]],
  inputs: {"resolvedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"resolutionNote":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"eventId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/on_channel_update/auto_resolve_compatibility_event.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ resolvedAt?: string | null; resolutionNote?: string | null; eventId: number | bigint | string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": autoResolveCompatibilityEvent.StandardQuery;
};
export declare namespace autoResolveCompatibilityEvent {
  type Params = { resolvedAt?: string | null; resolutionNote?: string | null; eventId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT public.begin_app_storage_cleanup_pass(
 *   :appId::text,
 *   :ownerOrg::uuid,
 *   :pass::integer,
 *   :leaseSeconds::integer,
 *   :record::jsonb
 * ) AS claim
 * ```
 */
export const beginAppStorageCleanupPass = reylo.definePostgresQuery({
  sql: "SELECT public.begin_app_storage_cleanup_pass(\n  :appId::text,\n  :ownerOrg::uuid,\n  :pass::integer,\n  :leaseSeconds::integer,\n  :record::jsonb\n) AS claim\n",
  params: ["appId","ownerOrg","pass","leaseSeconds","record"],
  cardinality: "one",
  text: "SELECT public.begin_app_storage_cleanup_pass(\n  $1::text,\n  $2::uuid,\n  $3::integer,\n  $4::integer,\n  $5::jsonb\n) AS claim",
  order: ["appId","ownerOrg","pass","leaseSeconds","record"],
  marks: [[48,50],[60,62],[72,74],[87,89],[102,104]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"pass":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"leaseSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"record":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["claim","text"]],
  row: (v) => ({ "claim": v[0] }),
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/triggers/queries/on_app_delete/begin_app_storage_cleanup_pass.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; ownerOrg: string; pass: number; leaseSeconds: number; record: JsonInput }, { claim: string | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": beginAppStorageCleanupPass.StandardQuery;
};
export declare namespace beginAppStorageCleanupPass {
  type Params = { appId: string; ownerOrg: string; pass: number; leaseSeconds: number; record: JsonInput };
  type Row = { claim: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "claim"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.processed_stripe_events
 * SET customer_id = customer_id
 * WHERE event_id = :eventId
 *   AND customer_id = :customerId
 * RETURNING event_id
 * ```
 */
export const checkBankTransferInvoiceCommitted = reylo.definePostgresQuery({
  sql: "UPDATE public.processed_stripe_events\nSET customer_id = customer_id\nWHERE event_id = :eventId\n  AND customer_id = :customerId\nRETURNING event_id\n",
  params: ["eventId","customerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.processed_stripe_events\nSET customer_id = customer_id\nWHERE event_id = $1\n  AND customer_id = $2\nRETURNING event_id",
  order: ["eventId","customerId"],
  marks: [[85,87],[108,110]],
  inputs: {"eventId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["event_id","text"]],
  row: (v) => ({ "event_id": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/stripe_event/check_bank_transfer_invoice_committed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ eventId: string; customerId: string }, { event_id: string }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "created_at" | "customer_id" | "date_id" | "event_id"; table: "processed_stripe_events" };
  "23505": { constraint: "processed_stripe_events_pkey"; table: "processed_stripe_events" };
  "23514": { table: "processed_stripe_events" };
}>> & {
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

/**
 * ```sql
 * SELECT 1 AS found
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 1
 * ```
 */
export const checkPluginStateAppExists = reylo.definePostgresQuery({
  sql: "SELECT 1 AS found\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 1\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT 1 AS found\nFROM public.apps\nWHERE app_id = $1\nLIMIT 1",
  order: ["appId"],
  marks: [[50,52]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["found","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "found": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/check_plugin_state_app_exists.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { found: 1 }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": checkPluginStateAppExists.StandardQuery;
};
export declare namespace checkPluginStateAppExists {
  type Params = { appId: string };
  type Row = { found: 1 };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "found"; decode(value: string): 1 }] } }
}

/**
 * ```sql
 * SELECT committed_at >= :requiredCommitAt::timestamptz AS ready
 * FROM public.read_replica_commit_marker
 * WHERE id = 1
 * ```
 */
export const checkReplicaCommitMarkerLocal = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/check_replica_commit_marker_local.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ requiredCommitAt: string }, { ready: boolean }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": checkReplicaCommitMarkerLocal.StandardQuery;
};
export declare namespace checkReplicaCommitMarkerLocal {
  type Params = { requiredCommitAt: string };
  type Row = { ready: boolean };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ready"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT committed_at >= :requiredCommitAt::timestamptz AND EXISTS (
 *   SELECT 1 FROM pg_catalog.pg_subscription_rel marker_rel
 *   WHERE marker_rel.srrelid = 'public.read_replica_commit_marker'::regclass AND marker_rel.srsubstate = 'r'
 *     AND (SELECT count(*) FROM pg_catalog.pg_subscription_rel source_rel
 *       JOIN pg_catalog.pg_class source_table ON source_table.oid = source_rel.srrelid
 *       JOIN pg_catalog.pg_namespace source_schema ON source_schema.oid = source_table.relnamespace
 *       WHERE source_rel.srsubid = marker_rel.srsubid AND source_rel.srsubstate = 'r'
 *         AND source_schema.nspname = 'public'
 *         AND source_table.relname = ANY (ARRAY['apps', 'orgs', 'stripe_info', 'channels', 'channel_devices',
 *           'app_versions', 'version_files', 'delta_files', 'delta_sessions', 'read_replica_commit_marker']::text[])) = 10
 * ) AS ready
 * FROM public.read_replica_commit_marker
 * WHERE id = 1
 * ```
 */
export const checkReplicaCommitMarkerSubscription = reylo.definePostgresQuery({
  sql: "SELECT committed_at >= :requiredCommitAt::timestamptz AND EXISTS (\n  SELECT 1 FROM pg_catalog.pg_subscription_rel marker_rel\n  WHERE marker_rel.srrelid = 'public.read_replica_commit_marker'::regclass AND marker_rel.srsubstate = 'r'\n    AND (SELECT count(*) FROM pg_catalog.pg_subscription_rel source_rel\n      JOIN pg_catalog.pg_class source_table ON source_table.oid = source_rel.srrelid\n      JOIN pg_catalog.pg_namespace source_schema ON source_schema.oid = source_table.relnamespace\n      WHERE source_rel.srsubid = marker_rel.srsubid AND source_rel.srsubstate = 'r'\n        AND source_schema.nspname = 'public'\n        AND source_table.relname = ANY (ARRAY['apps', 'orgs', 'stripe_info', 'channels', 'channel_devices',\n          'app_versions', 'version_files', 'delta_files', 'delta_sessions', 'read_replica_commit_marker']::text[])) = 10\n) AS ready\nFROM public.read_replica_commit_marker\nWHERE id = 1\n",
  params: ["requiredCommitAt"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT committed_at >= $1::timestamptz AND EXISTS (\n  SELECT 1 FROM pg_catalog.pg_subscription_rel marker_rel\n  WHERE marker_rel.srrelid = 'public.read_replica_commit_marker'::regclass AND marker_rel.srsubstate = 'r'\n    AND (SELECT count(*) FROM pg_catalog.pg_subscription_rel source_rel\n      JOIN pg_catalog.pg_class source_table ON source_table.oid = source_rel.srrelid\n      JOIN pg_catalog.pg_namespace source_schema ON source_schema.oid = source_table.relnamespace\n      WHERE source_rel.srsubid = marker_rel.srsubid AND source_rel.srsubstate = 'r'\n        AND source_schema.nspname = 'public'\n        AND source_table.relname = ANY (ARRAY['apps', 'orgs', 'stripe_info', 'channels', 'channel_devices',\n          'app_versions', 'version_files', 'delta_files', 'delta_sessions', 'read_replica_commit_marker']::text[])) = 10\n) AS ready\nFROM public.read_replica_commit_marker\nWHERE id = 1",
  order: ["requiredCommitAt"],
  marks: [[23,25]],
  inputs: {"requiredCommitAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["ready","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "ready": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/check_replica_commit_marker_subscription.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ requiredCommitAt: string }, { ready: boolean }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": checkReplicaCommitMarkerSubscription.StandardQuery;
};
export declare namespace checkReplicaCommitMarkerSubscription {
  type Params = { requiredCommitAt: string };
  type Row = { ready: boolean };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "ready"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT public.claim_plugin_state_gc() AS result
 * ```
 */
export const claimPluginStateGc = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/claim_plugin_state_gc.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { result: Json }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": claimPluginStateGc.StandardQuery;
};
export declare namespace claimPluginStateGc {
  type Params = Record<never, never>;
  type Row = { result: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT public.claim_plugin_state_sync(p_limit => :limit::integer) AS result
 * ```
 */
export const claimPluginStateSync = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/claim_plugin_state_sync.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ limit: number }, { result: Json }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": claimPluginStateSync.StandardQuery;
};
export declare namespace claimPluginStateSync {
  type Params = { limit: number };
  type Row = { result: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.claim_serving_policy_sync_source()
 * ```
 */
export const claimServingPolicySyncSource = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/claim_serving_policy_sync_source.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { token: string | null; generation: string | null; app_id: string | null; active_epoch: string | null; required_commit_at: string | null; attempts: number | null; purge_required: boolean | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": claimServingPolicySyncSource.StandardQuery;
};
export declare namespace claimServingPolicySyncSource {
  type Params = Record<never, never>;
  type Row = { token: string | null; generation: string | null; app_id: string | null; active_epoch: string | null; required_commit_at: string | null; attempts: number | null; purge_required: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "token"; decode(value: string): string }, { readonly name: "generation"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "active_epoch"; decode(value: string): string }, { readonly name: "required_commit_at"; decode(value: string): string }, { readonly name: "attempts"; decode(value: string): number }, { readonly name: "purge_required"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT public.claim_updates_cache_purge(p_limit => :limit::integer) AS result
 * ```
 */
export const claimUpdatesCachePurge = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/updates_cache_purge/claim_updates_cache_purge.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ limit: number }, { result: Json }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": claimUpdatesCachePurge.StandardQuery;
};
export declare namespace claimUpdatesCachePurge {
  type Params = { limit: number };
  type Row = { result: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "result"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * UPDATE public.stripe_info
 * SET dunning_emails = ARRAY(
 *   SELECT e
 *   FROM unnest(COALESCE(dunning_emails, '{}'::text[])) AS e
 *   WHERE NOT (e = ANY(:sentEmails::text[]))
 * )
 * WHERE customer_id = :customerId
 *   AND cardinality(COALESCE(dunning_emails, '{}'::text[])) > 0
 * ```
 */
export const clearDunningEmails = reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET dunning_emails = ARRAY(\n  SELECT e\n  FROM unnest(COALESCE(dunning_emails, '{}'::text[])) AS e\n  WHERE NOT (e = ANY(:sentEmails::text[]))\n)\nWHERE customer_id = :customerId\n  AND cardinality(COALESCE(dunning_emails, '{}'::text[])) > 0\n",
  params: ["sentEmails","customerId"],
  cardinality: "none",
  text: "UPDATE public.stripe_info\nSET dunning_emails = ARRAY(\n  SELECT e\n  FROM unnest(COALESCE(dunning_emails, '{}'::text[])) AS e\n  WHERE NOT (e = ANY($1::text[]))\n)\nWHERE customer_id = $2\n  AND cardinality(COALESCE(dunning_emails, '{}'::text[])) > 0",
  order: ["sentEmails","customerId"],
  marks: [[145,147],[180,182]],
  inputs: {"sentEmails":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/stripe_event/clear_dunning_emails.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ sentEmails: string[]; customerId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": clearDunningEmails.StandardQuery;
};
export declare namespace clearDunningEmails {
  type Params = { sentEmails: string[]; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.stripe_info
 * SET canceled_at = NULL
 * WHERE customer_id = :customerId
 * ```
 */
export const clearStripeInfoCanceledAt = reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET canceled_at = NULL\nWHERE customer_id = :customerId\n",
  params: ["customerId"],
  cardinality: "none",
  text: "UPDATE public.stripe_info\nSET canceled_at = NULL\nWHERE customer_id = $1",
  order: ["customerId"],
  marks: [[69,71]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/stripe_event/clear_stripe_info_canceled_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": clearStripeInfoCanceledAt.StandardQuery;
};
export declare namespace clearStripeInfoCanceledAt {
  type Params = { customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :occurredAt::timestamptz AS occurred_at
 * )
 * UPDATE public.stripe_info
 * SET past_due_at = NULL,
 *   last_stripe_event_at = GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)
 * FROM input
 * WHERE customer_id = :customerId
 * ```
 */
export const clearStripeInfoPastDueOnInvoicePayment = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :occurredAt::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET past_due_at = NULL,\n  last_stripe_event_at = GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)\nFROM input\nWHERE customer_id = :customerId\n",
  params: ["occurredAt","customerId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET past_due_at = NULL,\n  last_stripe_event_at = GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)\nFROM input\nWHERE customer_id = $2",
  order: ["occurredAt","customerId"],
  marks: [[25,27],[243,245]],
  inputs: {"occurredAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/stripe_event/clear_stripe_info_past_due_on_invoice_payment.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ occurredAt: string; customerId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": clearStripeInfoPastDueOnInvoicePayment.StandardQuery;
};
export declare namespace clearStripeInfoPastDueOnInvoicePayment {
  type Params = { occurredAt: string; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :removedAt::nullable(timestamptz) AS removed_at
 * )
 * INSERT INTO public.version_meta (timestamp, app_id, version_id, size, lifetime)
 * SELECT
 *   GREATEST(added.timestamp, pg_catalog.timezone('UTC', LEAST(COALESCE(input.removed_at, pg_catalog.now()), pg_catalog.now()))),
 *   added.app_id, added.version_id, -added.size, added.lifetime
 * FROM public.version_meta added
 * CROSS JOIN input
 * WHERE added.app_id = :appId
 *   AND added.version_id = :versionId
 *   AND added.size > 0
 *   AND NOT EXISTS (
 *     SELECT 1 FROM public.version_meta removed
 *     WHERE removed.app_id = added.app_id
 *       AND removed.version_id = added.version_id
 *       AND removed.lifetime = added.lifetime
 *       AND removed.size < 0
 *   )
 *   AND (added.lifetime = 0 OR input.removed_at IS NULL OR added.timestamp <= pg_catalog.timezone('UTC', input.removed_at))
 *   AND NOT EXISTS (
 *     SELECT 1 FROM public.app_versions live
 *     WHERE live.id = added.version_id
 *       AND NOT live.deleted
 *   )
 * ON CONFLICT DO NOTHING
 * ```
 */
export const closeVersionStorageLifetime = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :removedAt::nullable(timestamptz) AS removed_at\n)\nINSERT INTO public.version_meta (timestamp, app_id, version_id, size, lifetime)\nSELECT\n  GREATEST(added.timestamp, pg_catalog.timezone('UTC', LEAST(COALESCE(input.removed_at, pg_catalog.now()), pg_catalog.now()))),\n  added.app_id, added.version_id, -added.size, added.lifetime\nFROM public.version_meta added\nCROSS JOIN input\nWHERE added.app_id = :appId\n  AND added.version_id = :versionId\n  AND added.size > 0\n  AND NOT EXISTS (\n    SELECT 1 FROM public.version_meta removed\n    WHERE removed.app_id = added.app_id\n      AND removed.version_id = added.version_id\n      AND removed.lifetime = added.lifetime\n      AND removed.size < 0\n  )\n  AND (added.lifetime = 0 OR input.removed_at IS NULL OR added.timestamp <= pg_catalog.timezone('UTC', input.removed_at))\n  AND NOT EXISTS (\n    SELECT 1 FROM public.app_versions live\n    WHERE live.id = added.version_id\n      AND NOT live.deleted\n  )\nON CONFLICT DO NOTHING\n",
  params: ["removedAt","appId","versionId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::timestamptz AS removed_at\n)\nINSERT INTO public.version_meta (timestamp, app_id, version_id, size, lifetime)\nSELECT\n  GREATEST(added.timestamp, pg_catalog.timezone('UTC', LEAST(COALESCE(input.removed_at, pg_catalog.now()), pg_catalog.now()))),\n  added.app_id, added.version_id, -added.size, added.lifetime\nFROM public.version_meta added\nCROSS JOIN input\nWHERE added.app_id = $2\n  AND added.version_id = $3\n  AND added.size > 0\n  AND NOT EXISTS (\n    SELECT 1 FROM public.version_meta removed\n    WHERE removed.app_id = added.app_id\n      AND removed.version_id = added.version_id\n      AND removed.lifetime = added.lifetime\n      AND removed.size < 0\n  )\n  AND (added.lifetime = 0 OR input.removed_at IS NULL OR added.timestamp <= pg_catalog.timezone('UTC', input.removed_at))\n  AND NOT EXISTS (\n    SELECT 1 FROM public.app_versions live\n    WHERE live.id = added.version_id\n      AND NOT live.deleted\n  )\nON CONFLICT DO NOTHING",
  order: ["removedAt","appId","versionId"],
  marks: [[25,27],[403,405],[431,433]],
  inputs: {"removedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/on_version_update/close_version_storage_lifetime.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ removedAt?: string | null; appId: string; versionId: number | bigint | string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": closeVersionStorageLifetime.StandardQuery;
};
export declare namespace closeVersionStorageLifetime {
  type Params = { removedAt?: string | null; appId: string; versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT public.commit_plugin_state_inventory(
 *   :kind,
 *   :after::nullable(text),
 *   :requiredCommitAt::timestamptz,
 *   :epoch::nullable(text),
 *   :appIds::text[]
 * )
 * ```
 */
export const commitPluginStateInventory = reylo.definePostgresQuery({
  sql: "SELECT public.commit_plugin_state_inventory(\n  :kind,\n  :after::nullable(text),\n  :requiredCommitAt::timestamptz,\n  :epoch::nullable(text),\n  :appIds::text[]\n)\n",
  params: ["kind","after","requiredCommitAt","epoch","appIds"],
  cardinality: "one",
  value: true,
  text: "SELECT public.commit_plugin_state_inventory(\n  $1,\n  $2::text,\n  $3::timestamptz,\n  $4::text,\n  $5::text[]\n)",
  order: ["kind","after","requiredCommitAt","epoch","appIds"],
  marks: [[47,49],[53,55],[65,67],[84,86],[96,98]],
  inputs: {"kind":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"after":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"requiredCommitAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"epoch":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["commit_plugin_state_inventory","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "commit_plugin_state_inventory": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/commit_plugin_state_inventory.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ kind: string; after?: string | null; requiredCommitAt: string; epoch?: string | null; appIds: string[] }, boolean | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": commitPluginStateInventory.StandardQuery;
};
export declare namespace commitPluginStateInventory {
  type Params = { kind: string; after?: string | null; requiredCommitAt: string; epoch?: string | null; appIds: string[] };
  type Row = boolean | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "commit_plugin_state_inventory"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * UPDATE public.deploy_history dh
 * SET install_stats_email_sent_at = clock_timestamp()
 * FROM public.apps a, public.channels c, public.app_versions v
 * WHERE dh.id = :deployId AND dh.app_id = :appId
 *   AND dh.install_stats_email_sent_at = :reportClaimedAt::timestamptz
 *   AND dh.deployed_at <= now() - interval '24 hours'
 *   AND dh.deployed_at > now() - interval '48 hours'
 *   AND a.app_id = dh.app_id AND a.owner_org = dh.owner_org
 *   AND c.id = dh.channel_id AND c.app_id = dh.app_id AND c.owner_org = dh.owner_org
 *   AND c.public AND (c.ios OR c.android) AND c.paused_at IS NULL
 *   AND c.version = dh.version_id
 *   AND v.id = dh.version_id AND v.app_id = dh.app_id AND v.owner_org = dh.owner_org
 *   AND NOT v.deleted AND v.deleted_at IS NULL
 *   AND NOT EXISTS (
 *     SELECT 1 FROM public.deploy_history newer
 *     JOIN public.channels nc ON nc.id = newer.channel_id
 *     WHERE newer.app_id = dh.app_id
 *       AND (newer.deployed_at, newer.id) > (dh.deployed_at, dh.id)
 *       AND nc.public AND (nc.ios OR nc.android)
 *       AND CASE WHEN nc.ios AND NOT nc.android THEN 'ios' WHEN nc.android AND NOT nc.ios THEN 'android' ELSE 'all' END
 *         = CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END
 *   )
 *   AND dh.version_id = :versionId AND v.name = :versionName AND dh.owner_org = :ownerOrg::uuid
 *   AND dh.deployed_at = :deployedAt::timestamptz
 * RETURNING
 *   dh.id, dh.app_id, dh.owner_org, dh.version_id, dh.channel_id,
 *   dh.deployed_at, v.name AS version_name, c.name AS channel_name,
 *   a.name AS app_name,
 *   CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END AS platform
 * ```
 */
export const consumeDeployReportClaim = reylo.definePostgresQuery({
  sql: "UPDATE public.deploy_history dh\nSET install_stats_email_sent_at = clock_timestamp()\nFROM public.apps a, public.channels c, public.app_versions v\nWHERE dh.id = :deployId AND dh.app_id = :appId\n  AND dh.install_stats_email_sent_at = :reportClaimedAt::timestamptz\n  AND dh.deployed_at <= now() - interval '24 hours'\n  AND dh.deployed_at > now() - interval '48 hours'\n  AND a.app_id = dh.app_id AND a.owner_org = dh.owner_org\n  AND c.id = dh.channel_id AND c.app_id = dh.app_id AND c.owner_org = dh.owner_org\n  AND c.public AND (c.ios OR c.android) AND c.paused_at IS NULL\n  AND c.version = dh.version_id\n  AND v.id = dh.version_id AND v.app_id = dh.app_id AND v.owner_org = dh.owner_org\n  AND NOT v.deleted AND v.deleted_at IS NULL\n  AND NOT EXISTS (\n    SELECT 1 FROM public.deploy_history newer\n    JOIN public.channels nc ON nc.id = newer.channel_id\n    WHERE newer.app_id = dh.app_id\n      AND (newer.deployed_at, newer.id) > (dh.deployed_at, dh.id)\n      AND nc.public AND (nc.ios OR nc.android)\n      AND CASE WHEN nc.ios AND NOT nc.android THEN 'ios' WHEN nc.android AND NOT nc.ios THEN 'android' ELSE 'all' END\n        = CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END\n  )\n  AND dh.version_id = :versionId AND v.name = :versionName AND dh.owner_org = :ownerOrg::uuid\n  AND dh.deployed_at = :deployedAt::timestamptz\nRETURNING\n  dh.id, dh.app_id, dh.owner_org, dh.version_id, dh.channel_id,\n  dh.deployed_at, v.name AS version_name, c.name AS channel_name,\n  a.name AS app_name,\n  CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END AS platform\n",
  params: ["deployId","appId","reportClaimedAt","versionId","versionName","ownerOrg","deployedAt"],
  cardinality: "maybeOne",
  text: "UPDATE public.deploy_history dh\nSET install_stats_email_sent_at = clock_timestamp()\nFROM public.apps a, public.channels c, public.app_versions v\nWHERE dh.id = $1 AND dh.app_id = $2\n  AND dh.install_stats_email_sent_at = $3::timestamptz\n  AND dh.deployed_at <= now() - interval '24 hours'\n  AND dh.deployed_at > now() - interval '48 hours'\n  AND a.app_id = dh.app_id AND a.owner_org = dh.owner_org\n  AND c.id = dh.channel_id AND c.app_id = dh.app_id AND c.owner_org = dh.owner_org\n  AND c.public AND (c.ios OR c.android) AND c.paused_at IS NULL\n  AND c.version = dh.version_id\n  AND v.id = dh.version_id AND v.app_id = dh.app_id AND v.owner_org = dh.owner_org\n  AND NOT v.deleted AND v.deleted_at IS NULL\n  AND NOT EXISTS (\n    SELECT 1 FROM public.deploy_history newer\n    JOIN public.channels nc ON nc.id = newer.channel_id\n    WHERE newer.app_id = dh.app_id\n      AND (newer.deployed_at, newer.id) > (dh.deployed_at, dh.id)\n      AND nc.public AND (nc.ios OR nc.android)\n      AND CASE WHEN nc.ios AND NOT nc.android THEN 'ios' WHEN nc.android AND NOT nc.ios THEN 'android' ELSE 'all' END\n        = CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END\n  )\n  AND dh.version_id = $4 AND v.name = $5 AND dh.owner_org = $6::uuid\n  AND dh.deployed_at = $7::timestamptz\nRETURNING\n  dh.id, dh.app_id, dh.owner_org, dh.version_id, dh.channel_id,\n  dh.deployed_at, v.name AS version_name, c.name AS channel_name,\n  a.name AS app_name,\n  CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END AS platform",
  order: ["deployId","appId","reportClaimedAt","versionId","versionName","ownerOrg","deployedAt"],
  marks: [[159,161],[178,180],[220,222],[1231,1233],[1247,1249],[1269,1271],[1301,1303]],
  inputs: {"deployId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"reportClaimedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"versionName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"deployedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["id","int8"],["app_id","text"],["owner_org","text"],["version_id","int8"],["channel_id","int8"],["deployed_at","timestamptz"],["version_name","text"],["channel_name","text"],["app_name","text"],["platform","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "app_id": v[1], "owner_org": v[2], "version_id": v[3], "channel_id": v[4], "deployed_at": v[5], "version_name": v[6], "channel_name": v[7], "app_name": v[8], "platform": v[9] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/cron_email/consume_deploy_report_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deployId: number | bigint | string; appId: string; reportClaimedAt: string; versionId: number | bigint | string; versionName: string; ownerOrg: string; deployedAt: string }, { id: bigint; app_id: string; owner_org: string; version_id: bigint; channel_id: bigint; deployed_at: string; version_name: string; channel_name: string; app_name: string | null; platform: "ios" | "android" | "all" }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": consumeDeployReportClaim.StandardQuery;
};
export declare namespace consumeDeployReportClaim {
  type Params = { deployId: number | bigint | string; appId: string; reportClaimedAt: string; versionId: number | bigint | string; versionName: string; ownerOrg: string; deployedAt: string };
  type Row = { id: bigint; app_id: string; owner_org: string; version_id: bigint; channel_id: bigint; deployed_at: string; version_name: string; channel_name: string; app_name: string | null; platform: "ios" | "android" | "all" };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "version_id"; decode(value: string): bigint }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "deployed_at"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }, { readonly name: "channel_name"; decode(value: string): string }, { readonly name: "app_name"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" | "all" }] } }
}

/**
 * ```sql
 * SELECT count(*)::int AS count
 * FROM public.app_versions
 * WHERE app_id = :appId AND created_at >= :startIso AND created_at < :endExclusiveIso
 * ```
 */
export const countMonthlyAppVersions = reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS count\nFROM public.app_versions\nWHERE app_id = :appId AND created_at >= :startIso AND created_at < :endExclusiveIso\n",
  params: ["appId","startIso","endExclusiveIso"],
  cardinality: "one",
  text: "SELECT count(*)::int AS count\nFROM public.app_versions\nWHERE app_id = $1 AND created_at >= $2 AND created_at < $3",
  order: ["appId","startIso","endExclusiveIso"],
  marks: [[70,72],[91,93],[111,113]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusiveIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/cron_email/count_monthly_app_versions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; startIso: string; endExclusiveIso: string }, { count: number }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": countMonthlyAppVersions.StandardQuery;
};
export declare namespace countMonthlyAppVersions {
  type Params = { appId: string; startIso: string; endExclusiveIso: string };
  type Row = { count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT count(*)::int AS count
 * FROM public.deploy_history
 * WHERE app_id = :appId AND deployed_at >= :startIso AND deployed_at < :endExclusiveIso
 * ```
 */
export const countMonthlyDeployHistory = reylo.definePostgresQuery({
  sql: "SELECT count(*)::int AS count\nFROM public.deploy_history\nWHERE app_id = :appId AND deployed_at >= :startIso AND deployed_at < :endExclusiveIso\n",
  params: ["appId","startIso","endExclusiveIso"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT count(*)::int AS count\nFROM public.deploy_history\nWHERE app_id = $1 AND deployed_at >= $2 AND deployed_at < $3",
  order: ["appId","startIso","endExclusiveIso"],
  marks: [[72,74],[94,96],[115,117]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusiveIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "count": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/cron_email/count_monthly_deploy_history.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; startIso: string; endExclusiveIso: string }, { count: number }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": countMonthlyDeployHistory.StandardQuery;
};
export declare namespace countMonthlyDeployHistory {
  type Params = { appId: string; startIso: string; endExclusiveIso: string };
  type Row = { count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "count"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT public.defer_serving_policy_sync(:token::uuid)
 * ```
 */
export const deferServingPolicySync = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/defer_serving_policy_sync.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ token: string }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deferServingPolicySync.StandardQuery;
};
export declare namespace deferServingPolicySync {
  type Params = { token: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "defer_serving_policy_sync"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.delay_cron_bandwidth_zone_queue_messages(:msgIds::bigint[], :delaySeconds::integer)
 * ```
 */
export const delayCronBandwidthZoneQueueMessages = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/queue_consumer/delay_cron_bandwidth_zone_queue_messages.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ msgIds: (number | bigint | string)[]; delaySeconds: number }, number | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": delayCronBandwidthZoneQueueMessages.StandardQuery;
};
export declare namespace delayCronBandwidthZoneQueueMessages {
  type Params = { msgIds: (number | bigint | string)[]; delaySeconds: number };
  type Row = number | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delay_cron_bandwidth_zone_queue_messages"; decode(value: string): number }] } }
}

/**
 * ```sql
 * DELETE FROM public.app_versions
 * WHERE id = :versionId
 * ```
 */
export const deleteAppVersionById = reylo.definePostgresQuery({
  sql: "DELETE FROM public.app_versions\nWHERE id = :versionId\n",
  params: ["versionId"],
  cardinality: "none",
  text: "DELETE FROM public.app_versions\nWHERE id = $1",
  order: ["versionId"],
  marks: [[43,45]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/cron_clear_versions/delete_app_version_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteAppVersionById.StandardQuery;
};
export declare namespace deleteAppVersionById {
  type Params = { versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT pgmq.delete(:queueName, :msgIds::bigint[])
 * ```
 */
export const deletePgmqQueueMessages = reylo.definePostgresQuery({
  sql: "SELECT pgmq.delete(:queueName, :msgIds::bigint[])\n",
  params: ["queueName","msgIds"],
  cardinality: "many",
  value: true,
  text: "SELECT pgmq.delete($1, $2::bigint[])",
  order: ["queueName","msgIds"],
  marks: [[19,21],[23,25]],
  inputs: {"queueName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"msgIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["delete","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "delete": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/queue_consumer/delete_pgmq_queue_messages.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ queueName: string; msgIds: (number | bigint | string)[] }, bigint | null, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deletePgmqQueueMessages.StandardQuery;
};
export declare namespace deletePgmqQueueMessages {
  type Params = { queueName: string; msgIds: (number | bigint | string)[] };
  type Row = bigint | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delete"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * DELETE FROM public.processed_stripe_events
 * WHERE event_id = :eventId
 * ```
 */
export const deleteProcessedStripeEvent = reylo.definePostgresQuery({
  sql: "DELETE FROM public.processed_stripe_events\nWHERE event_id = :eventId\n",
  params: ["eventId"],
  cardinality: "none",
  text: "DELETE FROM public.processed_stripe_events\nWHERE event_id = $1",
  order: ["eventId"],
  marks: [[60,62]],
  inputs: {"eventId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/stripe_event/delete_processed_stripe_event.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ eventId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "created_at" | "customer_id" | "date_id" | "event_id"; table: "processed_stripe_events" };
  "23505": { constraint: "processed_stripe_events_pkey"; table: "processed_stripe_events" };
  "23514": { table: "processed_stripe_events" };
}>> & {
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

/**
 * ```sql
 * DELETE FROM public.stripe_info
 * WHERE customer_id = :customerId
 * ```
 */
export const deleteStripeInfoByCustomerId = reylo.definePostgresQuery({
  sql: "DELETE FROM public.stripe_info\nWHERE customer_id = :customerId\n",
  params: ["customerId"],
  cardinality: "none",
  text: "DELETE FROM public.stripe_info\nWHERE customer_id = $1",
  order: ["customerId"],
  marks: [[51,53]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/on_organization_delete/delete_stripe_info_by_customer_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deleteStripeInfoByCustomerId.StandardQuery;
};
export declare namespace deleteStripeInfoByCustomerId {
  type Params = { customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT public.delta_gc_begin_delete(:appId, :paths::text[], :leaseMs) AS paths
 * ```
 */
export const deltaGcBeginDelete = reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_begin_delete(:appId, :paths::text[], :leaseMs) AS paths\n",
  params: ["appId","paths","leaseMs"],
  cardinality: "one",
  text: "SELECT public.delta_gc_begin_delete($1, $2::text[], $3) AS paths",
  order: ["appId","paths","leaseMs"],
  marks: [[36,38],[40,42],[52,54]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"paths":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"leaseMs":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["paths","text[]"]],
  row: (v) => ({ "paths": v[0] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_begin_delete.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; paths: string[]; leaseMs: number }, { paths: (string | null)[] | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcBeginDelete.StandardQuery;
};
export declare namespace deltaGcBeginDelete {
  type Params = { appId: string; paths: string[]; leaseMs: number };
  type Row = { paths: (string | null)[] | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "paths"; decode(value: string): (string | null)[] }] } }
}

/**
 * ```sql
 * SELECT public.delta_gc_begin_orphan_delete(:prefix, :paths::text[], :leaseMs) AS paths
 * ```
 */
export const deltaGcBeginOrphanDelete = reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_begin_orphan_delete(:prefix, :paths::text[], :leaseMs) AS paths\n",
  params: ["prefix","paths","leaseMs"],
  cardinality: "one",
  text: "SELECT public.delta_gc_begin_orphan_delete($1, $2::text[], $3) AS paths",
  order: ["prefix","paths","leaseMs"],
  marks: [[43,45],[47,49],[59,61]],
  inputs: {"prefix":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"paths":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"leaseMs":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["paths","text[]"]],
  row: (v) => ({ "paths": v[0] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_begin_orphan_delete.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ prefix: string; paths: string[]; leaseMs: number }, { paths: (string | null)[] | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcBeginOrphanDelete.StandardQuery;
};
export declare namespace deltaGcBeginOrphanDelete {
  type Params = { prefix: string; paths: string[]; leaseMs: number };
  type Row = { paths: (string | null)[] | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "paths"; decode(value: string): (string | null)[] }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.delta_gc_claim(:limit)
 * ```
 */
export const deltaGcClaim = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.delta_gc_claim(:limit)\n",
  params: ["limit"],
  cardinality: "many",
  text: "SELECT *\nFROM public.delta_gc_claim($1)",
  order: ["limit"],
  marks: [[36,38]],
  inputs: {"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["app_id","text"],["list_org","text"],["list_cursor","text"]],
  row: (v) => ({ "app_id": v[0], "list_org": v[1], "list_cursor": v[2] }),
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ limit: number }, { app_id: string | null; list_org: string | null; list_cursor: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcClaim.StandardQuery;
};
export declare namespace deltaGcClaim {
  type Params = { limit: number };
  type Row = { app_id: string | null; list_org: string | null; list_cursor: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "list_org"; decode(value: string): string }, { readonly name: "list_cursor"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.delta_gc_claim_orphan_prefixes(:limit)
 * ```
 */
export const deltaGcClaimOrphanPrefixes = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.delta_gc_claim_orphan_prefixes(:limit)\n",
  params: ["limit"],
  cardinality: "many",
  text: "SELECT *\nFROM public.delta_gc_claim_orphan_prefixes($1)",
  order: ["limit"],
  marks: [[52,54]],
  inputs: {"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["prefix","text"],["list_cursor","text"]],
  row: (v) => ({ "prefix": v[0], "list_cursor": v[1] }),
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_claim_orphan_prefixes.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ limit: number }, { prefix: string | null; list_cursor: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcClaimOrphanPrefixes.StandardQuery;
};
export declare namespace deltaGcClaimOrphanPrefixes {
  type Params = { limit: number };
  type Row = { prefix: string | null; list_cursor: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "prefix"; decode(value: string): string }, { readonly name: "list_cursor"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.delta_gc_claim_unsettled(:limit)
 * ```
 */
export const deltaGcClaimUnsettled = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.delta_gc_claim_unsettled(:limit)\n",
  params: ["limit"],
  cardinality: "many",
  text: "SELECT *\nFROM public.delta_gc_claim_unsettled($1)",
  order: ["limit"],
  marks: [[46,48]],
  inputs: {"limit":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["path","text"],["referenced","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "path": v[0], "referenced": v[1] }),
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_claim_unsettled.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ limit: number }, { path: string | null; referenced: boolean | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcClaimUnsettled.StandardQuery;
};
export declare namespace deltaGcClaimUnsettled {
  type Params = { limit: number };
  type Row = { path: string | null; referenced: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "path"; decode(value: string): string }, { readonly name: "referenced"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT public.delta_gc_confirm_deleted(:paths::text[])
 * ```
 */
export const deltaGcConfirmDeleted = reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_confirm_deleted(:paths::text[])\n",
  params: ["paths"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delta_gc_confirm_deleted($1::text[])",
  order: ["paths"],
  marks: [[39,41]],
  inputs: {"paths":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["delta_gc_confirm_deleted","text"]],
  row: (v) => ({ "delta_gc_confirm_deleted": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_confirm_deleted.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ paths: string[] }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcConfirmDeleted.StandardQuery;
};
export declare namespace deltaGcConfirmDeleted {
  type Params = { paths: string[] };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_confirm_deleted"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.delta_gc_end_delete(:appId)
 * ```
 */
export const deltaGcEndDelete = reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_end_delete(:appId)\n",
  params: ["appId"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delta_gc_end_delete($1)",
  order: ["appId"],
  marks: [[34,36]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["delta_gc_end_delete","text"]],
  row: (v) => ({ "delta_gc_end_delete": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_end_delete.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcEndDelete.StandardQuery;
};
export declare namespace deltaGcEndDelete {
  type Params = { appId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_end_delete"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.delta_gc_end_orphan_delete(:prefix)
 * ```
 */
export const deltaGcEndOrphanDelete = reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_end_orphan_delete(:prefix)\n",
  params: ["prefix"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delta_gc_end_orphan_delete($1)",
  order: ["prefix"],
  marks: [[41,43]],
  inputs: {"prefix":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["delta_gc_end_orphan_delete","text"]],
  row: (v) => ({ "delta_gc_end_orphan_delete": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_end_orphan_delete.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ prefix: string }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcEndOrphanDelete.StandardQuery;
};
export declare namespace deltaGcEndOrphanDelete {
  type Params = { prefix: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_end_orphan_delete"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.delta_gc_finish(:appId, :nextCursor::nullable(text), :errorMessage::nullable(text), :pageDone)
 * ```
 */
export const deltaGcFinish = reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_finish(:appId, :nextCursor::nullable(text), :errorMessage::nullable(text), :pageDone)\n",
  params: ["appId","nextCursor","errorMessage","pageDone"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delta_gc_finish($1, $2::text, $3::text, $4)",
  order: ["appId","nextCursor","errorMessage","pageDone"],
  marks: [[30,32],[34,36],[44,46],[54,56]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"nextCursor":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"errorMessage":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"pageDone":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["delta_gc_finish","text"]],
  row: (v) => ({ "delta_gc_finish": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_finish.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; nextCursor?: string | null; errorMessage?: string | null; pageDone: boolean }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcFinish.StandardQuery;
};
export declare namespace deltaGcFinish {
  type Params = { appId: string; nextCursor?: string | null; errorMessage?: string | null; pageDone: boolean };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_finish"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.delta_gc_finish(:appId, NULL, :errorMessage)
 * ```
 */
export const deltaGcFinishError = reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_finish(:appId, NULL, :errorMessage)\n",
  params: ["appId","errorMessage"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delta_gc_finish($1, NULL, $2)",
  order: ["appId","errorMessage"],
  marks: [[30,32],[40,42]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"errorMessage":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["delta_gc_finish","text"]],
  row: (v) => ({ "delta_gc_finish": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_finish_error.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; errorMessage: string }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcFinishError.StandardQuery;
};
export declare namespace deltaGcFinishError {
  type Params = { appId: string; errorMessage: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_finish"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.delta_gc_finish_orphan_prefix(:prefix, :nextCursor::nullable(text), :pageDone)
 * ```
 */
export const deltaGcFinishOrphanPrefix = reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_finish_orphan_prefix(:prefix, :nextCursor::nullable(text), :pageDone)\n",
  params: ["prefix","nextCursor","pageDone"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delta_gc_finish_orphan_prefix($1, $2::text, $3)",
  order: ["prefix","nextCursor","pageDone"],
  marks: [[44,46],[48,50],[58,60]],
  inputs: {"prefix":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"nextCursor":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"pageDone":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["delta_gc_finish_orphan_prefix","text"]],
  row: (v) => ({ "delta_gc_finish_orphan_prefix": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_finish_orphan_prefix.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ prefix: string; nextCursor?: string | null; pageDone: boolean }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcFinishOrphanPrefix.StandardQuery;
};
export declare namespace deltaGcFinishOrphanPrefix {
  type Params = { prefix: string; nextCursor?: string | null; pageDone: boolean };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_finish_orphan_prefix"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.delta_gc_settle(:path, :referenced)
 * ```
 */
export const deltaGcSettle = reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_settle(:path, :referenced)\n",
  params: ["path","referenced"],
  cardinality: "one",
  value: true,
  text: "SELECT public.delta_gc_settle($1, $2)",
  order: ["path","referenced"],
  marks: [[30,32],[34,36]],
  inputs: {"path":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"referenced":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["delta_gc_settle","text"]],
  row: (v) => ({ "delta_gc_settle": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_settle.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ path: string; referenced: boolean }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcSettle.StandardQuery;
};
export declare namespace deltaGcSettle {
  type Params = { path: string; referenced: boolean };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "delta_gc_settle"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.delta_gc_unreferenced_paths(:paths::text[]) AS paths
 * ```
 */
export const deltaGcUnreferencedPaths = reylo.definePostgresQuery({
  sql: "SELECT public.delta_gc_unreferenced_paths(:paths::text[]) AS paths\n",
  params: ["paths"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT public.delta_gc_unreferenced_paths($1::text[]) AS paths",
  order: ["paths"],
  marks: [[42,44]],
  inputs: {"paths":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["paths","text[]"]],
  row: (v) => ({ "paths": v[0] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/triggers/queries/cron_delta_storage_gc/delta_gc_unreferenced_paths.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ paths: string[] }, { paths: (string | null)[] | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": deltaGcUnreferencedPaths.StandardQuery;
};
export declare namespace deltaGcUnreferencedPaths {
  type Params = { paths: string[] };
  type Row = { paths: (string | null)[] | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "paths"; decode(value: string): (string | null)[] }] } }
}

/**
 * ```sql
 * SELECT public.enqueue_plugin_state_full_sync(:appIds::text[])
 * ```
 */
export const enqueuePluginStateFullSync = reylo.definePostgresQuery({
  sql: "SELECT public.enqueue_plugin_state_full_sync(:appIds::text[])\n",
  params: ["appIds"],
  cardinality: "one",
  value: true,
  text: "SELECT public.enqueue_plugin_state_full_sync($1::text[])",
  order: ["appIds"],
  marks: [[45,47]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["enqueue_plugin_state_full_sync","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "enqueue_plugin_state_full_sync": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/enqueue_plugin_state_full_sync.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appIds: string[] }, number | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": enqueuePluginStateFullSync.StandardQuery;
};
export declare namespace enqueuePluginStateFullSync {
  type Params = { appIds: string[] };
  type Row = number | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "enqueue_plugin_state_full_sync"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT apps.owner_org
 * FROM public.apps
 * WHERE (apps.id = :id OR apps.app_id = :appId)
 * LIMIT 1
 * ```
 */
export const findAppOwnerOrg = reylo.definePostgresQuery({
  sql: "SELECT apps.owner_org\nFROM public.apps\nWHERE (apps.id = :id OR apps.app_id = :appId)\nLIMIT 1\n",
  params: ["id","appId"],
  cardinality: "maybeOne",
  text: "SELECT apps.owner_org\nFROM public.apps\nWHERE (apps.id = $1 OR apps.app_id = $2)\nLIMIT 1",
  order: ["id","appId"],
  marks: [[56,58],[76,78]],
  inputs: {"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"]],
  row: (v) => ({ "owner_org": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/on_app_create/find_app_owner_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ id: string; appId: string }, { owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findAppOwnerOrg.StandardQuery;
};
export declare namespace findAppOwnerOrg {
  type Params = { id: string; appId: string };
  type Row = { owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 2
 * ```
 */
export const findAppOwnerOrgForEmail = reylo.definePostgresQuery({
  sql: "SELECT owner_org\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 2\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT owner_org\nFROM public.apps\nWHERE app_id = $1\nLIMIT 2",
  order: ["appId"],
  marks: [[49,51]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"]],
  row: (v) => ({ "owner_org": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/cron_email/find_app_owner_org_for_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findAppOwnerOrgForEmail.StandardQuery;
};
export declare namespace findAppOwnerOrgForEmail {
  type Params = { appId: string };
  type Row = { owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT apps.owner_org, apps.id, apps.created_at, pg_catalog.to_jsonb(apps.transfer_history) AS transfer_history
 * FROM public.apps
 * WHERE apps.app_id = :appId
 * LIMIT 2
 * ```
 */
export const findAppOwnershipForStats = reylo.definePostgresQuery({
  sql: "SELECT apps.owner_org, apps.id, apps.created_at, pg_catalog.to_jsonb(apps.transfer_history) AS transfer_history\nFROM public.apps\nWHERE apps.app_id = :appId\nLIMIT 2\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT apps.owner_org, apps.id, apps.created_at, pg_catalog.to_jsonb(apps.transfer_history) AS transfer_history\nFROM public.apps\nWHERE apps.app_id = $1\nLIMIT 2",
  order: ["appId"],
  marks: [[149,151]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"],["id","text"],["created_at","timestamptz"],["transfer_history","json"]],
  readers: { json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "owner_org": v[0], "id": v[1], "created_at": v[2], "transfer_history": v[3] }),
  source: "supabase/functions/_backend/triggers/queries/cron_stat_app/find_app_ownership_for_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  owner_org: string;
  /** UUID scope id for RBAC (app-level roles reference this id). */
  id: string | null;
  created_at: string | null;
  transfer_history: Json;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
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

/**
 * ```sql
 * SELECT user_id, owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * LIMIT 2
 * ```
 */
export const findAppUserAndOwnerByAppId = reylo.definePostgresQuery({
  sql: "SELECT user_id, owner_org\nFROM public.apps\nWHERE app_id = :appId\nLIMIT 2\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT user_id, owner_org\nFROM public.apps\nWHERE app_id = $1\nLIMIT 2",
  order: ["appId"],
  marks: [[58,60]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["user_id","text"],["owner_org","text"]],
  row: (v) => ({ "user_id": v[0], "owner_org": v[1] }),
  source: "supabase/functions/_backend/triggers/queries/cron_clear_versions/find_app_user_and_owner_by_app_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { user_id: string | null; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findAppUserAndOwnerByAppId.StandardQuery;
};
export declare namespace findAppUserAndOwnerByAppId {
  type Params = { appId: string };
  type Row = { user_id: string | null; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "user_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, management_email, created_by, name, customer_id, signup_plugin
 * FROM public.orgs
 * WHERE customer_id = :customerId
 * LIMIT 2
 * ```
 */
export const findOrgByCustomerId = reylo.definePostgresQuery({
  sql: "SELECT id, management_email, created_by, name, customer_id, signup_plugin\nFROM public.orgs\nWHERE customer_id = :customerId\nLIMIT 2\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT id, management_email, created_by, name, customer_id, signup_plugin\nFROM public.orgs\nWHERE customer_id = $1\nLIMIT 2",
  order: ["customerId"],
  marks: [[111,113]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"],["management_email","text"],["created_by","text"],["name","text"],["customer_id","text"],["signup_plugin","text"]],
  row: (v) => ({ "id": v[0], "management_email": v[1], "created_by": v[2], "name": v[3], "customer_id": v[4], "signup_plugin": v[5] }),
  source: "supabase/functions/_backend/triggers/queries/stripe_event/find_org_by_customer_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, {
  id: string;
  management_email: string;
  created_by: string;
  name: string;
  customer_id: string;
  /** Plugin name from signup ref=plugin_<name> for SQL attribution. No PII. */
  signup_plugin: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findOrgByCustomerId.StandardQuery;
};
export declare namespace findOrgByCustomerId {
  type Params = { customerId: string };
  type Row = {
    id: string;
    management_email: string;
    created_by: string;
    name: string;
    customer_id: string;
    /** Plugin name from signup ref=plugin_<name> for SQL attribution. No PII. */
    signup_plugin: string | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "management_email"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "signup_plugin"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.plans
 * WHERE name = :planName
 * LIMIT 2
 * ```
 */
export const findPlanByName = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.plans\nWHERE name = :planName\nLIMIT 2\n",
  params: ["planName"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT *\nFROM public.plans\nWHERE name = $1\nLIMIT 2",
  order: ["planName"],
  marks: [[40,42]],
  inputs: {"planName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["updated_at","timestamptz"],["name","text"],["description","text"],["price_m","int8"],["price_y","int8"],["stripe_id","text"],["id","text"],["price_m_id","text"],["price_y_id","text"],["storage","int8"],["bandwidth","int8"],["mau","int8"],["market_desc","text"],["build_time_unit","int8"],["credit_id","text"],["native_build_concurrency","int"],["stripe_id_us","text"],["price_m_id_us","text"],["price_y_id_us","text"],["credit_id_us","text"],["alt_price_m_ids","text[]"],["alt_price_y_ids","text[]"],["regional_price_ids","json"],["native_build_queue_priority","int"],["observe_events","int8"],["price_amounts","json"],["terminal_time_unit","int8"],["terminal_concurrency","int"],["terminal_max_session_minutes","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "updated_at": v[1], "name": v[2], "description": v[3], "price_m": v[4], "price_y": v[5], "stripe_id": v[6], "id": v[7], "price_m_id": v[8], "price_y_id": v[9], "storage": v[10], "bandwidth": v[11], "mau": v[12], "market_desc": v[13], "build_time_unit": v[14], "credit_id": v[15], "native_build_concurrency": v[16], "stripe_id_us": v[17], "price_m_id_us": v[18], "price_y_id_us": v[19], "credit_id_us": v[20], "alt_price_m_ids": v[21], "alt_price_y_ids": v[22], "regional_price_ids": v[23], "native_build_queue_priority": v[24], "observe_events": v[25], "price_amounts": v[26], "terminal_time_unit": v[27], "terminal_concurrency": v[28], "terminal_max_session_minutes": v[29] }),
  dimensions: reylo.arrayDimensions,
  key: ["stripe_id"],
  source: "supabase/functions/_backend/triggers/queries/stripe_event/find_plan_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ planName: string }, {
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
  readonly "~standard": findPlanByName.StandardQuery;
};
export declare namespace findPlanByName {
  type Params = { planName: string };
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
 * SELECT mau, storage, build_time_unit
 * FROM public.plans
 * WHERE name = :planName
 * LIMIT 2
 * ```
 */
export const findPlanLimitsByName = reylo.definePostgresQuery({
  sql: "SELECT mau, storage, build_time_unit\nFROM public.plans\nWHERE name = :planName\nLIMIT 2\n",
  params: ["planName"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT mau, storage, build_time_unit\nFROM public.plans\nWHERE name = $1\nLIMIT 2",
  order: ["planName"],
  marks: [[68,70]],
  inputs: {"planName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["mau","int8"],["storage","int8"],["build_time_unit","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "mau": v[0], "storage": v[1], "build_time_unit": v[2] }),
  source: "supabase/functions/_backend/triggers/queries/cron_email/find_plan_limits_by_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ planName: string }, {
  mau: bigint;
  storage: bigint;
  /** Maximum build time in seconds per billing cycle */
  build_time_unit: bigint;
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": findPlanLimitsByName.StandardQuery;
};
export declare namespace findPlanLimitsByName {
  type Params = { planName: string };
  type Row = {
    mau: bigint;
    storage: bigint;
    /** Maximum build time in seconds per billing cycle */
    build_time_unit: bigint;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "mau"; decode(value: string): bigint }, { readonly name: "storage"; decode(value: string): bigint }, { readonly name: "build_time_unit"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.stripe_info
 * WHERE customer_id = :customerId
 * LIMIT 2
 * ```
 */
export const findStripeInfoByCustomerId = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.stripe_info\nWHERE customer_id = :customerId\nLIMIT 2\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.stripe_info\nWHERE customer_id = $1\nLIMIT 2",
  order: ["customerId"],
  marks: [[53,55]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["created_at","timestamptz"],["updated_at","timestamptz"],["subscription_id","text"],["customer_id","text"],["status","text"],["product_id","text"],["trial_at","timestamptz"],["price_id","text"],["is_good_plan","bool"],["plan_usage","int8"],["subscription_anchor_start","timestamptz"],["subscription_anchor_end","timestamptz"],["canceled_at","timestamptz"],["mau_exceeded","bool"],["storage_exceeded","bool"],["bandwidth_exceeded","bool"],["id","int"],["plan_calculated_at","timestamptz"],["build_time_exceeded","bool"],["upgraded_at","timestamptz"],["paid_at","timestamptz"],["customer_country","text"],["last_stripe_event_at","timestamptz"],["past_due_at","timestamptz"],["churn_reason","text"],["is_above_plan","bool"],["extra_mau","int8"],["billing_account","text"],["billing_address","json"],["billing_currency","text"],["terminal_time_exceeded","bool"],["dunning_emails","text[]"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "created_at": v[0], "updated_at": v[1], "subscription_id": v[2], "customer_id": v[3], "status": v[4], "product_id": v[5], "trial_at": v[6], "price_id": v[7], "is_good_plan": v[8], "plan_usage": v[9], "subscription_anchor_start": v[10], "subscription_anchor_end": v[11], "canceled_at": v[12], "mau_exceeded": v[13], "storage_exceeded": v[14], "bandwidth_exceeded": v[15], "id": v[16], "plan_calculated_at": v[17], "build_time_exceeded": v[18], "upgraded_at": v[19], "paid_at": v[20], "customer_country": v[21], "last_stripe_event_at": v[22], "past_due_at": v[23], "churn_reason": v[24], "is_above_plan": v[25], "extra_mau": v[26], "billing_account": v[27], "billing_address": v[28], "billing_currency": v[29], "terminal_time_exceeded": v[30], "dunning_emails": v[31] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/triggers/queries/stripe_event/find_stripe_info_by_customer_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, {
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
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findStripeInfoByCustomerId.StandardQuery;
};
export declare namespace findStripeInfoByCustomerId {
  type Params = { customerId: string };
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

/**
 * ```sql
 * SELECT price_id, product_id
 * FROM public.stripe_info
 * WHERE customer_id = :customerId
 * LIMIT 2
 * ```
 */
export const findStripeInfoPlanIds = reylo.definePostgresQuery({
  sql: "SELECT price_id, product_id\nFROM public.stripe_info\nWHERE customer_id = :customerId\nLIMIT 2\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT price_id, product_id\nFROM public.stripe_info\nWHERE customer_id = $1\nLIMIT 2",
  order: ["customerId"],
  marks: [[72,74]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["price_id","text"],["product_id","text"]],
  row: (v) => ({ "price_id": v[0], "product_id": v[1] }),
  source: "supabase/functions/_backend/triggers/queries/stripe_event/find_stripe_info_plan_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, { price_id: string | null; product_id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findStripeInfoPlanIds.StandardQuery;
};
export declare namespace findStripeInfoPlanIds {
  type Params = { customerId: string };
  type Row = { price_id: string | null; product_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "price_id"; decode(value: string): string }, { readonly name: "product_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT product_id
 * FROM public.stripe_info
 * WHERE customer_id = :customerId
 * LIMIT 2
 * ```
 */
export const findStripeInfoProductId = reylo.definePostgresQuery({
  sql: "SELECT product_id\nFROM public.stripe_info\nWHERE customer_id = :customerId\nLIMIT 2\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT product_id\nFROM public.stripe_info\nWHERE customer_id = $1\nLIMIT 2",
  order: ["customerId"],
  marks: [[62,64]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["product_id","text"]],
  row: (v) => ({ "product_id": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/stripe_event/find_stripe_info_product_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, { product_id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findStripeInfoProductId.StandardQuery;
};
export declare namespace findStripeInfoProductId {
  type Params = { customerId: string };
  type Row = { product_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "product_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT u.id, u.email, u.first_name, u.last_name, u.country, a.raw_user_meta_data->'oppref' AS oppref
 * FROM public.users u
 * LEFT JOIN auth_cf.users a ON a.id = u.id
 * WHERE u.id = :userId
 * LIMIT 2
 * ```
 */
export const findUserForOpenaiFirstPayment = reylo.definePostgresQuery({
  sql: "SELECT u.id, u.email, u.first_name, u.last_name, u.country, a.raw_user_meta_data->'oppref' AS oppref\nFROM public.users u\nLEFT JOIN auth_cf.users a ON a.id = u.id\nWHERE u.id = :userId\nLIMIT 2\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT u.id, u.email, u.first_name, u.last_name, u.country, a.raw_user_meta_data->'oppref' AS oppref\nFROM public.users u\nLEFT JOIN auth_cf.users a ON a.id = u.id\nWHERE u.id = $1\nLIMIT 2",
  order: ["userId"],
  marks: [[175,177]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["email","text"],["first_name","text"],["last_name","text"],["country","text"],["oppref","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "id": v[0], "email": v[1], "first_name": v[2], "last_name": v[3], "country": v[4], "oppref": v[5] }),
  source: "supabase/functions/_backend/triggers/queries/stripe_event/find_user_for_openai_first_payment.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string }, { id: string; email: string; first_name: string | null; last_name: string | null; country: string | null; oppref: Json }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": findUserForOpenaiFirstPayment.StandardQuery;
};
export declare namespace findUserForOpenaiFirstPayment {
  type Params = { userId: string };
  type Row = { id: string; email: string; first_name: string | null; last_name: string | null; country: string | null; oppref: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }, { readonly name: "country"; decode(value: string): string }, { readonly name: "oppref"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT public.finish_app_storage_cleanup_pass(
 *   :appId::text,
 *   :ownerOrg::uuid,
 *   :pass::integer,
 *   :done::boolean,
 *   :requeueDelaySeconds::integer,
 *   :leaseSeconds::integer
 * ) AS msg_id
 * ```
 */
export const finishAppStorageCleanupPass = reylo.definePostgresQuery({
  sql: "SELECT public.finish_app_storage_cleanup_pass(\n  :appId::text,\n  :ownerOrg::uuid,\n  :pass::integer,\n  :done::boolean,\n  :requeueDelaySeconds::integer,\n  :leaseSeconds::integer\n) AS msg_id\n",
  params: ["appId","ownerOrg","pass","done","requeueDelaySeconds","leaseSeconds"],
  cardinality: "one",
  text: "SELECT public.finish_app_storage_cleanup_pass(\n  $1::text,\n  $2::uuid,\n  $3::integer,\n  $4::boolean,\n  $5::integer,\n  $6::integer\n) AS msg_id",
  order: ["appId","ownerOrg","pass","done","requeueDelaySeconds","leaseSeconds"],
  marks: [[49,51],[61,63],[73,75],[88,90],[103,105],[118,120]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"pass":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"done":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"requeueDelaySeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"leaseSeconds":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["msg_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "msg_id": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/on_app_delete/finish_app_storage_cleanup_pass.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; ownerOrg: string; pass: number; done: boolean; requeueDelaySeconds: number; leaseSeconds: number }, { msg_id: bigint | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": finishAppStorageCleanupPass.StandardQuery;
};
export declare namespace finishAppStorageCleanupPass {
  type Params = { appId: string; ownerOrg: string; pass: number; done: boolean; requeueDelaySeconds: number; leaseSeconds: number };
  type Row = { msg_id: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "msg_id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT owner_org
 * FROM public.apps
 * WHERE app_id = :appId
 * ```
 */
export const getAppOwnerOrgByAppId = reylo.definePostgresQuery({
  sql: "SELECT owner_org\nFROM public.apps\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT owner_org\nFROM public.apps\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[49,51]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["owner_org","text"]],
  row: (v) => ({ "owner_org": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/on_version_update/get_app_owner_org_by_app_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppOwnerOrgByAppId.StandardQuery;
};
export declare namespace getAppOwnerOrgByAppId {
  type Params = { appId: string };
  type Row = { owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT checksum
 * FROM public.app_versions
 * WHERE id = :versionId
 * ```
 */
export const getAppVersionChecksumById = reylo.definePostgresQuery({
  sql: "SELECT checksum\nFROM public.app_versions\nWHERE id = :versionId\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  text: "SELECT checksum\nFROM public.app_versions\nWHERE id = $1",
  order: ["versionId"],
  marks: [[52,54]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["checksum","text"]],
  row: (v) => ({ "checksum": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/cron_clear_versions/get_app_version_checksum_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, { checksum: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppVersionChecksumById.StandardQuery;
};
export declare namespace getAppVersionChecksumById {
  type Params = { versionId: number | bigint | string };
  type Row = { checksum: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "checksum"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT manifest
 * FROM public.app_versions
 * WHERE id = :versionId
 * ```
 */
export const getAppVersionManifestById = reylo.definePostgresQuery({
  sql: "SELECT manifest\nFROM public.app_versions\nWHERE id = :versionId\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  text: "SELECT manifest\nFROM public.app_versions\nWHERE id = $1",
  order: ["versionId"],
  marks: [[52,54]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["manifest","(\"public.manifest_entry\",[\"file_name\",\"text\"],[\"s3_path\",\"text\"],[\"file_hash\",\"text\"])[]"]],
  postgresTypes: reylo.postgresTypes,
  row: (v) => ({ "manifest": v[0] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/triggers/queries/on_version_update/get_app_version_manifest_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, { manifest: ({ file_name: string | null; s3_path: string | null; file_hash: string | null } | null)[] | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppVersionManifestById.StandardQuery;
};
export declare namespace getAppVersionManifestById {
  type Params = { versionId: number | bigint | string };
  type Row = { manifest: ({ file_name: string | null; s3_path: string | null; file_hash: string | null } | null)[] | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "manifest"; decode(value: string): ({ file_name: string | null; s3_path: string | null; file_hash: string | null } | null)[] }] } }
}

/**
 * ```sql
 * SELECT size
 * FROM public.app_versions_meta
 * WHERE id = :versionId
 * ```
 */
export const getAppVersionMetaSizeById = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/on_version_update/get_app_version_meta_size_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, { size: bigint }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppVersionMetaSizeById.StandardQuery;
};
export declare namespace getAppVersionMetaSizeById {
  type Params = { versionId: number | bigint | string };
  type Row = { size: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "size"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT name, owner_org
 * FROM public.app_versions
 * WHERE id = :versionId
 * ```
 */
export const getAppVersionNameAndOwnerById = reylo.definePostgresQuery({
  sql: "SELECT name, owner_org\nFROM public.app_versions\nWHERE id = :versionId\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  text: "SELECT name, owner_org\nFROM public.app_versions\nWHERE id = $1",
  order: ["versionId"],
  marks: [[59,61]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["name","text"],["owner_org","text"]],
  row: (v) => ({ "name": v[0], "owner_org": v[1] }),
  source: "supabase/functions/_backend/triggers/queries/on_deploy_history_create/get_app_version_name_and_owner_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, { name: string; owner_org: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getAppVersionNameAndOwnerById.StandardQuery;
};
export declare namespace getAppVersionNameAndOwnerById {
  type Params = { versionId: number | bigint | string };
  type Row = { name: string; owner_org: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public
 * FROM public.channels
 * WHERE id = :channelId
 * ```
 */
export const getChannelPublicById = reylo.definePostgresQuery({
  sql: "SELECT public\nFROM public.channels\nWHERE id = :channelId\n",
  params: ["channelId"],
  cardinality: "maybeOne",
  text: "SELECT public\nFROM public.channels\nWHERE id = $1",
  order: ["channelId"],
  marks: [[46,48]],
  inputs: {"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["public","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "public": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/on_deploy_history_create/get_channel_public_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ channelId: number | bigint | string }, { public: boolean }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getChannelPublicById.StandardQuery;
};
export declare namespace getChannelPublicById {
  type Params = { channelId: number | bigint | string };
  type Row = { public: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "public"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT id, name, native_packages
 * FROM public.app_versions
 * WHERE id = :versionId
 * ```
 */
export const getCompatibilityBundleById = reylo.definePostgresQuery({
  sql: "SELECT id, name, native_packages\nFROM public.app_versions\nWHERE id = :versionId\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  text: "SELECT id, name, native_packages\nFROM public.app_versions\nWHERE id = $1",
  order: ["versionId"],
  marks: [[69,71]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["name","text"],["native_packages","json[]"]],
  readers: { int8: reylo.readInt8, json: reylo.readJson },
  row: (v) => ({ "id": v[0], "name": v[1], "native_packages": v[2] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/triggers/queries/on_channel_update/get_compatibility_bundle_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, { id: bigint; name: string; native_packages: Json[] | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getCompatibilityBundleById.StandardQuery;
};
export declare namespace getCompatibilityBundleById {
  type Params = { versionId: number | bigint | string };
  type Row = { id: bigint; name: string; native_packages: Json[] | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "native_packages"; decode(value: string): Json[] }] } }
}

/**
 * ```sql
 * SELECT id, app_id, public, ios, android, electron, updated_at, created_at
 * FROM public.channels
 * WHERE id = :channelId
 * ```
 */
export const getCurrentChannelById = reylo.definePostgresQuery({
  sql: "SELECT id, app_id, public, ios, android, electron, updated_at, created_at\nFROM public.channels\nWHERE id = :channelId\n",
  params: ["channelId"],
  cardinality: "maybeOne",
  text: "SELECT id, app_id, public, ios, android, electron, updated_at, created_at\nFROM public.channels\nWHERE id = $1",
  order: ["channelId"],
  marks: [[106,108]],
  inputs: {"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["app_id","text"],["public","bool"],["ios","bool"],["android","bool"],["electron","bool"],["updated_at","timestamptz"],["created_at","timestamptz"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "app_id": v[1], "public": v[2], "ios": v[3], "android": v[4], "electron": v[5], "updated_at": v[6], "created_at": v[7] }),
  source: "supabase/functions/_backend/triggers/queries/on_channel_update/get_current_channel_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ channelId: number | bigint | string }, { id: bigint; app_id: string; public: boolean; ios: boolean; android: boolean; electron: boolean; updated_at: string; created_at: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getCurrentChannelById.StandardQuery;
};
export declare namespace getCurrentChannelById {
  type Params = { channelId: number | bigint | string };
  type Row = { id: bigint; app_id: string; public: boolean; ios: boolean; android: boolean; electron: boolean; updated_at: string; created_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "public"; decode(value: string): boolean }, { readonly name: "ios"; decode(value: string): boolean }, { readonly name: "android"; decode(value: string): boolean }, { readonly name: "electron"; decode(value: string): boolean }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.get_cycle_info_org(orgid => :orgId)
 * ```
 */
export const getCycleInfoOrg = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/shared/get_cycle_info_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { subscription_anchor_start: string | null; subscription_anchor_end: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getCycleInfoOrg.StandardQuery;
};
export declare namespace getCycleInfoOrg {
  type Params = { orgId: string };
  type Row = { subscription_anchor_start: string | null; subscription_anchor_end: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "subscription_anchor_start"; decode(value: string): string }, { readonly name: "subscription_anchor_end"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   delta_file.id,
 *   delta_file.file_size,
 *   CASE
 *     WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text
 *     ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name
 *   END AS s3_path
 * FROM public.delta_files AS delta_file
 * LEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id
 * WHERE delta_file.id = ANY(:ids::bigint[])
 * ```
 */
export const getDeltaFileSizeAndPath = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/on_manifest_create/get_delta_file_size_and_path.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ ids: (number | bigint | string)[] }, { id: bigint; file_size: bigint; s3_path: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getDeltaFileSizeAndPath.StandardQuery;
};
export declare namespace getDeltaFileSizeAndPath {
  type Params = { ids: (number | bigint | string)[] };
  type Row = { id: bigint; file_size: bigint; s3_path: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "file_size"; decode(value: string): bigint }, { readonly name: "s3_path"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :orgId::uuid AS org_id, :startDate::date AS start_date
 * )
 * SELECT
 *   metrics.mau,
 *   metrics.bandwidth,
 *   metrics.build_time_unit,
 *   public.get_org_storage_billable_bytes(p_org_id => input.org_id, p_start_date => input.start_date, p_end_date => :endExclusiveDate::date) AS storage
 * FROM input
 * CROSS JOIN LATERAL public.get_total_metrics(org_id => input.org_id, start_date => input.start_date, end_date => :endInclusiveDate::date) AS metrics
 * ```
 */
export const getOrgBillingPeriodMetrics = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/cron_email/get_org_billing_period_metrics.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; startDate: string; endExclusiveDate: string; endInclusiveDate: string }, { mau: bigint | null; bandwidth: bigint | null; build_time_unit: bigint | null; storage: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgBillingPeriodMetrics.StandardQuery;
};
export declare namespace getOrgBillingPeriodMetrics {
  type Params = { orgId: string; startDate: string; endExclusiveDate: string; endInclusiveDate: string };
  type Row = { mau: bigint | null; bandwidth: bigint | null; build_time_unit: bigint | null; storage: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "mau"; decode(value: string): bigint }, { readonly name: "bandwidth"; decode(value: string): bigint }, { readonly name: "build_time_unit"; decode(value: string): bigint }, { readonly name: "storage"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.orgs
 * WHERE id = :orgId
 * ```
 */
export const getOrgById = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.orgs\nWHERE id = :orgId\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT *\nFROM public.orgs\nWHERE id = $1",
  order: ["orgId"],
  marks: [[37,39]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["created_by","text"],["created_at","timestamptz"],["updated_at","timestamptz"],["logo","text"],["name","text"],["management_email","text"],["customer_id","text"],["stats_updated_at","timestamp"],["last_stats_updated_at","timestamp"],["enforcing_2fa","bool"],["email_preferences","json"],["password_policy_config","json"],["enforce_hashed_api_keys","bool"],["require_apikey_expiration","bool"],["max_apikey_expiration_days","int"],["enforce_encrypted_bundles","bool"],["required_encryption_key","text"],["has_usage_credits","bool"],["website","text"],["stats_refresh_requested_at","timestamp"],["onboarding","json"],["auto_top_up_enabled","bool"],["auto_top_up_threshold","decimal"],["auto_top_up_last_attempt_at","timestamptz"],["support_channel_type","text"],["support_channel_url","text"],["support_channel_set_at","timestamptz"],["auto_top_up_monthly_limit","decimal"],["signup_plugin","text"],["default_channels_enabled","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, json: reylo.readJson, timestamp: reylo.readTimestamp, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "created_by": v[1], "created_at": v[2], "updated_at": v[3], "logo": v[4], "name": v[5], "management_email": v[6], "customer_id": v[7], "stats_updated_at": v[8], "last_stats_updated_at": v[9], "enforcing_2fa": v[10], "email_preferences": v[11], "password_policy_config": v[12], "enforce_hashed_api_keys": v[13], "require_apikey_expiration": v[14], "max_apikey_expiration_days": v[15], "enforce_encrypted_bundles": v[16], "required_encryption_key": v[17], "has_usage_credits": v[18], "website": v[19], "stats_refresh_requested_at": v[20], "onboarding": v[21], "auto_top_up_enabled": v[22], "auto_top_up_threshold": v[23], "auto_top_up_last_attempt_at": v[24], "support_channel_type": v[25], "support_channel_url": v[26], "support_channel_set_at": v[27], "auto_top_up_monthly_limit": v[28], "signup_plugin": v[29], "default_channels_enabled": v[30] }),
  source: "supabase/functions/_backend/triggers/queries/on_organization_create/get_org_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, {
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
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgById.StandardQuery;
};
export declare namespace getOrgById {
  type Params = { orgId: string };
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
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "created_by"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "updated_at"; decode(value: string): string }, { readonly name: "logo"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "management_email"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "stats_updated_at"; decode(value: string): string }, { readonly name: "last_stats_updated_at"; decode(value: string): string }, { readonly name: "enforcing_2fa"; decode(value: string): boolean }, { readonly name: "email_preferences"; decode(value: string): Json }, { readonly name: "password_policy_config"; decode(value: string): Record<string, Json> }, { readonly name: "enforce_hashed_api_keys"; decode(value: string): boolean }, { readonly name: "require_apikey_expiration"; decode(value: string): boolean }, { readonly name: "max_apikey_expiration_days"; decode(value: string): number }, { readonly name: "enforce_encrypted_bundles"; decode(value: string): boolean }, { readonly name: "required_encryption_key"; decode(value: string): string }, { readonly name: "has_usage_credits"; decode(value: string): boolean }, { readonly name: "website"; decode(value: string): string }, { readonly name: "stats_refresh_requested_at"; decode(value: string): string }, { readonly name: "onboarding"; decode(value: string): Json }, { readonly name: "auto_top_up_enabled"; decode(value: string): boolean }, { readonly name: "auto_top_up_threshold"; decode(value: string): string }, { readonly name: "auto_top_up_last_attempt_at"; decode(value: string): string }, { readonly name: "support_channel_type"; decode(value: string): "slack" | "discord" | "teams" }, { readonly name: "support_channel_url"; decode(value: string): string }, { readonly name: "support_channel_set_at"; decode(value: string): string }, { readonly name: "auto_top_up_monthly_limit"; decode(value: string): string }, { readonly name: "signup_plugin"; decode(value: string): string }, { readonly name: "default_channels_enabled"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT public.get_org_credits_used_in_period(
 *   p_org_id => :orgId,
 *   p_start => :startTs::timestamptz,
 *   p_end => :endTs::timestamptz
 * ) AS credits
 * ```
 */
export const getOrgCreditsUsedInPeriod = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/cron_email/get_org_credits_used_in_period.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; startTs: string; endTs: string }, { credits: string }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgCreditsUsedInPeriod.StandardQuery;
};
export declare namespace getOrgCreditsUsedInPeriod {
  type Params = { orgId: string; startTs: string; endTs: string };
  type Row = { credits: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "credits"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, name
 * FROM public.orgs
 * WHERE id = :orgId
 * ```
 */
export const getOrgIdAndName = reylo.definePostgresQuery({
  sql: "SELECT id, name\nFROM public.orgs\nWHERE id = :orgId\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT id, name\nFROM public.orgs\nWHERE id = $1",
  order: ["orgId"],
  marks: [[44,46]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["name","text"]],
  row: (v) => ({ "id": v[0], "name": v[1] }),
  source: "supabase/functions/_backend/triggers/queries/cron_email/get_org_id_and_name.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, { id: string; name: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getOrgIdAndName.StandardQuery;
};
export declare namespace getOrgIdAndName {
  type Params = { orgId: string };
  type Row = { id: string; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT name, website, onboarding
 * FROM public.orgs
 * WHERE id = :orgId
 * ```
 */
export const getOrgOnboardingById = reylo.definePostgresQuery({
  sql: "SELECT name, website, onboarding\nFROM public.orgs\nWHERE id = :orgId\n",
  params: ["orgId"],
  cardinality: "maybeOne",
  text: "SELECT name, website, onboarding\nFROM public.orgs\nWHERE id = $1",
  order: ["orgId"],
  marks: [[61,63]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["name","text"],["website","text"],["onboarding","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "name": v[0], "website": v[1], "onboarding": v[2] }),
  source: "supabase/functions/_backend/triggers/queries/on_app_create/get_org_onboarding_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, {
  name: string;
  website: string | null;
  /** Onboarding answers (extensible JSONB). Currently: {"intent": unknown|ota|builder|both|exploring|publish, "starting_out": boolean, "development_environment": hosted_builder|ai_assistant|hand_coded|other|local_project|exploring|skipped}. Used for segmentation and to tailor the org experience. */
  onboarding: Json;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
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

/**
 * ```sql
 * SELECT av.id, av.app_id, av.deleted, vf.app_version_id IS NOT NULL AS has_version_files
 * FROM public.app_versions av
 * LEFT JOIN public.version_files vf ON vf.app_version_id = av.id
 * WHERE av.id = :versionId::bigint
 * ```
 */
export const getPluginStateManifestVersion = reylo.definePostgresQuery({
  sql: "SELECT av.id, av.app_id, av.deleted, vf.app_version_id IS NOT NULL AS has_version_files\nFROM public.app_versions av\nLEFT JOIN public.version_files vf ON vf.app_version_id = av.id\nWHERE av.id = :versionId::bigint\n",
  params: ["versionId"],
  cardinality: "maybeOne",
  text: "SELECT av.id, av.app_id, av.deleted, vf.app_version_id IS NOT NULL AS has_version_files\nFROM public.app_versions av\nLEFT JOIN public.version_files vf ON vf.app_version_id = av.id\nWHERE av.id = $1::bigint",
  order: ["versionId"],
  marks: [[193,195]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["app_id","text"],["deleted","bool"],["has_version_files","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "app_id": v[1], "deleted": v[2], "has_version_files": v[3] }),
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/get_plugin_state_manifest_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, { id: bigint; app_id: string; deleted: boolean; has_version_files: boolean }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getPluginStateManifestVersion.StandardQuery;
};
export declare namespace getPluginStateManifestVersion {
  type Params = { versionId: number | bigint | string };
  type Row = { id: bigint; app_id: string; deleted: boolean; has_version_files: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }, { readonly name: "has_version_files"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT serving_regions, serving_region_mode
 * FROM public.apps
 * WHERE app_id = :appId
 * ```
 */
export const getPluginStateServingRegions = reylo.definePostgresQuery({
  sql: "SELECT serving_regions, serving_region_mode\nFROM public.apps\nWHERE app_id = :appId\n",
  params: ["appId"],
  cardinality: "maybeOne",
  text: "SELECT serving_regions, serving_region_mode\nFROM public.apps\nWHERE app_id = $1",
  order: ["appId"],
  marks: [[76,78]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["serving_regions","text[]"],["serving_region_mode","text"]],
  row: (v) => ({ "serving_regions": v[0], "serving_region_mode": v[1] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/get_plugin_state_serving_regions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, {
  /** Requested regional plugin metadata reads. Activated by strongly consistent serving-policy publication. Does not restrict global replication or bundle storage. */
  serving_regions: (string | null)[];
  /** route accepts all ingress regions; block rejects trusted ingress outside serving_regions. Requested settings remain pending until published. */
  serving_region_mode: "route" | "block";
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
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

/**
 * ```sql
 * SELECT *
 * FROM public.usage_credit_transactions
 * WHERE id = :id
 * ```
 */
export const getUsageCreditTransactionById = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/credit_usage_posthog/get_usage_credit_transaction_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ id: number | bigint | string }, { id: bigint; org_id: string; grant_id: string | null; transaction_type: "grant" | "purchase" | "manual_grant" | "deduction" | "expiry" | "refund"; amount: string; balance_after: string | null; occurred_at: string; description: string | null; source_ref: Json }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUsageCreditTransactionById.StandardQuery;
};
export declare namespace getUsageCreditTransactionById {
  type Params = { id: number | bigint | string };
  type Row = { id: bigint; org_id: string; grant_id: string | null; transaction_type: "grant" | "purchase" | "manual_grant" | "deduction" | "expiry" | "refund"; amount: string; balance_after: string | null; occurred_at: string; description: string | null; source_ref: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "grant_id"; decode(value: string): string }, { readonly name: "transaction_type"; decode(value: string): "grant" | "purchase" | "manual_grant" | "deduction" | "expiry" | "refund" }, { readonly name: "amount"; decode(value: string): string }, { readonly name: "balance_after"; decode(value: string): string }, { readonly name: "occurred_at"; decode(value: string): string }, { readonly name: "description"; decode(value: string): string }, { readonly name: "source_ref"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.usage_overage_events
 * WHERE id = :id
 * ```
 */
export const getUsageOverageEventById = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/credit_usage_posthog/get_usage_overage_event_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ id: string }, { id: string; org_id: string; metric: "mau" | "bandwidth" | "storage" | "build_time" | "terminal_time"; overage_amount: string; credits_estimated: string; credits_debited: string; credit_step_id: bigint | null; billing_cycle_start: string | null; billing_cycle_end: string | null; created_at: string; details: Json }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getUsageOverageEventById.StandardQuery;
};
export declare namespace getUsageOverageEventById {
  type Params = { id: string };
  type Row = { id: string; org_id: string; metric: "mau" | "bandwidth" | "storage" | "build_time" | "terminal_time"; overage_amount: string; credits_estimated: string; credits_debited: string; credit_step_id: bigint | null; billing_cycle_start: string | null; billing_cycle_end: string | null; created_at: string; details: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "metric"; decode(value: string): "mau" | "bandwidth" | "storage" | "build_time" | "terminal_time" }, { readonly name: "overage_amount"; decode(value: string): string }, { readonly name: "credits_estimated"; decode(value: string): string }, { readonly name: "credits_debited"; decode(value: string): string }, { readonly name: "credit_step_id"; decode(value: string): bigint }, { readonly name: "billing_cycle_start"; decode(value: string): string }, { readonly name: "billing_cycle_end"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }, { readonly name: "details"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT email
 * FROM public.users
 * WHERE id = :userId
 * ```
 */
export const getUserEmailById = reylo.definePostgresQuery({
  sql: "SELECT email\nFROM public.users\nWHERE id = :userId\n",
  params: ["userId"],
  cardinality: "maybeOne",
  text: "SELECT email\nFROM public.users\nWHERE id = $1",
  order: ["userId"],
  marks: [[42,44]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["email","text"]],
  row: (v) => ({ "email": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/shared/get_user_email_by_id.sql",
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
 * SELECT
 *   COALESCE(SUM(install), 0) AS all_updates,
 *   COALESCE(SUM(fail), 0) AS failed_updates,
 *   COALESCE(SUM(get), 0) AS update_checks
 * FROM public.daily_version
 * WHERE app_id = :appId AND date >= :startDate::date AND date < :endDate::date
 * ```
 */
export const getWeeklyInstallStats = reylo.definePostgresQuery({
  sql: "SELECT\n  COALESCE(SUM(install), 0) AS all_updates,\n  COALESCE(SUM(fail), 0) AS failed_updates,\n  COALESCE(SUM(get), 0) AS update_checks\nFROM public.daily_version\nWHERE app_id = :appId AND date >= :startDate::date AND date < :endDate::date\n",
  params: ["appId","startDate","endDate"],
  cardinality: "one",
  readOnly: true,
  text: "SELECT\n  COALESCE(SUM(install), 0) AS all_updates,\n  COALESCE(SUM(fail), 0) AS failed_updates,\n  COALESCE(SUM(get), 0) AS update_checks\nFROM public.daily_version\nWHERE app_id = $1 AND date >= $2::date AND date < $3::date",
  order: ["appId","startDate","endDate"],
  marks: [[177,179],[192,194],[212,214]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false}},
  columns: [["all_updates","decimal"],["failed_updates","decimal"],["update_checks","decimal"]],
  row: (v) => ({ "all_updates": v[0], "failed_updates": v[1], "update_checks": v[2] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/cron_email/get_weekly_install_stats.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; startDate: string; endDate: string }, { all_updates: string; failed_updates: string; update_checks: string }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": getWeeklyInstallStats.StandardQuery;
};
export declare namespace getWeeklyInstallStats {
  type Params = { appId: string; startDate: string; endDate: string };
  type Row = { all_updates: string; failed_updates: string; update_checks: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "all_updates"; decode(value: string): string }, { readonly name: "failed_updates"; decode(value: string): string }, { readonly name: "update_checks"; decode(value: string): string }] } }
}

/**
 * ```sql
 * INSERT INTO public.org_stats_refresh_state (org_id)
 * VALUES (:orgId::uuid)
 * ON CONFLICT (org_id) DO NOTHING
 * ```
 */
export const insertOrgStatsRefreshState = reylo.definePostgresQuery({
  sql: "INSERT INTO public.org_stats_refresh_state (org_id)\nVALUES (:orgId::uuid)\nON CONFLICT (org_id) DO NOTHING\n",
  params: ["orgId"],
  cardinality: "none",
  text: "INSERT INTO public.org_stats_refresh_state (org_id)\nVALUES ($1::uuid)\nON CONFLICT (org_id) DO NOTHING",
  order: ["orgId"],
  marks: [[60,62]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/stripe_event/insert_org_stats_refresh_state.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "org_id"; table: "org_stats_refresh_state" };
  "23503": { constraint: "org_stats_refresh_state_org_id_fkey"; table: "org_stats_refresh_state" | "orgs" };
  "23505": { constraint: "org_stats_refresh_state_pkey"; table: "org_stats_refresh_state" };
  "23514": { table: "org_stats_refresh_state" };
}>> & {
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

/**
 * ```sql
 * INSERT INTO public.processed_stripe_events (
 *   event_id,
 *   customer_id,
 *   date_id
 * )
 * VALUES (:eventId, :customerId, :dateId)
 * ON CONFLICT (event_id) DO NOTHING
 * RETURNING 1 AS ok
 * ```
 */
export const insertProcessedStripeEvent = reylo.definePostgresQuery({
  sql: "INSERT INTO public.processed_stripe_events (\n  event_id,\n  customer_id,\n  date_id\n)\nVALUES (:eventId, :customerId, :dateId)\nON CONFLICT (event_id) DO NOTHING\nRETURNING 1 AS ok\n",
  params: ["eventId","customerId","dateId"],
  cardinality: "maybeOne",
  text: "INSERT INTO public.processed_stripe_events (\n  event_id,\n  customer_id,\n  date_id\n)\nVALUES ($1, $2, $3)\nON CONFLICT (event_id) DO NOTHING\nRETURNING 1 AS ok",
  order: ["eventId","customerId","dateId"],
  marks: [[92,94],[96,98],[100,102]],
  inputs: {"eventId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"dateId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["ok","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "ok": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/stripe_event/insert_processed_stripe_event.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ eventId: string; customerId: string; dateId: string }, { ok: 1 }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "created_at" | "customer_id" | "date_id" | "event_id"; table: "processed_stripe_events" };
  "23505": { constraint: "processed_stripe_events_pkey"; table: "processed_stripe_events" };
  "23514": { table: "processed_stripe_events" };
}>> & {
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

/**
 * ```sql
 * SELECT *
 * FROM public.plans
 * ```
 */
export const listAllBillingPlans = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/stripe_event/list_all_billing_plans.sql",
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
  readonly "~standard": listAllBillingPlans.StandardQuery;
};
export declare namespace listAllBillingPlans {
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
 * SELECT app_id, build_timeout_seconds, build_timeout_updated_at
 * FROM public.apps
 * WHERE app_id = ANY(:appIds::varchar[])
 * ```
 */
export const listAppBuildTimeouts = reylo.definePostgresQuery({
  sql: "SELECT app_id, build_timeout_seconds, build_timeout_updated_at\nFROM public.apps\nWHERE app_id = ANY(:appIds::varchar[])\n",
  params: ["appIds"],
  cardinality: "many",
  text: "SELECT app_id, build_timeout_seconds, build_timeout_updated_at\nFROM public.apps\nWHERE app_id = ANY($1::varchar[])",
  order: ["appIds"],
  marks: [[99,101]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["build_timeout_seconds","int8"],["build_timeout_updated_at","timestamptz"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "app_id": v[0], "build_timeout_seconds": v[1], "build_timeout_updated_at": v[2] }),
  key: ["app_id"],
  source: "supabase/functions/_backend/triggers/queries/cron_reconcile_build_status/list_app_build_timeouts.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appIds: string[] }, {
  app_id: string;
  /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
  build_timeout_seconds: bigint;
  /** Timestamp when the native cloud build timeout setting last changed. */
  build_timeout_updated_at: string;
}, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listAppBuildTimeouts.StandardQuery;
};
export declare namespace listAppBuildTimeouts {
  type Params = { appIds: string[] };
  type Row = {
    app_id: string;
    /** Maximum native cloud build runtime in seconds before the job is cancelled and billable time is capped. */
    build_timeout_seconds: bigint;
    /** Timestamp when the native cloud build timeout setting last changed. */
    build_timeout_updated_at: string;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "build_timeout_seconds"; decode(value: string): bigint }, { readonly name: "build_timeout_updated_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, name
 * FROM public.app_versions
 * WHERE app_id = :appId AND id = ANY(:versionIds::bigint[])
 * ```
 */
export const listAppVersionsByIds = reylo.definePostgresQuery({
  sql: "SELECT id, name\nFROM public.app_versions\nWHERE app_id = :appId AND id = ANY(:versionIds::bigint[])\n",
  params: ["appId","versionIds"],
  cardinality: "many",
  text: "SELECT id, name\nFROM public.app_versions\nWHERE app_id = $1 AND id = ANY($2::bigint[])",
  order: ["appId","versionIds"],
  marks: [[56,58],[72,74]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [["id","int8"],["name","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  key: ["id"],
  source: "supabase/functions/_backend/triggers/queries/cron_stat_app/list_app_versions_by_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionIds: (number | bigint | string)[] }, { id: bigint; name: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listAppVersionsByIds.StandardQuery;
};
export declare namespace listAppVersionsByIds {
  type Params = { appId: string; versionIds: (number | bigint | string)[] };
  type Row = { id: bigint; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, name
 * FROM public.app_versions
 * WHERE app_id = :appId AND name = ANY(:versionNames::varchar[])
 * ```
 */
export const listAppVersionsByNames = reylo.definePostgresQuery({
  sql: "SELECT id, name\nFROM public.app_versions\nWHERE app_id = :appId AND name = ANY(:versionNames::varchar[])\n",
  params: ["appId","versionNames"],
  cardinality: "many",
  text: "SELECT id, name\nFROM public.app_versions\nWHERE app_id = $1 AND name = ANY($2::varchar[])",
  order: ["appId","versionNames"],
  marks: [[56,58],[74,76]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionNames":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["id","int8"],["name","text"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "name": v[1] }),
  key: ["id"],
  source: "supabase/functions/_backend/triggers/queries/cron_stat_app/list_app_versions_by_names.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionNames: string[] }, { id: bigint; name: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listAppVersionsByNames.StandardQuery;
};
export declare namespace listAppVersionsByNames {
  type Params = { appId: string; versionNames: string[] };
  type Row = { id: bigint; name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   ch.id,
 *   ch.name,
 *   ch.app_id,
 *   ch.owner_org,
 *   ch.rollout_version,
 *   ch.auto_pause_enabled,
 *   ch.auto_pause_window_minutes,
 *   ch.auto_pause_failure_rate_bps,
 *   ch.auto_pause_confidence,
 *   ch.auto_pause_min_attempts,
 *   ch.auto_pause_min_failures,
 *   ch.auto_pause_action,
 *   ch.auto_pause_cooldown_minutes,
 *   ch.auto_pause_last_checked_at,
 *   ch.auto_pause_last_triggered_at,
 *   ch.rollout_paused_at,
 *   (SELECT json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_version_info
 * FROM public.channels ch
 * LEFT JOIN public.channel_auto_pause_attempts attempt ON attempt.channel_id = ch.id
 * WHERE ch.rollout_enabled = true
 *   AND ch.auto_pause_enabled = true
 *   AND ch.rollout_percentage_bps > 0
 *   AND ch.rollout_version IS NOT NULL
 *   AND ch.rollout_paused_at IS NULL
 * ORDER BY GREATEST(ch.auto_pause_last_checked_at, attempt.failed_at) ASC NULLS FIRST, ch.id ASC
 * LIMIT :limit
 * ```
 *
 * Postgres reads every row of channels: no index serves its filter rollout_enabled AND auto_pause_enabled AND (rollout_paused_at IS NULL) AND (rollout_percentage_bps > 0).
 */
export const listAutoPauseChannels = reylo.definePostgresQuery({
  sql: "SELECT\n  ch.id,\n  ch.name,\n  ch.app_id,\n  ch.owner_org,\n  ch.rollout_version,\n  ch.auto_pause_enabled,\n  ch.auto_pause_window_minutes,\n  ch.auto_pause_failure_rate_bps,\n  ch.auto_pause_confidence,\n  ch.auto_pause_min_attempts,\n  ch.auto_pause_min_failures,\n  ch.auto_pause_action,\n  ch.auto_pause_cooldown_minutes,\n  ch.auto_pause_last_checked_at,\n  ch.auto_pause_last_triggered_at,\n  ch.rollout_paused_at,\n  (SELECT json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_version_info\nFROM public.channels ch\nLEFT JOIN public.channel_auto_pause_attempts attempt ON attempt.channel_id = ch.id\nWHERE ch.rollout_enabled = true\n  AND ch.auto_pause_enabled = true\n  AND ch.rollout_percentage_bps > 0\n  AND ch.rollout_version IS NOT NULL\n  AND ch.rollout_paused_at IS NULL\nORDER BY GREATEST(ch.auto_pause_last_checked_at, attempt.failed_at) ASC NULLS FIRST, ch.id ASC\nLIMIT :limit\n",
  params: ["limit"],
  cardinality: "many",
  text: "SELECT\n  ch.id,\n  ch.name,\n  ch.app_id,\n  ch.owner_org,\n  ch.rollout_version,\n  ch.auto_pause_enabled,\n  ch.auto_pause_window_minutes,\n  ch.auto_pause_failure_rate_bps,\n  ch.auto_pause_confidence,\n  ch.auto_pause_min_attempts,\n  ch.auto_pause_min_failures,\n  ch.auto_pause_action,\n  ch.auto_pause_cooldown_minutes,\n  ch.auto_pause_last_checked_at,\n  ch.auto_pause_last_triggered_at,\n  ch.rollout_paused_at,\n  (SELECT json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_version_info\nFROM public.channels ch\nLEFT JOIN public.channel_auto_pause_attempts attempt ON attempt.channel_id = ch.id\nWHERE ch.rollout_enabled = true\n  AND ch.auto_pause_enabled = true\n  AND ch.rollout_percentage_bps > 0\n  AND ch.rollout_version IS NOT NULL\n  AND ch.rollout_paused_at IS NULL\nORDER BY GREATEST(ch.auto_pause_last_checked_at, attempt.failed_at) ASC NULLS FIRST, ch.id ASC\nLIMIT $1",
  order: ["limit"],
  marks: [[921,923]],
  inputs: {"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["name","text"],["app_id","text"],["owner_org","text"],["rollout_version","int8"],["auto_pause_enabled","bool"],["auto_pause_window_minutes","int"],["auto_pause_failure_rate_bps","int"],["auto_pause_confidence","decimal"],["auto_pause_min_attempts","int"],["auto_pause_min_failures","int"],["auto_pause_action","text"],["auto_pause_cooldown_minutes","int"],["auto_pause_last_checked_at","timestamptz"],["auto_pause_last_triggered_at","timestamptz"],["rollout_paused_at","timestamptz"],["rollout_version_info","json"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "name": v[1], "app_id": v[2], "owner_org": v[3], "rollout_version": v[4], "auto_pause_enabled": v[5], "auto_pause_window_minutes": v[6], "auto_pause_failure_rate_bps": v[7], "auto_pause_confidence": v[8], "auto_pause_min_attempts": v[9], "auto_pause_min_failures": v[10], "auto_pause_action": v[11], "auto_pause_cooldown_minutes": v[12], "auto_pause_last_checked_at": v[13], "auto_pause_last_triggered_at": v[14], "rollout_paused_at": v[15], "rollout_version_info": v[16] }),
  key: ["id"],
  ordered: true,
  source: "supabase/functions/_backend/triggers/queries/cron_rollout_auto_pause/list_auto_pause_channels.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ limit: number | bigint | string }, { id: bigint; name: string; app_id: string; owner_org: string; rollout_version: bigint; auto_pause_enabled: boolean; auto_pause_window_minutes: number; auto_pause_failure_rate_bps: number | null; auto_pause_confidence: string; auto_pause_min_attempts: number | null; auto_pause_min_failures: number | null; auto_pause_action: "pause" | "rollback" | "notify"; auto_pause_cooldown_minutes: number; auto_pause_last_checked_at: string | null; auto_pause_last_triggered_at: string | null; rollout_paused_at: string | null; rollout_version_info: { name: string } | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listAutoPauseChannels.StandardQuery;
};
export declare namespace listAutoPauseChannels {
  type Params = { limit: number | bigint | string };
  type Row = { id: bigint; name: string; app_id: string; owner_org: string; rollout_version: bigint; auto_pause_enabled: boolean; auto_pause_window_minutes: number; auto_pause_failure_rate_bps: number | null; auto_pause_confidence: string; auto_pause_min_attempts: number | null; auto_pause_min_failures: number | null; auto_pause_action: "pause" | "rollback" | "notify"; auto_pause_cooldown_minutes: number; auto_pause_last_checked_at: string | null; auto_pause_last_triggered_at: string | null; rollout_paused_at: string | null; rollout_version_info: { name: string } | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "name"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "rollout_version"; decode(value: string): bigint }, { readonly name: "auto_pause_enabled"; decode(value: string): boolean }, { readonly name: "auto_pause_window_minutes"; decode(value: string): number }, { readonly name: "auto_pause_failure_rate_bps"; decode(value: string): number }, { readonly name: "auto_pause_confidence"; decode(value: string): string }, { readonly name: "auto_pause_min_attempts"; decode(value: string): number }, { readonly name: "auto_pause_min_failures"; decode(value: string): number }, { readonly name: "auto_pause_action"; decode(value: string): "pause" | "rollback" | "notify" }, { readonly name: "auto_pause_cooldown_minutes"; decode(value: string): number }, { readonly name: "auto_pause_last_checked_at"; decode(value: string): string }, { readonly name: "auto_pause_last_triggered_at"; decode(value: string): string }, { readonly name: "rollout_paused_at"; decode(value: string): string }, { readonly name: "rollout_version_info"; decode(value: string): { name: string } }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT id
 * FROM public.channels
 * WHERE version = :versionId
 * ```
 */
export const listChannelsByVersion = reylo.definePostgresQuery({
  sql: "SELECT id\nFROM public.channels\nWHERE version = :versionId\n",
  params: ["versionId"],
  cardinality: "many",
  text: "SELECT id\nFROM public.channels\nWHERE version = $1",
  order: ["versionId"],
  marks: [[47,49]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0] }),
  key: ["id"],
  source: "supabase/functions/_backend/triggers/queries/cron_clear_versions/list_channels_by_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, { id: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listChannelsByVersion.StandardQuery;
};
export declare namespace listChannelsByVersion {
  type Params = { versionId: number | bigint | string };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT rb.org_id, rb.expires_at
 * FROM public.role_bindings rb
 * JOIN public.roles r ON r.id = rb.role_id
 * WHERE rb.principal_type = 'user' AND rb.principal_id = :userId AND rb.scope_type = 'org' AND r.name = ANY(:roleNames::text[])
 * ```
 */
export const listDirectRbacSuperAdminBindings = reylo.definePostgresQuery({
  sql: "SELECT rb.org_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'user' AND rb.principal_id = :userId AND rb.scope_type = 'org' AND r.name = ANY(:roleNames::text[])\n",
  params: ["userId","roleNames"],
  cardinality: "many",
  text: "SELECT rb.org_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'user' AND rb.principal_id = $1 AND rb.scope_type = 'org' AND r.name = ANY($2::text[])",
  order: ["userId","roleNames"],
  marks: [[157,159],[203,205]],
  inputs: {"userId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"roleNames":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["org_id","text"],["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "org_id": v[0], "expires_at": v[1] }),
  source: "supabase/functions/_backend/triggers/queries/on_user_delete/list_direct_rbac_super_admin_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string; roleNames: string[] }, { org_id: string | null; expires_at: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listDirectRbacSuperAdminBindings.StandardQuery;
};
export declare namespace listDirectRbacSuperAdminBindings {
  type Params = { userId: string; roleNames: string[] };
  type Row = { org_id: string | null; expires_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT app_id
 * FROM public.apps
 * WHERE app_id = ANY(:appIds::varchar[])
 * ```
 */
export const listExistingAppsByIds = reylo.definePostgresQuery({
  sql: "SELECT app_id\nFROM public.apps\nWHERE app_id = ANY(:appIds::varchar[])\n",
  params: ["appIds"],
  cardinality: "many",
  text: "SELECT app_id\nFROM public.apps\nWHERE app_id = ANY($1::varchar[])",
  order: ["appIds"],
  marks: [[50,52]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  key: ["app_id"],
  source: "supabase/functions/_backend/triggers/queries/cron_clean_orphan_images/list_existing_apps_by_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appIds: string[] }, { app_id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listExistingAppsByIds.StandardQuery;
};
export declare namespace listExistingAppsByIds {
  type Params = { appIds: string[] };
  type Row = { app_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, logo
 * FROM public.orgs
 * WHERE id = ANY(:orgIds::uuid[])
 * ```
 */
export const listExistingOrgsLogoByIds = reylo.definePostgresQuery({
  sql: "SELECT id, logo\nFROM public.orgs\nWHERE id = ANY(:orgIds::uuid[])\n",
  params: ["orgIds"],
  cardinality: "many",
  text: "SELECT id, logo\nFROM public.orgs\nWHERE id = ANY($1::uuid[])",
  order: ["orgIds"],
  marks: [[48,50]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"],["logo","text"]],
  row: (v) => ({ "id": v[0], "logo": v[1] }),
  key: ["id"],
  source: "supabase/functions/_backend/triggers/queries/cron_clean_orphan_images/list_existing_orgs_logo_by_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgIds: string[] }, { id: string; logo: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listExistingOrgsLogoByIds.StandardQuery;
};
export declare namespace listExistingOrgsLogoByIds {
  type Params = { orgIds: string[] };
  type Row = { id: string; logo: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "logo"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, image_url
 * FROM public.users
 * WHERE id = ANY(:userIds::uuid[])
 * ```
 */
export const listExistingUsersImageUrlByIds = reylo.definePostgresQuery({
  sql: "SELECT id, image_url\nFROM public.users\nWHERE id = ANY(:userIds::uuid[])\n",
  params: ["userIds"],
  cardinality: "many",
  text: "SELECT id, image_url\nFROM public.users\nWHERE id = ANY($1::uuid[])",
  order: ["userIds"],
  marks: [[54,56]],
  inputs: {"userIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"],["image_url","text"]],
  row: (v) => ({ "id": v[0], "image_url": v[1] }),
  key: ["id"],
  source: "supabase/functions/_backend/triggers/queries/cron_clean_orphan_images/list_existing_users_image_url_by_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userIds: string[] }, { id: string; image_url: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listExistingUsersImageUrlByIds.StandardQuery;
};
export declare namespace listExistingUsersImageUrlByIds {
  type Params = { userIds: string[] };
  type Row = { id: string; image_url: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "image_url"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT group_id, user_id
 * FROM public.group_members
 * WHERE group_id = ANY(:groupIds::uuid[])
 * ```
 */
export const listGroupMembersByGroupIds = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/on_user_delete/list_group_members_by_group_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ groupIds: string[] }, { group_id: string; user_id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listGroupMembersByGroupIds.StandardQuery;
};
export declare namespace listGroupMembersByGroupIds {
  type Params = { groupIds: string[] };
  type Row = { group_id: string; user_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "group_id"; decode(value: string): string }, { readonly name: "user_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT rb.org_id, rb.principal_id, rb.expires_at
 * FROM public.role_bindings rb
 * JOIN public.roles r ON r.id = rb.role_id
 * WHERE rb.principal_type = 'group' AND rb.scope_type = 'org' AND rb.principal_id = ANY(:groupIds::uuid[]) AND r.name = ANY(:roleNames::text[])
 * ```
 */
export const listGroupRbacSuperAdminBindings = reylo.definePostgresQuery({
  sql: "SELECT rb.org_id, rb.principal_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'group' AND rb.scope_type = 'org' AND rb.principal_id = ANY(:groupIds::uuid[]) AND r.name = ANY(:roleNames::text[])\n",
  params: ["groupIds","roleNames"],
  cardinality: "many",
  text: "SELECT rb.org_id, rb.principal_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'group' AND rb.scope_type = 'org' AND rb.principal_id = ANY($1::uuid[]) AND r.name = ANY($2::text[])",
  order: ["groupIds","roleNames"],
  marks: [[205,207],[234,236]],
  inputs: {"groupIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"roleNames":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["org_id","text"],["principal_id","text"],["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "org_id": v[0], "principal_id": v[1], "expires_at": v[2] }),
  source: "supabase/functions/_backend/triggers/queries/on_user_delete/list_group_rbac_super_admin_bindings.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ groupIds: string[]; roleNames: string[] }, { org_id: string | null; principal_id: string; expires_at: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listGroupRbacSuperAdminBindings.StandardQuery;
};
export declare namespace listGroupRbacSuperAdminBindings {
  type Params = { groupIds: string[]; roleNames: string[] };
  type Row = { org_id: string | null; principal_id: string; expires_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :startIso::timestamptz AS start_iso, :endExclusiveIso::timestamptz AS end_exclusive_iso
 * )
 * SELECT
 *   a.app_id,
 *   a.owner_org,
 *   (SELECT count(*)::int FROM public.app_versions av
 *     WHERE av.app_id = a.app_id AND av.created_at >= input.start_iso AND av.created_at < input.end_exclusive_iso) AS bundle_count,
 *   (SELECT count(*)::int FROM public.deploy_history dh
 *     WHERE dh.app_id = a.app_id AND dh.deployed_at >= input.start_iso AND dh.deployed_at < input.end_exclusive_iso) AS publish_count
 * FROM input
 * CROSS JOIN public.apps a
 * WHERE a.app_id = ANY(:appIds::text[]) AND a.owner_org IS NOT NULL
 * ```
 */
export const listMonthlyCreateStatsBatch = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :startIso::timestamptz AS start_iso, :endExclusiveIso::timestamptz AS end_exclusive_iso\n)\nSELECT\n  a.app_id,\n  a.owner_org,\n  (SELECT count(*)::int FROM public.app_versions av\n    WHERE av.app_id = a.app_id AND av.created_at >= input.start_iso AND av.created_at < input.end_exclusive_iso) AS bundle_count,\n  (SELECT count(*)::int FROM public.deploy_history dh\n    WHERE dh.app_id = a.app_id AND dh.deployed_at >= input.start_iso AND dh.deployed_at < input.end_exclusive_iso) AS publish_count\nFROM input\nCROSS JOIN public.apps a\nWHERE a.app_id = ANY(:appIds::text[]) AND a.owner_org IS NOT NULL\n",
  params: ["startIso","endExclusiveIso","appIds"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT $1::timestamptz AS start_iso, $2::timestamptz AS end_exclusive_iso\n)\nSELECT\n  a.app_id,\n  a.owner_org,\n  (SELECT count(*)::int FROM public.app_versions av\n    WHERE av.app_id = a.app_id AND av.created_at >= input.start_iso AND av.created_at < input.end_exclusive_iso) AS bundle_count,\n  (SELECT count(*)::int FROM public.deploy_history dh\n    WHERE dh.app_id = a.app_id AND dh.deployed_at >= input.start_iso AND dh.deployed_at < input.end_exclusive_iso) AS publish_count\nFROM input\nCROSS JOIN public.apps a\nWHERE a.app_id = ANY($3::text[]) AND a.owner_org IS NOT NULL",
  order: ["startIso","endExclusiveIso","appIds"],
  marks: [[25,27],[55,57],[553,555]],
  inputs: {"startIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"endExclusiveIso":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"appIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"],["bundle_count","int"],["publish_count","int"]],
  readers: { int: reylo.readNumber },
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "bundle_count": v[2], "publish_count": v[3] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["app_id"],
  source: "supabase/functions/_backend/triggers/queries/cron_email/list_monthly_create_stats_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ startIso: string; endExclusiveIso: string; appIds: string[] }, { app_id: string; owner_org: string; bundle_count: number; publish_count: number }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listMonthlyCreateStatsBatch.StandardQuery;
};
export declare namespace listMonthlyCreateStatsBatch {
  type Params = { startIso: string; endExclusiveIso: string; appIds: string[] };
  type Row = { app_id: string; owner_org: string; bundle_count: number; publish_count: number };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "bundle_count"; decode(value: string): number }, { readonly name: "publish_count"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT rb.org_id, rb.principal_id, rb.expires_at
 * FROM public.role_bindings rb
 * JOIN public.roles r ON r.id = rb.role_id
 * WHERE rb.principal_type = 'group' AND rb.scope_type = 'org' AND rb.org_id = ANY(:orgIds::uuid[]) AND r.name = ANY(:roleNames::text[])
 * ```
 */
export const listOrgRbacGroupAdmins = reylo.definePostgresQuery({
  sql: "SELECT rb.org_id, rb.principal_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'group' AND rb.scope_type = 'org' AND rb.org_id = ANY(:orgIds::uuid[]) AND r.name = ANY(:roleNames::text[])\n",
  params: ["orgIds","roleNames"],
  cardinality: "many",
  text: "SELECT rb.org_id, rb.principal_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'group' AND rb.scope_type = 'org' AND rb.org_id = ANY($1::uuid[]) AND r.name = ANY($2::text[])",
  order: ["orgIds","roleNames"],
  marks: [[199,201],[228,230]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"roleNames":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["org_id","text"],["principal_id","text"],["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "org_id": v[0], "principal_id": v[1], "expires_at": v[2] }),
  source: "supabase/functions/_backend/triggers/queries/on_user_delete/list_org_rbac_group_admins.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgIds: string[]; roleNames: string[] }, { org_id: string; principal_id: string; expires_at: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listOrgRbacGroupAdmins.StandardQuery;
};
export declare namespace listOrgRbacGroupAdmins {
  type Params = { orgIds: string[]; roleNames: string[] };
  type Row = { org_id: string; principal_id: string; expires_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT rb.org_id, rb.principal_id, rb.expires_at
 * FROM public.role_bindings rb
 * JOIN public.roles r ON r.id = rb.role_id
 * WHERE rb.principal_type = 'user' AND rb.scope_type = 'org' AND rb.org_id = ANY(:orgIds::uuid[]) AND r.name = ANY(:roleNames::text[])
 * ```
 */
export const listOrgRbacUserAdmins = reylo.definePostgresQuery({
  sql: "SELECT rb.org_id, rb.principal_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'user' AND rb.scope_type = 'org' AND rb.org_id = ANY(:orgIds::uuid[]) AND r.name = ANY(:roleNames::text[])\n",
  params: ["orgIds","roleNames"],
  cardinality: "many",
  text: "SELECT rb.org_id, rb.principal_id, rb.expires_at\nFROM public.role_bindings rb\nJOIN public.roles r ON r.id = rb.role_id\nWHERE rb.principal_type = 'user' AND rb.scope_type = 'org' AND rb.org_id = ANY($1::uuid[]) AND r.name = ANY($2::text[])",
  order: ["orgIds","roleNames"],
  marks: [[198,200],[227,229]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false},"roleNames":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["org_id","text"],["principal_id","text"],["expires_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "org_id": v[0], "principal_id": v[1], "expires_at": v[2] }),
  source: "supabase/functions/_backend/triggers/queries/on_user_delete/list_org_rbac_user_admins.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgIds: string[]; roleNames: string[] }, { org_id: string; principal_id: string; expires_at: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listOrgRbacUserAdmins.StandardQuery;
};
export declare namespace listOrgRbacUserAdmins {
  type Params = { orgIds: string[]; roleNames: string[] };
  type Row = { org_id: string; principal_id: string; expires_at: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "org_id"; decode(value: string): string }, { readonly name: "principal_id"; decode(value: string): string }, { readonly name: "expires_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, customer_id, management_email
 * FROM public.orgs
 * WHERE id = ANY(:orgIds::uuid[])
 * ```
 */
export const listOrgsForUserDeleteCleanup = reylo.definePostgresQuery({
  sql: "SELECT id, customer_id, management_email\nFROM public.orgs\nWHERE id = ANY(:orgIds::uuid[])\n",
  params: ["orgIds"],
  cardinality: "many",
  text: "SELECT id, customer_id, management_email\nFROM public.orgs\nWHERE id = ANY($1::uuid[])",
  order: ["orgIds"],
  marks: [[73,75]],
  inputs: {"orgIds":{"type":{"kind":"array","element":{"type":{"kind":"uuid","label":"uuid"},"nullable":true},"label":"_uuid"},"kind":"text[]","nullable":false}},
  columns: [["id","text"],["customer_id","text"],["management_email","text"]],
  row: (v) => ({ "id": v[0], "customer_id": v[1], "management_email": v[2] }),
  key: ["id"],
  source: "supabase/functions/_backend/triggers/queries/on_user_delete/list_orgs_for_user_delete_cleanup.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgIds: string[] }, { id: string; customer_id: string | null; management_email: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listOrgsForUserDeleteCleanup.StandardQuery;
};
export declare namespace listOrgsForUserDeleteCleanup {
  type Params = { orgIds: string[] };
  type Row = { id: string; customer_id: string | null; management_email: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "management_email"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT name
 * FROM public.plans
 * ```
 */
export const listPlanNames = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/on_user_create/list_plan_names.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { name: string }, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listPlanNames.StandardQuery;
};
export declare namespace listPlanNames {
  type Params = Record<never, never>;
  type Row = { name: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :productIds::varchar[] AS product_ids
 * )
 * SELECT p.name, p.stripe_id, p.stripe_id_us, p.price_y_id, p.price_y_id_us, p.alt_price_y_ids
 * FROM input
 * CROSS JOIN public.plans p
 * WHERE p.stripe_id = ANY(input.product_ids) OR p.stripe_id_us = ANY(input.product_ids)
 * ```
 *
 * Postgres reads every row of plans: no index serves its filter ((stripe_id)::text = ANY ((:productIds)::text[])) OR ((stripe_id_us)::text = ANY ((:productIds)::text[])).
 */
export const listPlansByProductIds = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :productIds::varchar[] AS product_ids\n)\nSELECT p.name, p.stripe_id, p.stripe_id_us, p.price_y_id, p.price_y_id_us, p.alt_price_y_ids\nFROM input\nCROSS JOIN public.plans p\nWHERE p.stripe_id = ANY(input.product_ids) OR p.stripe_id_us = ANY(input.product_ids)\n",
  params: ["productIds"],
  cardinality: "many",
  readOnly: true,
  text: "WITH input AS (\n  SELECT $1::varchar[] AS product_ids\n)\nSELECT p.name, p.stripe_id, p.stripe_id_us, p.price_y_id, p.price_y_id_us, p.alt_price_y_ids\nFROM input\nCROSS JOIN public.plans p\nWHERE p.stripe_id = ANY(input.product_ids) OR p.stripe_id_us = ANY(input.product_ids)",
  order: ["productIds"],
  marks: [[25,27]],
  inputs: {"productIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["name","text"],["stripe_id","text"],["stripe_id_us","text"],["price_y_id","text"],["price_y_id_us","text"],["alt_price_y_ids","text[]"]],
  row: (v) => ({ "name": v[0], "stripe_id": v[1], "stripe_id_us": v[2], "price_y_id": v[3], "price_y_id_us": v[4], "alt_price_y_ids": v[5] }),
  dimensions: reylo.arrayDimensions,
  key: ["stripe_id"],
  source: "supabase/functions/_backend/triggers/queries/stripe_event/list_plans_by_product_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ productIds: string[] }, {
  name: string;
  stripe_id: string;
  /** Stripe product id on the US Stripe account. */
  stripe_id_us: string | null;
  price_y_id: string;
  /** Yearly Stripe price id on the US Stripe account. */
  price_y_id_us: string | null;
  /** Every other yearly Stripe price ID (EE and US) billed as this plan: regional tiers and replaced prices. */
  alt_price_y_ids: (string | null)[];
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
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

/**
 * ```sql
 * WITH input AS (
 *   SELECT :after::nullable(text) AS after_cursor
 * )
 * SELECT cd.device_id, cd.channel_id
 * FROM input
 * CROSS JOIN public.channel_devices cd
 * WHERE cd.app_id = :appId AND (input.after_cursor IS NULL OR cd.device_id > input.after_cursor)
 * ORDER BY cd.device_id
 * LIMIT :limit
 * ```
 */
export const listPluginStateDevicePage = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :after::nullable(text) AS after_cursor\n)\nSELECT cd.device_id, cd.channel_id\nFROM input\nCROSS JOIN public.channel_devices cd\nWHERE cd.app_id = :appId AND (input.after_cursor IS NULL OR cd.device_id > input.after_cursor)\nORDER BY cd.device_id\nLIMIT :limit\n",
  params: ["after","appId","limit"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT $1::text AS after_cursor\n)\nSELECT cd.device_id, cd.channel_id\nFROM input\nCROSS JOIN public.channel_devices cd\nWHERE cd.app_id = $2 AND (input.after_cursor IS NULL OR cd.device_id > input.after_cursor)\nORDER BY cd.device_id\nLIMIT $3",
  order: ["after","appId","limit"],
  marks: [[25,27],[153,155],[254,256]],
  inputs: {"after":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["device_id","text"],["channel_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "device_id": v[0], "channel_id": v[1] }),
  key: ["device_id"],
  ordered: true,
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_device_page.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ after?: string | null; appId: string; limit: number | bigint | string }, { device_id: string; channel_id: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listPluginStateDevicePage.StandardQuery;
};
export declare namespace listPluginStateDevicePage {
  type Params = { after?: string | null; appId: string; limit: number | bigint | string };
  type Row = { device_id: string; channel_id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT inventory.app_id FROM (
 *   (SELECT app_id FROM public.apps WHERE app_id > :after ORDER BY app_id LIMIT :innerLimit)
 *   UNION SELECT known.app_id FROM pg_catalog.unnest(:knownIds::text[]) AS known(app_id)
 * ) inventory ORDER BY inventory.app_id LIMIT :outerLimit
 * ```
 */
export const listPluginStateInventoryApps = reylo.definePostgresQuery({
  sql: "SELECT inventory.app_id FROM (\n  (SELECT app_id FROM public.apps WHERE app_id > :after ORDER BY app_id LIMIT :innerLimit)\n  UNION SELECT known.app_id FROM pg_catalog.unnest(:knownIds::text[]) AS known(app_id)\n) inventory ORDER BY inventory.app_id LIMIT :outerLimit\n",
  params: ["after","innerLimit","knownIds","outerLimit"],
  cardinality: "many",
  text: "SELECT inventory.app_id FROM (\n  (SELECT app_id FROM public.apps WHERE app_id > $1 ORDER BY app_id LIMIT $2)\n  UNION SELECT known.app_id FROM pg_catalog.unnest($3::text[]) AS known(app_id)\n) inventory ORDER BY inventory.app_id LIMIT $4",
  order: ["after","innerLimit","knownIds","outerLimit"],
  marks: [[80,82],[105,107],[160,162],[233,235]],
  inputs: {"after":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"innerLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"knownIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"outerLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["app_id","text"]],
  row: (v) => ({ "app_id": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_inventory_apps.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ after: string; innerLimit: number | bigint | string; knownIds: string[]; outerLimit: number | bigint | string }, { app_id: string | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listPluginStateInventoryApps.StandardQuery;
};
export declare namespace listPluginStateInventoryApps {
  type Params = { after: string; innerLimit: number | bigint | string; knownIds: string[]; outerLimit: number | bigint | string };
  type Row = { app_id: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT cd.device_id
 * FROM public.channel_devices cd
 * WHERE cd.app_id = :appId AND cd.device_id = ANY (:deviceIds::text[])
 * ```
 */
export const listPluginStateKnownDevices = reylo.definePostgresQuery({
  sql: "SELECT cd.device_id\nFROM public.channel_devices cd\nWHERE cd.app_id = :appId AND cd.device_id = ANY (:deviceIds::text[])\n",
  params: ["appId","deviceIds"],
  cardinality: "many",
  text: "SELECT cd.device_id\nFROM public.channel_devices cd\nWHERE cd.app_id = $1 AND cd.device_id = ANY ($2::text[])",
  order: ["appId","deviceIds"],
  marks: [[69,71],[96,98]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["device_id","text"]],
  row: (v) => ({ "device_id": v[0] }),
  key: ["device_id"],
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_known_devices.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; deviceIds: string[] }, { device_id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listPluginStateKnownDevices.StandardQuery;
};
export declare namespace listPluginStateKnownDevices {
  type Params = { appId: string; deviceIds: string[] };
  type Row = { device_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT av.name
 * FROM public.app_versions av
 * WHERE av.app_id = :appId AND av.name = ANY (:names::text[])
 * ```
 */
export const listPluginStateKnownVersions = reylo.definePostgresQuery({
  sql: "SELECT av.name\nFROM public.app_versions av\nWHERE av.app_id = :appId AND av.name = ANY (:names::text[])\n",
  params: ["appId","names"],
  cardinality: "many",
  text: "SELECT av.name\nFROM public.app_versions av\nWHERE av.app_id = $1 AND av.name = ANY ($2::text[])",
  order: ["appId","names"],
  marks: [[61,63],[83,85]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"names":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["name","text"]],
  row: (v) => ({ "name": v[0] }),
  key: ["name"],
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_known_versions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; names: string[] }, { name: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listPluginStateKnownVersions.StandardQuery;
};
export declare namespace listPluginStateKnownVersions {
  type Params = { appId: string; names: string[] };
  type Row = { name: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT cd.device_id, cd.channel_id
 * FROM public.channel_devices cd
 * WHERE cd.app_id = :appId AND cd.device_id = ANY (:deviceIds::text[])
 * ```
 */
export const listPluginStateMatchingDevices = reylo.definePostgresQuery({
  sql: "SELECT cd.device_id, cd.channel_id\nFROM public.channel_devices cd\nWHERE cd.app_id = :appId AND cd.device_id = ANY (:deviceIds::text[])\n",
  params: ["appId","deviceIds"],
  cardinality: "many",
  text: "SELECT cd.device_id, cd.channel_id\nFROM public.channel_devices cd\nWHERE cd.app_id = $1 AND cd.device_id = ANY ($2::text[])",
  order: ["appId","deviceIds"],
  marks: [[84,86],[111,113]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"deviceIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["device_id","text"],["channel_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "device_id": v[0], "channel_id": v[1] }),
  key: ["device_id"],
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_matching_devices.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; deviceIds: string[] }, { device_id: string; channel_id: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listPluginStateMatchingDevices.StandardQuery;
};
export declare namespace listPluginStateMatchingDevices {
  type Params = { appId: string; deviceIds: string[] };
  type Row = { device_id: string; channel_id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT av.id, av.owner_org, av.name, av.deleted
 * FROM public.app_versions av
 * WHERE av.app_id = :appId AND av.name = ANY (:names::text[])
 * ```
 */
export const listPluginStateMatchingVersions = reylo.definePostgresQuery({
  sql: "SELECT av.id, av.owner_org, av.name, av.deleted\nFROM public.app_versions av\nWHERE av.app_id = :appId AND av.name = ANY (:names::text[])\n",
  params: ["appId","names"],
  cardinality: "many",
  text: "SELECT av.id, av.owner_org, av.name, av.deleted\nFROM public.app_versions av\nWHERE av.app_id = $1 AND av.name = ANY ($2::text[])",
  order: ["appId","names"],
  marks: [[94,96],[116,118]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"names":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["id","int8"],["owner_org","text"],["name","text"],["deleted","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "owner_org": v[1], "name": v[2], "deleted": v[3] }),
  key: ["id"],
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_matching_versions.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; names: string[] }, { id: bigint; owner_org: string; name: string; deleted: boolean }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listPluginStateMatchingVersions.StandardQuery;
};
export declare namespace listPluginStateMatchingVersions {
  type Params = { appId: string; names: string[] };
  type Row = { id: bigint; owner_org: string; name: string; deleted: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :after::nullable(text) AS after_cursor
 * )
 * SELECT av.id, av.owner_org, av.name, av.deleted
 * FROM input
 * CROSS JOIN public.app_versions av
 * WHERE av.app_id = :appId AND (input.after_cursor IS NULL OR av.name > input.after_cursor)
 * ORDER BY av.name
 * LIMIT :limit
 * ```
 */
export const listPluginStateVersionPage = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :after::nullable(text) AS after_cursor\n)\nSELECT av.id, av.owner_org, av.name, av.deleted\nFROM input\nCROSS JOIN public.app_versions av\nWHERE av.app_id = :appId AND (input.after_cursor IS NULL OR av.name > input.after_cursor)\nORDER BY av.name\nLIMIT :limit\n",
  params: ["after","appId","limit"],
  cardinality: "many",
  text: "WITH input AS (\n  SELECT $1::text AS after_cursor\n)\nSELECT av.id, av.owner_org, av.name, av.deleted\nFROM input\nCROSS JOIN public.app_versions av\nWHERE av.app_id = $2 AND (input.after_cursor IS NULL OR av.name > input.after_cursor)\nORDER BY av.name\nLIMIT $3",
  order: ["after","appId","limit"],
  marks: [[25,27],[163,165],[254,256]],
  inputs: {"after":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["owner_org","text"],["name","text"],["deleted","bool"]],
  readers: { bool: reylo.readBool, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "owner_org": v[1], "name": v[2], "deleted": v[3] }),
  key: ["id"],
  ordered: true,
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/list_plugin_state_version_page.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ after?: string | null; appId: string; limit: number | bigint | string }, { id: bigint; owner_org: string; name: string; deleted: boolean }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listPluginStateVersionPage.StandardQuery;
};
export declare namespace listPluginStateVersionPage {
  type Params = { after?: string | null; appId: string; limit: number | bigint | string };
  type Row = { id: bigint; owner_org: string; name: string; deleted: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "name"; decode(value: string): string }, { readonly name: "deleted"; decode(value: string): boolean }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT name, stripe_id, stripe_id_us, price_m, price_y, price_m_id, price_y_id, price_m_id_us, price_y_id_us, alt_price_m_ids, alt_price_y_ids, regional_price_ids, price_amounts
 * FROM public.plans
 * WHERE name = ANY(:planNames::varchar[])
 * ```
 */
export const listRevenuePlansByNames = reylo.definePostgresQuery({
  sql: "SELECT name, stripe_id, stripe_id_us, price_m, price_y, price_m_id, price_y_id, price_m_id_us, price_y_id_us, alt_price_m_ids, alt_price_y_ids, regional_price_ids, price_amounts\nFROM public.plans\nWHERE name = ANY(:planNames::varchar[])\n",
  params: ["planNames"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT name, stripe_id, stripe_id_us, price_m, price_y, price_m_id, price_y_id, price_m_id_us, price_y_id_us, alt_price_m_ids, alt_price_y_ids, regional_price_ids, price_amounts\nFROM public.plans\nWHERE name = ANY($1::varchar[])",
  order: ["planNames"],
  marks: [[213,215]],
  inputs: {"planNames":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false}},
  columns: [["name","text"],["stripe_id","text"],["stripe_id_us","text"],["price_m","int8"],["price_y","int8"],["price_m_id","text"],["price_y_id","text"],["price_m_id_us","text"],["price_y_id_us","text"],["alt_price_m_ids","text[]"],["alt_price_y_ids","text[]"],["regional_price_ids","json"],["price_amounts","json"]],
  readers: { int8: reylo.readInt8, json: reylo.readJson },
  row: (v) => ({ "name": v[0], "stripe_id": v[1], "stripe_id_us": v[2], "price_m": v[3], "price_y": v[4], "price_m_id": v[5], "price_y_id": v[6], "price_m_id_us": v[7], "price_y_id_us": v[8], "alt_price_m_ids": v[9], "alt_price_y_ids": v[10], "regional_price_ids": v[11], "price_amounts": v[12] }),
  dimensions: reylo.arrayDimensions,
  key: ["stripe_id"],
  source: "supabase/functions/_backend/triggers/queries/stripe_event/list_revenue_plans_by_names.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ planNames: string[] }, {
  name: string;
  stripe_id: string;
  /** Stripe product id on the US Stripe account. */
  stripe_id_us: string | null;
  price_m: bigint;
  price_y: bigint;
  price_m_id: string;
  price_y_id: string;
  /** Monthly Stripe price id on the US Stripe account. */
  price_m_id_us: string | null;
  /** Yearly Stripe price id on the US Stripe account. */
  price_y_id_us: string | null;
  /** Every other monthly Stripe price ID (EE and US) billed as this plan: regional tiers and replaced prices. */
  alt_price_m_ids: (string | null)[];
  /** Every other yearly Stripe price ID (EE and US) billed as this plan: regional tiers and replaced prices. */
  alt_price_y_ids: (string | null)[];
  /** Stripe prices per regional price tier: {"<tier>": {"price_m_id", "price_y_id", "price_m_id_us", "price_y_id_us"}}. Tiers absent here sell the full price. */
  regional_price_ids: Record<string, Json>;
  /** USD amount (cents per billing interval) a Stripe price bills, keyed by price ID, for prices that are not the plan price times their tier share: regional prices (rounded per tier) and replaced prices still billed on existing subscriptions. Revenue tracking uses it before the plan price. */
  price_amounts: Record<string, Json>;
}, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": listRevenuePlansByNames.StandardQuery;
};
export declare namespace listRevenuePlansByNames {
  type Params = { planNames: string[] };
  type Row = {
    name: string;
    stripe_id: string;
    /** Stripe product id on the US Stripe account. */
    stripe_id_us: string | null;
    price_m: bigint;
    price_y: bigint;
    price_m_id: string;
    price_y_id: string;
    /** Monthly Stripe price id on the US Stripe account. */
    price_m_id_us: string | null;
    /** Yearly Stripe price id on the US Stripe account. */
    price_y_id_us: string | null;
    /** Every other monthly Stripe price ID (EE and US) billed as this plan: regional tiers and replaced prices. */
    alt_price_m_ids: (string | null)[];
    /** Every other yearly Stripe price ID (EE and US) billed as this plan: regional tiers and replaced prices. */
    alt_price_y_ids: (string | null)[];
    /** Stripe prices per regional price tier: {"<tier>": {"price_m_id", "price_y_id", "price_m_id_us", "price_y_id_us"}}. Tiers absent here sell the full price. */
    regional_price_ids: Record<string, Json>;
    /** USD amount (cents per billing interval) a Stripe price bills, keyed by price ID, for prices that are not the plan price times their tier share: regional prices (rounded per tier) and replaced prices still billed on existing subscriptions. Revenue tracking uses it before the plan price. */
    price_amounts: Record<string, Json>;
  };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "name"; decode(value: string): string }, { readonly name: "stripe_id"; decode(value: string): string }, { readonly name: "stripe_id_us"; decode(value: string): string }, { readonly name: "price_m"; decode(value: string): bigint }, { readonly name: "price_y"; decode(value: string): bigint }, { readonly name: "price_m_id"; decode(value: string): string }, { readonly name: "price_y_id"; decode(value: string): string }, { readonly name: "price_m_id_us"; decode(value: string): string }, { readonly name: "price_y_id_us"; decode(value: string): string }, { readonly name: "alt_price_m_ids"; decode(value: string): (string | null)[] }, { readonly name: "alt_price_y_ids"; decode(value: string): (string | null)[] }, { readonly name: "regional_price_ids"; decode(value: string): Record<string, Json> }, { readonly name: "price_amounts"; decode(value: string): Record<string, Json> }] } }
}

/**
 * ```sql
 * SELECT id, builder_job_id, app_id, owner_org, requested_by, platform, build_mode, status, created_at
 * FROM public.build_requests
 * WHERE status <> ALL(:terminalStatuses::varchar[])
 *   AND updated_at < :staleCutoff::timestamptz
 * ORDER BY updated_at ASC
 * LIMIT :batchLimit
 * ```
 *
 * Postgres reads every row of build_requests: no index serves its filter (updated_at < :staleCutoff) AND ((status)::text <> ALL ((:terminalStatuses)::text[])).
 */
export const listStaleBuildRequests = reylo.definePostgresQuery({
  sql: "SELECT id, builder_job_id, app_id, owner_org, requested_by, platform, build_mode, status, created_at\nFROM public.build_requests\nWHERE status <> ALL(:terminalStatuses::varchar[])\n  AND updated_at < :staleCutoff::timestamptz\nORDER BY updated_at ASC\nLIMIT :batchLimit\n",
  params: ["terminalStatuses","staleCutoff","batchLimit"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, builder_job_id, app_id, owner_org, requested_by, platform, build_mode, status, created_at\nFROM public.build_requests\nWHERE status <> ALL($1::varchar[])\n  AND updated_at < $2::timestamptz\nORDER BY updated_at ASC\nLIMIT $3",
  order: ["terminalStatuses","staleCutoff","batchLimit"],
  marks: [[148,150],[182,184],[228,230]],
  inputs: {"terminalStatuses":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"nullable":true},"label":"_varchar"},"kind":"text[]","nullable":false},"staleCutoff":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"batchLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","text"],["builder_job_id","text"],["app_id","text"],["owner_org","text"],["requested_by","text"],["platform","text"],["build_mode","text"],["status","text"],["created_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "builder_job_id": v[1], "app_id": v[2], "owner_org": v[3], "requested_by": v[4], "platform": v[5], "build_mode": v[6], "status": v[7], "created_at": v[8] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["id"],
  source: "supabase/functions/_backend/triggers/queries/cron_reconcile_build_status/list_stale_build_requests.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ terminalStatuses: string[]; staleCutoff: string; batchLimit: number | bigint | string }, { id: string; builder_job_id: string | null; app_id: string; owner_org: string; requested_by: string; platform: "ios" | "android"; build_mode: string; status: string; created_at: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listStaleBuildRequests.StandardQuery;
};
export declare namespace listStaleBuildRequests {
  type Params = { terminalStatuses: string[]; staleCutoff: string; batchLimit: number | bigint | string };
  type Row = { id: string; builder_job_id: string | null; app_id: string; owner_org: string; requested_by: string; platform: "ios" | "android"; build_mode: string; status: string; created_at: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "builder_job_id"; decode(value: string): string }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "requested_by"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" }, { readonly name: "build_mode"; decode(value: string): string }, { readonly name: "status"; decode(value: string): string }, { readonly name: "created_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id
 * FROM public.compatibility_events
 * WHERE app_id = :appId AND resolved_at IS NULL
 * ORDER BY id DESC
 * LIMIT :scanLimit
 * ```
 */
export const listUnresolvedCompatibilityEventsForApp = reylo.definePostgresQuery({
  sql: "SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id\nFROM public.compatibility_events\nWHERE app_id = :appId AND resolved_at IS NULL\nORDER BY id DESC\nLIMIT :scanLimit\n",
  params: ["appId","scanLimit"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id\nFROM public.compatibility_events\nWHERE app_id = $1 AND resolved_at IS NULL\nORDER BY id DESC\nLIMIT $2",
  order: ["appId","scanLimit"],
  marks: [[144,146],[194,196]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"scanLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["platform","text"],["channel_id","int8"],["previous_version_id","int8"],["previous_version_name","text"],["current_version_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "platform": v[1], "channel_id": v[2], "previous_version_id": v[3], "previous_version_name": v[4], "current_version_id": v[5] }),
  key: ["id"],
  ordered: true,
  source: "supabase/functions/_backend/triggers/queries/on_channel_update/list_unresolved_compatibility_events_for_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; scanLimit: number | bigint | string }, { id: bigint; platform: string; channel_id: bigint | null; previous_version_id: bigint | null; previous_version_name: string; current_version_id: bigint | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listUnresolvedCompatibilityEventsForApp.StandardQuery;
};
export declare namespace listUnresolvedCompatibilityEventsForApp {
  type Params = { appId: string; scanLimit: number | bigint | string };
  type Row = { id: bigint; platform: string; channel_id: bigint | null; previous_version_id: bigint | null; previous_version_name: string; current_version_id: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "platform"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "previous_version_id"; decode(value: string): bigint }, { readonly name: "previous_version_name"; decode(value: string): string }, { readonly name: "current_version_id"; decode(value: string): bigint }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id
 * FROM public.compatibility_events
 * WHERE app_id = :appId AND channel_id = :channelId AND resolved_at IS NULL
 * ORDER BY id DESC
 * LIMIT :scanLimit
 * ```
 */
export const listUnresolvedCompatibilityEventsForChannel = reylo.definePostgresQuery({
  sql: "SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id\nFROM public.compatibility_events\nWHERE app_id = :appId AND channel_id = :channelId AND resolved_at IS NULL\nORDER BY id DESC\nLIMIT :scanLimit\n",
  params: ["appId","channelId","scanLimit"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id\nFROM public.compatibility_events\nWHERE app_id = $1 AND channel_id = $2 AND resolved_at IS NULL\nORDER BY id DESC\nLIMIT $3",
  order: ["appId","channelId","scanLimit"],
  marks: [[144,146],[164,166],[214,216]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"scanLimit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["id","int8"],["platform","text"],["channel_id","int8"],["previous_version_id","int8"],["previous_version_name","text"],["current_version_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "platform": v[1], "channel_id": v[2], "previous_version_id": v[3], "previous_version_name": v[4], "current_version_id": v[5] }),
  key: ["id"],
  ordered: true,
  source: "supabase/functions/_backend/triggers/queries/on_channel_update/list_unresolved_compatibility_events_for_channel.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; channelId: number | bigint | string; scanLimit: number | bigint | string }, { id: bigint; platform: string; channel_id: bigint; previous_version_id: bigint | null; previous_version_name: string; current_version_id: bigint | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listUnresolvedCompatibilityEventsForChannel.StandardQuery;
};
export declare namespace listUnresolvedCompatibilityEventsForChannel {
  type Params = { appId: string; channelId: number | bigint | string; scanLimit: number | bigint | string };
  type Row = { id: bigint; platform: string; channel_id: bigint; previous_version_id: bigint | null; previous_version_name: string; current_version_id: bigint | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "platform"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "previous_version_id"; decode(value: string): bigint }, { readonly name: "previous_version_name"; decode(value: string): string }, { readonly name: "current_version_id"; decode(value: string): bigint }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT group_id
 * FROM public.group_members
 * WHERE user_id = :userId
 * ```
 */
export const listUserGroupIds = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/on_user_delete/list_user_group_ids.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ userId: string }, { group_id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listUserGroupIds.StandardQuery;
};
export declare namespace listUserGroupIds {
  type Params = { userId: string };
  type Row = { group_id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "group_id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   a.app_id,
 *   a.owner_org,
 *   COALESCE(SUM(dv.install), 0) AS all_updates,
 *   COALESCE(SUM(dv.fail), 0) AS failed_updates,
 *   COALESCE(SUM(dv.get), 0) AS update_checks
 * FROM public.apps a
 * LEFT JOIN public.daily_version dv
 *   ON dv.app_id = a.app_id AND dv.date >= :startDate::date AND dv.date < :endDate::date
 * WHERE a.app_id = ANY(:appIds::text[]) AND a.owner_org IS NOT NULL
 * GROUP BY a.app_id, a.owner_org
 * ```
 *
 * Postgres reads every row of daily_version: no index serves its filter (date >= :startDate) AND (date < :endDate).
 */
export const listWeeklyInstallStatsBatch = reylo.definePostgresQuery({
  sql: "SELECT\n  a.app_id,\n  a.owner_org,\n  COALESCE(SUM(dv.install), 0) AS all_updates,\n  COALESCE(SUM(dv.fail), 0) AS failed_updates,\n  COALESCE(SUM(dv.get), 0) AS update_checks\nFROM public.apps a\nLEFT JOIN public.daily_version dv\n  ON dv.app_id = a.app_id AND dv.date >= :startDate::date AND dv.date < :endDate::date\nWHERE a.app_id = ANY(:appIds::text[]) AND a.owner_org IS NOT NULL\nGROUP BY a.app_id, a.owner_org\n",
  params: ["startDate","endDate","appIds"],
  cardinality: "many",
  text: "SELECT\n  a.app_id,\n  a.owner_org,\n  COALESCE(SUM(dv.install), 0) AS all_updates,\n  COALESCE(SUM(dv.fail), 0) AS failed_updates,\n  COALESCE(SUM(dv.get), 0) AS update_checks\nFROM public.apps a\nLEFT JOIN public.daily_version dv\n  ON dv.app_id = a.app_id AND dv.date >= $1::date AND dv.date < $2::date\nWHERE a.app_id = ANY($3::text[]) AND a.owner_org IS NOT NULL\nGROUP BY a.app_id, a.owner_org",
  order: ["startDate","endDate","appIds"],
  marks: [[266,268],[289,291],[319,321]],
  inputs: {"startDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endDate":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"appIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["owner_org","text"],["all_updates","decimal"],["failed_updates","decimal"],["update_checks","decimal"]],
  row: (v) => ({ "app_id": v[0], "owner_org": v[1], "all_updates": v[2], "failed_updates": v[3], "update_checks": v[4] }),
  valueChecks: { time: reylo.timeCheck },
  key: ["app_id","owner_org"],
  source: "supabase/functions/_backend/triggers/queries/cron_email/list_weekly_install_stats_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ startDate: string; endDate: string; appIds: string[] }, { app_id: string; owner_org: string; all_updates: string; failed_updates: string; update_checks: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listWeeklyInstallStatsBatch.StandardQuery;
};
export declare namespace listWeeklyInstallStatsBatch {
  type Params = { startDate: string; endDate: string; appIds: string[] };
  type Row = { app_id: string; owner_org: string; all_updates: string; failed_updates: string; update_checks: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "all_updates"; decode(value: string): string }, { readonly name: "failed_updates"; decode(value: string): string }, { readonly name: "update_checks"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT last_stripe_event_at, past_due_at, status, subscription_id, price_id, paid_at
 * FROM public.stripe_info
 * WHERE customer_id = :customerId
 * FOR UPDATE
 * ```
 */
export const lockStripeInfoForInvoicePayment = reylo.definePostgresQuery({
  sql: "SELECT last_stripe_event_at, past_due_at, status, subscription_id, price_id, paid_at\nFROM public.stripe_info\nWHERE customer_id = :customerId\nFOR UPDATE\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT last_stripe_event_at, past_due_at, status, subscription_id, price_id, paid_at\nFROM public.stripe_info\nWHERE customer_id = $1\nFOR UPDATE",
  order: ["customerId"],
  marks: [[129,131]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["last_stripe_event_at","timestamptz"],["past_due_at","timestamptz"],["status","text"],["subscription_id","text"],["price_id","text"],["paid_at","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "last_stripe_event_at": v[0], "past_due_at": v[1], "status": v[2], "subscription_id": v[3], "price_id": v[4], "paid_at": v[5] }),
  source: "supabase/functions/_backend/triggers/queries/stripe_event/lock_stripe_info_for_invoice_payment.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, {
  /** Timestamp of the most recent Stripe event applied to this row, used for webhook ordering checks. */
  last_stripe_event_at: string | null;
  /** Timestamp when the subscription entered the current Stripe past_due state. */
  past_due_at: string | null;
  status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
  subscription_id: string | null;
  price_id: string | null;
  /** Timestamp when the org first became a paying customer */
  paid_at: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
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

/**
 * ```sql
 * SELECT last_stripe_event_at, past_due_at, status, paid_at, subscription_anchor_end, subscription_id
 * FROM public.stripe_info
 * WHERE customer_id = :customerId
 * FOR UPDATE
 * ```
 */
export const lockStripeInfoForRevenueMovement = reylo.definePostgresQuery({
  sql: "SELECT last_stripe_event_at, past_due_at, status, paid_at, subscription_anchor_end, subscription_id\nFROM public.stripe_info\nWHERE customer_id = :customerId\nFOR UPDATE\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT last_stripe_event_at, past_due_at, status, paid_at, subscription_anchor_end, subscription_id\nFROM public.stripe_info\nWHERE customer_id = $1\nFOR UPDATE",
  order: ["customerId"],
  marks: [[144,146]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["last_stripe_event_at","timestamptz"],["past_due_at","timestamptz"],["status","text"],["paid_at","timestamptz"],["subscription_anchor_end","timestamptz"],["subscription_id","text"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "last_stripe_event_at": v[0], "past_due_at": v[1], "status": v[2], "paid_at": v[3], "subscription_anchor_end": v[4], "subscription_id": v[5] }),
  source: "supabase/functions/_backend/triggers/queries/stripe_event/lock_stripe_info_for_revenue_movement.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, {
  /** Timestamp of the most recent Stripe event applied to this row, used for webhook ordering checks. */
  last_stripe_event_at: string | null;
  /** Timestamp when the subscription entered the current Stripe past_due state. */
  past_due_at: string | null;
  status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null;
  /** Timestamp when the org first became a paying customer */
  paid_at: string | null;
  subscription_anchor_end: string;
  subscription_id: string | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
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

/**
 * ```sql
 * SELECT pg_catalog.to_json(public.mark_app_stats_refreshed(p_app_id => :appId)) AS refreshed_at
 * ```
 */
export const markAppStatsRefreshed = reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.to_json(public.mark_app_stats_refreshed(p_app_id => :appId)) AS refreshed_at\n",
  params: ["appId"],
  cardinality: "one",
  text: "SELECT pg_catalog.to_json(public.mark_app_stats_refreshed(p_app_id => $1)) AS refreshed_at",
  order: ["appId"],
  marks: [[70,72]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [["refreshed_at","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "refreshed_at": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/cron_stat_app/mark_app_stats_refreshed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string }, { refreshed_at: Json }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": markAppStatsRefreshed.StandardQuery;
};
export declare namespace markAppStatsRefreshed {
  type Params = { appId: string };
  type Row = { refreshed_at: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "refreshed_at"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT public.mark_org_stats_refreshed(:orgId, :statsTargetAt::nullable(timestamp without time zone))
 * ```
 */
export const markOrgStatsRefreshed = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/cron_stat_org/mark_org_stats_refreshed.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; statsTargetAt?: string | null }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": markOrgStatsRefreshed.StandardQuery;
};
export declare namespace markOrgStatsRefreshed {
  type Params = { orgId: string; statsTargetAt?: string | null };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "mark_org_stats_refreshed"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.notify_updates_edge_cache_purge(:appIds::text[], :scope::text)
 * ```
 */
export const notifyUpdatesEdgeCachePurge = reylo.definePostgresQuery({
  sql: "SELECT public.notify_updates_edge_cache_purge(:appIds::text[], :scope::text)\n",
  params: ["appIds","scope"],
  cardinality: "one",
  value: true,
  text: "SELECT public.notify_updates_edge_cache_purge($1::text[], $2::text)",
  order: ["appIds","scope"],
  marks: [[46,48],[58,60]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"scope":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["notify_updates_edge_cache_purge","text"]],
  row: (v) => ({ "notify_updates_edge_cache_purge": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/shared/notify_updates_edge_cache_purge.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appIds: string[]; scope: string }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": notifyUpdatesEdgeCachePurge.StandardQuery;
};
export declare namespace notifyUpdatesEdgeCachePurge {
  type Params = { appIds: string[]; scope: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "notify_updates_edge_cache_purge"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.plugin_state_sync_enabled() AS enabled
 * ```
 */
export const pluginStateSyncEnabled = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/plugin_state_sync_enabled.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<Record<never, never>, { enabled: boolean | null }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": pluginStateSyncEnabled.StandardQuery;
};
export declare namespace pluginStateSyncEnabled {
  type Params = Record<never, never>;
  type Row = { enabled: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "enabled"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT public.prepare_plugin_state_inventory(:kind) AS page
 * ```
 */
export const preparePluginStateInventory = reylo.definePostgresQuery({
  sql: "SELECT public.prepare_plugin_state_inventory(:kind) AS page\n",
  params: ["kind"],
  cardinality: "one",
  text: "SELECT public.prepare_plugin_state_inventory($1) AS page",
  order: ["kind"],
  marks: [[45,47]],
  inputs: {"kind":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["page","json"]],
  readers: { json: reylo.readJson },
  row: (v) => ({ "page": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/prepare_plugin_state_inventory.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ kind: string }, { page: Json }, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": preparePluginStateInventory.StandardQuery;
};
export declare namespace preparePluginStateInventory {
  type Params = { kind: string };
  type Row = { page: Json };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "page"; decode(value: string): Json }] } }
}

/**
 * ```sql
 * SELECT public.queue_cron_stat_org_for_org(:orgId::uuid, :customerId::text)
 * ```
 */
export const queueCronStatOrgForOrg = reylo.definePostgresQuery({
  sql: "SELECT public.queue_cron_stat_org_for_org(:orgId::uuid, :customerId::text)\n",
  params: ["orgId","customerId"],
  cardinality: "one",
  value: true,
  text: "SELECT public.queue_cron_stat_org_for_org($1::uuid, $2::text)",
  order: ["orgId","customerId"],
  marks: [[42,44],[52,54]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["queue_cron_stat_org_for_org","text"]],
  row: (v) => ({ "queue_cron_stat_org_for_org": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/stripe_event/queue_cron_stat_org_for_org.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; customerId: string }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": queueCronStatOrgForOrg.StandardQuery;
};
export declare namespace queueCronStatOrgForOrg {
  type Params = { orgId: string; customerId: string };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "queue_cron_stat_org_for_org"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.stripe_info
 * SET dunning_emails = dunning_emails
 * WHERE customer_id = :customerId
 *   AND cardinality(COALESCE(dunning_emails, '{}'::text[])) > 0
 * RETURNING dunning_emails
 * ```
 */
export const readLiveDunningEmails = reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET dunning_emails = dunning_emails\nWHERE customer_id = :customerId\n  AND cardinality(COALESCE(dunning_emails, '{}'::text[])) > 0\nRETURNING dunning_emails\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.stripe_info\nSET dunning_emails = dunning_emails\nWHERE customer_id = $1\n  AND cardinality(COALESCE(dunning_emails, '{}'::text[])) > 0\nRETURNING dunning_emails",
  order: ["customerId"],
  marks: [[82,84]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["dunning_emails","text[]"]],
  row: (v) => ({ "dunning_emails": v[0] }),
  dimensions: reylo.arrayDimensions,
  source: "supabase/functions/_backend/triggers/queries/stripe_event/read_live_dunning_emails.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, {
  /** Normalized lowercase email addresses sent org:failed_payment for this customer; cleared after org:charge_succeeded is accepted for them. */
  dunning_emails: (string | null)[];
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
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

/**
 * ```sql
 * SELECT cycle.cycle_start, cycle.cycle_end
 * FROM public.orgs o
 * LEFT JOIN public.stripe_info si ON si.customer_id = o.customer_id
 * CROSS JOIN LATERAL public.billing_cycle_for_anchor(
 *   si.subscription_anchor_start,
 *   si.subscription_anchor_end,
 *   :beforeTs::timestamptz - interval '1 second'
 * ) AS cycle
 * WHERE o.id = :orgId::uuid
 * LIMIT 1
 * ```
 */
export const readOrgBillingCycleBefore = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/cron_stat_app/read_org_billing_cycle_before.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ beforeTs: string; orgId: string }, { cycle_start: string | null; cycle_end: string | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": readOrgBillingCycleBefore.StandardQuery;
};
export declare namespace readOrgBillingCycleBefore {
  type Params = { beforeTs: string; orgId: string };
  type Row = { cycle_start: string | null; cycle_end: string | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "cycle_start"; decode(value: string): string }, { readonly name: "cycle_end"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT msg_id, message, read_ct
 * FROM pgmq.read(:queueName, :visibilityTimeout, :batchSize)
 * ```
 */
export const readPgmqQueue = reylo.definePostgresQuery({
  sql: "SELECT msg_id, message, read_ct\nFROM pgmq.read(:queueName, :visibilityTimeout, :batchSize)\n",
  params: ["queueName","visibilityTimeout","batchSize"],
  cardinality: "many",
  text: "SELECT msg_id, message, read_ct\nFROM pgmq.read($1, $2, $3)",
  order: ["queueName","visibilityTimeout","batchSize"],
  marks: [[47,49],[51,53],[55,57]],
  inputs: {"queueName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"visibilityTimeout":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false},"batchSize":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":false}},
  columns: [["msg_id","int8"],["message","json"],["read_ct","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8, json: reylo.readJson },
  row: (v) => ({ "msg_id": v[0], "message": v[1], "read_ct": v[2] }),
  source: "supabase/functions/_backend/triggers/queries/queue_consumer/read_pgmq_queue.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ queueName: string; visibilityTimeout: number; batchSize: number }, { msg_id: bigint | null; message: Json; read_ct: number | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": readPgmqQueue.StandardQuery;
};
export declare namespace readPgmqQueue {
  type Params = { queueName: string; visibilityTimeout: number; batchSize: number };
  type Row = { msg_id: bigint | null; message: Json; read_ct: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "msg_id"; decode(value: string): bigint }, { readonly name: "message"; decode(value: string): Json }, { readonly name: "read_ct"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT cd.device_id, cd.channel_id
 * FROM public.channel_devices cd
 * WHERE cd.app_id = :appId
 * LIMIT :limit
 * ```
 */
export const readPluginStateInlineOverrides = reylo.definePostgresQuery({
  sql: "SELECT cd.device_id, cd.channel_id\nFROM public.channel_devices cd\nWHERE cd.app_id = :appId\nLIMIT :limit\n",
  params: ["appId","limit"],
  cardinality: "many",
  text: "SELECT cd.device_id, cd.channel_id\nFROM public.channel_devices cd\nWHERE cd.app_id = $1\nLIMIT $2",
  order: ["appId","limit"],
  marks: [[84,86],[93,95]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"limit":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["device_id","text"],["channel_id","int8"]],
  readers: { int8: reylo.readInt8 },
  row: (v) => ({ "device_id": v[0], "channel_id": v[1] }),
  key: ["device_id"],
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/read_plugin_state_inline_overrides.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; limit: number | bigint | string }, { device_id: string; channel_id: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": readPluginStateInlineOverrides.StandardQuery;
};
export declare namespace readPluginStateInlineOverrides {
  type Params = { appId: string; limit: number | bigint | string };
  type Row = { device_id: string; channel_id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "device_id"; decode(value: string): string }, { readonly name: "channel_id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * WITH manifest AS MATERIALIZED (
 *   SELECT
 *     row_number() OVER () AS ord,
 *     m.*
 *   FROM (
 *     SELECT
 *       delta_file.file_name,
 *       CASE WHEN delta_file.file_hash_bin IS NULL THEN delta_file.file_hash::text ELSE pg_catalog.encode(delta_file.file_hash_bin, 'hex') END AS file_hash,
 *       CASE WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name END AS s3_path,
 *       delta_file.file_size,
 *       version_size.expected
 *     FROM public.version_files AS version_file
 *     CROSS JOIN LATERAL (SELECT pg_catalog.cardinality(version_file.file_ids) AS expected OFFSET 0) AS version_size
 *     CROSS JOIN LATERAL pg_catalog.unnest(version_file.file_ids) WITH ORDINALITY AS entry (file_id, ord)
 *     INNER JOIN public.delta_files AS delta_file ON delta_file.id = entry.file_id
 *     LEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id
 *     WHERE version_file.app_version_id = :versionId::bigint
 *       AND (delta_file.path_session_id IS NULL OR delta_session.id IS NOT NULL)
 *     ORDER BY entry.ord
 *   ) AS m
 * ),
 * est AS (
 *   SELECT COALESCE(SUM(
 *     pg_catalog.octet_length(pg_catalog.to_json(manifest.file_name)::text)
 *     + pg_catalog.octet_length(pg_catalog.to_json(manifest.s3_path)::text)
 *     + 2 * pg_catalog.octet_length(pg_catalog.to_json(manifest.file_hash)::text)
 *     + COALESCE(pg_catalog.octet_length(pg_catalog.to_json(manifest.file_size)::text), 4)
 *     + 128
 *   ), 0) + 4096 AS estimated_bytes
 *   FROM manifest
 * )
 * SELECT
 *   est.estimated_bytes,
 *   manifest.file_name,
 *   manifest.file_hash,
 *   manifest.s3_path,
 *   manifest.file_size,
 *   manifest.expected
 * FROM est
 * LEFT JOIN manifest
 *   ON est.estimated_bytes <= :limitBytes
 * ORDER BY manifest.ord
 * ```
 */
export const readPluginStateManifestRows = reylo.definePostgresQuery({
  sql: "WITH manifest AS MATERIALIZED (\n  SELECT\n    row_number() OVER () AS ord,\n    m.*\n  FROM (\n    SELECT\n      delta_file.file_name,\n      CASE WHEN delta_file.file_hash_bin IS NULL THEN delta_file.file_hash::text ELSE pg_catalog.encode(delta_file.file_hash_bin, 'hex') END AS file_hash,\n      CASE WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name END AS s3_path,\n      delta_file.file_size,\n      version_size.expected\n    FROM public.version_files AS version_file\n    CROSS JOIN LATERAL (SELECT pg_catalog.cardinality(version_file.file_ids) AS expected OFFSET 0) AS version_size\n    CROSS JOIN LATERAL pg_catalog.unnest(version_file.file_ids) WITH ORDINALITY AS entry (file_id, ord)\n    INNER JOIN public.delta_files AS delta_file ON delta_file.id = entry.file_id\n    LEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id\n    WHERE version_file.app_version_id = :versionId::bigint\n      AND (delta_file.path_session_id IS NULL OR delta_session.id IS NOT NULL)\n    ORDER BY entry.ord\n  ) AS m\n),\nest AS (\n  SELECT COALESCE(SUM(\n    pg_catalog.octet_length(pg_catalog.to_json(manifest.file_name)::text)\n    + pg_catalog.octet_length(pg_catalog.to_json(manifest.s3_path)::text)\n    + 2 * pg_catalog.octet_length(pg_catalog.to_json(manifest.file_hash)::text)\n    + COALESCE(pg_catalog.octet_length(pg_catalog.to_json(manifest.file_size)::text), 4)\n    + 128\n  ), 0) + 4096 AS estimated_bytes\n  FROM manifest\n)\nSELECT\n  est.estimated_bytes,\n  manifest.file_name,\n  manifest.file_hash,\n  manifest.s3_path,\n  manifest.file_size,\n  manifest.expected\nFROM est\nLEFT JOIN manifest\n  ON est.estimated_bytes <= :limitBytes\nORDER BY manifest.ord\n",
  params: ["versionId","limitBytes"],
  cardinality: "many",
  readOnly: true,
  text: "WITH manifest AS MATERIALIZED (\n  SELECT\n    row_number() OVER () AS ord,\n    m.*\n  FROM (\n    SELECT\n      delta_file.file_name,\n      CASE WHEN delta_file.file_hash_bin IS NULL THEN delta_file.file_hash::text ELSE pg_catalog.encode(delta_file.file_hash_bin, 'hex') END AS file_hash,\n      CASE WHEN delta_file.path_sha IS NULL THEN delta_file.s3_path::text ELSE 'orgs/' || delta_file.path_org::text || '/apps/' || delta_file.app_id || '/delta/' || COALESCE(pg_catalog.encode(COALESCE(delta_file.path_session, delta_session.session), 'hex') || '/', '') || pg_catalog.encode(delta_file.path_sha, 'hex') || '_' || delta_file.file_name END AS s3_path,\n      delta_file.file_size,\n      version_size.expected\n    FROM public.version_files AS version_file\n    CROSS JOIN LATERAL (SELECT pg_catalog.cardinality(version_file.file_ids) AS expected OFFSET 0) AS version_size\n    CROSS JOIN LATERAL pg_catalog.unnest(version_file.file_ids) WITH ORDINALITY AS entry (file_id, ord)\n    INNER JOIN public.delta_files AS delta_file ON delta_file.id = entry.file_id\n    LEFT JOIN public.delta_sessions AS delta_session ON delta_session.id = delta_file.path_session_id\n    WHERE version_file.app_version_id = $1::bigint\n      AND (delta_file.path_session_id IS NULL OR delta_session.id IS NOT NULL)\n    ORDER BY entry.ord\n  ) AS m\n),\nest AS (\n  SELECT COALESCE(SUM(\n    pg_catalog.octet_length(pg_catalog.to_json(manifest.file_name)::text)\n    + pg_catalog.octet_length(pg_catalog.to_json(manifest.s3_path)::text)\n    + 2 * pg_catalog.octet_length(pg_catalog.to_json(manifest.file_hash)::text)\n    + COALESCE(pg_catalog.octet_length(pg_catalog.to_json(manifest.file_size)::text), 4)\n    + 128\n  ), 0) + 4096 AS estimated_bytes\n  FROM manifest\n)\nSELECT\n  est.estimated_bytes,\n  manifest.file_name,\n  manifest.file_hash,\n  manifest.s3_path,\n  manifest.file_size,\n  manifest.expected\nFROM est\nLEFT JOIN manifest\n  ON est.estimated_bytes <= $2\nORDER BY manifest.ord",
  order: ["versionId","limitBytes"],
  marks: [[1194,1196],[1922,1924]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"limitBytes":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [["estimated_bytes","int8"],["file_name","text"],["file_hash","text"],["s3_path","text"],["file_size","int8"],["expected","int"]],
  readers: { int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "estimated_bytes": v[0], "file_name": v[1], "file_hash": v[2], "s3_path": v[3], "file_size": v[4], "expected": v[5] }),
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/read_plugin_state_manifest_rows.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string; limitBytes: number | bigint | string }, { estimated_bytes: bigint; file_name: string | null; file_hash: string | null; s3_path: string | null; file_size: bigint | null; expected: number | null }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": readPluginStateManifestRows.StandardQuery;
};
export declare namespace readPluginStateManifestRows {
  type Params = { versionId: number | bigint | string; limitBytes: number | bigint | string };
  type Row = { estimated_bytes: bigint; file_name: string | null; file_hash: string | null; s3_path: string | null; file_size: bigint | null; expected: number | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "estimated_bytes"; decode(value: string): bigint }, { readonly name: "file_name"; decode(value: string): string }, { readonly name: "file_hash"; decode(value: string): string }, { readonly name: "s3_path"; decode(value: string): string }, { readonly name: "file_size"; decode(value: string): bigint }, { readonly name: "expected"; decode(value: string): number }] } }
}

/**
 * ```sql
 * SELECT o.customer_id, COALESCE((pg_catalog.to_jsonb(o) ->> 'has_usage_credits')::boolean, false) AS has_credits
 * FROM public.orgs o
 * WHERE o.id = :ownerOrg::uuid
 * ```
 */
export const readPluginStateOrgPlan = reylo.definePostgresQuery({
  sql: "SELECT o.customer_id, COALESCE((pg_catalog.to_jsonb(o) ->> 'has_usage_credits')::boolean, false) AS has_credits\nFROM public.orgs o\nWHERE o.id = :ownerOrg::uuid\n",
  params: ["ownerOrg"],
  cardinality: "maybeOne",
  text: "SELECT o.customer_id, COALESCE((pg_catalog.to_jsonb(o) ->> 'has_usage_credits')::boolean, false) AS has_credits\nFROM public.orgs o\nWHERE o.id = $1::uuid",
  order: ["ownerOrg"],
  marks: [[144,146]],
  inputs: {"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["customer_id","text"],["has_credits","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "customer_id": v[0], "has_credits": v[1] }),
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/read_plugin_state_org_plan.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ ownerOrg: string }, { customer_id: string | null; has_credits: boolean }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": readPluginStateOrgPlan.StandardQuery;
};
export declare namespace readPluginStateOrgPlan {
  type Params = { ownerOrg: string };
  type Row = { customer_id: string | null; has_credits: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "customer_id"; decode(value: string): string }, { readonly name: "has_credits"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT s.status, s.trial_at::text AS trial_at, (s.trial_at::date)::text AS trial_date,
 *   s.mau_exceeded, s.storage_exceeded, s.bandwidth_exceeded
 * FROM public.stripe_info s
 * WHERE s.customer_id = :customerId
 * LIMIT 1
 * ```
 */
export const readPluginStateStripeInfo = reylo.definePostgresQuery({
  sql: "SELECT s.status, s.trial_at::text AS trial_at, (s.trial_at::date)::text AS trial_date,\n  s.mau_exceeded, s.storage_exceeded, s.bandwidth_exceeded\nFROM public.stripe_info s\nWHERE s.customer_id = :customerId\nLIMIT 1\n",
  params: ["customerId"],
  cardinality: "maybeOne",
  text: "SELECT s.status, s.trial_at::text AS trial_at, (s.trial_at::date)::text AS trial_date,\n  s.mau_exceeded, s.storage_exceeded, s.bandwidth_exceeded\nFROM public.stripe_info s\nWHERE s.customer_id = $1\nLIMIT 1",
  order: ["customerId"],
  marks: [[194,196]],
  inputs: {"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["status","text"],["trial_at","text"],["trial_date","text"],["mau_exceeded","bool"],["storage_exceeded","bool"],["bandwidth_exceeded","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "status": v[0], "trial_at": v[1], "trial_date": v[2], "mau_exceeded": v[3], "storage_exceeded": v[4], "bandwidth_exceeded": v[5] }),
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/read_plugin_state_stripe_info.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ customerId: string }, { status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null; trial_at: string; trial_date: string; mau_exceeded: boolean | null; storage_exceeded: boolean | null; bandwidth_exceeded: boolean | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": readPluginStateStripeInfo.StandardQuery;
};
export declare namespace readPluginStateStripeInfo {
  type Params = { customerId: string };
  type Row = { status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null; trial_at: string; trial_date: string; mau_exceeded: boolean | null; storage_exceeded: boolean | null; bandwidth_exceeded: boolean | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }, { readonly name: "trial_at"; decode(value: string): string }, { readonly name: "trial_date"; decode(value: string): string }, { readonly name: "mau_exceeded"; decode(value: string): boolean }, { readonly name: "storage_exceeded"; decode(value: string): boolean }, { readonly name: "bandwidth_exceeded"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT app.app_id,
 *   EXISTS (SELECT 1 FROM public.plugin_state_sync_apps s WHERE s.app_id = app.app_id AND s.full_synced_at IS NOT NULL) AS fully_synced,
 *   EXISTS (SELECT 1 FROM public.plugin_state_sync_pending p WHERE p.app_id = app.app_id AND p.kind = 'full') AS pending_full,
 *   EXISTS (SELECT 1 FROM public.plugin_state_sync_failed f WHERE f.app_id = app.app_id AND f.kind = 'full') AS archived_full
 * FROM pg_catalog.unnest(:appIds::text[]) AS app(app_id)
 * ```
 *
 * Postgres reads every row of plugin_state_sync_pending: no index serves its filter kind = 'full'::text.
 *
 * Postgres reads every row of plugin_state_sync_failed: no index serves its filter kind = 'full'::text.
 */
export const readPluginStateSyncStatuses = reylo.definePostgresQuery({
  sql: "SELECT app.app_id,\n  EXISTS (SELECT 1 FROM public.plugin_state_sync_apps s WHERE s.app_id = app.app_id AND s.full_synced_at IS NOT NULL) AS fully_synced,\n  EXISTS (SELECT 1 FROM public.plugin_state_sync_pending p WHERE p.app_id = app.app_id AND p.kind = 'full') AS pending_full,\n  EXISTS (SELECT 1 FROM public.plugin_state_sync_failed f WHERE f.app_id = app.app_id AND f.kind = 'full') AS archived_full\nFROM pg_catalog.unnest(:appIds::text[]) AS app(app_id)\n",
  params: ["appIds"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT app.app_id,\n  EXISTS (SELECT 1 FROM public.plugin_state_sync_apps s WHERE s.app_id = app.app_id AND s.full_synced_at IS NOT NULL) AS fully_synced,\n  EXISTS (SELECT 1 FROM public.plugin_state_sync_pending p WHERE p.app_id = app.app_id AND p.kind = 'full') AS pending_full,\n  EXISTS (SELECT 1 FROM public.plugin_state_sync_failed f WHERE f.app_id = app.app_id AND f.kind = 'full') AS archived_full\nFROM pg_catalog.unnest($1::text[]) AS app(app_id)",
  order: ["appIds"],
  marks: [[426,428]],
  inputs: {"appIds":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false}},
  columns: [["app_id","text"],["fully_synced","bool"],["pending_full","bool"],["archived_full","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "app_id": v[0], "fully_synced": v[1], "pending_full": v[2], "archived_full": v[3] }),
  source: "supabase/functions/_backend/triggers/queries/plugin_state_sync/read_plugin_state_sync_statuses.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appIds: string[] }, { app_id: string | null; fully_synced: boolean; pending_full: boolean; archived_full: boolean }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": readPluginStateSyncStatuses.StandardQuery;
};
export declare namespace readPluginStateSyncStatuses {
  type Params = { appIds: string[] };
  type Row = { app_id: string | null; fully_synced: boolean; pending_full: boolean; archived_full: boolean };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "app_id"; decode(value: string): string }, { readonly name: "fully_synced"; decode(value: string): boolean }, { readonly name: "pending_full"; decode(value: string): boolean }, { readonly name: "archived_full"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT refresh.calculated_until
 * FROM public.daily_storage_hourly_refreshes refresh
 * WHERE refresh.app_id = :appId
 *   AND refresh.owner_org = :ownerOrg::uuid
 *   AND refresh.cycle_start = :cycleStartDay::date
 *   AND refresh.segment_start = :segmentStart::timestamptz
 *   AND NOT EXISTS (
 *     SELECT 1
 *     FROM public.version_meta event
 *     WHERE event.app_id = refresh.app_id
 *       AND event.timestamp < pg_catalog.timezone('UTC', :coversUntil::timestamptz)
 *       AND event.recorded_at > pg_catalog.timezone('UTC', refresh.written_at) - interval '1 hour'
 *   )
 * ```
 */
export const readStorageHourlyRefreshedAt = reylo.definePostgresQuery({
  sql: "SELECT refresh.calculated_until\nFROM public.daily_storage_hourly_refreshes refresh\nWHERE refresh.app_id = :appId\n  AND refresh.owner_org = :ownerOrg::uuid\n  AND refresh.cycle_start = :cycleStartDay::date\n  AND refresh.segment_start = :segmentStart::timestamptz\n  AND NOT EXISTS (\n    SELECT 1\n    FROM public.version_meta event\n    WHERE event.app_id = refresh.app_id\n      AND event.timestamp < pg_catalog.timezone('UTC', :coversUntil::timestamptz)\n      AND event.recorded_at > pg_catalog.timezone('UTC', refresh.written_at) - interval '1 hour'\n  )\n",
  params: ["appId","ownerOrg","cycleStartDay","segmentStart","coversUntil"],
  cardinality: "maybeOne",
  readOnly: true,
  text: "SELECT refresh.calculated_until\nFROM public.daily_storage_hourly_refreshes refresh\nWHERE refresh.app_id = $1\n  AND refresh.owner_org = $2::uuid\n  AND refresh.cycle_start = $3::date\n  AND refresh.segment_start = $4::timestamptz\n  AND NOT EXISTS (\n    SELECT 1\n    FROM public.version_meta event\n    WHERE event.app_id = refresh.app_id\n      AND event.timestamp < pg_catalog.timezone('UTC', $5::timestamptz)\n      AND event.recorded_at > pg_catalog.timezone('UTC', refresh.written_at) - interval '1 hour'\n  )",
  order: ["appId","ownerOrg","cycleStartDay","segmentStart","coversUntil"],
  marks: [[106,108],[135,137],[172,174],[211,213],[389,391]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"cycleStartDay":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"segmentStart":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"coversUntil":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["calculated_until","timestamptz"]],
  readers: { timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "calculated_until": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/cron_stat_app/read_storage_hourly_refreshed_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; ownerOrg: string; cycleStartDay: string; segmentStart: string; coversUntil: string }, { calculated_until: string }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": readStorageHourlyRefreshedAt.StandardQuery;
};
export declare namespace readStorageHourlyRefreshedAt {
  type Params = { appId: string; ownerOrg: string; cycleStartDay: string; segmentStart: string; coversUntil: string };
  type Row = { calculated_until: string };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "calculated_until"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   vm.version_id,
 *   pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size > 0) AS added_at,
 *   (pg_catalog.array_agg(vm.size ORDER BY vm.timestamp, vm.size DESC) FILTER (WHERE vm.size > 0))[1] AS size,
 *   pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size < 0) AS removed_at
 * FROM public.version_meta vm
 * WHERE vm.app_id = :appId
 *   AND vm.timestamp < :calculationEnd::timestamp
 * GROUP BY vm.version_id, vm.lifetime
 * HAVING NOT (
 *   pg_catalog.bool_or(vm.size > 0)
 *   AND COALESCE(pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size < 0) < :earliestCycleStart::timestamp - INTERVAL '1 day', false)
 * )
 * ```
 */
export const readVersionStorageLifetimes = reylo.definePostgresQuery({
  sql: "SELECT\n  vm.version_id,\n  pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size > 0) AS added_at,\n  (pg_catalog.array_agg(vm.size ORDER BY vm.timestamp, vm.size DESC) FILTER (WHERE vm.size > 0))[1] AS size,\n  pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size < 0) AS removed_at\nFROM public.version_meta vm\nWHERE vm.app_id = :appId\n  AND vm.timestamp < :calculationEnd::timestamp\nGROUP BY vm.version_id, vm.lifetime\nHAVING NOT (\n  pg_catalog.bool_or(vm.size > 0)\n  AND COALESCE(pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size < 0) < :earliestCycleStart::timestamp - INTERVAL '1 day', false)\n)\n",
  params: ["appId","calculationEnd","earliestCycleStart"],
  cardinality: "many",
  readOnly: true,
  text: "SELECT\n  vm.version_id,\n  pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size > 0) AS added_at,\n  (pg_catalog.array_agg(vm.size ORDER BY vm.timestamp, vm.size DESC) FILTER (WHERE vm.size > 0))[1] AS size,\n  pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size < 0) AS removed_at\nFROM public.version_meta vm\nWHERE vm.app_id = $1\n  AND vm.timestamp < $2::timestamp\nGROUP BY vm.version_id, vm.lifetime\nHAVING NOT (\n  pg_catalog.bool_or(vm.size > 0)\n  AND COALESCE(pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size < 0) < $3::timestamp - INTERVAL '1 day', false)\n)",
  order: ["appId","calculationEnd","earliestCycleStart"],
  marks: [[322,324],[346,348],[516,518]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"calculationEnd":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false},"earliestCycleStart":{"type":{"kind":"datetime","tick":"1/1000000","min":"-4713-11-24T00:00:00","max":"+294276-12-31T23:59:59.999999","infinity":true,"label":"timestamp"},"kind":"timestamp","nullable":false}},
  columns: [["version_id","int8"],["added_at","timestamp"],["size","int8"],["removed_at","timestamp"]],
  readers: { int8: reylo.readInt8, timestamp: reylo.readTimestamp },
  row: (v) => ({ "version_id": v[0], "added_at": v[1], "size": v[2], "removed_at": v[3] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/cron_stat_app/read_version_storage_lifetimes.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; calculationEnd: string; earliestCycleStart: string }, { version_id: bigint; added_at: string | null; size: bigint | null; removed_at: string | null }, "many", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": readVersionStorageLifetimes.StandardQuery;
};
export declare namespace readVersionStorageLifetimes {
  type Params = { appId: string; calculationEnd: string; earliestCycleStart: string };
  type Row = { version_id: bigint; added_at: string | null; size: bigint | null; removed_at: string | null };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "version_id"; decode(value: string): bigint }, { readonly name: "added_at"; decode(value: string): string }, { readonly name: "size"; decode(value: string): bigint }, { readonly name: "removed_at"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT public.record_app_deletion_once(
 *   :appId::text,
 *   :ownerOrg::nullable(uuid),
 *   :createdAt::nullable(timestamptz),
 *   :transferHistory::jsonb
 * )
 * ```
 */
export const recordAppDeletionOnce = reylo.definePostgresQuery({
  sql: "SELECT public.record_app_deletion_once(\n  :appId::text,\n  :ownerOrg::nullable(uuid),\n  :createdAt::nullable(timestamptz),\n  :transferHistory::jsonb\n)\n",
  params: ["appId","ownerOrg","createdAt","transferHistory"],
  cardinality: "one",
  value: true,
  text: "SELECT public.record_app_deletion_once(\n  $1::text,\n  $2::uuid,\n  $3::timestamptz,\n  $4::jsonb\n)",
  order: ["appId","ownerOrg","createdAt","transferHistory"],
  marks: [[42,44],[54,56],[66,68],[85,87]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"createdAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"transferHistory":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["record_app_deletion_once","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "record_app_deletion_once": v[0] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/on_app_delete/record_app_deletion_once.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; ownerOrg?: string | null; createdAt?: string | null; transferHistory: JsonInput }, boolean | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": recordAppDeletionOnce.StandardQuery;
};
export declare namespace recordAppDeletionOnce {
  type Params = { appId: string; ownerOrg?: string | null; createdAt?: string | null; transferHistory: JsonInput };
  type Row = boolean | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "record_app_deletion_once"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * UPDATE public.stripe_info
 * SET dunning_emails = ARRAY(
 *   SELECT DISTINCT e
 *   FROM unnest(COALESCE(dunning_emails, '{}'::text[]) || :emails::text[]) AS e
 *   WHERE e IS NOT NULL AND e <> ''
 *   ORDER BY e
 * )
 * WHERE customer_id = :customerId
 * ```
 */
export const recordDunningEmails = reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET dunning_emails = ARRAY(\n  SELECT DISTINCT e\n  FROM unnest(COALESCE(dunning_emails, '{}'::text[]) || :emails::text[]) AS e\n  WHERE e IS NOT NULL AND e <> ''\n  ORDER BY e\n)\nWHERE customer_id = :customerId\n",
  params: ["emails","customerId"],
  cardinality: "none",
  text: "UPDATE public.stripe_info\nSET dunning_emails = ARRAY(\n  SELECT DISTINCT e\n  FROM unnest(COALESCE(dunning_emails, '{}'::text[]) || $1::text[]) AS e\n  WHERE e IS NOT NULL AND e <> ''\n  ORDER BY e\n)\nWHERE customer_id = $2",
  order: ["emails","customerId"],
  marks: [[130,132],[216,218]],
  inputs: {"emails":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/stripe_event/record_dunning_emails.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ emails: string[]; customerId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": recordDunningEmails.StandardQuery;
};
export declare namespace recordDunningEmails {
  type Params = { emails: string[]; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.deploy_history
 * SET install_stats_email_sent_at = NULL
 * WHERE id = :deployId AND app_id = :appId AND install_stats_email_sent_at = :reportClaimedAt::timestamptz
 * ```
 */
export const releaseDeployReportClaim = reylo.definePostgresQuery({
  sql: "UPDATE public.deploy_history\nSET install_stats_email_sent_at = NULL\nWHERE id = :deployId AND app_id = :appId AND install_stats_email_sent_at = :reportClaimedAt::timestamptz\n",
  params: ["deployId","appId","reportClaimedAt"],
  cardinality: "none",
  text: "UPDATE public.deploy_history\nSET install_stats_email_sent_at = NULL\nWHERE id = $1 AND app_id = $2 AND install_stats_email_sent_at = $3::timestamptz",
  order: ["deployId","appId","reportClaimedAt"],
  marks: [[79,81],[95,97],[132,134]],
  inputs: {"deployId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"reportClaimedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/cron_email/release_deploy_report_claim.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deployId: number | bigint | string; appId: string; reportClaimedAt: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": releaseDeployReportClaim.StandardQuery;
};
export declare namespace releaseDeployReportClaim {
  type Params = { deployId: number | bigint | string; appId: string; reportClaimedAt: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT public.replace_app_storage_hourly(
 *   p_app_id => :appId::varchar,
 *   p_owner_org => :ownerOrg::uuid,
 *   p_cycle_start_day => :cycleStartDay::date,
 *   p_cycle_end_day => :cycleEndDay::date,
 *   p_end_exclusive_day => :endExclusiveDay::date,
 *   p_segment_start => :segmentStart::timestamptz,
 *   p_rows => :rows::jsonb,
 *   p_written_at => :writtenAt::timestamptz,
 *   p_require_current_owner => :requireCurrentOwner::boolean,
 *   p_app_uuid => :appUuid::nullable(uuid),
 *   p_calculated_until => :calculatedUntil::timestamptz,
 *   p_transfer_count => :transferCount::nullable(integer)
 * )
 * ```
 */
export const replaceAppStorageHourly = reylo.definePostgresQuery({
  sql: "SELECT public.replace_app_storage_hourly(\n  p_app_id => :appId::varchar,\n  p_owner_org => :ownerOrg::uuid,\n  p_cycle_start_day => :cycleStartDay::date,\n  p_cycle_end_day => :cycleEndDay::date,\n  p_end_exclusive_day => :endExclusiveDay::date,\n  p_segment_start => :segmentStart::timestamptz,\n  p_rows => :rows::jsonb,\n  p_written_at => :writtenAt::timestamptz,\n  p_require_current_owner => :requireCurrentOwner::boolean,\n  p_app_uuid => :appUuid::nullable(uuid),\n  p_calculated_until => :calculatedUntil::timestamptz,\n  p_transfer_count => :transferCount::nullable(integer)\n)\n",
  params: ["appId","ownerOrg","cycleStartDay","cycleEndDay","endExclusiveDay","segmentStart","rows","writtenAt","requireCurrentOwner","appUuid","calculatedUntil","transferCount"],
  cardinality: "one",
  value: true,
  text: "SELECT public.replace_app_storage_hourly(\n  p_app_id => $1::varchar,\n  p_owner_org => $2::uuid,\n  p_cycle_start_day => $3::date,\n  p_cycle_end_day => $4::date,\n  p_end_exclusive_day => $5::date,\n  p_segment_start => $6::timestamptz,\n  p_rows => $7::jsonb,\n  p_written_at => $8::timestamptz,\n  p_require_current_owner => $9::boolean,\n  p_app_uuid => $10::uuid,\n  p_calculated_until => $11::timestamptz,\n  p_transfer_count => $12::integer\n)",
  order: ["appId","ownerOrg","cycleStartDay","cycleEndDay","endExclusiveDay","segmentStart","rows","writtenAt","requireCurrentOwner","appUuid","calculatedUntil","transferCount"],
  marks: [[56,58],[86,88],[119,121],[150,152],[185,187],[216,218],[245,247],[274,276],[320,322],[349,352],[384,387],[424,427]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"cycleStartDay":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"cycleEndDay":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"endExclusiveDay":{"type":{"kind":"date","min":"-4713-11-24","max":"+5874897-12-31","infinity":true,"label":"date"},"kind":"date","nullable":false},"segmentStart":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"rows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"writtenAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"requireCurrentOwner":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"appUuid":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":true},"calculatedUntil":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"transferCount":{"type":{"kind":"integer","bits":32,"label":"int4"},"kind":"int","nullable":true}},
  columns: [["replace_app_storage_hourly","text"]],
  row: (v) => ({ "replace_app_storage_hourly": v[0] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/cron_stat_app/replace_app_storage_hourly.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; ownerOrg: string; cycleStartDay: string; cycleEndDay: string; endExclusiveDay: string; segmentStart: string; rows: JsonInput; writtenAt: string; requireCurrentOwner: boolean; appUuid?: string | null; calculatedUntil: string; transferCount?: number | null }, string | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": replaceAppStorageHourly.StandardQuery;
};
export declare namespace replaceAppStorageHourly {
  type Params = { appId: string; ownerOrg: string; cycleStartDay: string; cycleEndDay: string; endExclusiveDay: string; segmentStart: string; rows: JsonInput; writtenAt: string; requireCurrentOwner: boolean; appUuid?: string | null; calculatedUntil: string; transferCount?: number | null };
  type Row = string | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "replace_app_storage_hourly"; decode(value: string): string }] } }
}

/**
 * ```sql
 * SELECT
 *   dh.id, dh.app_id, dh.owner_org, dh.version_id, dh.channel_id,
 *   dh.deployed_at, v.name AS version_name, c.name AS channel_name,
 *   a.name AS app_name,
 *   CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END AS platform
 * FROM public.deploy_history dh, public.apps a, public.channels c, public.app_versions v
 * WHERE dh.id = :deployId AND dh.app_id = :appId
 *   AND dh.install_stats_email_sent_at = :reportClaimedAt::timestamptz
 *   AND dh.deployed_at <= now() - interval '24 hours'
 *   AND dh.deployed_at > now() - interval '48 hours'
 *   AND a.app_id = dh.app_id AND a.owner_org = dh.owner_org
 *   AND c.id = dh.channel_id AND c.app_id = dh.app_id AND c.owner_org = dh.owner_org
 *   AND c.public AND (c.ios OR c.android) AND c.paused_at IS NULL
 *   AND c.version = dh.version_id
 *   AND v.id = dh.version_id AND v.app_id = dh.app_id AND v.owner_org = dh.owner_org
 *   AND NOT v.deleted AND v.deleted_at IS NULL
 *   AND NOT EXISTS (
 *     SELECT 1 FROM public.deploy_history newer
 *     JOIN public.channels nc ON nc.id = newer.channel_id
 *     WHERE newer.app_id = dh.app_id
 *       AND (newer.deployed_at, newer.id) > (dh.deployed_at, dh.id)
 *       AND nc.public AND (nc.ios OR nc.android)
 *       AND CASE WHEN nc.ios AND NOT nc.android THEN 'ios' WHEN nc.android AND NOT nc.ios THEN 'android' ELSE 'all' END
 *         = CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END
 *   )
 * ```
 */
export const selectDeployReportEligible = reylo.definePostgresQuery({
  sql: "SELECT\n  dh.id, dh.app_id, dh.owner_org, dh.version_id, dh.channel_id,\n  dh.deployed_at, v.name AS version_name, c.name AS channel_name,\n  a.name AS app_name,\n  CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END AS platform\nFROM public.deploy_history dh, public.apps a, public.channels c, public.app_versions v\nWHERE dh.id = :deployId AND dh.app_id = :appId\n  AND dh.install_stats_email_sent_at = :reportClaimedAt::timestamptz\n  AND dh.deployed_at <= now() - interval '24 hours'\n  AND dh.deployed_at > now() - interval '48 hours'\n  AND a.app_id = dh.app_id AND a.owner_org = dh.owner_org\n  AND c.id = dh.channel_id AND c.app_id = dh.app_id AND c.owner_org = dh.owner_org\n  AND c.public AND (c.ios OR c.android) AND c.paused_at IS NULL\n  AND c.version = dh.version_id\n  AND v.id = dh.version_id AND v.app_id = dh.app_id AND v.owner_org = dh.owner_org\n  AND NOT v.deleted AND v.deleted_at IS NULL\n  AND NOT EXISTS (\n    SELECT 1 FROM public.deploy_history newer\n    JOIN public.channels nc ON nc.id = newer.channel_id\n    WHERE newer.app_id = dh.app_id\n      AND (newer.deployed_at, newer.id) > (dh.deployed_at, dh.id)\n      AND nc.public AND (nc.ios OR nc.android)\n      AND CASE WHEN nc.ios AND NOT nc.android THEN 'ios' WHEN nc.android AND NOT nc.ios THEN 'android' ELSE 'all' END\n        = CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END\n  )\n",
  params: ["deployId","appId","reportClaimedAt"],
  cardinality: "maybeOne",
  text: "SELECT\n  dh.id, dh.app_id, dh.owner_org, dh.version_id, dh.channel_id,\n  dh.deployed_at, v.name AS version_name, c.name AS channel_name,\n  a.name AS app_name,\n  CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END AS platform\nFROM public.deploy_history dh, public.apps a, public.channels c, public.app_versions v\nWHERE dh.id = $1 AND dh.app_id = $2\n  AND dh.install_stats_email_sent_at = $3::timestamptz\n  AND dh.deployed_at <= now() - interval '24 hours'\n  AND dh.deployed_at > now() - interval '48 hours'\n  AND a.app_id = dh.app_id AND a.owner_org = dh.owner_org\n  AND c.id = dh.channel_id AND c.app_id = dh.app_id AND c.owner_org = dh.owner_org\n  AND c.public AND (c.ios OR c.android) AND c.paused_at IS NULL\n  AND c.version = dh.version_id\n  AND v.id = dh.version_id AND v.app_id = dh.app_id AND v.owner_org = dh.owner_org\n  AND NOT v.deleted AND v.deleted_at IS NULL\n  AND NOT EXISTS (\n    SELECT 1 FROM public.deploy_history newer\n    JOIN public.channels nc ON nc.id = newer.channel_id\n    WHERE newer.app_id = dh.app_id\n      AND (newer.deployed_at, newer.id) > (dh.deployed_at, dh.id)\n      AND nc.public AND (nc.ios OR nc.android)\n      AND CASE WHEN nc.ios AND NOT nc.android THEN 'ios' WHEN nc.android AND NOT nc.ios THEN 'android' ELSE 'all' END\n        = CASE WHEN c.ios AND NOT c.android THEN 'ios' WHEN c.android AND NOT c.ios THEN 'android' ELSE 'all' END\n  )",
  order: ["deployId","appId","reportClaimedAt"],
  marks: [[378,380],[397,399],[439,441]],
  inputs: {"deployId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"reportClaimedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [["id","int8"],["app_id","text"],["owner_org","text"],["version_id","int8"],["channel_id","int8"],["deployed_at","timestamptz"],["version_name","text"],["channel_name","text"],["app_name","text"],["platform","text"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "app_id": v[1], "owner_org": v[2], "version_id": v[3], "channel_id": v[4], "deployed_at": v[5], "version_name": v[6], "channel_name": v[7], "app_name": v[8], "platform": v[9] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/cron_email/select_deploy_report_eligible.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deployId: number | bigint | string; appId: string; reportClaimedAt: string }, { id: bigint; app_id: string; owner_org: string; version_id: bigint; channel_id: bigint; deployed_at: string; version_name: string; channel_name: string; app_name: string | null; platform: "ios" | "android" | "all" }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": selectDeployReportEligible.StandardQuery;
};
export declare namespace selectDeployReportEligible {
  type Params = { deployId: number | bigint | string; appId: string; reportClaimedAt: string };
  type Row = { id: bigint; app_id: string; owner_org: string; version_id: bigint; channel_id: bigint; deployed_at: string; version_name: string; channel_name: string; app_name: string | null; platform: "ios" | "android" | "all" };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }, { readonly name: "app_id"; decode(value: string): string }, { readonly name: "owner_org"; decode(value: string): string }, { readonly name: "version_id"; decode(value: string): bigint }, { readonly name: "channel_id"; decode(value: string): bigint }, { readonly name: "deployed_at"; decode(value: string): string }, { readonly name: "version_name"; decode(value: string): string }, { readonly name: "channel_name"; decode(value: string): string }, { readonly name: "app_name"; decode(value: string): string }, { readonly name: "platform"; decode(value: string): "ios" | "android" | "all" }] } }
}

/**
 * ```sql
 * UPDATE public.stripe_info
 * SET canceled_at = :canceledAt
 * WHERE customer_id = :customerId
 * ```
 */
export const setStripeInfoCanceledAt = reylo.definePostgresQuery({
  sql: "UPDATE public.stripe_info\nSET canceled_at = :canceledAt\nWHERE customer_id = :customerId\n",
  params: ["canceledAt","customerId"],
  cardinality: "none",
  text: "UPDATE public.stripe_info\nSET canceled_at = $1\nWHERE customer_id = $2",
  order: ["canceledAt","customerId"],
  marks: [[44,46],[67,69]],
  inputs: {"canceledAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/stripe_event/set_stripe_info_canceled_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ canceledAt?: string | null; customerId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": setStripeInfoCanceledAt.StandardQuery;
};
export declare namespace setStripeInfoCanceledAt {
  type Params = { canceledAt?: string | null; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.channels ch
 * SET auto_pause_last_checked_at = :checkedAt::timestamptz
 * FROM ROWS FROM (pg_catalog.unnest(:channelIds::bigint[]), pg_catalog.unnest(:rolloutVersions::bigint[])) AS checked(id, rollout_version)
 * WHERE ch.id = checked.id
 *   AND ch.rollout_version = checked.rollout_version
 *   AND ch.rollout_enabled = true
 *   AND ch.rollout_percentage_bps > 0
 *   AND ch.rollout_paused_at IS NULL
 * RETURNING ch.id
 * ```
 *
 * Postgres reads every row of channels: no index serves its filter rollout_enabled AND (rollout_paused_at IS NULL) AND (rollout_percentage_bps > 0).
 */
export const stampCheckedRolloutChannels = reylo.definePostgresQuery({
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
  source: "supabase/functions/_backend/triggers/queries/cron_rollout_auto_pause/stamp_checked_rollout_channels.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ checkedAt: string; channelIds: (number | bigint | string)[]; rolloutVersions: (number | bigint | string)[] }, { id: bigint }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": stampCheckedRolloutChannels.StandardQuery;
};
export declare namespace stampCheckedRolloutChannels {
  type Params = { checkedAt: string; channelIds: (number | bigint | string)[]; rolloutVersions: (number | bigint | string)[] };
  type Row = { id: bigint };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): bigint }] } }
}

/**
 * ```sql
 * SELECT *
 * FROM public.top_up_usage_credits(
 *   p_org_id => :orgId,
 *   p_amount => :amount,
 *   p_source => :source,
 *   p_notes => :notes,
 *   p_source_ref => :sourceRef::jsonb
 * )
 * ```
 */
export const topUpUsageCredits = reylo.definePostgresQuery({
  sql: "SELECT *\nFROM public.top_up_usage_credits(\n  p_org_id => :orgId,\n  p_amount => :amount,\n  p_source => :source,\n  p_notes => :notes,\n  p_source_ref => :sourceRef::jsonb\n)\n",
  params: ["orgId","amount","source","notes","sourceRef"],
  cardinality: "many",
  text: "SELECT *\nFROM public.top_up_usage_credits(\n  p_org_id => $1,\n  p_amount => $2,\n  p_source => $3,\n  p_notes => $4,\n  p_source_ref => $5::jsonb\n)",
  order: ["orgId","amount","source","notes","sourceRef"],
  marks: [[57,59],[75,77],[93,95],[110,112],[132,134]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"amount":{"type":{"kind":"decimal","min_scale":0,"max_scale":16383,"exclusive_min":"-1e131072","exclusive_max":"1e131072","infinity":true,"nan":true,"label":"numeric"},"kind":"decimal","nullable":false},"source":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"notes":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"sourceRef":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [["grant_id","text"],["transaction_id","int8"],["available_credits","decimal"],["total_credits","decimal"],["next_expiration","timestamptz"]],
  readers: { int8: reylo.readInt8, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "grant_id": v[0], "transaction_id": v[1], "available_credits": v[2], "total_credits": v[3], "next_expiration": v[4] }),
  jsonWriter: reylo.jsonWriter,
  valueChecks: { nonFinite: reylo.nonFiniteCheck },
  source: "supabase/functions/_backend/triggers/queries/stripe_event/top_up_usage_credits.sql",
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
 * UPDATE public.org_stats_refresh_state
 * SET stats_refresh_requested_at = timezone('UTC', clock_timestamp())
 * WHERE org_id = :orgId::uuid
 * ```
 */
export const touchOrgStatsRefreshRequested = reylo.definePostgresQuery({
  sql: "UPDATE public.org_stats_refresh_state\nSET stats_refresh_requested_at = timezone('UTC', clock_timestamp())\nWHERE org_id = :orgId::uuid\n",
  params: ["orgId"],
  cardinality: "none",
  text: "UPDATE public.org_stats_refresh_state\nSET stats_refresh_requested_at = timezone('UTC', clock_timestamp())\nWHERE org_id = $1::uuid",
  order: ["orgId"],
  marks: [[121,123]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/stripe_event/touch_org_stats_refresh_requested.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "org_id"; table: "org_stats_refresh_state" };
  "23503": { constraint: "org_stats_refresh_state_org_id_fkey"; table: "org_stats_refresh_state" | "orgs" };
  "23505": { constraint: "org_stats_refresh_state_pkey"; table: "org_stats_refresh_state" };
  "23514": { table: "org_stats_refresh_state" };
}>> & {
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

/**
 * ```sql
 * UPDATE public.channels
 * SET version = NULL
 * WHERE version = :versionId
 * ```
 */
export const unlinkChannelsByVersion = reylo.definePostgresQuery({
  sql: "UPDATE public.channels\nSET version = NULL\nWHERE version = :versionId\n",
  params: ["versionId"],
  cardinality: "none",
  text: "UPDATE public.channels\nSET version = NULL\nWHERE version = $1",
  order: ["versionId"],
  marks: [[58,60]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/cron_clear_versions/unlink_channels_by_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": unlinkChannelsByVersion.StandardQuery;
};
export declare namespace unlinkChannelsByVersion {
  type Params = { versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.channels
 * SET rollout_version = NULL, updated_at = :updatedAt
 * WHERE app_id = :appId AND rollout_version = :versionId
 * ```
 */
export const unlinkChannelsRolloutVersionForApp = reylo.definePostgresQuery({
  sql: "UPDATE public.channels\nSET rollout_version = NULL, updated_at = :updatedAt\nWHERE app_id = :appId AND rollout_version = :versionId\n",
  params: ["updatedAt","appId","versionId"],
  cardinality: "none",
  text: "UPDATE public.channels\nSET rollout_version = NULL, updated_at = $1\nWHERE app_id = $2 AND rollout_version = $3",
  order: ["updatedAt","appId","versionId"],
  marks: [[64,66],[82,84],[107,109]],
  inputs: {"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/on_version_update/unlink_channels_rollout_version_for_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ updatedAt: string; appId: string; versionId: number | bigint | string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": unlinkChannelsRolloutVersionForApp.StandardQuery;
};
export declare namespace unlinkChannelsRolloutVersionForApp {
  type Params = { updatedAt: string; appId: string; versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.channels
 * SET version = NULL, updated_at = :updatedAt
 * WHERE app_id = :appId AND version = :versionId
 * ```
 */
export const unlinkChannelsVersionForApp = reylo.definePostgresQuery({
  sql: "UPDATE public.channels\nSET version = NULL, updated_at = :updatedAt\nWHERE app_id = :appId AND version = :versionId\n",
  params: ["updatedAt","appId","versionId"],
  cardinality: "none",
  text: "UPDATE public.channels\nSET version = NULL, updated_at = $1\nWHERE app_id = $2 AND version = $3",
  order: ["updatedAt","appId","versionId"],
  marks: [[56,58],[74,76],[91,93]],
  inputs: {"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/on_version_update/unlink_channels_version_for_app.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ updatedAt: string; appId: string; versionId: number | bigint | string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": unlinkChannelsVersionForApp.StandardQuery;
};
export declare namespace unlinkChannelsVersionForApp {
  type Params = { updatedAt: string; appId: string; versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.apps
 * SET last_version = :lastVersion
 * WHERE app_id = :appId AND owner_org = :ownerOrg
 * ```
 */
export const updateAppLastVersion = reylo.definePostgresQuery({
  sql: "UPDATE public.apps\nSET last_version = :lastVersion\nWHERE app_id = :appId AND owner_org = :ownerOrg\n",
  params: ["lastVersion","appId","ownerOrg"],
  cardinality: "none",
  text: "UPDATE public.apps\nSET last_version = $1\nWHERE app_id = $2 AND owner_org = $3",
  order: ["lastVersion","appId","ownerOrg"],
  marks: [[38,40],[56,58],[75,77]],
  inputs: {"lastVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":true},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/on_version_create/update_app_last_version.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ lastVersion?: string | null; appId: string; ownerOrg: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": updateAppLastVersion.StandardQuery;
};
export declare namespace updateAppLastVersion {
  type Params = { lastVersion?: string | null; appId: string; ownerOrg: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.build_requests SET
 *   status = :status,
 *   last_error = :lastError,
 *   runner_wait_seconds = CASE WHEN :hasRunnerWait::boolean THEN :runnerWaitSeconds::nullable(bigint) ELSE runner_wait_seconds END,
 *   started_at = COALESCE(:startedAt::nullable(timestamptz), started_at),
 *   completed_at = COALESCE(:completedAt::nullable(timestamptz), completed_at),
 *   xcode_version = COALESCE(:xcodeVersion::nullable(text), xcode_version),
 *   updated_at = :updatedAt::timestamptz
 * WHERE id = :id AND status = :previousStatus
 * RETURNING id
 * ```
 */
export const updateBuildRequestIfStatus = reylo.definePostgresQuery({
  sql: "UPDATE public.build_requests SET\n  status = :status,\n  last_error = :lastError,\n  runner_wait_seconds = CASE WHEN :hasRunnerWait::boolean THEN :runnerWaitSeconds::nullable(bigint) ELSE runner_wait_seconds END,\n  started_at = COALESCE(:startedAt::nullable(timestamptz), started_at),\n  completed_at = COALESCE(:completedAt::nullable(timestamptz), completed_at),\n  xcode_version = COALESCE(:xcodeVersion::nullable(text), xcode_version),\n  updated_at = :updatedAt::timestamptz\nWHERE id = :id AND status = :previousStatus\nRETURNING id\n",
  params: ["status","lastError","hasRunnerWait","runnerWaitSeconds","startedAt","completedAt","xcodeVersion","updatedAt","id","previousStatus"],
  cardinality: "maybeOne",
  text: "UPDATE public.build_requests SET\n  status = $1,\n  last_error = $2,\n  runner_wait_seconds = CASE WHEN $3::boolean THEN $4::bigint ELSE runner_wait_seconds END,\n  started_at = COALESCE($5::timestamptz, started_at),\n  completed_at = COALESCE($6::timestamptz, completed_at),\n  xcode_version = COALESCE($7::text, xcode_version),\n  updated_at = $8::timestamptz\nWHERE id = $9 AND status = $10\nRETURNING id",
  order: ["status","lastError","hasRunnerWait","runnerWaitSeconds","startedAt","completedAt","xcodeVersion","updatedAt","id","previousStatus"],
  marks: [[44,46],[63,65],[101,103],[118,120],[183,185],[239,241],[298,300],[339,341],[366,368],[382,385]],
  inputs: {"status":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"lastError":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"hasRunnerWait":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"runnerWaitSeconds":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"startedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"completedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true},"xcodeVersion":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"updatedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"id":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"previousStatus":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/cron_reconcile_build_status/update_build_request_if_status.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ status: string; lastError?: string | null; hasRunnerWait: boolean; runnerWaitSeconds?: number | bigint | string | null; startedAt?: string | null; completedAt?: string | null; xcodeVersion?: string | null; updatedAt: string; id: string; previousStatus: string }, { id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": updateBuildRequestIfStatus.StandardQuery;
};
export declare namespace updateBuildRequestIfStatus {
  type Params = { status: string; lastError?: string | null; hasRunnerWait: boolean; runnerWaitSeconds?: number | bigint | string | null; startedAt?: string | null; completedAt?: string | null; xcodeVersion?: string | null; updatedAt: string; id: string; previousStatus: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT
 *     :ids::bigint[] AS ids,
 *     :sizes::bigint[] AS sizes
 * ),
 * locked AS MATERIALIZED (
 *   SELECT df.id
 *   FROM public.delta_files AS df
 *   CROSS JOIN input
 *   WHERE df.id = ANY(input.ids) AND df.file_size = 0
 *   ORDER BY df.entry_key
 *   FOR NO KEY UPDATE
 * )
 * UPDATE public.delta_files AS df
 * SET file_size = v.file_size
 * FROM input,
 *   unnest(input.ids, input.sizes) AS v(id, file_size)
 * INNER JOIN locked ON locked.id = v.id
 * WHERE df.id = v.id AND df.file_size = 0
 * ```
 */
export const updateDeltaFileSize = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT\n    :ids::bigint[] AS ids,\n    :sizes::bigint[] AS sizes\n),\nlocked AS MATERIALIZED (\n  SELECT df.id\n  FROM public.delta_files AS df\n  CROSS JOIN input\n  WHERE df.id = ANY(input.ids) AND df.file_size = 0\n  ORDER BY df.entry_key\n  FOR NO KEY UPDATE\n)\nUPDATE public.delta_files AS df\nSET file_size = v.file_size\nFROM input,\n  unnest(input.ids, input.sizes) AS v(id, file_size)\nINNER JOIN locked ON locked.id = v.id\nWHERE df.id = v.id AND df.file_size = 0\n",
  params: ["ids","sizes"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT\n    $1::bigint[] AS ids,\n    $2::bigint[] AS sizes\n),\nlocked AS MATERIALIZED (\n  SELECT df.id\n  FROM public.delta_files AS df\n  CROSS JOIN input\n  WHERE df.id = ANY(input.ids) AND df.file_size = 0\n  ORDER BY df.entry_key\n  FOR NO KEY UPDATE\n)\nUPDATE public.delta_files AS df\nSET file_size = v.file_size\nFROM input,\n  unnest(input.ids, input.sizes) AS v(id, file_size)\nINNER JOIN locked ON locked.id = v.id\nWHERE df.id = v.id AND df.file_size = 0",
  order: ["ids","sizes"],
  marks: [[29,31],[54,56]],
  inputs: {"ids":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false},"sizes":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/on_manifest_create/update_delta_file_size.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ ids: (number | bigint | string)[]; sizes: (number | bigint | string)[] }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": updateDeltaFileSize.StandardQuery;
};
export declare namespace updateDeltaFileSize {
  type Params = { ids: (number | bigint | string)[]; sizes: (number | bigint | string)[] };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.orgs
 * SET management_email = :managementEmail
 * WHERE id = :orgId AND customer_id = :customerId
 * RETURNING id
 * ```
 */
export const updateOrgManagementEmail = reylo.definePostgresQuery({
  sql: "UPDATE public.orgs\nSET management_email = :managementEmail\nWHERE id = :orgId AND customer_id = :customerId\nRETURNING id\n",
  params: ["managementEmail","orgId","customerId"],
  cardinality: "maybeOne",
  text: "UPDATE public.orgs\nSET management_email = $1\nWHERE id = $2 AND customer_id = $3\nRETURNING id",
  order: ["managementEmail","orgId","customerId"],
  marks: [[42,44],[56,58],[77,79]],
  inputs: {"managementEmail":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  source: "supabase/functions/_backend/triggers/queries/stripe_event/update_org_management_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ managementEmail: string; orgId: string; customerId: string }, { id: string }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": updateOrgManagementEmail.StandardQuery;
};
export declare namespace updateOrgManagementEmail {
  type Params = { managementEmail: string; orgId: string; customerId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }] } }
}

/**
 * ```sql
 * UPDATE public.orgs
 * SET signup_plugin = :signupPlugin
 * WHERE id = :orgId
 * ```
 */
export const updateOrgSignupPlugin = reylo.definePostgresQuery({
  sql: "UPDATE public.orgs\nSET signup_plugin = :signupPlugin\nWHERE id = :orgId\n",
  params: ["signupPlugin","orgId"],
  cardinality: "none",
  text: "UPDATE public.orgs\nSET signup_plugin = $1\nWHERE id = $2",
  order: ["signupPlugin","orgId"],
  marks: [[39,41],[53,55]],
  inputs: {"signupPlugin":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/on_organization_create/update_org_signup_plugin.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  /** Plugin name from signup ref=plugin_<name> for SQL attribution. No PII. */
  signupPlugin?: string | null;
  orgId: string;
}, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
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

/**
 * ```sql
 * INSERT INTO public.app_versions_meta (id, app_id, checksum, size, owner_org)
 * VALUES (:id, :appId, :checksum, :size, :ownerOrg)
 * ON CONFLICT (id) DO UPDATE SET
 *   app_id = EXCLUDED.app_id,
 *   checksum = EXCLUDED.checksum,
 *   size = EXCLUDED.size,
 *   owner_org = EXCLUDED.owner_org
 * ```
 */
export const upsertAppVersionsMetaClear = reylo.definePostgresQuery({
  sql: "INSERT INTO public.app_versions_meta (id, app_id, checksum, size, owner_org)\nVALUES (:id, :appId, :checksum, :size, :ownerOrg)\nON CONFLICT (id) DO UPDATE SET\n  app_id = EXCLUDED.app_id,\n  checksum = EXCLUDED.checksum,\n  size = EXCLUDED.size,\n  owner_org = EXCLUDED.owner_org\n",
  params: ["id","appId","checksum","size","ownerOrg"],
  cardinality: "none",
  text: "INSERT INTO public.app_versions_meta (id, app_id, checksum, size, owner_org)\nVALUES ($1, $2, $3, $4, $5)\nON CONFLICT (id) DO UPDATE SET\n  app_id = EXCLUDED.app_id,\n  checksum = EXCLUDED.checksum,\n  size = EXCLUDED.size,\n  owner_org = EXCLUDED.owner_org",
  order: ["id","appId","checksum","size","ownerOrg"],
  marks: [[85,87],[89,91],[93,95],[97,99],[101,103]],
  inputs: {"id":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"checksum":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"size":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/cron_clear_versions/upsert_app_versions_meta_clear.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ id: number | bigint | string; appId: string; checksum: string; size: number | bigint | string; ownerOrg: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": upsertAppVersionsMetaClear.StandardQuery;
};
export declare namespace upsertAppVersionsMetaClear {
  type Params = { id: number | bigint | string; appId: string; checksum: string; size: number | bigint | string; ownerOrg: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.app_versions_meta (id, app_id, owner_org, size, checksum)
 * VALUES (:id, :appId, :ownerOrg, :size, :checksum)
 * ON CONFLICT (id) DO UPDATE SET
 *   app_id = EXCLUDED.app_id,
 *   owner_org = EXCLUDED.owner_org,
 *   size = CASE
 *     WHEN EXCLUDED.size > 0 THEN EXCLUDED.size
 *     WHEN public.app_versions_meta.size > 0 THEN public.app_versions_meta.size
 *     ELSE EXCLUDED.size
 *   END,
 *   checksum = COALESCE(NULLIF(EXCLUDED.checksum, ''), public.app_versions_meta.checksum)
 * ```
 */
export const upsertAppVersionsMetaPreservePositive = reylo.definePostgresQuery({
  sql: "INSERT INTO public.app_versions_meta (id, app_id, owner_org, size, checksum)\nVALUES (:id, :appId, :ownerOrg, :size, :checksum)\nON CONFLICT (id) DO UPDATE SET\n  app_id = EXCLUDED.app_id,\n  owner_org = EXCLUDED.owner_org,\n  size = CASE\n    WHEN EXCLUDED.size > 0 THEN EXCLUDED.size\n    WHEN public.app_versions_meta.size > 0 THEN public.app_versions_meta.size\n    ELSE EXCLUDED.size\n  END,\n  checksum = COALESCE(NULLIF(EXCLUDED.checksum, ''), public.app_versions_meta.checksum)\n",
  params: ["id","appId","ownerOrg","size","checksum"],
  cardinality: "none",
  text: "INSERT INTO public.app_versions_meta (id, app_id, owner_org, size, checksum)\nVALUES ($1, $2, $3, $4, $5)\nON CONFLICT (id) DO UPDATE SET\n  app_id = EXCLUDED.app_id,\n  owner_org = EXCLUDED.owner_org,\n  size = CASE\n    WHEN EXCLUDED.size > 0 THEN EXCLUDED.size\n    WHEN public.app_versions_meta.size > 0 THEN public.app_versions_meta.size\n    ELSE EXCLUDED.size\n  END,\n  checksum = COALESCE(NULLIF(EXCLUDED.checksum, ''), public.app_versions_meta.checksum)",
  order: ["id","appId","ownerOrg","size","checksum"],
  marks: [[85,87],[89,91],[93,95],[97,99],[101,103]],
  inputs: {"id":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"ownerOrg":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"size":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"checksum":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/on_version_update/upsert_app_versions_meta_preserve_positive.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ id: number | bigint | string; appId: string; ownerOrg: string; size: number | bigint | string; checksum: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": upsertAppVersionsMetaPreservePositive.StandardQuery;
};
export declare namespace upsertAppVersionsMetaPreservePositive {
  type Params = { id: number | bigint | string; appId: string; ownerOrg: string; size: number | bigint | string; checksum: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.compatibility_events (
 *   org_id, app_id, source, platform, channel_id, channel_name, current_version_id, current_version_name,
 *   previous_version_id, previous_version_name, offenders, change_occurred_at
 * )
 * VALUES (
 *   :orgId, :appId, :source, :platform, :channelId, :channelName, :currentVersionId, :currentVersionName,
 *   :previousVersionId, :previousVersionName, :offenders::jsonb, :changeOccurredAt
 * )
 * ON CONFLICT (app_id, channel_id, platform, current_version_id, previous_version_id, change_occurred_at) DO UPDATE SET
 *   org_id = EXCLUDED.org_id,
 *   source = EXCLUDED.source,
 *   channel_name = EXCLUDED.channel_name,
 *   current_version_name = EXCLUDED.current_version_name,
 *   previous_version_name = EXCLUDED.previous_version_name,
 *   offenders = EXCLUDED.offenders
 * ```
 */
export const upsertCompatibilityEvent = reylo.definePostgresQuery({
  sql: "INSERT INTO public.compatibility_events (\n  org_id, app_id, source, platform, channel_id, channel_name, current_version_id, current_version_name,\n  previous_version_id, previous_version_name, offenders, change_occurred_at\n)\nVALUES (\n  :orgId, :appId, :source, :platform, :channelId, :channelName, :currentVersionId, :currentVersionName,\n  :previousVersionId, :previousVersionName, :offenders::jsonb, :changeOccurredAt\n)\nON CONFLICT (app_id, channel_id, platform, current_version_id, previous_version_id, change_occurred_at) DO UPDATE SET\n  org_id = EXCLUDED.org_id,\n  source = EXCLUDED.source,\n  channel_name = EXCLUDED.channel_name,\n  current_version_name = EXCLUDED.current_version_name,\n  previous_version_name = EXCLUDED.previous_version_name,\n  offenders = EXCLUDED.offenders\n",
  params: ["orgId","appId","source","platform","channelId","channelName","currentVersionId","currentVersionName","previousVersionId","previousVersionName","offenders","changeOccurredAt"],
  cardinality: "none",
  text: "INSERT INTO public.compatibility_events (\n  org_id, app_id, source, platform, channel_id, channel_name, current_version_id, current_version_name,\n  previous_version_id, previous_version_name, offenders, change_occurred_at\n)\nVALUES (\n  $1, $2, $3, $4, $5, $6, $7, $8,\n  $9, $10, $11::jsonb, $12\n)\nON CONFLICT (app_id, channel_id, platform, current_version_id, previous_version_id, change_occurred_at) DO UPDATE SET\n  org_id = EXCLUDED.org_id,\n  source = EXCLUDED.source,\n  channel_name = EXCLUDED.channel_name,\n  current_version_name = EXCLUDED.current_version_name,\n  previous_version_name = EXCLUDED.previous_version_name,\n  offenders = EXCLUDED.offenders",
  order: ["orgId","appId","source","platform","channelId","channelName","currentVersionId","currentVersionName","previousVersionId","previousVersionName","offenders","changeOccurredAt"],
  marks: [[235,237],[239,241],[243,245],[247,249],[251,253],[255,257],[259,261],[263,265],[269,271],[273,276],[278,281],[290,293]],
  inputs: {"orgId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false},"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"source":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"platform":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"channelId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"channelName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"currentVersionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"currentVersionName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"previousVersionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":true},"previousVersionName":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"offenders":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false},"changeOccurredAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/on_channel_update/upsert_compatibility_event.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ orgId: string; appId: string; source: string; platform: string; channelId?: number | bigint | string | null; channelName: string; currentVersionId?: number | bigint | string | null; currentVersionName: string; previousVersionId?: number | bigint | string | null; previousVersionName: string; offenders: JsonInput; changeOccurredAt: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": upsertCompatibilityEvent.StandardQuery;
};
export declare namespace upsertCompatibilityEvent {
  type Params = { orgId: string; appId: string; source: string; platform: string; channelId?: number | bigint | string | null; channelName: string; currentVersionId?: number | bigint | string | null; currentVersionName: string; previousVersionId?: number | bigint | string | null; previousVersionName: string; offenders: JsonInput; changeOccurredAt: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.daily_mau ("app_id", "date", "mau")
 * SELECT r."app_id", r."date", r."mau"
 * FROM pg_catalog.jsonb_to_recordset(:rows::jsonb) AS r("app_id" varchar, "date" date, "mau" bigint)
 * ON CONFLICT ("app_id", "date") DO UPDATE SET "mau" = EXCLUDED."mau"
 * ```
 */
export const upsertDailyMauBatch = reylo.definePostgresQuery({
  sql: "INSERT INTO public.daily_mau (\"app_id\", \"date\", \"mau\")\nSELECT r.\"app_id\", r.\"date\", r.\"mau\"\nFROM pg_catalog.jsonb_to_recordset(:rows::jsonb) AS r(\"app_id\" varchar, \"date\" date, \"mau\" bigint)\nON CONFLICT (\"app_id\", \"date\") DO UPDATE SET \"mau\" = EXCLUDED.\"mau\"\n",
  params: ["rows"],
  cardinality: "none",
  text: "INSERT INTO public.daily_mau (\"app_id\", \"date\", \"mau\")\nSELECT r.\"app_id\", r.\"date\", r.\"mau\"\nFROM pg_catalog.jsonb_to_recordset($1::jsonb) AS r(\"app_id\" varchar, \"date\" date, \"mau\" bigint)\nON CONFLICT (\"app_id\", \"date\") DO UPDATE SET \"mau\" = EXCLUDED.\"mau\"",
  order: ["rows"],
  marks: [[127,129]],
  inputs: {"rows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/triggers/queries/cron_stat_app/upsert_daily_mau_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ rows: JsonInput }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": upsertDailyMauBatch.StandardQuery;
};
export declare namespace upsertDailyMauBatch {
  type Params = { rows: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.daily_version ("app_id", "date", "version_name", "get", "fail", "install", "uninstall")
 * SELECT r."app_id", r."date", r."version_name", r."get", r."fail", r."install", r."uninstall"
 * FROM pg_catalog.jsonb_to_recordset(:rows::jsonb) AS r("app_id" varchar, "date" date, "version_name" varchar, "get" bigint, "fail" bigint, "install" bigint, "uninstall" bigint)
 * ON CONFLICT ("app_id", "date", "version_name") DO UPDATE SET
 *   "get" = EXCLUDED."get",
 *   "fail" = EXCLUDED."fail",
 *   "install" = EXCLUDED."install",
 *   "uninstall" = EXCLUDED."uninstall"
 * ```
 */
export const upsertDailyVersionBatch = reylo.definePostgresQuery({
  sql: "INSERT INTO public.daily_version (\"app_id\", \"date\", \"version_name\", \"get\", \"fail\", \"install\", \"uninstall\")\nSELECT r.\"app_id\", r.\"date\", r.\"version_name\", r.\"get\", r.\"fail\", r.\"install\", r.\"uninstall\"\nFROM pg_catalog.jsonb_to_recordset(:rows::jsonb) AS r(\"app_id\" varchar, \"date\" date, \"version_name\" varchar, \"get\" bigint, \"fail\" bigint, \"install\" bigint, \"uninstall\" bigint)\nON CONFLICT (\"app_id\", \"date\", \"version_name\") DO UPDATE SET\n  \"get\" = EXCLUDED.\"get\",\n  \"fail\" = EXCLUDED.\"fail\",\n  \"install\" = EXCLUDED.\"install\",\n  \"uninstall\" = EXCLUDED.\"uninstall\"\n",
  params: ["rows"],
  cardinality: "none",
  text: "INSERT INTO public.daily_version (\"app_id\", \"date\", \"version_name\", \"get\", \"fail\", \"install\", \"uninstall\")\nSELECT r.\"app_id\", r.\"date\", r.\"version_name\", r.\"get\", r.\"fail\", r.\"install\", r.\"uninstall\"\nFROM pg_catalog.jsonb_to_recordset($1::jsonb) AS r(\"app_id\" varchar, \"date\" date, \"version_name\" varchar, \"get\" bigint, \"fail\" bigint, \"install\" bigint, \"uninstall\" bigint)\nON CONFLICT (\"app_id\", \"date\", \"version_name\") DO UPDATE SET\n  \"get\" = EXCLUDED.\"get\",\n  \"fail\" = EXCLUDED.\"fail\",\n  \"install\" = EXCLUDED.\"install\",\n  \"uninstall\" = EXCLUDED.\"uninstall\"",
  order: ["rows"],
  marks: [[235,237]],
  inputs: {"rows":{"type":{"kind":"json","label":"jsonb"},"kind":"json","nullable":false}},
  columns: [],
  jsonWriter: reylo.jsonWriter,
  source: "supabase/functions/_backend/triggers/queries/cron_stat_app/upsert_daily_version_batch.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ rows: JsonInput }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": upsertDailyVersionBatch.StandardQuery;
};
export declare namespace upsertDailyVersionBatch {
  type Params = { rows: JsonInput };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * INSERT INTO public.channel_auto_pause_attempts (channel_id, failed_at)
 * SELECT failed.id, :failedAt::timestamptz
 * FROM pg_catalog.unnest(:channelIds::bigint[]) AS failed(id)
 * ON CONFLICT (channel_id) DO UPDATE SET failed_at = EXCLUDED.failed_at
 * ```
 */
export const upsertFailedAutoPauseAttempts = reylo.definePostgresQuery({
  sql: "INSERT INTO public.channel_auto_pause_attempts (channel_id, failed_at)\nSELECT failed.id, :failedAt::timestamptz\nFROM pg_catalog.unnest(:channelIds::bigint[]) AS failed(id)\nON CONFLICT (channel_id) DO UPDATE SET failed_at = EXCLUDED.failed_at\n",
  params: ["failedAt","channelIds"],
  cardinality: "none",
  text: "INSERT INTO public.channel_auto_pause_attempts (channel_id, failed_at)\nSELECT failed.id, $1::timestamptz\nFROM pg_catalog.unnest($2::bigint[]) AS failed(id)\nON CONFLICT (channel_id) DO UPDATE SET failed_at = EXCLUDED.failed_at",
  order: ["failedAt","channelIds"],
  marks: [[89,91],[128,130]],
  inputs: {"failedAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"channelIds":{"type":{"kind":"array","element":{"type":{"kind":"integer","bits":64,"label":"int8"},"nullable":true},"label":"_int8"},"kind":"int8[]","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/cron_rollout_auto_pause/upsert_failed_auto_pause_attempts.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ failedAt: string; channelIds: (number | bigint | string)[] }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "channel_id" | "failed_at"; table: "channel_auto_pause_attempts" };
  "23503": { constraint: "channel_auto_pause_attempts_channel_id_fkey"; table: "channel_auto_pause_attempts" | "channels" };
  "23505": { constraint: "channel_auto_pause_attempts_pkey"; table: "channel_auto_pause_attempts" };
  "23514": { table: "channel_auto_pause_attempts" };
}>> & {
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

/**
 * ```sql
 * SELECT public.upsert_version_meta(
 *   p_app_id => :appId::varchar,
 *   p_version_id => :versionId::bigint,
 *   p_size => :size::bigint,
 *   p_timestamp => :timestamp::nullable(timestamptz)
 * )
 * ```
 */
export const upsertVersionMetaStorageEvent = reylo.definePostgresQuery({
  sql: "SELECT public.upsert_version_meta(\n  p_app_id => :appId::varchar,\n  p_version_id => :versionId::bigint,\n  p_size => :size::bigint,\n  p_timestamp => :timestamp::nullable(timestamptz)\n)\n",
  params: ["appId","versionId","size","timestamp"],
  cardinality: "one",
  value: true,
  text: "SELECT public.upsert_version_meta(\n  p_app_id => $1::varchar,\n  p_version_id => $2::bigint,\n  p_size => $3::bigint,\n  p_timestamp => $4::timestamptz\n)",
  order: ["appId","versionId","size","timestamp"],
  marks: [[49,51],[80,82],[104,106],[133,135]],
  inputs: {"appId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"varchar"},"kind":"text","nullable":false},"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"size":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false},"timestamp":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":true}},
  columns: [["upsert_version_meta","bool"]],
  readers: { bool: reylo.readBool },
  row: (v) => ({ "upsert_version_meta": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/cron_clear_versions/upsert_version_meta_storage_event.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ appId: string; versionId: number | bigint | string; size: number | bigint | string; timestamp?: string | null }, boolean | null, "one", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": upsertVersionMetaStorageEvent.StandardQuery;
};
export declare namespace upsertVersionMetaStorageEvent {
  type Params = { appId: string; versionId: number | bigint | string; size: number | bigint | string; timestamp?: string | null };
  type Row = boolean | null;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "upsert_version_meta"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :occurredAt::timestamptz AS occurred_at
 * )
 * UPDATE public.stripe_info
 * SET past_due_at = CASE
 *     WHEN status = 'succeeded' AND past_due_at IS NOT NULL AND past_due_at <= input.occurred_at THEN NULL
 *     ELSE past_due_at
 *   END,
 *   last_stripe_event_at = CASE
 *     WHEN status = 'succeeded' AND past_due_at IS NOT NULL AND past_due_at <= input.occurred_at
 *       THEN GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)
 *     ELSE last_stripe_event_at
 *   END
 * FROM input
 * WHERE customer_id = :customerId
 *   AND subscription_id = :subscriptionId
 *   AND (
 *     (status = 'succeeded' AND (past_due_at IS NULL OR past_due_at <= input.occurred_at) AND (:needsRecoveryValidation::boolean OR past_due_at IS NOT NULL))
 *     OR status = 'failed'
 *   )
 * RETURNING status
 * ```
 */
export const validateAndClearPastDueOnPaidInvoice = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :occurredAt::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET past_due_at = CASE\n    WHEN status = 'succeeded' AND past_due_at IS NOT NULL AND past_due_at <= input.occurred_at THEN NULL\n    ELSE past_due_at\n  END,\n  last_stripe_event_at = CASE\n    WHEN status = 'succeeded' AND past_due_at IS NOT NULL AND past_due_at <= input.occurred_at\n      THEN GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)\n    ELSE last_stripe_event_at\n  END\nFROM input\nWHERE customer_id = :customerId\n  AND subscription_id = :subscriptionId\n  AND (\n    (status = 'succeeded' AND (past_due_at IS NULL OR past_due_at <= input.occurred_at) AND (:needsRecoveryValidation::boolean OR past_due_at IS NOT NULL))\n    OR status = 'failed'\n  )\nRETURNING status\n",
  params: ["occurredAt","customerId","subscriptionId","needsRecoveryValidation"],
  cardinality: "maybeOne",
  text: "WITH input AS (\n  SELECT $1::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET past_due_at = CASE\n    WHEN status = 'succeeded' AND past_due_at IS NOT NULL AND past_due_at <= input.occurred_at THEN NULL\n    ELSE past_due_at\n  END,\n  last_stripe_event_at = CASE\n    WHEN status = 'succeeded' AND past_due_at IS NOT NULL AND past_due_at <= input.occurred_at\n      THEN GREATEST(COALESCE(last_stripe_event_at, input.occurred_at), input.occurred_at)\n    ELSE last_stripe_event_at\n  END\nFROM input\nWHERE customer_id = $2\n  AND subscription_id = $3\n  AND (\n    (status = 'succeeded' AND (past_due_at IS NULL OR past_due_at <= input.occurred_at) AND ($4::boolean OR past_due_at IS NOT NULL))\n    OR status = 'failed'\n  )\nRETURNING status",
  order: ["occurredAt","customerId","subscriptionId","needsRecoveryValidation"],
  marks: [[25,27],[522,524],[549,551],[653,655]],
  inputs: {"occurredAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"subscriptionId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"needsRecoveryValidation":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false}},
  columns: [["status","text"]],
  row: (v) => ({ "status": v[0] }),
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/stripe_event/validate_and_clear_past_due_on_paid_invoice.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ occurredAt: string; customerId: string; subscriptionId: string; needsRecoveryValidation: boolean }, { status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null }, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": validateAndClearPastDueOnPaidInvoice.StandardQuery;
};
export declare namespace validateAndClearPastDueOnPaidInvoice {
  type Params = { occurredAt: string; customerId: string; subscriptionId: string; needsRecoveryValidation: boolean };
  type Row = { status: "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" | null };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "status"; decode(value: string): "created" | "succeeded" | "updated" | "failed" | "deleted" | "canceled" }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :occurredAt::timestamptz AS occurred_at
 * )
 * UPDATE public.stripe_info
 * SET paid_at = LEAST(COALESCE(paid_at, input.occurred_at), input.occurred_at)
 * FROM input
 * WHERE customer_id = :customerId
 * ```
 */
export const writeStripeInfoPaidAt = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :occurredAt::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET paid_at = LEAST(COALESCE(paid_at, input.occurred_at), input.occurred_at)\nFROM input\nWHERE customer_id = :customerId\n",
  params: ["occurredAt","customerId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::timestamptz AS occurred_at\n)\nUPDATE public.stripe_info\nSET paid_at = LEAST(COALESCE(paid_at, input.occurred_at), input.occurred_at)\nFROM input\nWHERE customer_id = $2",
  order: ["occurredAt","customerId"],
  marks: [[25,27],[192,194]],
  inputs: {"occurredAt":{"type":{"kind":"instant","tick":"1/1000000","min":"-4713-11-24T00:00:00Z","max":"+294276-12-31T23:59:59.999999Z","infinity":true,"label":"timestamptz"},"kind":"timestamptz","nullable":false},"customerId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [],
  valueChecks: { time: reylo.timeCheck },
  source: "supabase/functions/_backend/triggers/queries/stripe_event/write_stripe_info_paid_at.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ occurredAt: string; customerId: string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": writeStripeInfoPaidAt.StandardQuery;
};
export declare namespace writeStripeInfoPaidAt {
  type Params = { occurredAt: string; customerId: string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.app_versions_meta
 * SET size = 0
 * WHERE id = :versionId
 * ```
 */
export const zeroAppVersionMetaSizeById = reylo.definePostgresQuery({
  sql: "UPDATE public.app_versions_meta\nSET size = 0\nWHERE id = :versionId\n",
  params: ["versionId"],
  cardinality: "none",
  text: "UPDATE public.app_versions_meta\nSET size = 0\nWHERE id = $1",
  order: ["versionId"],
  marks: [[56,58]],
  inputs: {"versionId":{"type":{"kind":"integer","bits":64,"label":"int8"},"kind":"int8","nullable":false}},
  columns: [],
  source: "supabase/functions/_backend/triggers/queries/on_version_update/zero_app_version_meta_size_by_id.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ versionId: number | bigint | string }, never, "none", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": zeroAppVersionMetaSizeById.StandardQuery;
};
export declare namespace zeroAppVersionMetaSizeById {
  type Params = { versionId: number | bigint | string };
  type Row = never;
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}
