# App serving regions

Apps request a unique nonempty subset of the nine existing backend regions:
EU, NA, SA, OC, AS_INDIA, AS_JAPAN, HK, AF and ME. Existing/new apps default
to all nine. Both fields remain optional in the public update API;
omitting them preserves saved settings. Existing app.update_settings RLS and
API permissions apply, including the onboarding-only mutation guard. The builtin
CHECK expression validates each changed app row over at most nine input elements; it
reads no tables and adds no lookup to RLS or unfiltered request queries.

## What is enforced

After explicit deployment activation, the public plugin handlers for updates, manifest sizes, stats and every
channel_self method resolve a small policy document before app status,
snapshot, payload caches or regional database access. They read it from a
purge-invalidated edge copy, not from the policy store on every request (see
"Cached enforcement" below). Deprecated plugin aliases
and the shared Deno handlers use the same gate. Every subset compares trusted ingress colo groupings with the list, independently
of the Worker hostname. Devices in a deselected region are denied, including
saved legacy `route` policies. Unknown ingress is denied (403) for a restricted
policy. The legacy mode column/API is retained for compatibility; it can no
longer bypass region deselection. The customer UI has only region checkboxes,
with all nine selected by default, and automatic saved/applied status from #4180.
It does not attest the physical location of Worker execution.

Replica selection is checked at the actual connection-string boundary.
Every regional replica is retired, so every allowed region reads the EU
replica, which holds the data of all regions (the setting controls update
delivery, not where data is stored or replicated). A missing or lagging EU
replica cannot escape to a retired binding or the primary: the request fails
closed. The default all/Route path reads the EU replica too, and stays on it
while it lags.
Restricted policies partition app caches by the allowed set and use replica
queries instead of the globally published KV payload cohort. Hyperdrive caching
and PostgreSQL replication are unchanged. Global edge/control metadata and
channel override stores are not physical residency controls.

## Bundle delivery and storage limits

The policy of a bundle download is checked once, when `/updates` issues its
URLs. `/updates` has already admitted the request with the app's policy; it
signs that policy (allowed regions plus a restricted flag) for the app with
HMAC-SHA256 under `SERVING_REGION_SIGNING_KEY` and adds the grant as the `sg`
query parameter of the zip URL and of every manifest URL. One grant is
computed per `/updates` answer, so a 5k-file delta costs one HMAC. The expiry
is rounded up to the hour, so the value repeats across URLs and answers and
compresses well. The grant carries no device or path and lives 24 hours.

The files Worker's uncached ingress verifies the grant with local Web Crypto
before its managed `CachedFiles` entrypoint, deletion markers, inner Cache
API, R2 or storage fallback, and compares only its own trusted
`request.cf.colo` with the signed regions. A verified signature is remembered
per isolate and per signing key (a rotated key never inherits old
verifications). There is no policy read, no subrequest and no extra latency per
file: a 5k-file delta needs zero policy reads. `sg` is excluded from the byte
cache keys, like `device_id`. A request without a valid grant (missing,
malformed, expired, another app, another key, CLI existence checks, URLs
issued before activation) is admitted with the same cached policy as the
plugin endpoints instead, so it is never less strict than the current
policy. Without a configured signing key, `/updates` issues ungranted URLs
and the files ingress always uses the cached policy.

The shared file handler repeats the gate for direct Deno and
legacy `/private/files/read/attachments/` routes. App identity comes from the
validated storage key `orgs/<org>/apps/<app>/...`, never a query parameter or
hostname, for both the grant and the policy. Native, regional and custom hosts
use the same gate. Existing alias candidate rules cannot cross
app/organization boundaries. GET, implicit HEAD, range and old URLs all
undergo admission (grant or cached policy). A preview hostname combined with
an attachment path is rejected before policy or cache access. Memoized
admission is bound to the app identity as well as the Request; a second app
cannot reuse the first app's admission.

Public preview URLs also check policy before their managed cache. Apps with
actual region deselections cannot use previews, whose current metadata lane
and external download payload cannot meet these boundaries. All-nine policies
retain previews and external offers with either legacy mode; a hidden saved
Block mode is not itself a delivery exclusion. Unknown/unscoped legacy keys
fail unavailable while enforcement is enabled: there is no primary lookup,
manifest scan or permissive app guess. This is an intentional compatibility
limit that must be inventoried before activation.

