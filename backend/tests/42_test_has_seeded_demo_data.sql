BEGIN;
SELECT extensions.plan(3);

-- Use the same version links for the old view query and the cleanup predicate.
-- Every linked file belongs to a different app from its referencing version.
CREATE TEMP TABLE demo_cases ON COMMIT DROP AS
SELECT
    -930000 - t.n AS id,
    'com.test.demo.' || t.suffix AS app_id,
    'demo/com.test.demo.' || t.segment || '/main.js' AS s3_path,
    t.expected
FROM (
    VALUES
        (1, 'deleted', 'deleted', true),
        (2, 'compact', 'compact', false),
        (3, 'orphan', 'orphan', false),
        (4, 'wrong', 'elsewhere', false),
        (5, 'under_score', 'underXscore', true),
        (6, 'wild%', 'wild/card', true),
        (7, 'slash/a', 'slash/a', true),
        (8, E'escape\\_id', 'escape_id', true),
        (9, E'escape\\%id', 'escapeXid', false),
        (10, 'late', 'late', true),
        (11, 'empty', 'empty', false),
        (12, 'missing', 'missing', false)
) AS t (n, suffix, segment, expected);

INSERT INTO public.apps (app_id, owner_org, icon_url, name)
SELECT
    c.app_id,
    a.owner_org,
    '' AS icon_url,
    c.app_id AS fixture_name
FROM demo_cases AS c
CROSS JOIN public.apps AS a
WHERE a.app_id = 'com.demo.app';

INSERT INTO public.app_versions (id, app_id, owner_org, name, deleted)
SELECT
    c.id,
    c.app_id,
    a.owner_org,
    '1.0.0' AS version_name,
    c.id = -930001 AS deleted
FROM demo_cases AS c
INNER JOIN public.apps AS a ON c.app_id = a.app_id;

-- Even a stored demo/ path is ignored when the view reconstructs an orgs/ path.
INSERT INTO
    public.delta_files (
        id, app_id, s3_path, file_name, file_hash, path_key, entry_key,
        path_org, path_sha
    )
SELECT
    c.id,
    CASE WHEN c.id = -930012 THEN c.app_id ELSE 'com.demo.app' END AS app_id,
    c.s3_path,
    'main.js' AS file_name,
    'hash' AS file_hash,
    public.delta_path_key(c.s3_path) AS path_key,
    public.delta_entry_key(c.s3_path, 'main.js', 'hash') AS entry_key,
    a.owner_org,
    CASE WHEN c.id = -930002 THEN pg_catalog.decode('ab', 'hex') END AS path_sha
FROM demo_cases AS c
INNER JOIN public.apps AS a ON c.app_id = a.app_id;

INSERT INTO public.version_files (app_version_id, file_ids)
SELECT
    id,
    CASE id
        WHEN -930003 THEN ARRAY[-939999]
        WHEN -930004 THEN ARRAY[-930003, id]
        WHEN -930007 THEN '[0:0]={-930007}'::integer[]
        WHEN -930010
            THEN
                pg_catalog.array_fill(-939999, ARRAY[40])
                || ARRAY[null, -930004, id, id]
        WHEN -930011 THEN ARRAY[]::integer[]
        ELSE ARRAY[id]
    END AS file_ids
FROM demo_cases
WHERE id <> -930012;

SELECT extensions.results_eq(
    'SELECT app_id, public.has_seeded_demo_data(app_id)
     FROM demo_cases ORDER BY id',
    'SELECT app_id, expected FROM demo_cases ORDER BY id',
    'only linked, uncompacted demo paths match, with native LIKE semantics'
);

SELECT extensions.results_eq(
    'SELECT app_id, public.has_seeded_demo_data(app_id)
     FROM demo_cases ORDER BY id',
    $query$
    SELECT c.app_id, EXISTS (
        SELECT 1
        FROM public.app_versions AS av
        INNER JOIN public.manifest AS m ON m.app_version_id = av.id
        WHERE av.app_id = c.app_id
            AND m.s3_path LIKE ('demo/' || c.app_id || '/%')
    )
    FROM demo_cases AS c ORDER BY c.id
    $query$,
    'cleanup decisions match the compatibility view'
);

SELECT extensions.is(
    public.has_seeded_demo_data(null), false, 'null app ID has no demo data'
);

SELECT extensions.finish();
ROLLBACK;
