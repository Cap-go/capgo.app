# Plugin near worker

Optional worker in front of the EU plugin worker, so that devices far from
Europe do not wait for a round trip to Milan. Off by default: merging or
deploying it moves no traffic.

- Code: `cloudflare_workers/plugin/near.ts`, mode `near_prod`, worker
  `capgo_plugin-near-prod`.
- Tests: `tests/plugin-near.unit.test.ts` and
  `tests/plugin-near-conditions.unit.test.ts` run it and the EU worker in
  workerd.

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

## Rollout

Each step has a gate. Do not continue past one that fails.

1. `bun run deploy:cloudflare:plugin_near:prod`. No route, no domain: nothing
   uses it yet.
2. `bun scripts/plugin-near.ts domain probe` gives it `plugin-near.capgo.app`,
   which no device uses. Probe `POST /updates` there and on `plugin.capgo.app` from
   every region.
   Gate: same speed on both. A service binding to a placed worker should cost the
   same as today's forward, but local tests cannot show it.
3. `bun scripts/plugin-near.ts answer on`, still only for the probe host.
   Gate: far regions answer with `X-Worker-Source: capgo_plugin-near-prod-*` in a few
   milliseconds; after a publication of the probed app, the next answers are the new
   ones in every region; no `differs` apart from that publication.
4. Set the repository variable `PLUGIN_NEAR_DEPLOY` to `true`, so each release
   deploys this worker after the EU one. Its code must not fall behind.
5. `bun scripts/plugin-near.ts domain near` turns the answers off, then moves
   `plugin.capgo.app` to it as a pass-through. Wait an hour.
   Gate: latency and error rate unchanged in every region.
6. `answer shadow:1%`, then `shadow`, for a day.
   Gate: `differs` stays under 1 in 10,000 `match` and only follows publications;
   no `failed` trend.
7. `answer 1%`, `10%`, `50%`, `on`, a day each.
   Gate: as above, no `eu_failed` trend, and daily devices and `get` counts level.

Only `plugin.capgo.app` moves. Regional and customer hosts, `api.capgo.app` and
`*.capgo.com.cn` stay on the EU worker. A release leaves `plugin.capgo.app` where
it is.

## Rollback

- `bun scripts/plugin-near.ts answer off`: pass-through again, once Cloudflare has
  replaced the running isolates.
- `bun scripts/plugin-near.ts domain eu`: the near worker is out of the path. Use
  this one if the near worker itself fails: while it has the domain, a broken
  deploy of it takes `plugin.capgo.app` down, whatever the switch says.
- Never delete the worker while it has `plugin.capgo.app`.

Before activating serving regions, turn the answers off and deploy the enforcing
build to this worker too.
