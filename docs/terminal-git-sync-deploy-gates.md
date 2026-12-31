# Terminal git sync: deploy gates and VM inventory

[#4740](https://github.com/Cap-go/capgo.app/pull/4740) changed how the cloud
terminal stores git metadata on its Boat VMs (`git_layout=scope-v2`). An older
terminal worker cannot safely serve a VM that uses the new layout. This page
says how to find those VMs, how to roll back, and what is known about each
deploy gate.

## What is recorded for each VM

The `TerminalSession` Durable Object records the worker version in three places
when it creates a VM (`resolveSandbox()` in
`cloudflare_workers/terminal/terminal_session.ts`):

| Where                  | What                                                                               |
| ---------------------- | ---------------------------------------------------------------------------------- |
| Boat labels            | `app=capgo-terminal`, `session=<hash>`, `worker_version=<id>`, `git_layout=scope-v2` |
| Durable Object storage | `terminal_boat_sandbox_origin`, next to `terminal_boat_sandbox_id`                 |
| Worker log             | `{ event: 'terminal_sandbox_created', sandbox_id, session, worker_version_id }`     |

- `worker_version` is the Cloudflare version id from the `CF_VERSION_METADATA`
  binding. It is `unknown` when the binding is missing.
- `session` is the first 32 hex characters of the SHA-256 of the session key.
  The raw key is never sent or logged.
- `public.terminal_sessions` has no version and no sandbox id. Only the Durable
  Object and Boat know the sandbox id.

Two limits to remember:

- **The labels say who created the VM, not who touched it.** A session that was
  open during the deploy keeps its old VM, and its next git sync puts the new
  layout on it. That VM has no `git_layout` label.
- A create that is retried after a deploy keeps the version of its first
  attempt. Boat answers `409 idempotency_key_reused` if the body changes. If the
  first attempt came from a worker without version labels, the retry repeats that
  worker's labels to get the same VM back, and records its version as `unknown`.

## List the VMs

Use the Boat API key of the terminal account. `label` can be repeated to require
several labels; the `=` inside its value is written `%3D`.

```bash
BOAT_API_BASE="https://boat.dev/api/v1"
query="label=app%3Dcapgo-terminal"
# Narrow it down with one of:
#   query="$query&label=git_layout%3Dscope-v2"
#   query="$query&label=worker_version%3D<version id>"
cursor=""
while :; do
  page=$(curl -fsS "$BOAT_API_BASE/sandboxes?limit=200&$query${cursor:+&cursor=$cursor}" \
    -H "Authorization: Bearer $BOAT_API_KEY") || { echo "list failed, inventory incomplete" >&2; break; }
  echo "$page" | jq -r '.sandboxes[] | [.id, .state, .labels.worker_version // "none", .labels.git_layout // "none", .labels.session] | @tsv'
  [ "$(echo "$page" | jq -r '.pageInfo.hasMore')" = "true" ] || break
  cursor=$(echo "$page" | jq -r '.pageInfo.nextCursor')
done
```

`none` means the VM was created before the labels existed. For a rollback, use
the list **without** the narrowing labels: it also contains the older VMs that
the new worker may have touched.

## Fallback: VMs created before the labels

1. Get the time each terminal worker version went live (10 most recent):

   ```bash
   bunx wrangler deployments list --name capgo_terminal-prod --json
   ```

   One release makes two entries. CI first runs `wrangler secret put
   BOAT_API_KEY`, which deploys a new version id with the **old** code, and then
   deploys the new code. Use the time of the second entry.

2. List the sessions that ran at any time while the new worker was live. Set
   `new_from` to that time, and `new_until` to the rollback time or `now()`.

   ```sql
   WITH deploy AS (
     SELECT
       '<deploy time>'::timestamptz AS new_from,
       now() AS new_until
   )
   SELECT
     left(encode(sha256(convert_to(t.session_key, 'UTF8')), 'hex'), 32) AS boat_session_label,
     t.status,
     t.started_at,
     t.ended_at,
     t.started_at < d.new_from AS started_on_old_worker
   FROM public.terminal_sessions t
   CROSS JOIN deploy d
   WHERE t.started_at < d.new_until
     AND coalesce(t.ended_at, t.started_at + make_interval(mins => t.max_duration_minutes)) >= d.new_from
   ORDER BY t.started_at;
   ```

3. Match `boat_session_label` with the `session` label in the Boat list. That
   label existed before #4740, so this also works for older VMs. A session that
   never ran a tool has no VM.

A session lasts 120 minutes at most, and its VM gets a TTL of the session length
plus 15 minutes. `ended_at` is the billed end: the VM delete can finish later if
it had to be retried, so trust the Boat list for what still exists.

## Rollback rule

**Before an older worker serves traffic, destroy or reprovision every VM the new
layout touched.** Rolling back the worker does not change the disks of existing
VMs. Do not use a gradual rollout or a gradual rollback for this layout: both
let two worker versions serve the same VM.

**Destroying a VM loses all unpushed work on it**, including git metadata that
exists only on that disk. If the new worker still works, ask users to push first.

The manual GitHub workflow **destroy capgo-terminal Boat VMs** does steps 1 and 2.
It only lists the VMs unless `destroy` is checked. It checks the label of every
VM on every page before the first delete, and stops if anything is unexpected.

Run it again without `destroy` to check that no VM is left. A VM leaves every
Boat list as soon as its delete is accepted, so an empty list proves that Boat
accepted the deletes, not that it finished erasing the data. To follow the purge,
delete with the command below and poll `GET /deletion-operations/<operation.id>`
with the id from its response until `status` is `completed`. The workflow does not
print operation ids.

1. List all `app=capgo-terminal` VMs (no version filter), as above.
2. Destroy each one. The header must repeat the id:

   ```bash
   curl -fsS -X DELETE "$BOAT_API_BASE/sandboxes/$id" \
     -H "Authorization: Bearer $BOAT_API_KEY" \
     -H "X-Ascii-Confirm-Delete: $id"
   ```

3. List again until nothing is left, then roll back right away with
   `bunx wrangler rollback <version id> --name capgo_terminal-prod --durable-objects-code-update-mode immediate`.
4. List once more and destroy any VM created before the rollback was live.
   With the labels, these are the VMs with `git_layout=scope-v2`.

Step 4 matters because the terminal has no switch to block new syncs. An active
session whose VM is gone gets a new VM on a later call, so the new worker can
still create one until the rollback is live. The older worker can then serve that
VM until step 4 deletes it, so these steps alone do not fully meet the rule above.

To meet it fully, block terminal traffic before step 1 and keep it blocked until
step 4 is done: both `api.capgo.app/terminal/*` and the API worker's service
binding to the terminal. This is not a required step because no ready switch
exists for it: the binding can only be cut with an API worker deploy, which can
delay an urgent rollback. Whoever runs the rollback chooses between the two.

After the rollback, a new session gets a new VM with an empty git metadata root.

## Deploy gates

The numbers follow the order of the deploy gates in the #4740 description.

The live results for gates 3, 4 and 5 were reported without a date or a Boat image
version. They describe the VMs that were checked. Check them again if the Boat
image or its command wrapper changes, and record the date and image then.

| Gate | What                                                                       | Status                                                                |
| ---- | -------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 1    | No older worker serves a VM the new layout touched                         | Procedure: follow the [rollback rule](#rollback-rule) at each rollback |
| 2    | Version id available for the VM inventory                                  | Done for new VMs (labels above); fallback query for older ones        |
| 3    | New sessions get a fresh VM                                                | Pass: verified in code and live                                       |
| 4    | Process group of `runuser` commands on Boat                                | Accepted: same `pgid` as root, see below                              |
| 5    | `CAPGO_SYNC_NONCE` is passed out of band, and sync output is not a tty      | Pass: verified in code and live                                       |

### Gate 3: new sessions get a fresh VM

- Verified live: new sessions got fresh VMs, not reused disks.
- `startTerminal()` in `backend/functions/_backend/public/build/terminal.ts`
  makes the session id with `crypto.randomUUID()`. Clients that call the
  terminal worker directly choose their own id, but a key that already ended is
  refused (`session_ended`).
- The Boat idempotency key is `capgo-terminal:<session hash>:<generation>`, so
  two sessions cannot get the same VM.
- `createBoatSandbox()` in `cloudflare_workers/terminal/lib/boat.ts` sends
  `snapshots: false` and no source snapshot, so no earlier disk is restored.

### Gate 4: `runuser` process group

On a Boat VM, a command started with `runuser -u capgo` has the **same** `pgid`
as the root shell that started it. #4740 asked for a different one. The shared
`pgid` is accepted:

- `capgo` is not root, so it cannot signal root's processes, whatever their
  process group is.
- The command timeout kills the whole process group (`buildRunCommandScript()`
  in `cloudflare_workers/terminal/lib/run_command.ts`). With a shared `pgid`,
  that kill also reaches the git children that run as `capgo`.

To look at it again, run this as root on a Boat VM:

```bash
ps -o pid,pgid,sid -p $$
runuser -u capgo -- ps -o pid,pgid,sid
```

### Gate 5: the nonce is passed out of band

- `runGitSyncExclusive()` passes `gitSyncNonceEnv(syncNonce)` in `env`, and
  `commandBody()` sends it in the `env` field of the request body. The nonce is
  not in the command text.
- Boat documents that `env` is
  [not saved in the command history](https://docs.boat.dev/api/reference/agent/execute-sandbox-command.md).
- Verified live: Boat's command wrapper gets the variables through its own
  environment (`ASCII_COMMAND_ENV`), not through the command text.

### Gate 5: sync output is not a tty

- `execBoatCommand()` gets `stdout` and `stderr` as separate fields, and
  `commandBody()` never asks for a terminal.
- Verified live: the command's stdout and stderr are sockets, not a tty that the
  sandbox user could share.