Enforcing builds return `private, no-store` to download clients, including on
all-region apps so a future tightening cannot be bypassed by a newly populated
client cache. Server-side byte caches remain usable after admission. Enforcing builds use server-configured `PLUGIN_FILE_DOWNLOAD_BASE_URL` for zip
and manifest URLs, including from custom API-only domains. Missing/invalid file
ingress configuration fails unavailable. Worker source configuration supplies
the matching native file ingress for each environment; Deno must receive the
same setting before activation. Deno no longer issues direct presigned GET URLs
in enforcing builds. Apps with actual region deselections do
not receive new `external_url` bundle offers, because an external provider
cannot apply our later policy changes. All-region apps retain normal update eligibility. Disabled-build URLs and
cache behavior are preserved.

The shared Cache API zip handler checks indexed deletion evidence on an allowed
replica in enforcing builds. There, files workers read the EU replica: under a
restricted policy they reject a missing or lagging one without primary
fallback, and an unrestricted lookup reads it even while it lags. The source
files-Worker production config binds the same EU replica as the
matching plugin Worker. Preproduction has no
replica and needs a genuine allowed replica binding before activation; its
direct/primary binding must not be relabeled as a replica. No provider
configuration is changed by this source edit.

The enforcing deletion query stays a single cacheable SELECT. It does not open
a transaction or bypass Hyperdrive caching, so replica lag and the ordinary
query-cache lifetime still apply to deletion evidence. Route/configuration
failures return unavailable before serving bytes. Actual transient database
errors still fail open, as required. Because replica evidence can lag a
committed deletion, it only gates serving: a cache hit never restores a
missing R2 object from it, so a lagging replica cannot write a deleted object
back. Disabled builds retain the legacy primary deletion
connection/transaction path, and only that path restores a live cached file
to R2. The restoration receives an invoked promise and its own body branch
before the client starts consuming the response. Deleted markers and positive
deletion evidence still prevent restoration.

Activation prerequisites for this path: a cached zip of a just-deleted bundle
stays downloadable until the replica and Hyperdrive's query cache see the
deletion (/updates stops offering it as soon as the plugin state syncs), and
the replica lookup has no server-side statement bound of its own. Confirm the
replica role's `statement_timeout` (or accept these bounds) before setting the
reader epoch.

Admission happens when a request starts (for bundle files: when `/updates`
issued the grant). A tightening does not stop an in-flight response, remove
bytes already downloaded, or revoke a response already held in a client
cache. A grant issued before a tightening stays valid until it expires (at
most 24 hours plus one hour of rounding); every new `/updates` answer carries
a grant for the current policy. Direct presigned storage URLs issued by older builds, public
storage endpoints and external provider URLs are outside Capgo's ingress and
cannot be revoked by Worker logic. Before activation, stop old URL issuance,
wait for outstanding signed links to expire, retire/deny any public storage
bypass, and verify every native/custom/legacy route reaches enforcing ingress.
External URLs need provider-side access controls or migration to hosted bundles.
Until those conditions are proved, do not promise complete old-URL prevention
or activate this feature. No production/provider verification is performed here.

