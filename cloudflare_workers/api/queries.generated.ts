// Written by `reylo generate typescript` from queries: edit the queries and run it again, never this file.
import * as reylo from "reylo/module";
import type { Query } from "reylo";

/**
 * ```sql
 * UPDATE public.invoice_email_deliveries
 * SET completed_at = now()
 * WHERE id = :deliveryId
 * ```
 */
export const completeInvoiceEmailDelivery = reylo.definePostgresQuery({
  sql: "UPDATE public.invoice_email_deliveries\nSET completed_at = now()\nWHERE id = :deliveryId\n",
  params: ["deliveryId"],
  cardinality: "none",
  text: "UPDATE public.invoice_email_deliveries\nSET completed_at = now()\nWHERE id = $1",
  order: ["deliveryId"],
  marks: [[75,77]],
  inputs: {"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "cloudflare_workers/api/queries/complete_invoice_email_delivery.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deliveryId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "accepted_recipients" | "billing_account" | "created_at" | "customer_id" | "id" | "invoice_id" | "org_id" | "recipients"; table: "invoice_email_deliveries" };
  "23503": { constraint: "invoice_email_deliveries_org_id_fkey"; table: "invoice_email_deliveries" | "orgs" };
  "23505": { constraint: "invoice_email_deliveries_billing_account_invoice_id_key" | "invoice_email_deliveries_pkey"; table: "invoice_email_deliveries" };
  "23514": { constraint: "invoice_email_deliveries_billing_account_check" | "invoice_email_deliveries_recipients_check"; table: "invoice_email_deliveries" };
}>> & {
  readonly source: string;
  readonly "~standard": completeInvoiceEmailDelivery.StandardQuery;
};
export declare namespace completeInvoiceEmailDelivery {
  type Params = { deliveryId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "accepted_recipients" | "billing_account" | "created_at" | "customer_id" | "id" | "invoice_id" | "org_id" | "recipients"; table: "invoice_email_deliveries" };
    "23503": { constraint: "invoice_email_deliveries_org_id_fkey"; table: "invoice_email_deliveries" | "orgs" };
    "23505": { constraint: "invoice_email_deliveries_billing_account_invoice_id_key" | "invoice_email_deliveries_pkey"; table: "invoice_email_deliveries" };
    "23514": { constraint: "invoice_email_deliveries_billing_account_check" | "invoice_email_deliveries_recipients_check"; table: "invoice_email_deliveries" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT r.id::text AS id
 * FROM public.org_invitation_email_requests r
 * LEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id
 * LEFT JOIN public.org_users ou ON ou.id = r.org_user_id
 * WHERE r.bento_email = :email AND r.sent_at IS NOT NULL
 *   AND CASE WHEN r.tmp_user_id IS NOT NULL THEN
 *     t.id IS NOT NULL AND t.cancelled_at IS NULL
 *       AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'
 *   ELSE
 *     ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL
 *   END
 * ORDER BY r.id
 * ```
 */
export const listOpenOrgInvitationsForBento = reylo.definePostgresQuery({
  sql: "SELECT r.id::text AS id\nFROM public.org_invitation_email_requests r\nLEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id\nLEFT JOIN public.org_users ou ON ou.id = r.org_user_id\nWHERE r.bento_email = :email AND r.sent_at IS NOT NULL\n  AND CASE WHEN r.tmp_user_id IS NOT NULL THEN\n    t.id IS NOT NULL AND t.cancelled_at IS NULL\n      AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'\n  ELSE\n    ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL\n  END\nORDER BY r.id\n",
  params: ["email"],
  cardinality: "many",
  text: "SELECT r.id::text AS id\nFROM public.org_invitation_email_requests r\nLEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id\nLEFT JOIN public.org_users ou ON ou.id = r.org_user_id\nWHERE r.bento_email = $1 AND r.sent_at IS NOT NULL\n  AND CASE WHEN r.tmp_user_id IS NOT NULL THEN\n    t.id IS NOT NULL AND t.cancelled_at IS NULL\n      AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'\n  ELSE\n    ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL\n  END\nORDER BY r.id",
  order: ["email"],
  marks: [[198,200]],
  inputs: {"email":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  ordered: true,
  source: "cloudflare_workers/api/queries/list_open_org_invitations_for_bento.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ email: string }, { id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listOpenOrgInvitationsForBento.StandardQuery;
};
export declare namespace listOpenOrgInvitationsForBento {
  type Params = { email: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT r.id::text AS id
 * FROM public.org_invitation_email_requests r
 * LEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id
 * LEFT JOIN public.org_users ou ON ou.id = r.org_user_id
 * WHERE (r.bento_email = :email OR r.id = :enrollingId::uuid) AND r.sent_at IS NOT NULL
 *   AND CASE WHEN r.tmp_user_id IS NOT NULL THEN
 *     t.id IS NOT NULL AND t.cancelled_at IS NULL
 *       AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'
 *   ELSE
 *     ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL
 *   END
 * ORDER BY r.id
 * ```
 */
export const listOpenOrgInvitationsForBentoEnrollment = reylo.definePostgresQuery({
  sql: "SELECT r.id::text AS id\nFROM public.org_invitation_email_requests r\nLEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id\nLEFT JOIN public.org_users ou ON ou.id = r.org_user_id\nWHERE (r.bento_email = :email OR r.id = :enrollingId::uuid) AND r.sent_at IS NOT NULL\n  AND CASE WHEN r.tmp_user_id IS NOT NULL THEN\n    t.id IS NOT NULL AND t.cancelled_at IS NULL\n      AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'\n  ELSE\n    ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL\n  END\nORDER BY r.id\n",
  params: ["email","enrollingId"],
  cardinality: "many",
  text: "SELECT r.id::text AS id\nFROM public.org_invitation_email_requests r\nLEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id\nLEFT JOIN public.org_users ou ON ou.id = r.org_user_id\nWHERE (r.bento_email = $1 OR r.id = $2::uuid) AND r.sent_at IS NOT NULL\n  AND CASE WHEN r.tmp_user_id IS NOT NULL THEN\n    t.id IS NOT NULL AND t.cancelled_at IS NULL\n      AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'\n  ELSE\n    ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL\n  END\nORDER BY r.id",
  order: ["email","enrollingId"],
  marks: [[199,201],[212,214]],
  inputs: {"email":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"enrollingId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"]],
  row: (v) => ({ "id": v[0] }),
  ordered: true,
  source: "cloudflare_workers/api/queries/list_open_org_invitations_for_bento_enrollment.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ email: string; enrollingId: string }, { id: string }, "many", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": listOpenOrgInvitationsForBentoEnrollment.StandardQuery;
};
export declare namespace listOpenOrgInvitationsForBentoEnrollment {
  type Params = { email: string; enrollingId: string };
  type Row = { id: string };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }]; readonly ordered: true } }
}

