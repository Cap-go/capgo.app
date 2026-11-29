-- Bandwidth the files worker never counted: Workers cache hits skipped its
-- createStatsBandwidth (2026-07-07 to the Logpush cutover). The historical
-- repair (scripts/repair-files-bandwidth-history.ts) reconstructs it from the
-- zone's HTTP analytics and stores the missing bytes here, per app and UTC day.
-- cron_stat_app rewrites daily_bandwidth from Analytics Engine on every
-- refresh of the current billing cycle, so it adds these bytes back each time
-- instead of overwriting the repair. Internal: no client access.
CREATE TABLE IF NOT EXISTS public.daily_bandwidth_adjustment (
    app_id character varying(255) NOT NULL,
    date date NOT NULL,
    bandwidth bigint NOT NULL CHECK (bandwidth >= 0),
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
    'Bytes added to daily_bandwidth by the historical file download repair; cron_stat_app adds them to the Analytics Engine total of the same app and day.';
