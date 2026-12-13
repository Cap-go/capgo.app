# Proposal: Capgo BYOC (bring your own cloud)

**Status:** proposed. Nothing here is implemented. Merging this document approves phase 0 only; each later phase needs its own go-ahead.

Capgo runs the whole service inside the customer's cloud account. We install it, upgrade it, back it up, watch it and fix it when it breaks. The customer owns the account, the data and the cloud bill, and does no server work. The model is inspired by [Rivet BYOC](https://rivet.dev/changelog/2026-12-09-introducing-byoc/), announced on 2026-12-09.

**The goal is to turn self-hosters into paying customers.** Today someone who self-hosts for data control has little reason to buy from us: Capgo Cloud asks them to give up the reason they self-host. BYOC sells them the part they dislike, running the server, and leaves the data where it is.

**Recommendation: yes, in steps.** The self-host stack already runs the live-update product on one domain. We add a free way to connect existing installs first, which shows us who they are and whether they would pay, then build the managed service for them.

## What we manage

| | Self-host (free) | Connected self-host (free) | BYOC (paid) | Capgo Cloud (paid) |
| --- | --- | --- | --- | --- |
| Data and bundles live with | Customer | Customer | Customer | Capgo |
| Cloud bill paid by | Customer | Customer | Customer | Capgo |
| Install, server and disk size | Customer | Customer | **Capgo** | Capgo |
| Upgrades and security patches | Customer | Customer, with alerts from us | **Capgo** | Capgo |
| Backups and tested restores | Customer | Customer | **Capgo** | Capgo |
| Monitoring and on-call | Customer | Customer, with alerts from us | **Capgo** | Capgo |
| Fixing an outage | Customer | Customer | **Capgo** | Capgo |
| Serving | One server | One server | One server | Global edge |

In BYOC the customer does three things: grant access to an AWS account, point a domain at the install, and choose a maintenance window. They never open a terminal on the server.

## How a self-hoster becomes a customer

