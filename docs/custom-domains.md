# Organization custom domains

Paying Enterprise organizations can manage one Live Updates API hostname in Organization settings. The private API provisions a Cloudflare for SaaS hostname and returns DNS ownership and certificate validation records. The console checks pending verification automatically with bounded retries and checks again when the page becomes visible. Updater URLs are offered only when both the hostname and TLS certificate are active. Bundle download URLs are unchanged.

## Existing Cloudflare setup

Reuse the existing Cloudflare for SaaS fallback on the `capgo.app` zone. Customers point their CNAME to `plugin.capgo.app`. The API looks up the zone by name using the existing `CF_ANALYTICS_TOKEN`; no new environment variables or token are required.

Add Zone Read, SSL and Certificates Write, and Workers Routes Write permissions for `capgo.app` to that token. Provisioning creates the custom hostname and a hostname-specific `<hostname>/*` route to the existing `capgo_plugin-eu-prod` Worker. Removal deletes the saved route and then the hostname; failed route deletion retains the hostname and local row for retry. No catch-all or customer entries in Wrangler are needed, and existing routes remain in place. Production EU code deployment uses `wrangler versions upload` followed by deployment of the exact Version ID returned by the upload, preserving API-managed routes. Ordinary `wrangler deploy` replaces routes for the Worker, so do not use it or `wrangler triggers deploy` on production EU without preserving customer routes. Apply intentional static routing changes through the Cloudflare dashboard.

Verify provisioning and the `/updates`, `/stats`, and `/channel_self` endpoints with a test hostname before rollout; hostname and TLS activation alone do not verify Worker availability. DNS-only CNAME records are recommended for customers using Cloudflare unless their SaaS zone has an explicit orange-to-orange configuration.

Reference: [Workers Routes API](https://developers.cloudflare.com/api/resources/workers/subresources/routes/methods/create/), [Cloudflare Worker as fallback origin](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/advanced-settings/worker-as-origin/) and [custom hostname API](https://developers.cloudflare.com/api/resources/custom_hostnames/methods/create/).

## Automatic snippet selection

All custom hostnames in the `capgo.app` SaaS zone, including manually configured
ones, serve the Live Updates API. The normal snippet release installs a stable
foreign-host predicate for exact plugin endpoint paths. Once installed, newly
provisioned hostnames automatically select the current `plugin_load_balancer`
snippet without a database inventory refresh or per-domain snippet-rule writes.
The release sets the whole rule from the repository and removes any per-customer hostname branch. See
[snippet deployment](snippets-deployment.md#custom-domain-routing) for paths,
release constraints and O2O validation limits. Provisioning still creates the
hostname and Worker route synchronously; DNS and certificate activation remain
required.

## Data and permissions

The service-managed `org_custom_domains` table has a primary key on `org_id` and unique indexes on hostname, provider hostname ID, and Worker route ID. Direct anonymous/authenticated access is denied for every operation. API requests require `org.update_settings`; only creation additionally requires an active Enterprise plan with a live Stripe subscription in `active` status and no overdue balance (`past_due_at`). Trialing, past-due, canceled, and missing subscriptions cannot create domains; legacy paid accounts do not depend on `paid_at` being populated. Read and removal do not require Enterprise, so downgraded organizations can migrate and remove their domain. Creation and deletion serialize using an indexed organization row lock. No plugin hot-path database lookups or new cron jobs are introduced.

An organization with a saved domain gets HTTP 409 when adding another; a hostname reserved by another organization also returns 409. Every customer hostname must have a row here and be managed from the console; never add one to a `cloudflare.config.ts` route. A hostname configured outside the console (for example before this API existed) is imported by inserting its row with the Cloudflare custom hostname ID and its plugin Worker route ID, after support verifies ownership. If Cloudflare rejects creation of an existing hostname, the API returns a provider error and rolls back its local reservation; support must verify ownership before migrating that hostname.

Remove the custom domain before deleting its organization. Remove operations delete the Worker route and provider hostname before deleting the local row; a failed provider deletion keeps the row so it can be retried. Creation rolls back and attempts provider cleanup if persistence fails. If a provider create request times out after Cloudflare accepts it, support must reconcile the hostname and its Worker route in Cloudflare before retrying; do not adopt an existing provider hostname without verifying ownership.

Existing native installs keep using their configured URLs. Before removing a domain, ship a new native build using replacement endpoints and allow users to migrate. Certificate/hostname activation confirms Cloudflare provisioning; use a native test build to verify update, statistics, and channel behavior before production rollout. Regional residency and bundle delivery domains still require support coordination.