/**
 * ```sql
 * SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(pg_catalog.lower(:email), 0))
 * ```
 */
export const lockBentoSubscriber = reylo.definePostgresQuery({
  sql: "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(pg_catalog.lower(:email), 0))\n",
  params: ["email"],
  cardinality: "one",
  value: true,
  text: "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(pg_catalog.lower($1), 0))",
  order: ["email"],
  marks: [[85,87]],
  inputs: {"email":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false}},
  columns: [["pg_advisory_xact_lock","text"]],
  row: (v) => ({ "pg_advisory_xact_lock": v[0] }),
  source: "cloudflare_workers/api/queries/lock_bento_subscriber.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ email: string }, string | null, "one", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": lockBentoSubscriber.StandardQuery;
};
export declare namespace lockBentoSubscriber {
  type Params = { email: string };
  type Row = string | null;
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "pg_advisory_xact_lock"; decode(value: string): string }] } }
}

/**
 * ```sql
 * WITH input AS (
 *   SELECT :email::text AS email
 * )
 * UPDATE public.org_invitation_email_requests r
 * SET bento_synced_at = pg_catalog.clock_timestamp(), bento_email = input.email
 * FROM input
 * WHERE r.id = :invitationId AND r.bento_email = input.email
 * ```
 */
export const markOrgInvitationBentoSynced = reylo.definePostgresQuery({
  sql: "WITH input AS (\n  SELECT :email::text AS email\n)\nUPDATE public.org_invitation_email_requests r\nSET bento_synced_at = pg_catalog.clock_timestamp(), bento_email = input.email\nFROM input\nWHERE r.id = :invitationId AND r.bento_email = input.email\n",
  params: ["email","invitationId"],
  cardinality: "none",
  text: "WITH input AS (\n  SELECT $1::text AS email\n)\nUPDATE public.org_invitation_email_requests r\nSET bento_synced_at = pg_catalog.clock_timestamp(), bento_email = input.email\nFROM input\nWHERE r.id = $2 AND r.bento_email = input.email",
  order: ["email","invitationId"],
  marks: [[25,27],[193,195]],
  inputs: {"email":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":false},"invitationId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "cloudflare_workers/api/queries/mark_org_invitation_bento_synced.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ email: string; invitationId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "id" | "requested_at"; table: "org_invitation_email_requests" };
  "23503": { constraint: "org_invitation_email_requests_invited_by_user_id_fkey" | "org_invitation_email_requests_org_user_id_fkey" | "org_invitation_email_requests_tmp_user_id_fkey"; table: "org_invitation_email_requests" | "org_users" | "tmp_users" | "users" };
  "23505": { constraint: "org_invitation_email_requests_org_user_id_key" | "org_invitation_email_requests_pkey" | "org_invitation_email_requests_tmp_user_id_key"; table: "org_invitation_email_requests" };
  "23514": { constraint: "org_invitation_email_requests_one_invite"; table: "org_invitation_email_requests" };
}>> & {
  readonly source: string;
  readonly "~standard": markOrgInvitationBentoSynced.StandardQuery;
};
export declare namespace markOrgInvitationBentoSynced {
  type Params = { email: string; invitationId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "id" | "requested_at"; table: "org_invitation_email_requests" };
    "23503": { constraint: "org_invitation_email_requests_invited_by_user_id_fkey" | "org_invitation_email_requests_org_user_id_fkey" | "org_invitation_email_requests_tmp_user_id_fkey"; table: "org_invitation_email_requests" | "org_users" | "tmp_users" | "users" };
    "23505": { constraint: "org_invitation_email_requests_org_user_id_key" | "org_invitation_email_requests_pkey" | "org_invitation_email_requests_tmp_user_id_key"; table: "org_invitation_email_requests" };
    "23514": { constraint: "org_invitation_email_requests_one_invite"; table: "org_invitation_email_requests" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.org_invitation_email_requests
 * SET sent_at = pg_catalog.clock_timestamp(), message_id = :messageId
 * WHERE id = :invitationId
 * ```
 */
export const markOrgInvitationEmailSent = reylo.definePostgresQuery({
  sql: "UPDATE public.org_invitation_email_requests\nSET sent_at = pg_catalog.clock_timestamp(), message_id = :messageId\nWHERE id = :invitationId\n",
  params: ["messageId","invitationId"],
  cardinality: "none",
  text: "UPDATE public.org_invitation_email_requests\nSET sent_at = pg_catalog.clock_timestamp(), message_id = $1\nWHERE id = $2",
  order: ["messageId","invitationId"],
  marks: [[101,103],[115,117]],
  inputs: {"messageId":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"invitationId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "cloudflare_workers/api/queries/mark_org_invitation_email_sent.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ messageId?: string | null; invitationId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "id" | "requested_at"; table: "org_invitation_email_requests" };
  "23503": { constraint: "org_invitation_email_requests_invited_by_user_id_fkey" | "org_invitation_email_requests_org_user_id_fkey" | "org_invitation_email_requests_tmp_user_id_fkey"; table: "org_invitation_email_requests" | "org_users" | "tmp_users" | "users" };
  "23505": { constraint: "org_invitation_email_requests_org_user_id_key" | "org_invitation_email_requests_pkey" | "org_invitation_email_requests_tmp_user_id_key"; table: "org_invitation_email_requests" };
  "23514": { constraint: "org_invitation_email_requests_one_invite"; table: "org_invitation_email_requests" };
}>> & {
  readonly source: string;
  readonly "~standard": markOrgInvitationEmailSent.StandardQuery;
};
export declare namespace markOrgInvitationEmailSent {
  type Params = { messageId?: string | null; invitationId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "id" | "requested_at"; table: "org_invitation_email_requests" };
    "23503": { constraint: "org_invitation_email_requests_invited_by_user_id_fkey" | "org_invitation_email_requests_org_user_id_fkey" | "org_invitation_email_requests_tmp_user_id_fkey"; table: "org_invitation_email_requests" | "org_users" | "tmp_users" | "users" };
    "23505": { constraint: "org_invitation_email_requests_org_user_id_key" | "org_invitation_email_requests_pkey" | "org_invitation_email_requests_tmp_user_id_key"; table: "org_invitation_email_requests" };
    "23514": { constraint: "org_invitation_email_requests_one_invite"; table: "org_invitation_email_requests" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * SELECT d.id, d.org_id, d.customer_id, d.billing_account, d.invoice_id,
 *   d.recipients, d.accepted_recipients, d.completed_at,
 *   COALESCE(p.enabled, true) AS enabled
 * FROM public.invoice_email_deliveries d
 * LEFT JOIN public.invoice_email_preferences p ON p.org_id = d.org_id
 * WHERE d.id = :deliveryId
 * FOR UPDATE OF d
 * ```
 */
export const selectInvoiceEmailDeliveryForUpdate = reylo.definePostgresQuery({
  sql: "SELECT d.id, d.org_id, d.customer_id, d.billing_account, d.invoice_id,\n  d.recipients, d.accepted_recipients, d.completed_at,\n  COALESCE(p.enabled, true) AS enabled\nFROM public.invoice_email_deliveries d\nLEFT JOIN public.invoice_email_preferences p ON p.org_id = d.org_id\nWHERE d.id = :deliveryId\nFOR UPDATE OF d\n",
  params: ["deliveryId"],
  cardinality: "maybeOne",
  text: "SELECT d.id, d.org_id, d.customer_id, d.billing_account, d.invoice_id,\n  d.recipients, d.accepted_recipients, d.completed_at,\n  COALESCE(p.enabled, true) AS enabled\nFROM public.invoice_email_deliveries d\nLEFT JOIN public.invoice_email_preferences p ON p.org_id = d.org_id\nWHERE d.id = $1\nFOR UPDATE OF d",
  order: ["deliveryId"],
  marks: [[285,287]],
  inputs: {"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_id","text"],["customer_id","text"],["billing_account","text"],["invoice_id","text"],["recipients","text[]"],["accepted_recipients","text[]"],["completed_at","timestamptz"],["enabled","bool"]],
  readers: { bool: reylo.readBool, timestamptz: reylo.readTimestamptz },
  row: (v) => ({ "id": v[0], "org_id": v[1], "customer_id": v[2], "billing_account": v[3], "invoice_id": v[4], "recipients": v[5], "accepted_recipients": v[6], "completed_at": v[7], "enabled": v[8] }),
  dimensions: reylo.arrayDimensions,
  source: "cloudflare_workers/api/queries/select_invoice_email_delivery_for_update.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ deliveryId: string }, { id: string; org_id: string; customer_id: string; billing_account: "ee" | "us"; invoice_id: string; recipients: (string | null)[]; accepted_recipients: (string | null)[]; completed_at: string | null; enabled: boolean }, "maybeOne", "postgres", import("reylo").PostgresQueryError<{}>> & {
  readonly source: string;
  readonly "~standard": selectInvoiceEmailDeliveryForUpdate.StandardQuery;
};
export declare namespace selectInvoiceEmailDeliveryForUpdate {
  type Params = { deliveryId: string };
  type Row = { id: string; org_id: string; customer_id: string; billing_account: "ee" | "us"; invoice_id: string; recipients: (string | null)[]; accepted_recipients: (string | null)[]; completed_at: string | null; enabled: boolean };
  type QueryError = import("reylo").PostgresQueryError<{}>;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "customer_id"; decode(value: string): string }, { readonly name: "billing_account"; decode(value: string): "ee" | "us" }, { readonly name: "invoice_id"; decode(value: string): string }, { readonly name: "recipients"; decode(value: string): (string | null)[] }, { readonly name: "accepted_recipients"; decode(value: string): (string | null)[] }, { readonly name: "completed_at"; decode(value: string): string }, { readonly name: "enabled"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT r.id, r.org_user_id, r.tmp_user_id, r.sent_at::text AS sent_at,
 *   r.bento_synced_at::text AS bento_synced_at, r.bento_email, u.id AS recipient_user_id,
 *   o.id AS org_id, o.name AS org_name,
 *   COALESCE(t.email, u.email) AS email,
 *   COALESCE(t.first_name, u.first_name) AS first_name,
 *   COALESCE(t.last_name, u.last_name) AS last_name,
 *   COALESCE((
 *     SELECT NULLIF(TRIM(CONCAT_WS(' ', inviter.first_name, inviter.last_name)), '')
 *     FROM public.users inviter WHERE inviter.id = r.invited_by_user_id
 *   ), 'Capgo team') AS org_admin_name,
 *   t.invite_magic_string,
 *   CASE WHEN r.tmp_user_id IS NOT NULL THEN
 *     t.id IS NOT NULL AND t.cancelled_at IS NULL
 *       AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'
 *   ELSE
 *     ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL
 *   END AS is_pending
 * FROM public.org_invitation_email_requests r
 * LEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id
 * LEFT JOIN public.org_users ou ON ou.id = r.org_user_id
 * LEFT JOIN public.users u ON u.id = ou.user_id
 * JOIN public.orgs o ON o.id = COALESCE(t.org_id, ou.org_id)
 * WHERE r.id = :invitationId
 * ```
 */
export const selectOrgInvitation = reylo.definePostgresQuery({
  sql: "SELECT r.id, r.org_user_id, r.tmp_user_id, r.sent_at::text AS sent_at,\n  r.bento_synced_at::text AS bento_synced_at, r.bento_email, u.id AS recipient_user_id,\n  o.id AS org_id, o.name AS org_name,\n  COALESCE(t.email, u.email) AS email,\n  COALESCE(t.first_name, u.first_name) AS first_name,\n  COALESCE(t.last_name, u.last_name) AS last_name,\n  COALESCE((\n    SELECT NULLIF(TRIM(CONCAT_WS(' ', inviter.first_name, inviter.last_name)), '')\n    FROM public.users inviter WHERE inviter.id = r.invited_by_user_id\n  ), 'Capgo team') AS org_admin_name,\n  t.invite_magic_string,\n  CASE WHEN r.tmp_user_id IS NOT NULL THEN\n    t.id IS NOT NULL AND t.cancelled_at IS NULL\n      AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'\n  ELSE\n    ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL\n  END AS is_pending\nFROM public.org_invitation_email_requests r\nLEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id\nLEFT JOIN public.org_users ou ON ou.id = r.org_user_id\nLEFT JOIN public.users u ON u.id = ou.user_id\nJOIN public.orgs o ON o.id = COALESCE(t.org_id, ou.org_id)\nWHERE r.id = :invitationId\n",
  params: ["invitationId"],
  cardinality: "maybeOne",
  text: "SELECT r.id, r.org_user_id, r.tmp_user_id, r.sent_at::text AS sent_at,\n  r.bento_synced_at::text AS bento_synced_at, r.bento_email, u.id AS recipient_user_id,\n  o.id AS org_id, o.name AS org_name,\n  COALESCE(t.email, u.email) AS email,\n  COALESCE(t.first_name, u.first_name) AS first_name,\n  COALESCE(t.last_name, u.last_name) AS last_name,\n  COALESCE((\n    SELECT NULLIF(TRIM(CONCAT_WS(' ', inviter.first_name, inviter.last_name)), '')\n    FROM public.users inviter WHERE inviter.id = r.invited_by_user_id\n  ), 'Capgo team') AS org_admin_name,\n  t.invite_magic_string,\n  CASE WHEN r.tmp_user_id IS NOT NULL THEN\n    t.id IS NOT NULL AND t.cancelled_at IS NULL\n      AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'\n  ELSE\n    ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL\n  END AS is_pending\nFROM public.org_invitation_email_requests r\nLEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id\nLEFT JOIN public.org_users ou ON ou.id = r.org_user_id\nLEFT JOIN public.users u ON u.id = ou.user_id\nJOIN public.orgs o ON o.id = COALESCE(t.org_id, ou.org_id)\nWHERE r.id = $1",
  order: ["invitationId"],
  marks: [[1132,1134]],
  inputs: {"invitationId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_user_id","int8"],["tmp_user_id","int"],["sent_at","text"],["bento_synced_at","text"],["bento_email","text"],["recipient_user_id","text"],["org_id","text"],["org_name","text"],["email","text"],["first_name","text"],["last_name","text"],["org_admin_name","text"],["invite_magic_string","text"],["is_pending","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "org_user_id": v[1], "tmp_user_id": v[2], "sent_at": v[3], "bento_synced_at": v[4], "bento_email": v[5], "recipient_user_id": v[6], "org_id": v[7], "org_name": v[8], "email": v[9], "first_name": v[10], "last_name": v[11], "org_admin_name": v[12], "invite_magic_string": v[13], "is_pending": v[14] }),
  source: "cloudflare_workers/api/queries/select_org_invitation.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ invitationId: string }, {
  id: string;
  org_user_id: bigint | null;
  tmp_user_id: number | null;
  sent_at: string | null;
  bento_synced_at: string | null;
  /**
   * The normalized Bento subscriber address, committed before attempting
   * org:invite_sent so even uncertain acceptance can be reconciled on close.
   * Field syncs use this address even if the account email changes later.
   */
  bento_email: string | null;
  recipient_user_id: string | null;
  org_id: string;
  org_name: string;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  org_admin_name: string;
  invite_magic_string: string | null;
  is_pending: boolean | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": selectOrgInvitation.StandardQuery;
};
export declare namespace selectOrgInvitation {
  type Params = { invitationId: string };
  type Row = {
    id: string;
    org_user_id: bigint | null;
    tmp_user_id: number | null;
    sent_at: string | null;
    bento_synced_at: string | null;
    /**
     * The normalized Bento subscriber address, committed before attempting
     * org:invite_sent so even uncertain acceptance can be reconciled on close.
     * Field syncs use this address even if the account email changes later.
     */
    bento_email: string | null;
    recipient_user_id: string | null;
    org_id: string;
    org_name: string;
    email: string | null;
    first_name: string | null;
    last_name: string | null;
    org_admin_name: string;
    invite_magic_string: string | null;
    is_pending: boolean | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_user_id"; decode(value: string): bigint }, { readonly name: "tmp_user_id"; decode(value: string): number }, { readonly name: "sent_at"; decode(value: string): string }, { readonly name: "bento_synced_at"; decode(value: string): string }, { readonly name: "bento_email"; decode(value: string): string }, { readonly name: "recipient_user_id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "org_name"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }, { readonly name: "org_admin_name"; decode(value: string): string }, { readonly name: "invite_magic_string"; decode(value: string): string }, { readonly name: "is_pending"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * SELECT r.id, r.org_user_id, r.tmp_user_id, r.sent_at::text AS sent_at,
 *   r.bento_synced_at::text AS bento_synced_at, r.bento_email, u.id AS recipient_user_id,
 *   o.id AS org_id, o.name AS org_name,
 *   COALESCE(t.email, u.email) AS email,
 *   COALESCE(t.first_name, u.first_name) AS first_name,
 *   COALESCE(t.last_name, u.last_name) AS last_name,
 *   COALESCE((
 *     SELECT NULLIF(TRIM(CONCAT_WS(' ', inviter.first_name, inviter.last_name)), '')
 *     FROM public.users inviter WHERE inviter.id = r.invited_by_user_id
 *   ), 'Capgo team') AS org_admin_name,
 *   t.invite_magic_string,
 *   CASE WHEN r.tmp_user_id IS NOT NULL THEN
 *     t.id IS NOT NULL AND t.cancelled_at IS NULL
 *       AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'
 *   ELSE
 *     ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL
 *   END AS is_pending
 * FROM public.org_invitation_email_requests r
 * LEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id
 * LEFT JOIN public.org_users ou ON ou.id = r.org_user_id
 * LEFT JOIN public.users u ON u.id = ou.user_id
 * JOIN public.orgs o ON o.id = COALESCE(t.org_id, ou.org_id)
 * WHERE r.id = :invitationId
 * FOR UPDATE OF r
 * ```
 */
export const selectOrgInvitationForUpdate = reylo.definePostgresQuery({
  sql: "SELECT r.id, r.org_user_id, r.tmp_user_id, r.sent_at::text AS sent_at,\n  r.bento_synced_at::text AS bento_synced_at, r.bento_email, u.id AS recipient_user_id,\n  o.id AS org_id, o.name AS org_name,\n  COALESCE(t.email, u.email) AS email,\n  COALESCE(t.first_name, u.first_name) AS first_name,\n  COALESCE(t.last_name, u.last_name) AS last_name,\n  COALESCE((\n    SELECT NULLIF(TRIM(CONCAT_WS(' ', inviter.first_name, inviter.last_name)), '')\n    FROM public.users inviter WHERE inviter.id = r.invited_by_user_id\n  ), 'Capgo team') AS org_admin_name,\n  t.invite_magic_string,\n  CASE WHEN r.tmp_user_id IS NOT NULL THEN\n    t.id IS NOT NULL AND t.cancelled_at IS NULL\n      AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'\n  ELSE\n    ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL\n  END AS is_pending\nFROM public.org_invitation_email_requests r\nLEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id\nLEFT JOIN public.org_users ou ON ou.id = r.org_user_id\nLEFT JOIN public.users u ON u.id = ou.user_id\nJOIN public.orgs o ON o.id = COALESCE(t.org_id, ou.org_id)\nWHERE r.id = :invitationId\nFOR UPDATE OF r\n",
  params: ["invitationId"],
  cardinality: "maybeOne",
  text: "SELECT r.id, r.org_user_id, r.tmp_user_id, r.sent_at::text AS sent_at,\n  r.bento_synced_at::text AS bento_synced_at, r.bento_email, u.id AS recipient_user_id,\n  o.id AS org_id, o.name AS org_name,\n  COALESCE(t.email, u.email) AS email,\n  COALESCE(t.first_name, u.first_name) AS first_name,\n  COALESCE(t.last_name, u.last_name) AS last_name,\n  COALESCE((\n    SELECT NULLIF(TRIM(CONCAT_WS(' ', inviter.first_name, inviter.last_name)), '')\n    FROM public.users inviter WHERE inviter.id = r.invited_by_user_id\n  ), 'Capgo team') AS org_admin_name,\n  t.invite_magic_string,\n  CASE WHEN r.tmp_user_id IS NOT NULL THEN\n    t.id IS NOT NULL AND t.cancelled_at IS NULL\n      AND GREATEST(t.updated_at, t.created_at) > CURRENT_TIMESTAMP - INTERVAL '7 days'\n  ELSE\n    ou.id IS NOT NULL AND ou.is_invite AND ou.app_id IS NULL AND ou.channel_id IS NULL\n  END AS is_pending\nFROM public.org_invitation_email_requests r\nLEFT JOIN public.tmp_users t ON t.id = r.tmp_user_id\nLEFT JOIN public.org_users ou ON ou.id = r.org_user_id\nLEFT JOIN public.users u ON u.id = ou.user_id\nJOIN public.orgs o ON o.id = COALESCE(t.org_id, ou.org_id)\nWHERE r.id = $1\nFOR UPDATE OF r",
  order: ["invitationId"],
  marks: [[1132,1134]],
  inputs: {"invitationId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [["id","text"],["org_user_id","int8"],["tmp_user_id","int"],["sent_at","text"],["bento_synced_at","text"],["bento_email","text"],["recipient_user_id","text"],["org_id","text"],["org_name","text"],["email","text"],["first_name","text"],["last_name","text"],["org_admin_name","text"],["invite_magic_string","text"],["is_pending","bool"]],
  readers: { bool: reylo.readBool, int: reylo.readNumber, int8: reylo.readInt8 },
  row: (v) => ({ "id": v[0], "org_user_id": v[1], "tmp_user_id": v[2], "sent_at": v[3], "bento_synced_at": v[4], "bento_email": v[5], "recipient_user_id": v[6], "org_id": v[7], "org_name": v[8], "email": v[9], "first_name": v[10], "last_name": v[11], "org_admin_name": v[12], "invite_magic_string": v[13], "is_pending": v[14] }),
  source: "cloudflare_workers/api/queries/select_org_invitation_for_update.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ invitationId: string }, {
  id: string;
  org_user_id: bigint | null;
  tmp_user_id: number | null;
  sent_at: string | null;
  bento_synced_at: string | null;
  /**
   * The normalized Bento subscriber address, committed before attempting
   * org:invite_sent so even uncertain acceptance can be reconciled on close.
   * Field syncs use this address even if the account email changes later.
   */
  bento_email: string | null;
  recipient_user_id: string | null;
  org_id: string;
  org_name: string;
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  org_admin_name: string;
  invite_magic_string: string | null;
  is_pending: boolean | null;
}, "maybeOne", "postgres", import("reylo").QueryError<"postgres">> & {
  readonly source: string;
  readonly "~standard": selectOrgInvitationForUpdate.StandardQuery;
};
export declare namespace selectOrgInvitationForUpdate {
  type Params = { invitationId: string };
  type Row = {
    id: string;
    org_user_id: bigint | null;
    tmp_user_id: number | null;
    sent_at: string | null;
    bento_synced_at: string | null;
    /**
     * The normalized Bento subscriber address, committed before attempting
     * org:invite_sent so even uncertain acceptance can be reconciled on close.
     * Field syncs use this address even if the account email changes later.
     */
    bento_email: string | null;
    recipient_user_id: string | null;
    org_id: string;
    org_name: string;
    email: string | null;
    first_name: string | null;
    last_name: string | null;
    org_admin_name: string;
    invite_magic_string: string | null;
    is_pending: boolean | null;
  };
  type QueryError = import("reylo").QueryError<"postgres">;
  interface StandardQuery { readonly query: { readonly columns: readonly [{ readonly name: "id"; decode(value: string): string }, { readonly name: "org_user_id"; decode(value: string): bigint }, { readonly name: "tmp_user_id"; decode(value: string): number }, { readonly name: "sent_at"; decode(value: string): string }, { readonly name: "bento_synced_at"; decode(value: string): string }, { readonly name: "bento_email"; decode(value: string): string }, { readonly name: "recipient_user_id"; decode(value: string): string }, { readonly name: "org_id"; decode(value: string): string }, { readonly name: "org_name"; decode(value: string): string }, { readonly name: "email"; decode(value: string): string }, { readonly name: "first_name"; decode(value: string): string }, { readonly name: "last_name"; decode(value: string): string }, { readonly name: "org_admin_name"; decode(value: string): string }, { readonly name: "invite_magic_string"; decode(value: string): string }, { readonly name: "is_pending"; decode(value: string): boolean }] } }
}

/**
 * ```sql
 * UPDATE public.org_invitation_email_requests
 * SET bento_email = :email
 * WHERE id = :invitationId
 * ```
 */
export const setOrgInvitationBentoEmail = reylo.definePostgresQuery({
  sql: "UPDATE public.org_invitation_email_requests\nSET bento_email = :email\nWHERE id = :invitationId\n",
  params: ["email","invitationId"],
  cardinality: "none",
  text: "UPDATE public.org_invitation_email_requests\nSET bento_email = $1\nWHERE id = $2",
  order: ["email","invitationId"],
  marks: [[62,64],[76,78]],
  inputs: {"email":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"kind":"text","nullable":true},"invitationId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "cloudflare_workers/api/queries/set_org_invitation_bento_email.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{
  /**
   * The normalized Bento subscriber address, committed before attempting
   * org:invite_sent so even uncertain acceptance can be reconciled on close.
   * Field syncs use this address even if the account email changes later.
   */
  email?: string | null;
  invitationId: string;
}, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "id" | "requested_at"; table: "org_invitation_email_requests" };
  "23503": { constraint: "org_invitation_email_requests_invited_by_user_id_fkey" | "org_invitation_email_requests_org_user_id_fkey" | "org_invitation_email_requests_tmp_user_id_fkey"; table: "org_invitation_email_requests" | "org_users" | "tmp_users" | "users" };
  "23505": { constraint: "org_invitation_email_requests_org_user_id_key" | "org_invitation_email_requests_pkey" | "org_invitation_email_requests_tmp_user_id_key"; table: "org_invitation_email_requests" };
  "23514": { constraint: "org_invitation_email_requests_one_invite"; table: "org_invitation_email_requests" };
}>> & {
  readonly source: string;
  readonly "~standard": setOrgInvitationBentoEmail.StandardQuery;
};
export declare namespace setOrgInvitationBentoEmail {
  type Params = {
    /**
     * The normalized Bento subscriber address, committed before attempting
     * org:invite_sent so even uncertain acceptance can be reconciled on close.
     * Field syncs use this address even if the account email changes later.
     */
    email?: string | null;
    invitationId: string;
  };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "id" | "requested_at"; table: "org_invitation_email_requests" };
    "23503": { constraint: "org_invitation_email_requests_invited_by_user_id_fkey" | "org_invitation_email_requests_org_user_id_fkey" | "org_invitation_email_requests_tmp_user_id_fkey"; table: "org_invitation_email_requests" | "org_users" | "tmp_users" | "users" };
    "23505": { constraint: "org_invitation_email_requests_org_user_id_key" | "org_invitation_email_requests_pkey" | "org_invitation_email_requests_tmp_user_id_key"; table: "org_invitation_email_requests" };
    "23514": { constraint: "org_invitation_email_requests_one_invite"; table: "org_invitation_email_requests" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}

/**
 * ```sql
 * UPDATE public.invoice_email_deliveries
 * SET accepted_recipients = :acceptedRecipients,
 *     completed_at = CASE WHEN :failed THEN NULL ELSE now() END
 * WHERE id = :deliveryId
 * ```
 */
export const updateInvoiceEmailDeliveryProgress = reylo.definePostgresQuery({
  sql: "UPDATE public.invoice_email_deliveries\nSET accepted_recipients = :acceptedRecipients,\n    completed_at = CASE WHEN :failed THEN NULL ELSE now() END\nWHERE id = :deliveryId\n",
  params: ["acceptedRecipients","failed","deliveryId"],
  cardinality: "none",
  text: "UPDATE public.invoice_email_deliveries\nSET accepted_recipients = $1,\n    completed_at = CASE WHEN $2 THEN NULL ELSE now() END\nWHERE id = $3",
  order: ["acceptedRecipients","failed","deliveryId"],
  marks: [[65,67],[98,100],[137,139]],
  inputs: {"acceptedRecipients":{"type":{"kind":"array","element":{"type":{"kind":"text","code_points":[[1,1114111]],"label":"text"},"nullable":true},"label":"_text"},"kind":"text[]","nullable":false},"failed":{"type":{"kind":"boolean","label":"bool"},"kind":"bool","nullable":false},"deliveryId":{"type":{"kind":"uuid","label":"uuid"},"kind":"text","nullable":false}},
  columns: [],
  source: "cloudflare_workers/api/queries/update_invoice_email_delivery_progress.sql",
  drivers: [reylo.drizzlePostgresDriver, reylo.pgDriver],
}) as Query<{ acceptedRecipients: string[]; failed: boolean; deliveryId: string }, never, "none", "postgres", import("reylo").PostgresQueryError<{
  "23502": { column: "accepted_recipients" | "billing_account" | "created_at" | "customer_id" | "id" | "invoice_id" | "org_id" | "recipients"; table: "invoice_email_deliveries" };
  "23503": { constraint: "invoice_email_deliveries_org_id_fkey"; table: "invoice_email_deliveries" | "orgs" };
  "23505": { constraint: "invoice_email_deliveries_billing_account_invoice_id_key" | "invoice_email_deliveries_pkey"; table: "invoice_email_deliveries" };
  "23514": { constraint: "invoice_email_deliveries_billing_account_check" | "invoice_email_deliveries_recipients_check"; table: "invoice_email_deliveries" };
}>> & {
  readonly source: string;
  readonly "~standard": updateInvoiceEmailDeliveryProgress.StandardQuery;
};
export declare namespace updateInvoiceEmailDeliveryProgress {
  type Params = { acceptedRecipients: string[]; failed: boolean; deliveryId: string };
  type Row = never;
  type QueryError = import("reylo").PostgresQueryError<{
    "23502": { column: "accepted_recipients" | "billing_account" | "created_at" | "customer_id" | "id" | "invoice_id" | "org_id" | "recipients"; table: "invoice_email_deliveries" };
    "23503": { constraint: "invoice_email_deliveries_org_id_fkey"; table: "invoice_email_deliveries" | "orgs" };
    "23505": { constraint: "invoice_email_deliveries_billing_account_invoice_id_key" | "invoice_email_deliveries_pkey"; table: "invoice_email_deliveries" };
    "23514": { constraint: "invoice_email_deliveries_billing_account_check" | "invoice_email_deliveries_recipients_check"; table: "invoice_email_deliveries" };
  }>;
  interface StandardQuery { readonly query: { readonly columns: readonly [] } }
}