1. **Connect, free.** One command links an existing install to the Capgo console, on any host. It shows the installed version, missing security fixes, health and the age of the last backup, and sends an alert when something is wrong. It only reports; it cannot change the install.
2. **See the offer when it matters.** When an install is behind on security fixes, has no recent backup or is running out of disk, the alert offers "Let Capgo manage this" next to the steps to fix it yourself. The offer also appears at the end of setup and in the self-hosting docs. It can be dismissed for good.
3. **Move, keeping the domain.** We create the BYOC install and copy [everything the install stores](#what-a-move-or-a-restore-must-cover) while the old server keeps running. Then we stop writes on the old server, copy what changed, compare every store, and ask the customer to point the domain at the new install, the one DNS change we cannot make for them. From that point the old server only forwards requests to the new one, so a device or CLI with an old DNS answer cannot write to the wrong place. It is kept until the customer confirms. Shipped apps call the customer's own domain, so apps that already use a bundle encryption key need no new release. Apps without one need a keyed release on a new hostname first, and the old server never forwards their requests (see [Security rules](#security-rules)).
4. **Pay.** The managed service starts with a trial, then a monthly price.

The same move could end in Capgo Cloud for teams that decide they no longer need their own account, using [custom domains](custom-domains.md), an Enterprise feature today. Those serve only [a few update paths](snippets-deployment.md#custom-domain-routing), such as `/updates`, while self-host also answers on `/api/updates` and `/functions/v1/updates`. Apps set up with those longer paths would need Cloud to accept them first. The CLI and the console do not work on such a domain at all: in a Cloud move, the team signs in to the Capgo Cloud console, and removes its self-host addresses (`--api-host`, `--files-host`) and uses Cloud API keys in the CLI and CI before the domain switches. A move to BYOC needs none of this, because the new install serves the same paths.

**Leaving is as easy as joining.** A customer who cancels keeps a normal, working self-host install with all its data. That promise is what makes an open source user willing to try it, so it must be tested like any other feature.

Self-hosting itself stays free and complete. We do not remove features from it, delay its security fixes or require a connection to Capgo. Pushing people into BYOC that way would cost more trust than it earns.

**Measure:** installs connected, share of connected installs that start a trial, share of trials that pay, and support hours per managed install. We have none of these numbers today, because the self-host stack sends us nothing.

## How we can manage it

Managing everything means being able to repair everything, including a server that no longer starts. Software on that server cannot do that alone, so BYOC uses two parts:

```mermaid
flowchart LR
  subgraph customer["Customer's AWS account, used only for Capgo"]
    subgraph vm["Server"]
      proxy[Proxy] --> workers[Workers]
      workers --> db[(Postgres)]
      op[Capgo operator]
    end
    workers --> s3[(S3 bundles)]
    db --> backup[(S3 backups)]
  end
  devices[Devices, CLI, browsers] -->|HTTPS| proxy
  op -->|"outbound HTTPS: health, pending actions"| cloud[Capgo control plane]
  cloud -->|"limited AWS role: replace server, grow disk, restore"| customer
```

- **The operator** handles daily work from inside: upgrades, restarts, backups, health and diagnostics. It only connects out to us and only runs a fixed list of actions. The one exception is a support session the customer has allowed (see [Security rules](#security-rules)).
- **A limited AWS role** handles the infrastructure from outside: create the install, replace a dead server, grow a disk or machine, and restore a backup. The customer creates it from a template we publish and can delete it at any moment.

We ask for an AWS account used only for Capgo, inside the customer's own organization. The role then cannot reach their other systems, and the bill is easy to read.

| Situation | What Capgo does | What the customer does |
| --- | --- | --- |
| New release | Tests the upgrade, takes a backup, upgrades in the window, checks health, rolls back if it fails | Nothing |
| Urgent security fix | Same, outside the window if the customer allowed it | Nothing, or approves |
| Server dies | Is alerted, starts a new one on the same data volume, or from the latest backup if the volume is lost | Nothing |
| Disk or machine too small | Grows it, within a spending limit the customer set | Approves only above the limit |
| Bug only seen there | Opens a support session (rules below) | Approves it, or allowed it in advance |

A normal rollback goes back to the previous images. If a release changed the database in a way the old version cannot read, our on-call engineer fixes it forward or restores the backup, and asks the customer first if a restore would lose data. Continuous database backups should keep that loss to a few minutes.

### What a move or a restore must cover

An install stores more than its database. A move and a restore use this same list, the parts must agree with each other, and the phase 0 and scheduled tests check every one:

- **Postgres**, from the continuous backup.
- **Bundles and attachments in S3.** Old versions of each object are kept for a set time, so a deleted or damaged bundle can be recovered, not only a lost database.
- **Secrets of the install**, such as signing and encryption keys. Without the same ones, sessions and encrypted data stop working. They are backed up encrypted, inside the customer's account.
- **The Workers' own volume**, which holds [Durable Object, KV, queue and cron state](selfhost-workers.md#state-and-network). Phase 0 must decide, for each kind of state, whether it is copied or safely rebuilt from Postgres.
- **The plugin-state pointers in S3**, when plugin-state sync is on. They can be newer than the restored database and make valid writes look outdated, so a restore must stop all writers and follow the [recovery steps](plugin-state-kv.md) before starting them again. A move copies them with the database or starts with fresh, empty ones and rebuilds them.

**If the install is down**, installed apps keep running the bundle they already have. Devices get no new updates and the CLI cannot publish until it is back. That makes one server acceptable for a first version.

## Security rules

Full management gives us real power over an install that can push code to the customer's users. A first draft of this proposal avoided that by taking no access at all, which also meant we could not manage it. These rules are the replacement, and they are requirements:

- **The AWS role is narrow.** Only the Capgo control plane can use it, with an ID unique to each customer so that one customer cannot trick us into acting on another's account. It covers only the AWS account used for Capgo, and there only the resources we created. It cannot create users or widen its own permissions, its credentials are short-lived, and every use is recorded in the customer's own AWS log.
- **The role cannot destroy the way back.** It can replace servers and restore backups, but it cannot delete backups or old bundle versions, or shorten how long they are kept. Expired ones are removed by rules in the customer's account.
- **Customer data stays in the account.** The role gets no direct permission to read the buckets or the database, and backups are restored there, never copied to ours. We must also be honest about the limit: whoever can replace the server could, with effort, reach its data. The narrow role and the customer's log make misuse hard and visible, not impossible.
- **Support sessions are the exception, and visible.** They are opened by a named engineer for a stated reason, through the operator's outbound connection, expire on their own, and leave a recording the customer can read. The customer chooses between approving each one and allowing them in advance.
- **A breach of Capgo must not ship code to devices.** Managed installs use [end-to-end encrypted bundles](customer-key-custody.md) with a key only the customer holds. Before launch we must prove that devices refuse a bundle not made with that key. The key must also never pass through code the managed install serves, because we can replace that server. Customers enter the key and sign bundles only with versioned code on their own machines: the CLI, the SDK or a local MCP server. The console page that encrypts the key in the browser runs JavaScript served by the install, as the [custody trust boundary](customer-key-custody.md) notes, so it is turned off on managed installs. This stops forged bundles, not every attack: a breached install could still offer an older bundle the customer really made, or hold back updates. Phase 2 must decide whether to add protection against old bundles. Our own releases are signed with a key kept apart from the control plane.
- **No key, no move.** The key is built into the app, so an app shipped without one cannot check who made a bundle. Such an app must first ship a store release that contains the key; until then it stays on self-host. A store release does not reach every device, and after the domain moves a device still on a keyless version would accept any bundle with a matching checksum from the managed install. A rule on the managed install that answers those versions with no update is not enough, because whoever breaches the install can remove that rule. So keyless versions must never talk to the managed install. By default the keyed release points at a new update hostname served by the managed install, and the old hostname stays on infrastructure the customer controls, such as their self-host or a static responder that always answers no update. Keyless devices keep their current bundle until the user installs the keyed version. If a customer still wants to move the existing hostname while keyless versions are in use, that is a security exception: the move plan lists those versions, states that a breach of Capgo could ship code to them, and the customer accepts this in writing. The move tool checks for one or the other before it starts.
- **Little leaves the account.** Check-ins carry the install ID, version, health, queue depth, disk use, backup age and a monthly active device count. They never carry app IDs, device IDs, emails, bundle names or logs.
- **The customer can stop us at once.** Deleting the role and removing the operator ends all access. The install keeps serving updates, also if Capgo is unreachable.
- **An external security review** of the operator, the role and support sessions is required before general availability.

Some companies will not allow any vendor role. They can stay on connected self-host, or wait for an approval mode if enough of them would pay for it.

## What we have and what is missing

Already there: [`selfhost/compose.yml`](../selfhost/compose.yml) runs the product, with only the proxy public; [`capgo-setup`](../selfhost/capgo-setup/Dockerfile) applies migrations and is safe to run again; [`selfhost/test/e2e.sh`](../selfhost/test/e2e.sh) installs the stack and ships an update through it; each Worker has `/ok` and the API has `/queue_health`; and the CLI already targets other installs.

| Gap | Today | Needed |
| --- | --- | --- |
| Images | Built on the customer's server; nothing is published | Signed, versioned amd64 and arm64 images in a registry |
| Upgrade test | CI tests a fresh install | Also test the previous release, with data, upgraded to the new one |
| Backups | The customer's job | Backup of [every store](#what-a-move-or-a-restore-must-cover), and full restores tested on a schedule |
| Moving an install | Nothing | Copy of every store to a new install, with writes stopped for the final sync, forwarding from the old server, and a key check per app; tested both ways |
| Bucket names | Fixed to `capgo` and `capgo-plugin-state-pointers` | Configurable: S3 bucket names are normally shared across all AWS accounts |
| S3 credentials | Static keys only, with no session token, in both the [R2 shim](../selfhost/r2-shim/README.md) and the API code that signs S3 links ([`s3.ts`](../supabase/functions/_backend/utils/s3.ts)) | Support for the machine's IAM role in both, including signed links that expire with the temporary credentials |
| Real S3 | Shim tested on RustFS, SeaweedFS, MinIO and Garage | Run the same conformance suite on AWS S3 |
| SAML | Enabled for Cloud's GoTrue, not configured in the compose stack | Enabled and tested |
| Capacity | No published load figures | Requests per second and device count per machine size |
| Operations | No fleet view, no on-call for customer installs | Installs page, alerts to our on-call, runbooks, staged rollouts |

## What BYOC customers would not get

- **The global edge.** Every device calls one region, so distant devices wait longer than on Capgo Cloud.
- **High availability.** The Workers keep Durable Object, KV and queue state on a local disk, so a second copy cannot simply be added. We can replace a server, but not without a short outage.
- **Native builds inside their account.** They run on Capgo's builders. Selling them as an add-on, also to connected self-hosters, is a second way to earn from this audience, with a clear notice that source code and signing credentials then leave their cloud.

## Pricing

- **Connect: free**, with no limit. It is how we find customers.
- **BYOC: paid from the first install, after a trial.** Rivet starts at $0, but we would carry on-call for every install, so a free managed tier would lose money on each one. Proposed: a monthly minimum that covers support, then a price based on monthly active devices. The customer pays AWS directly.

The minimum should come from the support hours measured in the pilot, not a guess now.

## Effect on Capgo Cloud and self-hosters

Nothing changes for either by default. Connecting is opt-in, so this is not a breaking change, and the compose stack must never require it.

Capgo Cloud needs a table of installs and a few API routes. At 1,000 installs, a check-in every five minutes is about 3 requests per second. They stay off `/updates`, `/stats` and `/channel_self`, and use plain requests, so no Durable Object is kept running. The service that holds access to customer roles runs separately from Capgo Cloud's public API.

## Phases

| Phase | Delivers | Continue when |
| --- | --- | --- |
| 0. Foundations | Published signed images, upgrade and restore tests, configurable buckets, AWS S3 and IAM role support, load figures | A release upgrades and restores with data intact in CI |
| 1. Connect | Report-only operator for any self-host install, installs page, alerts, a "Let Capgo manage this" waiting list | At least three self-hosters agree to a paid pilot |
| 2. Managed pilot | AWS role and template, upgrades, backups, server replacement, on-call, moving an install in and out | Three customers run production through two upgrades and one server replacement without touching a server |
| 3. Self-serve | Sign-up from the console, trial, billing, SAML, external security review | Price covers the measured support cost |
| 4. On demand | Google Cloud, high availability, approval mode without a role, native builds add-on | A paying customer needs it |

Phase 1 comes before the managed service on purpose: it is small, useful for free, and tells us whether self-hosters want to buy before we build the expensive part.

## Not doing

- **Kubernetes first.** Rivet uses it because it schedules customer workloads. Capgo is a fixed set of services that fits on one machine.
- **Managing servers on any host.** We can only promise repairs where we can control the infrastructure. Connect works anywhere; BYOC starts with AWS.
- **Splitting the product**, with the console in Capgo Cloud and only bundles in the customer's account. It puts account data back in our hands, which is what these users are avoiding.
- **Deploying into a customer's Cloudflare account.** It would keep the global edge and is worth revisiting, but it needs a much larger set of resources and permissions.

## Decisions needed

1. **Do we accept holding a limited role in customer accounts?** Full management needs it. Without it, we are back to assisted self-hosting.
2. **Do we publish images?** The self-host stack deliberately publishes none today. Nothing here works without it.
3. **Who is on call, and what response time do we promise?** This is the largest running cost and decides the minimum price.
4. **Is paid from the first managed install right**, with Connect as the free entry point?
