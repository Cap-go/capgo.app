BEGIN;
SELECT plan(18);

-- Include stale file IDs and an inconsistent path key. Keep all triggers on
-- for the actual cleanup and direct UPDATE below.
SET LOCAL session_replication_role = replica;
INSERT INTO public.apps (app_id, name, icon_url, owner_org)
SELECT 'com.example.guardtest', 'Guard test', '', owner_org
FROM public.apps WHERE app_id = 'com.demo.app';

INSERT INTO public.delta_sessions (id, app_id, session)
VALUES (-135001, 'com.example.guardtest', decode('aa', 'hex'));

INSERT INTO public.delta_files (id, app_id, file_name, s3_path, file_hash, entry_key, path_key)
SELECT id, 'com.example.guardtest', 'a', path, hash,
  public.delta_entry_key(path, 'a', hash), public.delta_path_key(key_path)
FROM (VALUES
  (-135001, 'legacy/a', 'h', 'legacy/a'),
  (-135002, 'demo/%2Ea', 'h2', 'demo/%2Ea'),
  (-135003, 'wrong-key', 'h', 'other'),
  (-135004, 'other-version', 'h', 'other-version')
) AS entries(id, path, hash, key_path);

INSERT INTO public.delta_files (
  id, app_id, file_name, s3_path, file_hash, entry_key, path_key,
  path_org, path_session, path_session_id, path_sha, file_hash_bin
)
SELECT id, 'com.example.guardtest', 'a', '', '', public.delta_entry_key(path, 'a', 'cc'),
  public.delta_path_key(path), md5('guard')::uuid, decode(inline_session, 'hex'),
  -135001, decode('bb', 'hex'), decode('cc', 'hex')
FROM (VALUES (-135005, NULL, 'aa'), (-135006, 'dd', 'dd')) AS sessions(id, inline_session, hex)
CROSS JOIN LATERAL (
  SELECT 'orgs/' || md5('guard')::uuid || '/apps/com.example.guardtest/delta/' || hex || '/bb_a' AS path
) AS paths;

CREATE TEMP TABLE guard_inputs ON COMMIT DROP AS
SELECT ARRAY[
  ROW('renamed', 'legacy/a', 'h')::public.manifest_entry,
  ROW(NULL, 'demo/%2Ea', 'h2')::public.manifest_entry,
  ROW('a', 'orgs/' || md5('guard')::uuid || '/apps/com.example.guardtest/delta/aa/bb_a', 'cc')::public.manifest_entry,
  ROW('a', 'orgs/' || md5('guard')::uuid || '/apps/com.example.guardtest/delta/dd/bb_a', 'cc')::public.manifest_entry,
  ROW('a', 'legacy/a', 'h')::public.manifest_entry
] AS entries;

INSERT INTO public.app_versions (id, app_id, name, owner_org, manifest, manifest_count)
SELECT n, app_id, 'guard-' || n, owner_org, entries, 5
FROM public.apps CROSS JOIN guard_inputs CROSS JOIN generate_series(-135004, -135001) n
WHERE app_id = 'com.example.guardtest';

INSERT INTO public.version_files (app_version_id, file_ids) VALUES
  (-135001, ARRAY[-135005, -135006, -135002, -135001, -135001, -135003, NULL, -135999]),
  (-135002, ARRAY[-135005, -135006, -135001]),
  (-135003, ARRAY[-135004]);

-- Pad with duplicate IDs to exercise both sides of the probe limits.
INSERT INTO public.version_files (app_version_id, file_ids)
SELECT -136000 - n, array_fill(-135001::bigint, ARRAY[n - 3]) || ARRAY[-135002, -135005, -135006]::bigint[]
FROM unnest(ARRAY[511, 512, 513, 5000]) n;
SET LOCAL session_replication_role = origin;

SELECT is(public.app_version_manifest_jsonb_unmigrated(-135001, NULL), false, 'null manifest');
SELECT is(public.app_version_manifest_jsonb_unmigrated(-135004, '{}'), false, 'empty manifest');
SELECT is(public.app_version_manifest_jsonb_unmigrated(-135001, entries), false,
  'duplicates, reordered IDs, encoded paths, shared and inline sessions match') FROM guard_inputs;
SELECT is(public.app_version_manifest_jsonb_unmigrated(-135004, entries), true,
  'no version_files row') FROM guard_inputs;
SELECT is(public.app_version_manifest_jsonb_unmigrated(-135001, array_fill(entries[1], ARRAY[3], ARRAY[-2])),
  false, 'a negative lower bound preserves the first entry') FROM guard_inputs;
SELECT is(public.app_version_manifest_jsonb_unmigrated(-135001, ARRAY[entries[1:2], entries[3:4]]),
  false, 'multidimensional manifests use the same order as unnest') FROM guard_inputs;

