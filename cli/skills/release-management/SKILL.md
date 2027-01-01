---
name: release-management
description: Use when working on Capgo OTA release workflows including bundle uploads, compatibility checks, channel management, cleanup, and encryption key setup.
---

# Capgo CLI Release Management

Use this skill for OTA update workflows in Capgo Cloud.

## Shared notes

- Prefer `npx @capgo/cli@latest ...` examples.
- `appId` can often be inferred from the current Capacitor project.
- Shared public flags often include `-a, --apikey`.
- Preview QR workflows require app preview to be enabled before the QR code can be printed.
- `--capacitor-config <path>` is global. With a dynamic root config selector such as `CAP_APP`, it keeps loading the root config and writes config changes to the selected app-specific source.

## Preview QR workflows

### `get-qr [appId] [target]`

- Example: `npx @capgo/cli@latest get-qr com.example.app --bundle 1.2.3`
- Example: `npx @capgo/cli@latest get-qr com.example.app --channel production`
- Example: `npx @capgo/cli@latest get-qr com.example.app production --type channel`
- Use to print a terminal QR code for a bundle or channel preview.
- The target can be a bundle name, bundle id, channel name, or channel id.
- If a positional target matches both a bundle and a channel, add `--type bundle` or `--type channel`.
- Preview must already be enabled for the app; enable it with `npx @capgo/cli@latest app set com.example.app --preview`.
- Key options:
  - `--bundle <bundle>`
  - `--channel <channel>`
  - `--type <bundle|channel>`
  - `-a, --apikey <apikey>`

## Bundle workflows

### `bundle upload [appId]`

- Alias: `u`
- Example: `npx @capgo/cli@latest bundle upload com.example.app --path ./dist --channel production,beta`
- Cordova example: `npx @capgo/cli@latest bundle upload com.example.app --mode cordova --path www --channel production`
- Progressive rollout example: `npx @capgo/cli@latest bundle upload com.example.app --path ./dist --channel production --rollout 10`
- Advance an existing rollout: `npx @capgo/cli@latest bundle upload com.example.app --path ./dist --channel production --rollout-advance`
- Key behavior:
  - Bundle version must be greater than `0.0.0` and unique.
  - Deleted versions cannot be reused.
  - External URL mode is useful for very large or privacy-sensitive bundles.
  - Most apps can skip bundle encryption. Enable it for an explicit user request or a concrete requirement for end-to-end encrypted delivery of the code/assets. Handling sensitive runtime/API data alone is not a reason to enable it. Plan for private-key backup, CI key configuration, and a native rebuild to ship the public key.
  - Interactive prompts are disabled automatically in CI and other non-interactive sessions so uploads do not block automation.
  - Optional upload prompts can remember the user's answer on the current machine so future uploads can skip the same question.
  - `--channel` accepts a single channel or a comma-separated list such as `production,beta`.
  - When multiple channels are provided, channels that already have the uploaded checksum are skipped and the remaining channels are assigned.
  - Use `--qr-preview` to print a terminal QR code for the uploaded bundle after a successful upload. App preview must be enabled first.
  - Use `--send-update-notification` to queue native update-check notifications for channels whose linked bundle changed. Native notifications and push update notifications must be enabled for the app.
