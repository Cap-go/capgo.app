# Hosted Capgo MCP server

Capgo exposes a remote MCP server at `https://api.capgo.app/mcp`. You can add it to web tools such as Lovable, Claude.ai, ChatGPT, Cursor, VS Code or MCP Inspector by URL. Nothing needs to be installed.

The local server (`npx @capgo/cli@latest mcp`) still exists. Use it for tasks that need the local project, such as uploading bundle files, requesting native builds, `doctor` and `probe`.

## Dedicated host (mcp.capgo.app)

The `cloudflare_workers/mcp` worker (`capgo_mcp-prod`) serves the same MCP backend on `https://mcp.capgo.app/mcp`. On that host the MCP resource, OAuth endpoints and OAuth issuer are all `https://mcp.capgo.app`, and the authorization server metadata is served at `https://mcp.capgo.app/.well-known/oauth-authorization-server`. Tools replay public API requests on `capgo_api` through a service binding, with the caller's API key.

`https://api.capgo.app/mcp` stays available on `capgo_api` as an alias. Each host advertises its own resource URL in its protected resource metadata, so a client validates the metadata against the URL it connected to. Tokens are Capgo API keys, so they work on both hosts.

## Connecting a client

| Client supports | What to enter |
| --- | --- |
| OAuth (Claude, ChatGPT, Cursor, VS Code, Lovable "OAuth") | The URL `https://api.capgo.app/mcp`. The client discovers login on its own. |
| Bearer / API key header (Lovable "API key", n8n, scripts) | The URL, plus the header `Authorization: Bearer <Capgo API key>` |

## Public setup and discovery

Opening `https://api.capgo.app/mcp` in a browser shows setup instructions without signing in. Requests preferring JSON or an SSE stream still receive `405`; authenticated MCP calls use `POST`.

The API host also publishes public, cacheable discovery documents:

