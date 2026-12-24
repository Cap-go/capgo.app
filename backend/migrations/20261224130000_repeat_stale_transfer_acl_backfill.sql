-- Repeats 20261224110000 now that the new transfer_app is committed: a transfer
-- made with the previous function after that backfill left stale rows. It is not
-- at the end of 20261224120000 because ALTER POLICY there keeps
-- channel_permission_overrides locked until commit, and waiting for org locks
-- while holding that table lock can deadlock with live traffic.
--
-- The role_bindings trigger locks the org of each deleted binding. Take those
-- org locks first, in the sorted order lock_rbac_orgs uses, so that the deletes
-- cannot deadlock with a session that locks two orgs.
--
-- One case remains: an app delete cascades to role_bindings in an order this
-- migration does not control. If the app has stale bindings in two orgs, the
-- delete can hold one org lock and wait for the other. Locking app rows first
-- would not help: transfer_app takes org locks before app rows. PostgreSQL then
-- aborts one side (SQLSTATE 40P01). If it aborts this migration, that is safe:
-- everything rolls back, and the migration can be rerun. It only deletes rows
-- that still match, so running it again is harmless.
--
-- Overrides of principals outside the owner org go away. So do allows that
-- predate the last transfer, even when the principal is also in the owner org:
-- transfer_app now deletes them too. Denies of owner-org principals stay, since
-- removing one would widen access. An upsert keeps created_at, so an old allow
-- that the new owner approved again is also removed and has to be granted again.
-- transferred_at is taken before the transfer commits: the 5 minutes cover
-- writes made in between. Without a valid date, every allow is removed.
-- Clients could write created_at before 20261224100000, so an allow dated in the
-- future is removed too: its date does not show that it was granted after the
-- transfer.
-- The current time is clock_timestamp(), not now(): now() is the start of this
-- transaction, so an allow saved while it waited for the org locks would look
-- future-dated.
DO $$
DECLARE
  v_org_ids uuid[];
  v_org_id uuid;
BEGIN
  SELECT pg_catalog.array_agg(DISTINCT bindings.org_id ORDER BY bindings.org_id)
  INTO v_org_ids
  FROM public.role_bindings AS bindings
  INNER JOIN public.apps AS apps ON apps.id = bindings.app_id
  WHERE bindings.scope_type IN (
      public.rbac_scope_app(),
      public.rbac_scope_channel(),
      public.rbac_scope_bundle()
    )
    AND bindings.org_id <> apps.owner_org
    AND COALESCE(pg_catalog.array_length(apps.transfer_history, 1), 0) > 0;

  FOREACH v_org_id IN ARRAY COALESCE(v_org_ids, '{}'::uuid[]) LOOP
    PERFORM public.lock_rbac_orgs(v_org_id);
  END LOOP;

  DELETE FROM public.role_bindings AS bindings
  USING public.apps AS apps
  WHERE bindings.app_id = apps.id
    AND bindings.org_id = ANY (v_org_ids)
    AND bindings.scope_type IN (
      public.rbac_scope_app(),
      public.rbac_scope_channel(),
      public.rbac_scope_bundle()
    )
    AND bindings.org_id <> apps.owner_org
    AND COALESCE(pg_catalog.array_length(apps.transfer_history, 1), 0) > 0;

  DELETE FROM public.channel_permission_overrides AS overrides
  USING public.channels AS channels
  INNER JOIN public.apps AS apps ON apps.app_id = channels.app_id
  CROSS JOIN LATERAL (
    SELECT apps.transfer_history[pg_catalog.array_length(apps.transfer_history, 1)] ->> 'transferred_at' AS transferred_at
  ) AS last_transfer
  WHERE overrides.channel_id = channels.id
    AND COALESCE(pg_catalog.array_length(apps.transfer_history, 1), 0) > 0
    AND (
      NOT rbac_internal.channel_override_principal_in_org(
        overrides.principal_type,
        overrides.principal_id,
        apps.owner_org
      )
      OR (
        overrides.is_allowed
        AND (
          overrides.created_at <= COALESCE(
            CASE
              WHEN pg_catalog.pg_input_is_valid(last_transfer.transferred_at, 'timestamptz')
                THEN last_transfer.transferred_at::timestamptz + interval '5 minutes'
            END,
            'infinity'::timestamptz
          )
          OR overrides.created_at > pg_catalog.clock_timestamp()
        )
      )
    );
END;
$$;