- Important options:
  - `--mode <framework>` (`cordova` for Cordova apps without `capacitor.config`; webDir defaults to `www`)
  - `-p, --path <path>`
  - `-c, --channel <channel[,channel...]>`
  - `--rollout <percentage>`
  - `--rollout-percentage-bps <basisPoints>`
  - `--rollout-advance` (promote the current rollout target to stable, then set the uploaded bundle as the new rollout; reuses the previous percentage unless `--rollout` or `--rollout-percentage-bps` is also set)
  - `--rollout-cache-ttl-seconds <seconds>`
  - `-e, --external <url>`
  - `--iv-session-key <key>`
  - `-b, --bundle <bundle>`
  - `--link <link>`
  - `--comment <comment>`
  - `--min-update-version <minUpdateVersion>`
  - `--auto-min-update-version`
  - `--ignore-metadata-check`
  - `--fail-on-incompatible` (fail the upload instead of uploading when the bundle is incompatible with a target channel's current native packages; cannot be combined with `--ignore-metadata-check` or `--accept-incompatible`)
  - On an incompatible bundle the CLI offers Capgo Builder (interactive prompt, or a one-line notice in CI). The offer is skipped when the API key lacks `app.build_native` for the app (an upload-only key); with `--fail-on-incompatible` in an interactive terminal such a key gets the upload failed without a prompt.
  - `--accept-incompatible` (mark native-package incompatibility as handled: still checks and warns, continues the upload, skips the crash-warning email; cannot be combined with `--fail-on-incompatible` or `--ignore-metadata-check`)
  - `--ignore-checksum-check`
  - `--force-crc32-checksum`
  - `--timeout <timeout>`
  - `--zip`
  - `--tus`
  - `--tus-chunk-size <tusChunkSize>`
  - `--delta` (refuses over 10,000 files — delta tracks each file; use `--no-delta` for a full zip, or reduce build files)
  - Delta uploads include a checksum over the version, file paths and file hashes. The CLI signs it when a signing key is available.
  - `--delta-only`
  - `--no-delta`
  - `--encrypted-checksum <encryptedChecksum>`
  - `--auto-set-bundle`
  - `--dry-upload`
  - `--package-json <packageJson>`
  - `--node-modules <nodeModules>`
  - `--encrypt-delta`
  - `--delete-linked-bundle-on-upload`
  - `--no-brotli-patterns <patterns>`
  - `--disable-brotli`
  - `--version-exists-ok`
  - `--self-assign`
  - `--qr-preview`
  - `--send-update-notification`
  - S3 options: `--s3-region`, `--s3-apikey`, `--s3-apisecret`, `--s3-endpoint`, `--s3-bucket-name`, `--s3-port`, `--no-s3-ssl` (ZIP only: cannot be combined with `--delta`, `--delta-only`, `--partial` or `--partial-only`)
  - Signing options: `--key-v2`, `--key-data-v2`, `--bundle-url`, `--no-key`, `--display-iv-session`
  - Deprecated options still supported: `--multipart`, `--partial`, `--partial-only`, `--encrypt-partial`
  - Zip and delta files upload at the same time over TUS/multipart. The plain HTTP PUT upload (`--zip` without `--tus`) still sends the zip alone first, because of its total timeout. Set `CAPGO_SEQUENTIAL_UPLOAD=1` (also `true` or `yes`, case-insensitive) to send the delta files only after the zip, as older CLIs did, for example on a very slow or unstable network. If delta files stall the uplink for over 2 minutes while the zip is recorded, the CLI stops them and uploads the bundle without delta (or fails, when `--delta` was requested).

### `bundle compatibility [appId]`

- Example: `npx @capgo/cli@latest bundle compatibility com.example.app --channel production`
- A plugin version change is compatible when its native code is identical. See `build needed` in the `native-builds` skill for the exact rule; `bundle releaseType` and the upload checks use it too.
- Use to check whether a bundle is safe for a given channel.
- Key options:
  - `-c, --channel <channel>`
  - `--text`
  - `--package-json <packageJson>`
  - `--node-modules <nodeModules>`

### `bundle releaseType [appId]`

- Example: `npx @capgo/cli@latest bundle releaseType com.example.app --channel production`
- Prints `native` or `OTA` based on channel compatibility.
- Key options:
  - `-c, --channel <channel>`
  - `--package-json <packageJson>`
  - `--node-modules <nodeModules>`

### `bundle list [appId]`

- Alias: `l`
- Example: `npx @capgo/cli@latest bundle list com.example.app`

### `bundle delete [bundleId] [appId]`

- Alias: `d`
- Example: `npx @capgo/cli@latest bundle delete BUNDLE_ID com.example.app`

### `bundle cleanup [appId]`

- Alias: `c`
- Example: `npx @capgo/cli@latest bundle cleanup com.example.app --bundle=1.0 --keep=3`
- Notes:
  - Linked bundles are preserved unless `--ignore-channel` is used; with it, linked bundles are unlinked from their channels and deleted.
  - The Capgo API selects and deletes the bundles server-side (`POST /bundle/cleanup`). Without `--force`, the CLI first shows a preview (dry run), asks for confirmation, then deletes only the bundles shown as removable, even if new bundles are uploaded meanwhile.
  - With `--force`, selection and deletion happen in one request, with no preview.
  - Self-hosted Capgo: `bundle cleanup` needs a backend that serves `POST /bundle/cleanup`; against an older backend it stops with "This Capgo API does not support server-side bundle cleanup". `bundle delete` uses the `capgo_api` `2026-10-22` contract of `DELETE /bundle`; an older backend still deletes, but reports a missing bundle as a generic delete error. Update the backend or use an older CLI.
  - `bundle delete` sends one request to the Capgo API, which reports a missing bundle directly. If the bundle is still linked to a channel, the CLI offers to unlink it and then retries the delete.
- Key options:
  - `-b, --bundle <bundle>`
  - `-k, --keep <keep>`
  - `-f, --force`
  - `--ignore-channel`

### `bundle zip [appId]`

- Example: `npx @capgo/cli@latest bundle zip com.example.app --path ./dist`
- Offline packer example (for signed-URL uploads through the Capgo MCP): `npx @capgo/cli@latest bundle zip com.example.app --for-upload --delta-pack ./delta.zip --json`
- Notes:
  - Produces a checksum for encryption workflows.
  - Use `--json` for machine-readable output (JSON on stdout, logs on stderr).
  - Works offline: no API key, no calls to Capgo (no analytics either).
  - `--for-upload` uses the checksum selection and v2 encryption rules of `bundle upload` (`.capgo_key_v2` by default, `--key-v2`, `--key-data-v2`, `--no-key`). The JSON includes `native_packages` and, when encrypted, `session_key` and `key_id`. Without `--for-upload`, the ZIP stays unencrypted for the `bundle zip` then `bundle encrypt` flow.
  - Use the checksum returned with the ZIP you upload. A custom server size limit can make `bundle upload` compress large videos that the offline packer stores uncompressed. The ZIP bytes and checksum can differ even without encryption.
  - Encrypted checksum format follows the installed updater: `@capgo/capacitor-updater` 9+ and 5.55.0+, 6.55.0+, 7.55.0+, 8.55.0+ get V4 (signs the SHA-256 of the zip and the SHA-256 of the encrypted bytes, so the device checks the download before decrypting it), older 5.30.0+/6.30.0+/7.30.0+ and 8 get V3, older updaters V2. Cordova updater packages never get V4. Delta `file_hash` values follow the same rule, with the V4 ciphertext digest equal to `uploaded_bytes_sha256`; `delta_file_hash_format` stays `rsa_v3_hex` for V3 and V4.
  - `--delta-pack <file>` (implies `--for-upload`) also writes a STORE zip with `capgo-delta-manifest.json` (`protocol_version`, `file_hash_format`, `delta_encryption`, `entries[]` with `file_name`, `file_hash`, `compression` = `none` or `brotli`, `uploaded_bytes_sha256`, `uploaded_bytes_size`, `pack_path`) and the uploaded bytes under `files/<id>`.
  - JSON keys: `bundle`, `filename`, `checksum`, `app_id`, `updater_version`, `checksum_algorithm`, `size_bytes`, `cli_version`; with `--for-upload`: `encryption_method`, `session_key`, `key_id`, `native_packages`; with `--delta-pack`: `delta_pack`, `delta_pack_entries`, `delta_file_hash_format`, `delta_encryption`.
- Key options:
  - `-p, --path <path>`
  - `-b, --bundle <bundle>`
  - `-n, --name <name>`
  - `-j, --json`
  - `--no-code-check`
  - `--key-v2 [key]`
  - `--key-data-v2 <keyDataV2>`
  - `--no-key`
  - `--for-upload`
  - `--delta-pack <file>`
  - `--encrypt-delta`
  - `--disable-brotli`
  - `--force-crc32-checksum`
  - `--package-json <packageJson>`
  - `--node-modules <nodeModules>`

### `bundle encrypt [zipPath] [checksum]`

- Example: `npx @capgo/cli@latest bundle encrypt ./myapp.zip CHECKSUM`
- Notes:
  - Returns the `ivSessionKey` needed for upload and later decryption.
  - For `@capgo/capacitor-updater` 9+ (and 5.55.0+, 6.55.0+, 7.55.0+, 8.55.0+), the returned checksum is V4: it signs the zip SHA-256 and the SHA-256 of the encrypted zip. The input checksum must be SHA-256 (not CRC32); older updaters get V3 or V2.
- Key options:
  - `--key <key>`
  - `--key-data <keyData>`
  - `-j, --json`
  - `--package-json <packageJson>`

### `bundle decrypt [zipPath] [checksum]`

- Example: `npx @capgo/cli@latest bundle decrypt ./myapp_encrypted.zip CHECKSUM`
- Notes:
  - Mainly for testing.
  - Prints the base64 session key for verification.
  - With a V4 `--checksum`, checks the encrypted zip against it before decrypting, then checks the decrypted zip.
- Key options:
  - `--key <key>`
  - `--key-data <keyData>`
  - `--checksum <checksum>`
  - `--package-json <packageJson>`

## Channel workflows

### `channel add [channelId] [appId]`

- Alias: `a`
- Example: `npx @capgo/cli@latest channel add production com.example.app --default`
- Key options:
  - `-d, --default`
  - `--self-assign`
  - `--create-only`
- `--default` makes the channel public for every device. Creating a new default channel, or flipping a private one to public, requires `app.update_settings`, which comes with an admin or all-access key. A Write or Developer key can create a private channel, or rerun `channel add --default` on a channel that is already public, but cannot make a new default. If the key lacks that permission, use an admin key or omit `--default`. Creating a channel still requires `app.create_channel`.
- `--create-only` creates the channel only if it does not already exist; if the channel already exists, its existing configuration is preserved without mutation and the command succeeds. When combined with `--default`, a missing channel is created as public/default (requiring `app.update_settings`), while an existing channel (even a private one) is left unchanged without flipping it to public or requiring `app.update_settings`.

### `channel list [appId]`

- Alias: `l`
- Example: `npx @capgo/cli@latest channel list com.example.app`
- Requires a valid API key with `app.read` and `app.read_channels` permission for the app. Permission failures identify the required permission.
- Displays Yes/No settings and marks channels without a bundle as Unlinked. Narrow terminals show each channel as a Setting/Value table.

### `channel delete [channelId] [appId]`

- Alias: `d`
- Example: `npx @capgo/cli@latest channel delete production com.example.app`
- Key options:
  - `--delete-bundle`
  - `--success-if-not-found` (treats a missing channel as success; lookup errors such as HTTP 402 still fail)

### `channel currentBundle [channel] [appId]`

- Example: `npx @capgo/cli@latest channel currentBundle production com.example.app`
- Key options:
  - `-c, --channel <channel>`
  - `--quiet`

### `channel promote [fromChannel] [toChannel] [appId]`

- Example: `npx @capgo/cli@latest channel promote staging production com.example.app`
- Use to ship what a channel already serves (for example a validated `staging` or `preprod` bundle) to another channel without looking up the bundle version.
- Notes:
  - Copies only the stable bundle linked to the source channel. Channel settings are not copied.
  - Like `channel set --bundle`, a new stable bundle stops any rollout in progress on the target channel; the CLI warns when that happens.
  - Runs the same native compatibility and RBAC checks as `channel set --bundle` on the target channel.
- Key options:
  - `--ignore-metadata-check`
  - `--accept-incompatible` (cannot be combined with `--ignore-metadata-check`)
  - `--send-update-notification`

### `channel set [channelId] [appId]`

- Alias: `s`
- Example: `npx @capgo/cli@latest channel set production com.example.app --bundle 1.0.0 --state default`
- Notes:
  - One channel must remain default.
  - Supports update policies `major`, `minor`, `metadata`, `patch`, and `none`.
  - Supports platform and device targeting.
  - Use `--qr-preview` to print a terminal QR code for the updated channel. App preview must be enabled first.
  - Use `--send-update-notification` with bundle, latest, latest remote, rollout target, or rollout promote changes to make matching devices check for updates.
- Key options:
  - `-b, --bundle <bundle>`
  - `-s, --state <state>`
  - `--latest-remote`
  - `--latest`
  - `--downgrade`, `--no-downgrade`
  - `--ios`, `--no-ios`
  - `--android`, `--no-android`
  - `--electron`, `--no-electron`
  - `--pause`, `--resume` (stop or restart every update on the channel)
  - `--self-assign`, `--no-self-assign`
  - `--disable-auto-update <disableAutoUpdate>`
  - `--dev`, `--no-dev`
  - `--prod`, `--no-prod`
  - `--emulator`, `--no-emulator`
  - `--device`, `--no-device`
  - `--package-json <packageJson>`
  - `--ignore-metadata-check`
  - `--accept-incompatible` (mark native-package incompatibility as handled: still checks and warns, sets the channel instead of failing; cannot be combined with `--ignore-metadata-check`)
  - `--qr-preview`
  - `--send-update-notification`

## Encryption key workflows

### `key save`

- Example: `npx @capgo/cli@latest key save --key ./path/to/key.pub`
- Notes:
  - Saves the public key in Capacitor config.
  - Useful for CI.
  - Recommended not to commit the key.
- Key options:
  - `-f, --force`
  - `--key <key>`
  - `--key-data <keyData>`

### `key create`

- Example: `npx @capgo/cli@latest key create`
- Notes:
  - Creates `.capgo_key_v2` and `.capgo_key_v2.pub`.
  - Saves the public key to Capacitor config.
  - Never commit the private key.
- Key options:
  - `-f, --force`

### `key delete_old`

- Example: `npx @capgo/cli@latest key delete_old`

### `key vault push|pull|status|delete [appId]` (beta, optional)

- Example: `npx @capgo/cli@latest key vault push com.example.app --generate-secret`
- Example (CI, with `CAPGO_KEY_VAULT_SECRET` injected from the CI secret store): `npx @capgo/cli@latest bundle upload com.example.app --key-vault --channel production`
- Example (local): `npx @capgo/cli@latest key vault pull com.example.app` asks for the secret in a hidden prompt.
- Never put the secret inline on a command line (`CAPGO_KEY_VAULT_SECRET=value npx ...`): shells save it in their history.
- Notes:
  - Stores the OTA private key end-to-end encrypted: it is encrypted locally with a vault secret (AES-256-GCM, PBKDF2-SHA256 600k) that never reaches Capgo. Capgo keeps only ciphertext and cannot decrypt it.
  - Any machine with the vault secret and an API key that has `app.upload_bundle` on the app can sign: `bundle upload --key-vault`, `bundle zip --for-upload --key-vault --json` (hosted MCP flow), or the local MCP `capgo_upload_bundle` with `useKeyVault`. The key is decrypted in memory and checked against `CapacitorUpdater.publicKey`.
  - The vault secret comes from `CAPGO_KEY_VAULT_SECRET`, `--vault-secret-file`, or a hidden prompt. Never ask the user to paste it or the private key into chat. Capgo cannot recover a lost secret: the user must keep it in a password manager or CI secret store.
  - `push` needs app.update_settings and refuses to overwrite without `--replace`; reading the envelope needs app.upload_bundle.
- Key options:
  - `--key <path>`, `--generate-secret`, `--vault-secret-file <path>`, `--replace`, `--force` (push)
  - `--out <path>`, `--force` (pull)
  - `--yes` (delete)

## AI release recommendations

- `npx @capgo/cli@latest bundle recommend [appId] --since <ref> --changelog` suggests a next version using local Git summaries plus Capgo metadata. Requires an active paid subscription and upload permission.
- For GitHub history: add `--repo owner/repo --since <ref> --ref <ref>`; requires authenticated `gh`, and no GitHub token is sent to Capgo.
- Inspect `--dry-run` before sharing potentially sensitive commit subjects or paths. No source contents or untracked contents are collected.
- Use `--base-version` for the first release or a different baseline; otherwise the latest Capgo release is the baseline.
- `--json` emits JSON; `--changelog` adds a Markdown draft. Review the output. The command does not modify files, upload, tag, or publish, and does not reserve the suggested name.
- History is bounded and truncation is disclosed. AI/provider errors are surfaced, never silently converted to a version.

## Migrating from Ionic Appflow

### `migrate appflow`

- Example (dry-run preview): `npx @capgo/cli@latest migrate appflow`
- Example (with Appflow export archive): `npx @capgo/cli@latest migrate appflow --dir ./apps/mobile --export ./appflow-export.zip`
- Example (apply config + create channels): `npx @capgo/cli@latest migrate appflow --apply --create-channels`
- Detects Appflow packages (`cordova-plugin-ionic`, `@capacitor/live-updates`, `@ionic/appflow`, `@ionic-enterprise/*`), reads `capacitor.config.{ts,js,json}`, `ionic.config.json`, and `config.xml`, and optionally parses an Appflow `.zip` or `.json` export archive in memory.
- Runs in safe dry-run mode by default. `--apply` writes `@capgo/capacitor-updater` config safely (and prints an exact snippet without mangling dynamic TypeScript configs).
- Key options:
  - `--dir <path>`
  - `--export <path>`
  - `--dry-run`
  - `--apply`
  - `--create-channels`
  - `--app-id <appId>`
  - `-a, --apikey <apikey>`
  - `--api-host <apiHost>`
  - `--json`

### MCP `capgo_migrate_appflow`

- Local Capgo MCP tool exposing the same Ionic Appflow migration planner and safe applier.
- Runs in dry-run mode by default (`apply: false`) without modifying files or calling the Capgo API; pass `apply: true` to write safe `CapacitorUpdater` config changes, and `apply: true` with `createChannels: true` to create missing channels atomically (`create_only: true`, preserving existing channels).
- Key inputs: `projectDir` / `cwd` (standard MCP project selector), `exportPath`, `apply`, `createChannels`, `appId`. Sensitive config values (such as authorization headers or tokens) are redacted in the returned MCP payload.
