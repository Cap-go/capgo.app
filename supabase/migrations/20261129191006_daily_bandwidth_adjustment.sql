-- Bandwidth the files worker never counted: Workers cache hits skipped its
-- createStatsBandwidth (2026-07-07 to the Logpush cutover). The historical
-- repair (scripts/repair-files-bandwidth-history.ts) reconstructs each app's
-- full daily total from the zone's HTTP analytics and stores it here, per app
-- and UTC day. It is a floor, not a delta: cron_stat_app rewrites
-- daily_bandwidth from Analytics Engine on every refresh of the current
-- billing cycle (and a short lookback), and writes the larger of that total
-- and this floor. Whatever Analytics Engine returns later (late points,
-- sampling, a lookback day), the day never drops below the repair and the
-- repair is never added on top of what Analytics Engine already counted.
-- Internal: no client access.
CREATE TABLE IF NOT EXISTS public.daily_bandwidth_adjustment (
    app_id character varying(255) NOT NULL,
    date date NOT NULL,
    -- Reconstructed full total of the day, in bytes: every billable GET the zone saw on the
    -- read and upload routes (REPAIR_PATH_PREFIXES), so it covers the bytes the handler counted too.
    repaired_bandwidth bigint NOT NULL CHECK (repaired_bandwidth >= 0),
    -- Where the bytes come from, for audits (e.g. 'zone-http-analytics').
    source text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (app_id, date)
);

ALTER TABLE public.daily_bandwidth_adjustment OWNER TO postgres;
ALTER TABLE public.daily_bandwidth_adjustment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.daily_bandwidth_adjustment FROM PUBLIC, anon, authenticated;
CREATE POLICY "Deny all direct access"
ON public.daily_bandwidth_adjustment
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);
GRANT ALL ON TABLE public.daily_bandwidth_adjustment TO service_role;

COMMENT ON TABLE public.daily_bandwidth_adjustment IS
    'Repaired daily file download totals (historical repair). cron_stat_app writes GREATEST(Analytics Engine total, repaired_bandwidth) into daily_bandwidth.';

-- cron_stat_app's daily_bandwidth write (utils/daily_bandwidth.ts).
--
-- Runs from cron_stat_app on the primary, once per app refresh with at most
-- the cycle's days plus the 3-day lookback (~35 rows), each an index lookup
-- on the (app_id, date) primary keys of daily_bandwidth and
-- daily_bandwidth_adjustment. Not reachable by anon or authenticated.
--
-- Concurrency with the repair: the repair holds the exclusive advisory lock
-- below for its whole transaction. This function takes it shared first, so a
-- refresh started during a repair waits for the commit. At READ COMMITTED a
-- VOLATILE plpgsql function takes a new snapshot per statement, so the INSERT
-- then sees the committed floor; without the lock, a statement whose snapshot
-- predates the repair could wait on the row lock and overwrite the repaired
-- day with EXCLUDED. Refreshes only share the lock, so they never wait on
-- each other.
CREATE OR REPLACE FUNCTION public.upsert_daily_bandwidth(p_rows jsonb)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(4729809840);
    INSERT INTO public.daily_bandwidth (app_id, date, bandwidth)
    SELECT r.app_id, r.date, GREATEST(r.bandwidth, COALESCE(a.repaired_bandwidth, 0))
    FROM pg_catalog.jsonb_to_recordset(p_rows) AS r(app_id character varying, date date, bandwidth bigint)
    LEFT JOIN public.daily_bandwidth_adjustment AS a ON a.app_id = r.app_id AND a.date = r.date
    ON CONFLICT (app_id, date) DO UPDATE SET bandwidth = EXCLUDED.bandwidth;
END;
$$;

ALTER FUNCTION public.upsert_daily_bandwidth(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.upsert_daily_bandwidth(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.upsert_daily_bandwidth(jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_daily_bandwidth(jsonb) TO service_role;
