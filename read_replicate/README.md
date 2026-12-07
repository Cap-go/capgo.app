# Read Replica Scripts

These scripts manage the Supabase-to-Google Cloud SQL subscriber. It is the
only read replica (the regional Cloud SQL replicas are retired): every plugin
region reads it through `HYPERDRIVE_CAPGO_READ_EU`.


## Supabase Postgres upgrade

Capgo-EU blocks upgrades while the active logical slot `capgo_google_eu_2_slot`
exists. Use the premade bun commands (they load
`internal/cloudflare/.env.prod`; no exports needed):

```bash
# 1) Drop Google subscription + Supabase slot right before upgrading
bun run readreplicate:upgrade:teardown

# 2) Run the Supabase Postgres upgrade in the Capgo-EU dashboard, wait healthy

# 3) Recreate slot/subscription without truncating + repair only missed rows live
bun run readreplicate:upgrade:reconnect

# 4) Verify lag / active slot
bun run readreplicate:status
```

`upgrade:teardown` records a `delta_files` high-water mark (`max(id) - 50000`)
before dropping the slot. `upgrade:reconnect` keeps existing Cloud SQL data and
indexes intact, recreates the logical slot and subscription with
`copy_data = false`, and runs full-row `readreplicate:repair -- --apply` across
every subscribed table to patch only the rows changed during the upgrade window.

When no historical `delta_files` backfill/compaction or older `file_size`
updates ran during the upgrade window, you can opt into the faster key-only
Index Only Scan below the saved watermark:

```bash
bun run readreplicate:upgrade:reconnect:fast
```

If you ever need a full dump-and-reload (for example on a brand-new or wiped
Cloud SQL target), use the fallback:

```bash
bun run readreplicate:upgrade:reconnect:full
```

`upgrade:reconnect:full` runs `READ_REPLICA_FULL_RESET=1`: table copy is
resumable (already-synced tables with matching row counts are skipped, complete
dump files are reused, and schema is not wiped if replica tables already exist).

Both commands read `internal/cloudflare/.env.prod` for DB URLs and use the
baked-in Capgo EU2 publication/subscription/slot names (`capgo_google_eu_2_pub` /
`capgo_google_eu_2_sub` / live slot) — no shell exports.

`public.manifest_per_version` is primary-only while the encoded format is not
used by plugin reads. The migration removing it from the EU2 publication stops
future logical row changes from crossing to Google; setup/reset scripts must
not add it back. Existing subscriber rows and physical tables are deliberately
left alone. This change does not reclaim their storage or eliminate primary WAL.

## Repairing a gap without a reload

When the subscription is streaming again but missed changes (for example
`capgo_google_eu_2_slot` was invalidated with `wal_removed` and recreated at
the current WAL position), repair the live tables instead of reloading them:

```bash
# Dry run: per table, how many rows differ
bun run readreplicate:repair
# Fix them
bun run readreplicate:repair -- --apply
```

It compares every row by primary key and an md5 of its columns using server-side
bucket checksums (contiguous 10,000-ID range blocks with primary-key index scans
for single-column integer PK tables such as `delta_files`, `version_files`,
`channel_devices`, and `app_versions`; 4,096 hash buckets otherwise), then
inserts, overwrites or deletes only the rows that differ, one transaction per
table, while the subscription keeps streaming. Readers never see an empty table,
and row-count matches do not hide updated rows. It touches every subscribed
table in state `r` by default; pass `--tables a,b`, `--skip a,b`, or
`--since-id table=id,...` to limit the set or use fast key-only `Index Only Scan`
checksums below an ID cutoff (while keeping full row md5 hashing at and above the
cutoff). Rows that changed during the repair are reported; run it again to settle
them.

## Release reconciliation

The release job rebuilds the selected schema catalog from the checked-out local
migrations through Tinbase/PGlite. It never reads
`schema_replicate.catalog.json` as a release input.

Before primary Supabase migrations run, the job reads the bounded subscriber
catalog through Cloud SQL Data API and builds the complete reconciliation plan.
For an approved non-empty plan, the job writes one `BEGIN`/DDL/`COMMIT`
transaction to the dedicated private Cloud Storage bucket, invokes Cloud SQL's
server-side import as its existing `postgres` user, removes that object, and
then re-reads the catalog. The bucket grants the CI service account only
bucket-scoped object access and the Cloud SQL service agent only read access.
Any skipped, unsupported, or non-transactional change stops the release before
it can mutate either database.

New replicated tables are only created when they are listed in
`ALLOWED_NEW_REPLICA_TABLES` (`schema_additive_sync.ts`), which pins their exact
`CREATE TABLE` SQL and catalog shape; any other missing table stops the
release. After primary migrations, the `read_replica_subscription` job lists
the tables `capgo_google_eu_2_sub` streams and, when a replicated table is
missing, runs `ALTER SUBSCRIPTION ... REFRESH PUBLICATION WITH (copy_data =
true)` as a single Data API statement (it cannot run inside the import's
transaction), then checks the table is streamed.

This path has no direct PostgreSQL connection from GitHub Actions, no runner IP
allowlist, no temporary Worker, and no database-side helper, database role,
privilege, or object-owner setup.

Verification is directional rather than exact schema equality. The subscriber must
contain every required publisher object, but it may retain safe legacy
subscriber-only nullable/default-backed columns, supporting types, sequences,
functions, and ordinary non-unique indexes. The release stops on incompatible or
missing publisher objects, extra tables or constraints, unique indexes, and
subscriber-only required columns that can reject replicated rows.

| GitHub repository secret | Value                               |
| ------------------------ | ----------------------------------- |
| `GOOGLE_SERVICE_ACCOUNT` | Base64-encoded service-account JSON |

The project, instance, database, and import configuration are fixed in the
sync script, not supplied as GitHub variables.

```bash
bun scripts/sync-read-replica-schema.ts
```

For a no-write check of the local catalog, live subscriber catalog, and complete
plan preflight:

```bash
bun scripts/sync-read-replica-schema.ts --dry-run
```
