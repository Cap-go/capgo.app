BEGIN;

SELECT plan(9);

-- upsert_version_meta looks up each sign of a bundle's storage events separately. Each bundle
-- below starts from events that a lookup reading one sign only, mixing lifetimes or mixing signs
-- would decide differently.
CREATE TEMP TABLE uvm_case (
    id bigint, deleted boolean, events text, size bigint, expected boolean, expected_events text, description text
);
-- Events are 'lifetime:size', dated 2026-01-(1 + lifetime * 2) and one day later for a removal.
INSERT INTO uvm_case VALUES
(9103001, false, NULL, 500, true, '0:500', 'a first upload starts lifetime 0'),
(9103002, true, NULL, -500, true, '0:-500', 'a removal without an upload is recorded in lifetime 0'),
(9103003, false, '0:-500', 500, true, '0:-500 0:500', 'an upload joins the removal already in its lifetime'),
(9103004, true, '0:500 1:-500', -500, false, '0:500 1:-500', 'a lifetime with only a removal is the latest one'),
(9103005, false, '0:500 0:-500 1:500', 500, false, '0:-500 0:500 1:500', 'an open restored lifetime ignores the removal of the first one'),
(9103006, false, '0:500 0:-500 1:500 1:-500', 500, true, '0:-500 0:500 1:-500 1:500 2:500', 'a restored bundle starts the lifetime after its latest one'),
(9103007, true, '0:500 0:-500 1:500', -500, true, '0:-500 0:500 1:-500 1:500', 'a removal closes the latest lifetime only'),
(9103008, false, '0:0', 500, true, '0:0 0:500', 'an old zero-size event does not count as stored');

INSERT INTO public.apps (app_id, icon_url, name, owner_org, user_id)
SELECT 'com.test.upsertmeta', '', 'Upsert meta', id, '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid
FROM public.orgs LIMIT 1;

INSERT INTO public.app_versions (id, app_id, name, owner_org, user_id, storage_provider, deleted, updated_at)
SELECT uvm_case.id, apps.app_id, uvm_case.id::text, apps.owner_org, apps.user_id, 'r2', uvm_case.deleted, TIMESTAMPTZ '2026-01-20 00:00:00+00'
FROM uvm_case CROSS JOIN public.apps
WHERE apps.app_id = 'com.test.upsertmeta';

INSERT INTO public.version_meta (timestamp, app_id, version_id, size, lifetime)
SELECT
    TIMESTAMP '2026-01-01 00:00:00' + (split_part(event, ':', 1)::int * 2 + (split_part(event, ':', 2)::bigint < 0)::int) * interval '1 day',
    'com.test.upsertmeta', uvm_case.id, split_part(event, ':', 2)::bigint, split_part(event, ':', 1)::int
FROM uvm_case CROSS JOIN LATERAL string_to_table(uvm_case.events, ' ') AS event;

-- The rest of the app's history: 4,000 events of other bundles.
INSERT INTO public.version_meta (timestamp, app_id, version_id, size)
SELECT TIMESTAMP '2025-01-01 00:00:00' + n * interval '1 minute', 'com.test.upsertmeta', 9200000 + n, sign * 100
FROM generate_series(1, 2000) AS n CROSS JOIN (VALUES (1), (-1)) AS signs (sign);
ANALYZE public.version_meta;

CREATE TEMP TABLE uvm_reads AS
SELECT seq_tup_read + idx_tup_fetch AS before FROM pg_stat_xact_user_tables WHERE relid = 'public.version_meta'::regclass;

CREATE TEMP TABLE uvm_result AS
SELECT id, public.upsert_version_meta('com.test.upsertmeta', id, size, TIMESTAMPTZ '2026-01-10 00:00:00+00') AS recorded
FROM uvm_case;

SELECT
    cmp_ok(
        (
            SELECT seq_tup_read + idx_tup_fetch - (SELECT before FROM uvm_reads)
            FROM pg_stat_xact_user_tables WHERE relid = 'public.version_meta'::regclass
        ),
        '<', 100::bigint,
        'a call reads the events of its bundle, not the whole history of the app'
    );

SELECT
    is(
        uvm_result.recorded::text || ' ' || (
            SELECT string_agg(event.lifetime || ':' || event.size, ' ' ORDER BY event.lifetime, event.size)
            FROM public.version_meta event
            WHERE event.app_id = 'com.test.upsertmeta' AND event.version_id = uvm_case.id
        ),
        uvm_case.expected::text || ' ' || uvm_case.expected_events,
        uvm_case.description
    )
FROM uvm_case JOIN uvm_result USING (id)
ORDER BY id;

SELECT * FROM finish();
ROLLBACK;
