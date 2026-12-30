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

Each answer given here is compared with the EU answer in the background (status,
headers, body). On a difference, the isolate leaves that app to the EU worker for
60 seconds and logs `plugin near answer differs from the EU worker`. A few are
expected right after a publication, when the two answers straddle it.

The isolate stops answering altogether for 60 seconds when the EU worker fails,
returns `X-Serving-Regions`, or no longer reads the plugin state. A device that
was already answered when the EU worker fails loses that request's stats; the log
is `plugin near: the EU worker did not record an answered request`.

## Controls

`PLUGIN_NEAR_ANSWER`, a secret of the near worker:

| Value                       | Effect                                                     |
| --------------------------- | ---------------------------------------------------------- |
| unset, `off`, anything else | plain pass-through                                         |
| `shadow`                    | builds and compares both answers, always serves the EU one |
| `N%`                        | answers this share of devices, always the same ones        |
| `on`                        | answers all eligible requests                              |

If `LIMITED_APPS` or `SNIPPET_EDGE_OFFER_ANSWER` is set on the EU worker, set the
same value here.

## Rollout

1. `bun run deploy:cloudflare:plugin_near:prod`. No route, no domain: nothing
   uses it yet.
2. Set the repository variable `PLUGIN_NEAR_DEPLOY` to `true`, so each release
   deploys it after the EU worker. Its code must not fall behind.
3. `bun scripts/plugin-near.ts domain near` moves `plugin.capgo.app` to it, still
   as a pass-through. Compare latency in every region for an hour. A service
   binding to a placed worker should cost the same as today's forward; this is
   the one thing local tests cannot show. Go back if it does not.
4. `bun scripts/plugin-near.ts answer shadow` for a day. Look for mismatch logs
   beyond publications.
5. `answer 1%`, `10%`, `50%`, `on`. Watch `X-Worker-Source` and latency on the
   probes, and that daily devices and `get` counts stay level.

Only `plugin.capgo.app` moves. Regional and customer hosts, `api.capgo.app` and
`*.capgo.com.cn` stay on the EU worker. A release leaves `plugin.capgo.app` where
it is.

## Rollback

- `bun scripts/plugin-near.ts answer off`: pass-through again.
- `bun scripts/plugin-near.ts domain eu`: the near worker is out of the path.

Before activating serving regions, turn the answers off and deploy the enforcing
build to this worker too.
