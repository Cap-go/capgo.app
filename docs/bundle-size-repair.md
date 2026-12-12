# Repair historical R2 bundle sizes

The affected app's read-only audit found missing display sizes from October 7 through December 12, 2026 UTC. Every affected live bundle already had a positive upload event. Recomputing the three overlapping billing cycles from the event ledger matched all 92 daily segment rows through the December 12 refresh at 13:46 UTC. No historical billing adjustment was indicated for that sample. The interval after the last refresh belongs to the next normal refresh. Other apps need their own audit.

## Run one app at a time

Use a direct database connection with the maintenance role and the deployment's R2 settings. Freeze the upper bound at the last version ID before the fix. The first ID is exclusive and the last is inclusive. Use a private report path outside the repository.

```sh
bun scripts/repair_bundle_sizes.ts "$APP_ID" 0 "$LAST_ID" "$TMPDIR/audit.jsonl"
bun scripts/repair_bundle_sizes.ts "$APP_ID" 0 "$LAST_ID" "$TMPDIR/repair.jsonl" --apply
```

Review the dry run before applying. The plain `--apply` command above allows display metadata repairs only. It stops before writing any page that needs a new upload event.

If the audit reports new events, pause hourly storage refreshes for the app and wait for all in-flight refreshes to finish, including queued retries. Keep them paused through the final commit. A refresh that sampled the old ledger could otherwise overwrite verified totals after commit. Only once the app is idle, run the command below. The flag confirms an operator-managed maintenance window. It does not stop jobs or detect their state. If you cannot ensure this window, leave the events unapplied.

```sh
bun scripts/repair_bundle_sizes.ts "$APP_ID" 0 "$LAST_ID" "$TMPDIR/repair.jsonl" --apply --refreshes-paused
```

Resume normal refreshes after the command exits, including on failure. Each line records a page of at most 250 versions. Resume after the last committed cursor. Retry individual failed IDs with bounds of ID minus one and ID. A failed transaction records its starting cursor. Rerunning the same range skips repaired versions. A nonzero exit indicates failures or differing historical totals.

* An open upload event supplies the exact size. Restoring display metadata alone leaves usage unchanged. A mismatch in existing usage aborts that page for investigation.
* With no event, the script reads the canonical ZIP's size and Last-Modified together using HEAD. It records the upload through the existing lifetime function and recomputes daily byte-hours from the ledger, clipped to each ownership segment and billing cycle through its saved refresh cutoff. The dry run compares the existing ledger and reports proposed events separately. Apply first reproduces the original daily totals in the same transaction. If a changed anchor shifts usage even within the same date, it records the affected cycle and rolls back the page. It verifies the rebuilt rows again before commit.
* Missing objects, conflicting sizes, noncanonical keys, closed lifetimes and untrustworthy timestamps cannot establish the stored interval. The report lists them for investigation. Deleted versions and unfinished direct uploads are excluded. Do not infer their times from the current date.
* Dry runs and writes both require a refresh cutoff after the latest proposed upload. If the same owner and cycle contain both legacy and dated segments, the normal refresh function could remove legacy usage. Both modes reject that overlap before writing. Apply checks every segment after all replacements.
* A missing event requires a valid version creation time. When the repair range includes the first day of a billing cycle, the preceding saved refresh cutoff must match the inferred start exactly. Matching daily totals alone cannot establish an intraday boundary. Both dry run and apply stop with `ambiguous-cycle-boundary` if that evidence is missing or segments overlap.
* Missing refresh history, gaps, changed anchors that cannot reproduce a cycle key, or more than 60 overlapping segments block a historical rewrite. Recover the original billing bounds before retrying. The script does not change invoices or backdate an unverified ownership period.

## Verification fixture

In isolated PostgreSQL, a 100-byte bundle uploaded at noon UTC on January 31 and a missing 200-byte upload recovered at 18:00 yielded 2,400 byte-hours on January 31 and 7,200 on February 1 through midnight February 2. A second apply found zero repairs. Removing refresh history rolled back both metadata and events.