-- Check the set comparison against the former scalar predicate at each position.
WITH variants AS (
  SELECT entries[1:i-1] || ARRAY[bad] || entries[i+1:5] AS manifest
  FROM guard_inputs CROSS JOIN generate_series(1, 5) i
  CROSS JOIN unnest(ARRAY[
    NULL::public.manifest_entry, ROW('a', NULL, 'h')::public.manifest_entry,
    ROW('a', 'legacy/a', NULL)::public.manifest_entry, ROW('a', 'legacy/a', 'h2')::public.manifest_entry,
    ROW('a', 'demo/.a', 'h2')::public.manifest_entry, ROW('a', 'wrong-key', 'h')::public.manifest_entry,
    ROW('a', 'other-version', 'h')::public.manifest_entry
  ]) AS bad
)
SELECT is(count(*) FILTER (WHERE public.app_version_manifest_jsonb_unmigrated(-135001, manifest)
  IS DISTINCT FROM EXISTS (
    SELECT 1 FROM unnest(manifest) e WHERE NOT public.delta_version_has_entry(-135001, e.s3_path, e.file_hash)
  )), 0::bigint, 'null, hash, path alias, path key and version mismatches agree with per-entry checks')
FROM variants;

-- A 65-entry manifest against 512 IDs exceeds the subset limit. The first
-- 16 probes succeed, then the set comparison must check the rest.
WITH suffixes AS (
  SELECT array_fill(entries[1], ARRAY[16]) || ARRAY[bad] || array_fill(entries[1], ARRAY[48]) AS manifest
  FROM guard_inputs CROSS JOIN unnest(ARRAY[
    NULL::public.manifest_entry, ROW('a', NULL, 'h')::public.manifest_entry,
    ROW('a', 'absent', 'h')::public.manifest_entry, ROW('a', 'demo/.a', 'h2')::public.manifest_entry,
    ROW('a', 'legacy/a', 'wrong')::public.manifest_entry
  ]) AS bad
)
SELECT ok(bool_and(public.app_version_manifest_jsonb_unmigrated(-136512, manifest) IS TRUE),
  'a missing or mismatched entry immediately after the prefix blocks cleanup') FROM suffixes;

WITH cases AS (
  SELECT -136000 - files AS version_id,
    array_fill(entries[1], ARRAY[n - 2]) || entries[3:4] AS manifest
  FROM guard_inputs CROSS JOIN (VALUES
    (511, 65), (512, 63), (512, 64), (512, 65), (513, 65),
    (5000, 511), (5000, 512), (5000, 513)
  ) AS sizes(files, n)
)
SELECT ok(bool_and(
  public.app_version_manifest_jsonb_unmigrated(version_id, manifest) IS FALSE
  AND public.app_version_manifest_jsonb_unmigrated(version_id,
    manifest[1:cardinality(manifest)-1] || ARRAY[NULL::public.manifest_entry]) IS TRUE
), 'both sides of the size cutoffs check duplicate entries and compact sessions through the last item')
FROM cases;

SELECT ok(
  NOT public.app_version_manifest_jsonb_unmigrated(-136512, array_fill(entries[1], ARRAY[3, 22], ARRAY[-1, 0]))
  AND public.app_version_manifest_jsonb_unmigrated(-136512,
    ARRAY[array_fill(entries[1], ARRAY[33]), array_fill(entries[1], ARRAY[32]) || ARRAY[NULL::public.manifest_entry]]),
  'the set comparison covers every dimension and accepts nonstandard bounds'
) FROM guard_inputs;

SET LOCAL ROLE anon;
SELECT is(public.app_version_manifest_jsonb_unmigrated(-135001,
  ARRAY[ROW('a', 'legacy/a', 'h')::public.manifest_entry]), true, 'RLS hides the file from anon');
RESET ROLE;
SELECT set_config('request.jwt.claims', json_build_object(
  'sub', user_id, 'role', 'authenticated', 'aal', 'aal2'
)::text, true) FROM public.apps WHERE app_id = 'com.demo.app';
SET LOCAL ROLE authenticated;
SELECT is((SELECT public.app_version_manifest_jsonb_unmigrated(id, manifest)
  FROM public.app_versions WHERE id = -135001), false, 'the owner sees the complete version through RLS');
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT ok(NOT has_function_privilege('authenticated', 'public.null_migrated_app_version_manifests()', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.null_migrated_app_version_manifests()', 'EXECUTE'),
  'clients cannot run cleanup');
SELECT throws_like('UPDATE public.app_versions SET manifest = NULL WHERE id = -135002',
  'bundle_manifest_not_migrated:%', 'the validation trigger rejects partial migration');

SET LOCAL ROLE service_role;
SELECT public.null_migrated_app_version_manifests();
RESET ROLE;
SELECT is((SELECT manifest IS NULL FROM public.app_versions WHERE id = -135001), true, 'clears migrated array');
SELECT is((SELECT count(*) FROM public.app_versions WHERE id BETWEEN -135004 AND -135002
  AND manifest IS NOT NULL), 3::bigint, 'retains all incomplete arrays');
SELECT is((SELECT manifest_count FROM public.app_versions WHERE id = -135001), 5, 'preserves manifest count');
SELECT is((SELECT cardinality(file_ids) FROM public.version_files WHERE app_version_id = -135001), 8,
  'leaves file references intact');
SELECT * FROM finish();
ROLLBACK;
