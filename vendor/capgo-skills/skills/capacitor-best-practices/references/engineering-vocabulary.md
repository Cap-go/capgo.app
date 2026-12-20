# Engineering Vocabulary for Capacitor Apps

Asking an agent to "handle errors", "add tests", or "fix the bug" gets the happy path. Naming the property you need gets production code. Each term below is mapped to where it bites in a Capacitor app shipped with live updates.

Concepts collected from @vineerpasam's posts ([production code words](https://x.com/vineerpasam/status/2128536866387636702), [why fixes make things worse](https://x.com/vineerpasam/status/2129121306822226099), [12 words, list by @poteto](https://x.com/vineerpasam/status/2128435023389081741)). The wording and Capacitor guidance here are our own.

## Code and change safety

| Term | Meaning | Where it matters in a Capacitor app |
|------|---------|-------------------------------------|
| Idempotent | Doing it twice has the same effect as once | Purchase/receipt validation, push token registration, offline queue replay, and `notifyAppReady()` paths all get retried. Use idempotency keys on server writes |
| Invariant | A rule that must always hold | Example: the native app version and web bundle must stay compatible. State it and check it (Capgo channel per native version, minimum native version checks) |
| Tracer bullet | The thinnest end-to-end path before polish | First feature build: one button -> plugin call -> native result -> UI on a real device, before building all screens |
| Deep module | Small interface, complexity hidden inside | Wrap each plugin behind one app service (`camera.ts`, `storage.ts`) instead of calling plugins from every component |
| Seam | A place to swap an implementation without editing callers | The plugin wrapper is the seam: web fallback, test mock, and native implementation share one interface (see `capacitor-testing`) |
| Guard clause | Return early on bad input or state | `if (!Capacitor.isPluginAvailable('X')) return fallback();` and permission checks at the top, not nested |
| Blast radius | How much breaks if the change is wrong | Keep diffs to the module in question; ship risky web changes to a Capgo test channel or percentage rollout first |
| Feature flag | Ship code off, switch it on later | Combine flags with Capgo channels so a bad feature can be turned off without a store release |
| Backoff with jitter | Wait longer after each failure, at randomized times | Retries of API calls on app resume, update checks, and sync loops. Thousands of devices resuming at once will stampede a backend without jitter |
| Golden test | Freeze known-good output before refactoring | Snapshot generated config (`capacitor.config` output, Info.plist/AndroidManifest diffs) and critical rendered screens before upgrades |
| Single source of truth | Each fact lives in one place | App version, bundle ID, API URLs: one config, read by web, `capacitor.config`, and native build settings |
| Property-based test | Check a rule against many random inputs | Parsers for deep links, money/date formatting across locales, offline merge logic |
| Vacuously true | "All passed" when nothing ran | CI that reports green with 0 tests, 0 devices, or a skipped native build is not green. Assert test and device counts |

## Systems behavior

| Term | Meaning | Where it matters |
|------|---------|------------------|
| Metastable failure | A feedback loop keeps an outage alive after its trigger is gone | A brief API outage, then every device retries on resume: load stays above capacity. Break the loop with backoff, jitter, and caps |
| Little's law | Items in flight = arrival rate x time each takes | When an endpoint gets slower, concurrent requests and pools fill up even at the same traffic. Watch latency, not only error rate |
| Delay | Time between an action and its visible effect | Live update rollouts and store releases have delays; wait for real metrics before widening a rollout or rolling back again |
| Fixes that fail | A quick fix that hides the cause and worsens it later | Clearing app storage, forcing reloads, or auto-rollback without logging hides the real crash. Fix the cause, keep the alarm |
| Goodhart's law | A metric that becomes a target stops measuring the goal | Crash-free rate can be gamed by swallowing errors; coverage by trivial tests. Pick the goal first, then a metric |
| Gall's law | Complex systems that work grew from simple ones that worked | Start with one platform and a minimal native surface; add plugins one at a time |
| Liveness | The system eventually makes progress | An update flow that can never finish (download stuck, never `notifyAppReady`) is safe but useless. Add timeouts |
| Deadlock freedom | Waits can never form a circle | Startup code where the splash waits for auth and auth waits for the splash to hide. Give one side a timeout |
| Linearizability | After confirmation, everyone sees the new value | Purchases and entitlements must be read from the source of truth after a successful buy, not from a stale local cache |

## How to use this list

- In prompts and reviews, name the property: "make receipt validation idempotent", "keep the blast radius to `src/billing`".
- Release-side terms (rollouts, channels, rollback) are executed with `capgo-live-updates` and `capgo-release-workflows`.
