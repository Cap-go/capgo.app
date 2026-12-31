# Plugin near worker

Optional worker in front of the EU plugin worker, so that devices far from
Europe do not wait for a round trip to Milan. Off by default: merging or
deploying it moves no traffic.

- Code: `cloudflare_workers/plugin/near.ts` (the pass-through, free of imports)
  and `nearAnswer.ts` (the answers), mode `near_prod`, worker
  `capgo_plugin-near-prod`.
- Tests: `tests/plugin-near.unit.test.ts` and
  `tests/plugin-near-conditions.unit.test.ts` run it and the EU worker in
  workerd; `tests/plugin-near-entry.unit.test.ts` breaks `nearAnswer.ts` and
  checks that every request still reaches the EU worker.

## Why

`capgo_plugin-eu-prod` is placed in Milan. A request the Cloudflare Snippet
cannot answer (an update offer, for instance) is forwarded there from the data
center the device reached, which costs about two round trips: around 600 ms from
Sydney. The plugin state such an answer needs is a document that data center can
keep in its own Cache API.

[Placement](https://developers.cloudflare.com/workers/configuration/placement/)
moves the whole `fetch()` handler. Cloudflare recommends a worker without
placement in front, and a
[service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/)
to the placed one.

## How it works

1. Every request goes to the EU worker, unchanged and at once.
2. For `POST /updates` from outside Europe, the near worker also builds the
   answer with the same code, from this data center's copy of the plugin state.
3. The device gets the first answer that is ready.

Consequences:

- Cold data center, slow or broken KV, R2 or cache: the EU answer is already on
  its way, so the device waits as long as without the near worker.
- The EU worker handles every request and is the only one that records stats,
  devices, notifications and enumeration misses. The near worker has no binding
  to write them and runs the shared code with `answerOnly`.
- With the switch off, `nearAnswer.ts` is not even loaded. When it is on and that
  code fails to load or throws, the device gets the EU answer.
- A device that hangs up does not cancel the EU request: Cloudflare does not
  forward the abort signal unless
  [`request_signal_passthrough`](https://developers.cloudflare.com/workers/configuration/compatibility-flags/)
  is set. Do not set it on this worker.

It does not answer, and only passes through:

- requests from Europe or an unknown data center (`request.cf.colo` only, never
  a header);
- other endpoints, browsers (`Origin` header), bodies over 16 KB;
- apps in `LIMITED_APPS`, apps absent from the plugin state, plugins old enough
  to keep their channel in the `CHANNEL_SELF_STORE` KV;
- a ninth answer while eight are being built in the same isolate, which happens
  when a cold data center gets a burst: this bounds repeated reads and memory;
- anything but a 200, such as plan and rate limits;
- answers the snippet may learn (`X-Capgo-Edge-Fill`). They must come from the EU
  worker with their fill, so that the snippet answers the next devices;
- everything, in a build that enforces
  [serving regions](app-serving-regions.md).

## Freshness

Entries carry the same `Cache-Tag` as in the EU worker, and a purge by tag
[reaches every data center](https://developers.cloudflare.com/cache/how-to/purge-cache/purge-by-tags/).
The rules of [plugin state](plugin-state-kv.md#cache-lifetime-and-cost) apply
unchanged: no longer lifetime, same check of the pointer after each fill. There
is no prewarm for these data centers, so the first device after a publication
gets the EU answer.

## Self-check

Each answer given here is compared with the EU answer in the background: status,
headers, and SHA-256 of the body, so large bodies are not kept in memory. On a
difference, the isolate leaves that app to the EU worker for 60 seconds and drops
this data center's copy of the app's document, in case a purge was lost. After
the pause, answers are only compared until one matches again. A few differences
are expected right after a publication, when the two answers straddle it.

The isolate stops answering altogether for 60 seconds, then waits for a healthy
EU answer, when the EU worker fails, stays silent for 10 seconds, returns
`X-Serving-Regions`, or no longer reads the plugin state. A device already
answered when the EU worker fails loses that request's stats.

This is per isolate: each new one can give one wrong answer before it notices. So
to stop reading a bad plugin state, set `PLUGIN_NEAR_ANSWER` to `off` as well as
`PLUGIN_STATE_KV`.

Logs of this worker are sampled at 0.1%, so do not judge a rollout by them. The
`plugin_near_results` Analytics Engine dataset has every problem and one match in
100:

```sql
SELECT blob1 AS outcome, blob2 AS colo, blob3 AS app_id,
  sum(_sample_interval * double1) AS answers,
  avgIf(double2, blob1 = 'match') AS near_ms,
  avgIf(double3, blob1 = 'match') AS eu_ms
FROM plugin_near_results
WHERE timestamp > now() - INTERVAL '1' HOUR
GROUP BY outcome, colo, app_id ORDER BY answers DESC LIMIT 100
```

Outcomes: `match`, `differs`, `failed` (error while building an answer; the device
got the EU one), `eu_failed` (stats of one answered request lost).

## Controls

`PLUGIN_NEAR_ANSWER`, a secret of the near worker:

| Value                       | Effect                                                     |
| --------------------------- | ---------------------------------------------------------- |
| unset, `off`, anything else | plain pass-through                                         |
| `shadow`, `shadow:N%`       | builds and compares both answers, always serves the EU one |
| `N%`                        | answers this share of devices, always the same ones        |
| `on`                        | answers all eligible requests                              |

If `LIMITED_APPS` or `SNIPPET_EDGE_OFFER_ANSWER` is set on the EU worker, set the
same value here.

## What it can break

`plugin.capgo.app` stays a custom domain of the EU worker, always. The near worker
gets one [route](https://developers.cloudflare.com/workers/configuration/routing/routes/),
`plugin.capgo.app/updates`, which
[takes precedence over the custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#interaction-with-routes).
So while the route exists, an outage of the near worker itself stops exactly:

- `POST /updates` on `plugin.capgo.app` that the snippet does not answer.

It never touches `/stats`, `/channel_self`, `/updates/manifest_size`, `/plugin/*`,
files, URLs with a query string, other hosts, or what the snippet answers itself.
Deleting the route puts the EU worker back: no domain, DNS or certificate changes.

The route is all or nothing: `N%` limits the answers given here, not the requests
that pass through. Sending only a share of devices through the near worker would
need a change in the snippet, which has no subrequest left for it. The only smaller
group is opt-in: an app built with `plugins.CapacitorUpdater.updateUrl` set to
`https://plugin-near.capgo.app/updates` uses the near worker for its update checks,
and no other app does. That host is not in the snippet rule, so these checks always
reach the workers.

## Rollout

Each step has a gate. Do not continue past one that fails.

1. `bun run deploy:cloudflare:plugin_near:prod`. No route, no domain: nothing
   uses it yet.
2. `bun scripts/plugin-near.ts probe` gives it `plugin-near.capgo.app`, which no
   device uses. Probe `POST /updates` there and on `plugin.capgo.app` from every
   region.
   Gate: same speed on both. A service binding to a placed worker should cost the
   same as today's forward, but local tests cannot show it.
3. `bun scripts/plugin-near.ts answer on`, still only for the probe host.
   Gate: far regions answer with `X-Worker-Source: capgo_plugin-near-prod-*` in a few
   milliseconds; after a publication of the probed app, the next answers are the new
   ones in every region; no `differs` apart from that publication.
4. Optional: ship one of our own apps with the `updateUrl` above, for a few days.
   Gate: its devices update, and its device and `get` counts stay level.
5. Set the repository variable `PLUGIN_NEAR_DEPLOY` to `true`, so each release
   deploys this worker after the EU one, then runs `guard` (below). Its code must not
   fall behind. The token of that job must be allowed to edit Workers Routes.
6. Pick a quiet hour and keep `route off` ready in a second terminal.
   `bun scripts/plugin-near.ts route on` turns the answers off, checks that the probe
   host still passes requests through, adds the route, and runs `guard`. Let it finish.
   Probe from every region at once, then for an hour.
   Gate: latency, error rate and number of `/updates` on the EU worker unchanged.
7. `answer shadow:1%`, then `shadow`, for a day.
   Gate: `differs` stays under 1 in 10,000 `match` and only follows publications;
   no `failed` trend.
8. `answer 1%`, `10%`, `50%`, `on`, a day each.
   Gate: as above, no `eu_failed` trend, and daily devices and `get` counts level.

A release adds no route and changes no domain. It only deletes the route if it broke it.

### Guard

`bun scripts/plugin-near.ts guard` sends 60 test requests to `plugin.capgo.app/updates`
in about a minute, along the path of the devices: snippet, route, near worker, EU
worker. Their body is invalid, so the EU worker refuses them and records nothing. At
the third one that fails, it deletes the route and ends with an error. If the cause
was elsewhere, that only puts back the direct path. In a release, the error also
holds back the snippet deployment, which the next release retries.

It sees one data center, only while it runs, and only the pass-through: it cannot
tell that the answers given here are wrong or slow. Interrupting it leaves the route.

## Rollback

- Errors, or any doubt about the near worker itself:
  `bun scripts/plugin-near.ts route off`. It needs only `CLOUDFLARE_API_TOKEN`, works
  while the near worker is down, and can be repeated. Without the script: dashboard, zone `capgo.app`, Workers Routes, delete `plugin.capgo.app/updates`.
- Wrong answers only: `bun scripts/plugin-near.ts answer off`: pass-through again,
  once Cloudflare has replaced the running isolates.
- Never delete the worker while it has the route.

Before activating serving regions, turn the answers off and deploy the enforcing
build to this worker too.
