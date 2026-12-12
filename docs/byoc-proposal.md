# Proposal: Capgo BYOC (bring your own cloud)

**Status:** proposed. Nothing here is implemented. Merging this document approves phase 0 only; each later phase needs its own go-ahead.

Let a customer run Capgo in their own cloud account with one command, while Capgo handles upgrades, health checks and support. The model is [Rivet BYOC](https://rivet.dev/changelog/2026-12-09-introducing-byoc/), announced on 2026-12-09: the software and data stay in the customer's account, and a small operator there connects out to the vendor, which never connects in.

**Recommendation: yes, in steps.** The self-host stack already runs the whole live-update product on one domain, so the missing part is the management around it, not a new backend. Start with AWS, one machine per install, and an operator that can only run a short fixed list of actions.

## Why

| | Capgo Cloud | Self-host today | BYOC |
| --- | --- | --- | --- |
| Where accounts, devices, stats and bundles live | Capgo | Customer | Customer |
| Who pays for compute | Capgo | Customer | Customer (cloud credits apply) |
| Install | Sign up | Clone, write `.env`, build images | One command |
| Upgrades and security patches | Capgo | Customer, by hand, rebuilding images | Operator, in the customer's window |
| Health checks and alerts | Capgo | Customer | Capgo |
| Serving | Global edge | One server | One server |

It is for teams that must keep data in their own account but do not want to run the [self-host upgrade and backup steps](https://capgo.app/docs/self-hosting/getting-started/) themselves. It does not replace self-hosting, which stays free and complete, or Capgo Cloud, which stays the faster choice for a global audience.

## What we already have

- [`selfhost/compose.yml`](../selfhost/compose.yml): proxy, Workers on workerd, GoTrue, Postgres and S3 storage. Only the proxy is public.
- [`capgo-setup`](../selfhost/capgo-setup/Dockerfile): applies migrations and is safe to run again, so an upgrade is already "new images, then `up`".
- [`selfhost/test/e2e.sh`](../selfhost/test/e2e.sh): installs the stack, signs up, uploads a bundle with the CLI and fetches the update. This can become the release gate.
- `/ok` on each Worker and `/queue_health` on the API, which the operator can read locally.
- A CLI that already targets another install (`--api-host`, `--files-host`).

## What blocks it today

| Gap | Today | Needed |
| --- | --- | --- |
| Images | Built on the customer's server; nothing is published | Signed, versioned amd64 and arm64 images in a registry |
| Upgrade test | CI tests a fresh install | Also test the previous release, with data, upgraded to the new one |
| Rollback | Migrations only go forward | Snapshot before each upgrade, and a restore that is tested |
| Bucket names | Fixed to `capgo` and `capgo-plugin-state-pointers` | Configurable: S3 bucket names are normally shared across all AWS accounts |
| S3 credentials | Static keys only; the [R2 shim](../selfhost/r2-shim/README.md) has no session-token setting | Support for the machine's IAM role |
| Real S3 | Shim tested on RustFS, SeaweedFS, MinIO and Garage | Run the same conformance suite on AWS S3 |
| SAML | Enabled for Cloud's GoTrue, not configured in the compose stack | Enabled and tested, since these buyers will ask for it |
| Capacity | No published load figures | Measured requests per second and device count per machine size |

Fixing these also helps every existing self-hoster, which is why phase 0 is worth doing even if BYOC stops there.

## How it would work

```mermaid
flowchart LR
  subgraph customer["Customer's AWS account"]
    proxy[Proxy] --> workers[Workers]
    workers --> db[(Postgres)]
    workers --> s3[(S3 bundles)]
    op[Capgo operator] --> workers
  end
  devices[Devices, CLI, browsers] -->|HTTPS| proxy
  op -->|"outbound HTTPS only"| cloud[Capgo Cloud]
  op -->|"pulls signed images"| registry[Image registry]
```

```sh
npx @capgo/cli@latest login
npx @capgo/cli@latest byoc setup     # proposed command
```

1. `byoc setup` uses the customer's own AWS credentials, on their machine, to create one VM, a data volume, two S3 buckets, an IAM role limited to those resources, and the secrets. Teams that review infrastructure get the same thing as a Terraform module.
2. The customer points a domain at the install. The proxy gets the certificate.
3. The operator registers with a one-time token and then checks in with Capgo Cloud every five minutes: it sends its version and health, and receives any pending action.
4. The install appears in the Capgo console with its version, health and upgrade history. Apps, bundles, channels and devices are managed in the install's own console, so that data never passes through Capgo Cloud.

**Upgrades.** The operator verifies the release signature, pulls images by digest, takes a snapshot, runs the migrations, restarts and checks health. On failure it goes back to the previous images if the migrations were backward compatible. Otherwise it stops and asks, because restoring the snapshot loses everything written since. Customers choose automatic, a maintenance window, or manual approval. Major versions always need approval.

**If the install is down**, installed apps keep running the bundle they already have. Devices get no new updates and the CLI cannot publish until it is back. That is what makes one machine acceptable for a first version.

## Security rules

These are requirements, not goals:

- **Capgo gets no access to the customer's cloud**: no IAM role, no credentials, no inbound connection. Port 443 is open for devices, the CLI and the console only.
- **No remote shell.** The operator accepts only: upgrade, roll back, restart, update itself, and collect diagnostics. Rivet lets its team run support commands; we should not, because this install can push code to every device of the customer.
- **Signed releases.** The operator holds the public key and refuses anything else, including downgrades that were not requested. The signing key is kept apart from Capgo Cloud, so breaking into Capgo Cloud is not enough to ship code to an install.
- **Little leaves the account.** Check-ins carry the install ID, version, service health, queue depth, disk use and a monthly active device count. They never carry app IDs, device IDs, emails, bundle names or logs. Diagnostics are shown to the customer before they are sent.
- **The operator is privileged.** It controls Docker, which means root on that machine. It must stay small, live in this repository and get an external security review before general availability.
- **Leaving is easy.** Removing the operator leaves a normal self-host install. If Capgo Cloud is unreachable or a subscription ends, the install keeps serving updates.

## What customers would not get

- **The global edge.** Every device calls one region. Distant devices wait longer than on Capgo Cloud.
- **High availability.** The Workers keep Durable Object, KV and queue state on a local disk, so a second copy cannot simply be added.
- **Native builds.** They run on Capgo's builders. They could be offered later as an opt-in, with a clear notice that source code and signing credentials then leave the customer's cloud.
- **Fully private networks**, unless every device can reach that network. Phones on the public internet must reach the update endpoint.

## Effect on Capgo Cloud and self-hosters

Nothing changes for either by default. The operator is opt-in, so this is not a breaking change. It must stay that way: the compose stack must never require the operator or a connection to Capgo.

Capgo Cloud needs one table of installs and a few API routes. At 1,000 installs, a check-in every five minutes is about 3 requests per second. They stay off `/updates`, `/stats` and `/channel_self`, and use plain requests rather than an open connection, so no Durable Object is kept running.

## Phases

| Phase | Delivers | Continue when |
| --- | --- | --- |
| 0. Foundations | Published signed images, upgrade and restore tests, configurable buckets, AWS S3 and IAM role support, load figures | A release upgrades and restores with data intact in CI |
| 1. Private pilot | Operator, check-ins, Terraform module for AWS, installs page in the console | Three customers run it in production through two upgrades with no manual fixes |
| 2. Self-serve | `byoc setup`, SAML, customer-facing alerts, billing, external security review | Support load per install is known and acceptable |
| 3. On demand | Google Cloud, high availability, air-gapped installs, opt-in native builds | A paying customer needs it |

## Not doing

- **Kubernetes first.** Rivet uses it because it schedules customer workloads. Capgo is a fixed set of services that fits on one machine, and Kubernetes would add cost and failure modes for small teams.
- **Splitting the product**, with the console in Capgo Cloud and only updates and bundles in the customer's account. It would keep the edge out of reach anyway and put account data back in our hands.
- **Deploying into a customer's Cloudflare account.** It would keep the global edge and is worth revisiting, but it needs a much larger set of resources and permissions than one VM.

## Decisions needed

1. **Is there enough demand?** Proposed test: find three customers willing to pilot before starting phase 1.
2. **Do we publish images?** The self-host stack deliberately publishes none today. BYOC cannot work without it.
3. **Pricing.** Rivet starts at $0 and charges usage at a discount, with the cloud bill paid separately. Proposed: one small free install, then a price based on monthly active devices, with approval controls and direct support on paid plans.
4. **Support promise.** Who is on call for installs we cannot log in to, and what response time do we commit to?