- `/mcp/server-card`: the [SEP-2127 Server Card](https://modelcontextprotocol.io/seps/2127-mcp-server-cards), with the `application/mcp-server-card+json` media type. `/.well-known/mcp/server-card.json` serves the same card for older scanners.
- `/.well-known/ai-catalog.json`: an AI Catalog pointing to the card.
- `/.well-known/mcp.json` and `/mcp.json`: MCP Registry manifests declaring the remote endpoint.

The card, `server/discover` and legacy `initialize` share the server identity `app.capgo/capgo` and version. The card lists both modern and legacy protocol versions. Cards contain public connection metadata only; tools, resources and skills are listed through authenticated MCP requests. Discovery uses the configured canonical API origin, like OAuth protected-resource metadata, and supports ETag revalidation.

## Skills

The hosted server advertises five workflow skills: `check-update-health`, `ship-live-update`, `native-builds`, `organization-management` and `usage`. The detailed `observe` and `release-management` guides remain readable resources, without adding names to the skill discovery catalog.

Every skill from the public [Cap-go/capgo-skills](https://github.com/Cap-go/capgo-skills) library (Capacitor plugins, upgrades, migrations, live updates across native plugin changes, UI, debugging, security and more) is also published. Because platform discovery accepts at most five names, these library skills are not in `skills/list`; they are returned in the `library` field of `capgo_list_skills` and in `resources/list`, and `skills/get`, `resources/read` and `capgo_get_skill` read them like any other skill.

For clients using ordinary MCP tools:

1. Call `capgo_list_skills` to get the five workflow guides (names, descriptions, skill URIs and file manifests) and the `library` entries (URI, name and a short summary), without loading the instructions. Pass `query` to filter the library by words in a skill's name or description; matching entries carry their full description.
2. Call `capgo_get_skill` with a returned `uri` to read its `SKILL.md`. To read a supporting file, also pass its `resourceUri` from that skill's manifest.

If you have questions, frustrations or feedback about a doc while implementing, submit it with `capgo_submit_doc_feedback` or `npx @capgo/cli@latest docs feedback --page <url> --message <text>`.

Both tools return text and matching structured content with an output schema. The same files are available through `resources/list` and `resources/read` on legacy clients. CLI guides require a local shell and project files; the hosted server does not execute their commands. Reading a guide does not grant permission to perform its actions, and existing confirmation and access controls still apply. Whether a client automatically discovers and activates skills depends on its own support.

### Standard Skills extension

For MCP `2026-07-28` clients, `server/discover` declares `resources` and the beta [`io.modelcontextprotocol/skills` extension](https://skills.extensions.modelcontextprotocol.io/specification/beta/skills):

- `skills/list` returns the five discoverable entries in one page, without file contents. Each entry contains the original YAML frontmatter as JSON and a complete manifest of file URIs, byte sizes and SHA-256 digests.
- `skills/get` retrieves one entry using its `SKILL.md` URI.
- `resources/read` retrieves the exact file content. For example, `skill://capgo/ship-live-update/SKILL.md`.
- `resources/directory/read` is not implemented or advertised; clients can navigate the complete manifest instead.

The public catalog and resource responses carry `ttlMs: 3600000` and `cacheScope: "public"`. These are client cache hints; authenticated POST requests are still required. Unknown URIs and cursors are rejected. No filesystem path or remote URL supplied by a caller is opened.

Modern clients send a single JSON-RPC message per POST, with matching `MCP-Protocol-Version: 2026-07-28` and `Mcp-Method` headers. `tools/call`, `resources/read` and `prompts/get` also require `Mcp-Name`, matching the name or URI. Each request's `params._meta` must contain `io.modelcontextprotocol/protocolVersion` and `io.modelcontextprotocol/clientCapabilities` (which may be `{}`). `io.modelcontextprotocol/clientInfo` is optional. Modern results include `resultType: "complete"` and server identity metadata. Malformed requests return HTTP 400 and unknown methods return HTTP 404.

Existing clients keep the `initialize` flow and their original response shapes. That handshake negotiates only legacy versions, up to `2025-11-25`; modern clients use `server/discover` or send requests directly with per-request metadata.

### Maintaining the catalog

`scripts/generate-mcp-skills.ts` explicitly lists the published directories under `skills/` and `cli/skills/`, then adds every directory under `vendor/capgo-skills/skills/`. It includes all files in each selected directory, refuses symlinks, preserves UTF-8 content and frontmatter, and hashes the original bytes. It never scans a user's installed skills or the CLI's `_artifacts` folder. Review every file in a directory before adding it to the public catalog.

After editing a published skill, run `bun run generate:mcp-skills` and commit `cli/src/mcp/skills.generated.json`. Run `bun run check:mcp-skills` to check for drift. The unit suite also compares the generated artifact against the source files. The CLI MCP bundles this same catalog at release time and exposes the same skills methods, resources and compatibility tools. Runtime reads use only the bundled catalog, with no network or database access. CLI users receive catalog updates in a new CLI release.

`vendor/capgo-skills/` is a verbatim copy of the `skills/` folder of [Cap-go/capgo-skills](https://github.com/Cap-go/capgo-skills), with its MIT license and the source commit in `source.json`. Do not edit it here: change the skill upstream, then run `bun scripts/sync-capgo-skills.ts` (clones the default branch; pass a local checkout path or `--ref <branch>` instead), review the diff, run `bun run generate:mcp-skills`, and commit the vendored files with the regenerated catalog. Typos checks skip this folder because its bytes must match upstream.

## Login flow (MCP authorization spec 2025-11-25)

1. The client calls `POST /mcp` without a token. The server answers `401` with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`.
2. The client reads the protected resource metadata (RFC 9728), then the authorization server metadata (RFC 8414) at `/.well-known/oauth-authorization-server`.
3. The client identifies itself in one of two ways:
   - dynamic client registration (RFC 7591) at `/mcp/oauth/register`, or
   - a Client ID Metadata Document URL used as its `client_id`.

   Only public clients are supported (`token_endpoint_auth_method: none`), and PKCE `S256` is required.
4. `/mcp/oauth/authorize` validates `client_id` and `redirect_uri`, then stores a pending request in `mcp_oauth_requests`.
5. It redirects to the console page `/oauth/authorize?request=<id>`. The normal console login applies there: SSO, 2FA and org password policies.
6. On the consent page, the user picks the organizations to share. The console then mints a dedicated API key named `MCP · <client>` through `POST /apikey`, the same way CLI login does. Because it goes through `POST /apikey`:
   - MFA is enforced,
   - the org rules on hashed and expiring keys apply,
   - RBAC bindings use the user's admin role in each organization.
7. `POST /private/mcp_oauth/approve` creates a single-use code that is valid for 60 seconds.
   - Only the SHA-256 hash of the code is stored.
   - The API key is stored encrypted with AES-GCM, using a key derived from the code, so a database dump alone cannot recover it.
8. The client exchanges the code and its `code_verifier` at `/mcp/oauth/token`. The `access_token` it receives is that API key, with `expires_in` and a `refresh_token`. `expires_in` is about 5 minutes shorter than the key's real expiry, so clients refresh while the key still works.
9. `grant_type=refresh_token` returns the same API key with its expiry pushed out by the lifetime the user picked at consent (at most 90 days, and never past the strictest max key lifetime of the orgs the key is bound to). Each refresh rotates the refresh token: the old one stops working. A refresh token expires 30 days after its access token, and stops working as soon as the key is deleted.
10. To revoke access, delete the key on the API keys page or call `/mcp/oauth/revoke` (RFC 7009) with the access token, the refresh token, or the refresh token that the last refresh replaced (so a revoke racing a refresh still works). Revoking deletes the key, unless the key was regenerated since the grant: the replacement key belongs to the user and is kept.

## MCP Events

The hosted server implements the MCP Events extension (`events/list`, `events/subscribe`, `events/unsubscribe`). Subscriptions create rows in `public.webhooks` with `source = mcp`, reuse the existing webhook delivery queue, and sign deliveries as Standard Webhooks with `webhook-id`, `webhook-timestamp`, `webhook-signature`, and `X-MCP-Subscription-Id`.

Event catalog:

| Event | When it fires |
| --- | --- |
| `build.succeeded` | Native build reaches succeeded |
| `build.failed` | Native build fails or times out (`failure_category` includes `timeout`) |
| `bundle.uploaded` | New bundle version inserted (`app_versions` INSERT) |
| `bundle.deployed` | Channel `version` changes on `channels` UPDATE |

Default subscription TTL is 24 hours. Refresh by calling `events/subscribe` again before `refreshBefore`. Each organization may hold up to 25 active MCP subscriptions.

Tool wrappers for clients without protocol support: `capgo_list_event_types`, `capgo_subscribe_events`, `capgo_list_event_subscriptions`, `capgo_unsubscribe_events`.

## Tools

The hosted tools cover:
- account and organizations, including members, audit logs and API keys,
- apps,
- bundles,
- channels and progressive rollouts,
- devices and channel overrides,
- statistics and Observe,
- build status, logs and cancel,
- cloud simulator sessions and commands,
- webhooks,
- push notifications,
- documentation search and skill discovery.

API tools use typed zod schemas over existing public API routes. Input properties keep their camelCase names (`appId`), but the server also accepts the snake_case spelling (`app_id`) at any nesting level, because some clients rewrite camelCase names. A snake_case key is renamed only when the schema does not declare it as-is and the camelCase key is not also sent. The route is replayed inside the API worker with the caller's API key, so RBAC, rate limits and audit logs behave exactly like the REST API. Skill tools read the bundled public catalog without calling those routes.

Tool annotations tell clients how careful to be:
- `readOnlyHint` marks tools that only read data.
- `destructiveHint` marks tools that delete, cancel or overwrite data (channel deploys, rollouts, settings updates). Clients should ask the user for confirmation before calling them.

Code: `supabase/functions/_backend/mcp/` (transport, protocol, tools and OAuth) and `supabase/functions/_backend/private/mcp_oauth.ts` (consent API). The console page is `src/pages/oauth/authorize.vue`.

### Signing credentials

`capgo_prepare_build_credentials_upload` accepts only an app ID, platform and optional mode. Confirm these choices with the user before calling it. It requires `app.update_settings` and returns a single-use signed upload URL valid for 10 minutes. Preparing the URL does not read a local file or change stored credential values.

The separate upload sends a user-prepared JSON file directly to Capgo, where credentials are encrypted at rest. `replace` is the default and removes stored keys absent from the uploaded file; `merge` preserves those keys. Permissions are checked again when the file is uploaded. Keep signing secrets out of chat and MCP arguments, keep the signed URL private, and leave local files under the user's control. If the client cannot transfer a local file, the user can run `npx @capgo/cli@latest build credentials push` from their project. Preparing or reading MCP metadata does not enable credential collection.

## ChatGPT / Codex plugin

The OpenAI plugin package for this server lives at the repo root (`plugin.json`, `mcp.json`, `skills/`, `assets/plugin/`); its notes are in `integrations/openai-plugin/`. Build the submission ZIP with `bun scripts/build-openai-plugin.ts`. OpenAI domain verification is served from `/.well-known/openai-apps-challenge` using the `OPENAI_APPS_CHALLENGE_TOKEN` worker secret.

Muse connector verification is served from `/.well-known/muse-challenge/<token>` as plain text `muse-challenge=<token>`. The current challenge is built into that route and expires on 2026-12-02. Set the `MUSE_CHALLENGE_TOKEN` worker secret to publish a later challenge without a code change.

### MCP Registry manifest

`server.json` at the repo root is the [MCP Registry](https://registry.modelcontextprotocol.io) manifest for `app.capgo/capgo`. Its identity fields match `MCP_SERVER_INFO`, and its `version` is the Capgo release version. `server.json` is listed in `bumpFiles` of `.versionrc.json`, so `standard-version` bumps it together with `package.json` and commits it in the release commit. `tests/mcp-server-json.unit.test.ts` checks that they stay in sync.

Publishing to the registry stays manual, because it needs the domain key for `capgo.app`. After a release, from the repo root:

```bash
mcp-publisher validate server.json
# KEY_PEM is the path to the Ed25519 private key PEM file that matches the MCPv1 record served at https://capgo.app/.well-known/mcp-registry-auth
MCP_PRIVATE_KEY="$(openssl pkey -in "$KEY_PEM" -noout -text | sed -n '/priv:/,/pub:/p' | sed '1d;$d' | tr -d ' :\n')" \
  mcp-publisher login http --domain capgo.app \
  && mcp-publisher publish
```

`mcp-publisher login` reads the signing key only from `MCP_PRIVATE_KEY`, `--private-key-file` (hex) or `--private-key`. Prefer the environment variable or the file, because `--private-key` exposes the key in process arguments. Never commit the key.