This is **update delivery control, not physical replication selection or storage
residency**. PostgreSQL replication and shared storage are unchanged. KV's
[standard data location](https://developers.cloudflare.com/kv/reference/data-location/)
uses central stores and global caching. New namespace jurisdictions constrain
durable storage only; Cloudflare explicitly allows caches outside them. They
cannot be retrofitted or set per app to our arbitrary nine-region set. Denying
reads does not prove deletion or prohibit physical replicas. R2
[location hints](https://developers.cloudflare.com/r2/reference/data-location/)
are best effort. R2 jurisdictions are bucket-level guarantees chosen at creation,
not arbitrary per-object region sets. The shared buckets in this repository are
not converted to jurisdictional buckets by this change. Any physical-residency
requirement needs a separate provider/storage architecture and migration.
Cloudflare's [R2 consistency contract](https://developers.cloudflare.com/r2/reference/consistency/)
is why the policy store is R2 instead of eventually consistent KV: a cache
refill after a purge always reads the published document.

The Cloudflare docs above were checked on 2026-11-18. PR #4152 provides the policy
publisher, admission and database guards. PR #4180 is merged at this baseline and
provides automatic customer status. This change extends those controls to deny
excluded ingress even for legacy Route settings and to gate hosted downloads;
it does not duplicate the status/domain work or depend on the separate EU
background-source fix.

## Publication and activation

The database columns are requested settings. Once deployment enforcement is
enabled, they become effective at the successful conditional R2 write of sr1:<app_id> in the existing pointer bucket.
A save does not acknowledge activation. The console only offers these controls
after the service reports that they are available. Once available, it checks
saved settings automatically and shows a short applying/up-to-date status.
Unsaved edits are never presented as applied. Publication failure leaves the
previous policy effective and the requested change pending. Status checks use
the console environment's configured policy gateway and CSP, with bounded
retries and request timeouts. Only the latest check can update the displayed
status; changing the app or saved settings cancels an older check.

A dedicated durable policy queue is drained by the existing sync handler and
existing periodic plugin_state_sync_tick. It operates independently of the
payload writer/read flags. Policy jobs never promote unsynced apps to full sync,
read manifests/history, publish ps1 payloads, run payload garbage collection or
acknowledge app/full coverage. Payload work is gated by its existing SQL switch.
The initial policy phase has a deadline halfway through the invocation and half
the provider-operation allowance.
Deadline checks occur between awaited operations; they do not cancel an in-flight
SQL or R2 operation. It reserves eleven provider operations before each lease and
bounds no-op claims too, so sustained policy backlog leaves payload capacity.
Unused policy operations remain available to payloads and garbage collection.
Each policy claim uses the shared monotonic generation sequence and a one-minute
lease. Publication failure retries after ten seconds, up to five claims. Expired
fifth leases are archived in batches of 200. Explicit repair_serving_policy_sync
re-enqueues at most 200 archived policies; it never starts payload repair.
Policy changes enqueue even when the KV sync/read canary is off. A monotonic writer generation plus R2 ETag conditions fences delayed
publishers. Policy keys are separate from ps1 payloads and are never garbage
collected as payload pointers. Neither an eventual KV miss nor a payload
canary flag grants unrestricted access. A missing binding, invalid data or a
store timeout on a cache miss fails unavailable (503) before app data. Old
payload documents with absent fields retain all/Route; malformed supplied
fields fail validation.

### Cached enforcement

Policies change almost never, so they are cached until a new policy is
published instead of being re-read per request. No request makes a policy
subrequest, and no receipt is signed per request.

- **Publication purge.** When a publication changes the policy that readers
  enforce, `ack_serving_policy_sync(token, ok, changed)` inserts an `app`
  scope row into `updates_cache_purge_pending` in the same transaction that
  settles the job, with `initial = true`. The existing purge drain purges the
  app's main tag (`capgo-updates-<app>`) at once and again after +3s, +10s,
  +60s and +180s, so a copy refilled from the old document just before the
  publication is evicted too. Publications that do not change the enforced
  policy (identical policy, or the legacy default for a missing document)
  purge nothing; the 5,500-app baseline bootstrap therefore purges nothing.
  Every claim takes a new generation, so a reclaimed job (the claim reports
  `attempts > 1`) purges conservatively: a lost earlier attempt may have
  replaced the policy without committing its ACK.
  The obligation survives archival: a fifth attempt can write, lose its ACK
  and be archived by `serving_policy_sync_tick()`. `repair_serving_policy_sync`
  re-creates the job with `purge_required`, and the claim also reports
  `purge_required` for any job of an app that still has an archived failure,
  so the re-created first attempt purges too.
  The two-argument ACK is kept for old workers during deployment; once an
  activation epoch is set it refuses to settle a publication.
- **Workers.** `enforceServingPolicy` reads a Cache API copy
  (`/.serving-policy-v1?app_id=<app>`, tagged with the app's main tag,
  `s-maxage=86400`) and reads `sr1:<app>` from R2 only when the data center
  has no copy yet. The refill runs in `waitUntil`: after its put fully lands
  it re-reads the R2 document (a publication writes R2 before its ACK queues
  the purge, so an unchanged re-read means any later purge runs after the
  put). When the generation changed, it overwrites the copy with the newer
  document it just read and validates that put the same way (two rounds at
  most). A failed overwrite, a failed re-read or a copy that keeps being
  overtaken is deleted, with two retries; a delete that still fails is
  logged. The 24-hour TTL is the backstop for two failures: a lost purge,
  and a stale refill that lands after the final purge when its re-read or
  overwrite and all three deletes in that data center fail. That second case
  is an accepted risk (it needs Cache API writes failing repeatedly in one
  data center right after a publication). Recovery: the worker logs
  `manual_purge_required` with the `app_id`; purge that app's main cache tag
  (`capgo-updates-<app_id>`) by tag on every active serving zone (`capgo.app`,
  `capgo.com.cn`, and any configured custom-domain zones), for example through
  `updates_cache_purge`'s app scope. A request
  served from the copy between its put and the re-read sees the policy that
  was current when it was read from R2: the same staleness as any request
  already in flight when a publication lands, which this design accepts
  instead of a per-request read. A
  missing document reads as the legacy all-regions/Route default and is cached
  the same way: restrictive policies are always published, and their
  publication purges that copy. The ingress region is the Worker's own trusted
  `request.cf.colo`; client headers (`X-Region`, `x-capgo-serving-ingress`,
  country) have no authority. A snippet subrequest to the same zone is
  expected to keep the snippet data center as its colo; proving that in
  staging is an activation prerequisite (step 2). Restricted answers carry
  `X-Serving-Regions`, including their 403s. A store outage answers 503 with
  `X-Serving-Policy: unavailable`.
- **Snippet.** The snippet stores a restricted app's allowed regions, learned
  from the worker answer's `X-Serving-Regions` together with its publication
  generation (`X-Serving-Policy-Generation`), as the content of the app's
  existing edge entry (`edge-v4`, same key as its learned answers, tagged with
  the app's main tag, `max-age=86400`, bound to the reader epoch). It reads
  that entry anyway, so enforcement adds zero subrequests. When the stored
  policy excludes, or cannot attest, the ingress colo, it answers 403 without
  any worker request. An allowed ingress of a restricted app is never answered
  from the edge, only reaches workers of allowed regions and never uses the
  unfiltered original-origin fallback. An app with no stored policy keeps
  today's behavior exactly (all regions, Route): the worker still enforces.
  A request only stores a policy whose generation is newer than the one it
  read, but that check and the write are not atomic: two requests that both
  read an empty entry (for example right after a publication purge) can store
  in either order, so an older policy can land last. Workers stop sending the
  old policy within seconds (their copies are purged and validated against
  R2), and the purge's +3s/+10s/+60s/+180s re-purges evict most such writes,
  but this is a mitigation, not a guarantee: a stale write that lands after
  the last re-purge stays until the next purge or the 24-hour TTL. This is an
  accepted residual risk. A compare-and-set would cost a subrequest of the
  three-subrequest budget on every learn, the per-request cost this design
  removes. Before activation, the purge gate (rollout step 2) must show that
  an app-tag purge actually evicts entries on every deployed host and zone.
  Restricted apps never get learned answers (as before), so the policy entry
  overwrites nothing. In enforcing builds, cached on-prem and plan-upgrade
  answers at the same key also carry the app's main tag, so a publication
  evicts them before a deselected region could be served one. A worker 503 carrying `X-Serving-Policy: unavailable` is
  returned as is. Until a data
  center has learned a restricted policy, its synthetic `/stats` answers
  (`{"status":"ok"}`) deliver nothing, and their Logpush replay is enforced
  with the recorded `EdgeColoCode`; the sampled `/stats` and every other
  request reach the worker, which teaches the policy.
- **Deno.** The shared Deno handlers have neither the R2 binding nor a
  purge-tagged cache; they keep fetching the policy from the configured
  PLUGIN_REGION_TARGETS gateway and require an active response for the same
  compiled reader epoch. This low-traffic fallback path is unchanged. Missing
  gateway configuration fails unavailable; restricted policies fail
  unavailable if that runtime cannot attest ingress or supply an allowed
  replica binding.

There is no per-request linearization point any more. A tightening takes
effect in a data center once its purge lands (normally seconds, mitigated by
the re-purge ladder). The 24-hour TTL is the backstop for three accepted
cases (see above): every purge is lost; a stale worker refill lands after the
last purge and every overwrite and delete of it fails; or a delayed snippet
policy write lands after the last re-purge even though the purges succeeded.
Requests admitted before that may complete; this does not revoke an in-flight
request or a previously issued direct storage URL. No new Worker-to-Worker
data forwarder is introduced. Legacy server-side channel storage that
would open a primary read/write connection is unavailable under a restrictive
policy; it cannot silently bypass the regional read boundary. Trusted Logpush replay preserves EdgeColoCode;
older records without it cannot bypass a Block policy.

## Safe default release and activation contract

The checked-in servingRegionRollout.js artifact has a null reader epoch. Every
standard automatic release therefore preserves legacy Worker, shared Deno and
snippet serving, including warm on-prem/plan/synthetic answers. No policy read,
cache lookup, grant, gateway fetch, signing key, new binding or primary lookup
is added to those request paths. Request headers, envclient, environment strings and KV misses
cannot enable the feature. The policy gateway reports active:false without
reading R2; the console hides unavailable regional controls. Existing requested
settings remain stored for later activation. Saving Block or a smaller Route
set through the API does not activate it.

private.settings is the source of truth for deployment epochs. Hot paths use
its immutable deployment artifact, never a database query or an eventually
consistent runtime flag. Activation requires a deliberate prepared deployment;
the ordinary release workflow does not prepare or activate it. This PR performs
no deployment, provider mutation or automatic production activation.

1. Deploy the default-disabled code/schema first. The existing periodic tick
   bootstraps legacy all/Route policies through indexed app_id pagination of
   100 apps per transaction, with backpressure at 200 queued jobs. The cursor
   advances atomically with enqueue. No manifest/history scan is involved.
   New app inserts and changes enqueue their own policy work independently.
   During preparation, restrictive requests remain pending while the publisher
   writes only the legacy baseline. Inspect policy progress, pending and failed
   queues, and verify actual R2 coverage. With 5,500 apps the pagination requires
   55 nonempty passes plus the completion pass; provider throughput and the
   twenty-second drain budget determine elapsed time.
2. Provision the existing pointer binding on every ingress implementation and
   the same random `SERVING_REGION_SIGNING_KEY` of at least 32 characters on
   the plugin and files Workers (it signs download grants; without it bundle
   files fall back to the cached policy check). In staging, test that a
   snippet same-zone subrequest reaches the worker with the snippet's
   `request.cf.colo`, all nine direct regions, Deno aliases and failures, warm
   old snippet answers, publication purges reaching every snippet/custom-domain
   zone, and representative load. These are prerequisites, not verified claims
   from local unit tests.
   **Purge gate (`purge_zones`).** Cached enforcement is only as strict as its
   purges, so before activation verify on the deployed stack that one app-tag
   purge (`capgo-updates-<app>`) evicts the cached policy copies
   (`/.serving-policy-v1`) and the snippet policy entries on every host:
   - the `capgo.app` plugin, files and API hosts of prod, preprod and dev
     (`plugin*.capgo.app`, `api*.capgo.app`, and every regional plugin host);
   - active `capgo.com.cn` hosts (`api.capgo.com.cn`, `updater.capgo.com.cn`);
   - any other snippet or custom-domain zone in service.
     Also check that a `CF_CACHE_PURGE_ZONE_IDS` override, if set, lists every one
     of those zones (it replaces the derived zone list), and that the purge
     token (`CF_CACHE_PURGE_TOKEN`, else `CF_ANALYTICS_TOKEN`) has Cache
     Purge access to every active serving zone (`capgo.app`, `capgo.com.cn`, and
     any other snippet or custom-domain zone in service).
     `activate_serving_policy_publication` refuses activation unless the
     verification JSON acknowledges `"purge_zones": true`.
3. Set CAPGO_SERVING_REGIONS_READER_EPOCH in private.settings to a new immutable
   deployment identifier. Export only that name/value row, never secrets. Run
   bun scripts/prepare-serving-region-rollout.ts /absolute/reader-epoch.json.
   Review and commit the generated artifact in an intentional deployment PR,
   so subsequent automatic releases retain the same enforcing epoch. Deploy
   every reader, alias and snippet from that artifact. Drain old readers and
   old snippets before proceeding. Once enabled, an invalid or unavailable
   per-app policy fails closed before app data; a missing document reads as
   the legacy all/Route default (restrictive policies are always published).
   The DB policy and cache gates all use the same request policy.
   If `plugin.capgo.app` is on the [near worker](plugin-near-worker.md), run
   `bun scripts/plugin-near.ts answer off` first, then deploy this artifact to it
   too: an enforcing build answers nothing there.
4. Verify every deployed ingress has the enforcing build, correct bindings and
   key, and initialized policies. Drain old publisher builds too: every
   `plugin_state_sync` drain must run a build that settles with the
   three-argument `ack_serving_policy_sync(token, ok, changed)`. After
   activation the old two-argument ACK refuses to settle a publication (its
   lease expires and a current build reclaims the job with its purge), so a
   leftover old publisher only delays policy publication. Exception: if the
   refused ACK was the job's fifth attempt, the tick archives the job instead
   of reclaiming it. Recover it with `repair_serving_policy_sync()`, which
   re-creates the job with `purge_required`, so its next settle purges even
   though R2 already holds the policy. Until that repair runs, cached copies
   of the previous policy can stay up to the 24-hour TTL; check for archived
   policy jobs after draining old publishers. Write {"f":1,"epoch":"<reader epoch>"} to
   sr1:ready only after the staging and deployed-ingress checks. As postgres,
   invoke activate_serving_policy_publication(epoch, verification_json).
   The activation check and epoch write hold the same transaction lock as policy claims through commit.
   Busy claim admission fails activation safely instead of accepting a partial transition.
   The function requires completed baseline pagination, empty pending/failed
   queues, matching private.settings reader epoch, and true acknowledgements
   for all nine region names plus snippet, deno, warm_cache, colo_attestation,
   load, keys and purge_zones (step 2). It sets CAPGO_SERVING_REGIONS_ACTIVE_EPOCH. Ordinary publisher
   credentials cannot call this activation function. The publisher also checks
   the same epoch against its compiled reader artifact and R2 readiness before
   publishing any restrictive document. No single request or canary can enable
   restrictive publication.
5. The periodic tick starts a new bounded policy-only pass for the active epoch.
   Requests remain governed by the previous published baseline until each
   conditional policy write succeeds. The UI compares actual published choices;
   a save/reload never represents pending choices as active. No payload
   backfill cursor or full-synced metadata is reset. Failed policy work requires
   explicit bounded policy repair, never a blanket full payload re-enqueue.

Activation must be treated as persistent. Never deploy a null or older artifact
once restrictions are accepted, delete policy keys/readiness, or rotate stores.
Deleting a restrictive policy key would read as the unrestricted default.
Newly created apps awaiting their first publication are unrestricted, which
is their requested default. A rollback of enforcement requires a
separate deliberate product/operational decision, not an absent environment
variable. No propagation deadline is promised during provider failure.

## Cost and remaining verification

Once activated, a steady-state request costs:

| Path                                           | Before (per-request design)                                                                             | Now                                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Snippet, any app                               | +1 billed Worker request (`/serving_policy` on plugin.eu) and an EU round trip, uncacheable 15s receipt | 0 extra subrequests: the policy rides in the edge entry the snippet already reads |
| Snippet, deselected device of a restricted app | policy request, then 403                                                                                | 403 from the edge entry, no Worker request                                        |
| Plugin Worker                                  | 1 R2 read (100 ms bound) per request                                                                    | 1 local Cache API lookup; R2 only on a data-center miss after a purge             |
| File download (each file)                      | 1 R2 read per file; a 5k-file delta needs at least 5k reads                                             | 0 reads: local HMAC verification, memoized per isolate                            |
| `/updates` with a delta                        | n/a                                                                                                     | 1 HMAC per answer                                                                 |

The snippet's policy entry costs one Cache API write per edge key and data
center after a purge, and only for restricted apps. Publications purge only
when the enforced policy changes. No plugin request queries the primary to
discover its policy, and no region gets an extra round trip; the Worker's
Cache API lookup is local to its data center. Full 2M–50M requests/day load,
regional ingress attestation and the coordinated deployment transition still
require staging validation before readiness acknowledgement.

The configured gateway (EU in production) is now only used by the console
status check and the Deno fallback; a gateway outage does not affect Worker or
snippet serving.

R2 consistency contract:
https://developers.cloudflare.com/r2/reference/consistency/
Trusted incoming request properties:
https://developers.cloudflare.com/workers/runtime-apis/request/
