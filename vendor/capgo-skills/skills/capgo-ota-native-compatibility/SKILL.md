---
name: capgo-ota-native-compatibility
description: Keeps a Capacitor app shippable with Capgo live updates when native plugins are added, removed, or upgraded, instead of treating every native dependency change as a breaking change that needs a store release first. Covers runtime feature detection (Capacitor.isPluginAvailable, native method headers, UNIMPLEMENTED errors), native plugin version gates with getPluginVersion and getBuiltinVersion, hiding or degrading features on older binaries, removing plugins safely, the Capgo CLI compatibility check (Bundle NOT compatible, new_plugin, --accept-incompatible, --fail-on-incompatible, --min-update-version), and when a store release is truly required. Do not use for first-time Capgo setup (capgo-live-updates), channel and rollout design (capgo-release-workflows), or Capacitor major version upgrades (capacitor-app-upgrades).
---

# Capgo OTA Native Compatibility

Ship one JavaScript bundle to every installed binary, old and new, even when the native layer changed. The rule: **the web bundle must never assume a native capability exists. It checks first, then uses it, hides it, or falls back.**

A live update replaces only web assets. Native code (Swift, Kotlin, Java, plugins, Podfile/SPM, Gradle, entitlements, `Info.plist`, `AndroidManifest.xml`, and `capacitor.config` values copied into the native project) arrives only through a store release. Users update binaries slowly, so for weeks several native versions run your newest bundle. Guarded code makes that safe.

## When to Use

TRIGGER when:
- A feature needs a native plugin that is not in the binary users already have.
- A plugin is being removed, or upgraded to a version with new methods or changed behavior.
- `npx @capgo/cli@latest bundle upload` prints `Bundle NOT compatible with <channel> channel` or a `new_plugin` / version mismatch table.
- The user asks how to keep shipping live updates while a store release is in review, or how to avoid "breaking" OTA releases.

Do not use for:
- First Capgo install and `notifyAppReady()` wiring -> `capgo-live-updates`.
- Channel layout, staged rollouts, OTA-vs-native CI gates -> `capgo-release-workflows`.
- Capacitor major upgrades (always a native release) -> `capacitor-app-upgrades`.

## How Capgo Judges Compatibility

On upload, the CLI compares the native packages in `node_modules` with those recorded for the bundle currently on the channel:

| Change | CLI verdict | Real risk on old binaries |
|---|---|---|
| Plugin removed from `package.json` | Compatible | None for the new bundle. Old native code stays unused. |
| New native plugin | `new_plugin`, incompatible | JS calls reject with `UNIMPLEMENTED`. Safe if guarded. |
| Plugin version range or native checksum changed | Incompatible | New methods reject with `UNIMPLEMENTED`. Changed behavior or options silently differ. Safe if version-gated. |
| JS-only package | Not checked | None. |

The CLI cannot see your guards. Once the code below is in place, upload with `--accept-incompatible`: it still checks and prints the table, then uploads and skips the crash-warning email. Without guards, do not use it. Ship a native build first (Capgo Build, or your own), then block old binaries with **both** settings:

```bash
npx @capgo/cli@latest channel set production --disable-auto-update metadata
npx @capgo/cli@latest bundle upload --channel production --min-update-version <first-native-version>
```

The minimum update version is enforced only on a `metadata` channel. With the default `major` policy, old binaries of the same major version still receive the bundle, and a `metadata` channel without a minimum version rejects the upload. Pass the first native version that ships the change explicitly: `--auto-min-update-version` keeps the channel's previous minimum when the native package list looks unchanged (for example a permission or entitlement change), so old binaries would stay eligible.

The minimum is compared with the native version each device reports to Capgo: the app version, or `plugins.CapacitorUpdater.version` when that is set in `capacitor.config`. Set `--min-update-version` to the version that the first new binary reports, not its store version. Every old binary must report a version below that minimum. Before relying on it, check in the Capgo dashboard (Devices) that binaries without the change report a lower version than the minimum. If an old binary already reports that minimum or higher (for example a hard-coded `CapacitorUpdater.version` that does not follow the store version), the minimum does not exclude it: keep the runtime guard instead.

## Procedure

### Step 1: List native changes since the oldest supported binary

Compare against the oldest binary still in use, not the last release:

```bash
git diff <tag-of-oldest-live-binary> -- package.json capacitor.config.* ios android
npx @capgo/cli@latest bundle compatibility --channel production
```

For each added, removed, or upgraded native plugin, find its registered name (it is not the npm name):

```bash
rg -n "registerPlugin(<[^>]*>)?\(\s*['\"]" node_modules/<package>/dist/esm/index.js
```

Example: `@capgo/capacitor-updater` registers `CapacitorUpdater`; `@capacitor/camera` registers `Camera`.

### Step 2: Classify each change

| Situation | Guard |
|---|---|
| Whole plugin is new | `Capacitor.isPluginAvailable('Name')` |
| Plugin exists, a new method is needed | `hasNativeMethod('Name', 'method')`, plus `UNIMPLEMENTED` catch |
| Same method, new option or changed behavior | Native plugin version gate (`getPluginVersion()`) |
| Change lives in app native code, not a plugin | Binary version gate (`CapacitorUpdater.getBuiltinVersion()` or `App.getInfo()`) |
| Plugin removed | Delete its JS usage; nothing to guard |
| Needs a permission string, entitlement, or config the old binary lacks | Not guardable safely; gate on binary version or ship native first |

### Step 3: Add one capability module

Put all checks in one file (full code: `references/native-capabilities.md`). Core pieces:

```ts
import { Capacitor } from '@capacitor/core';

export const hasPlugin = (name: string) => Capacitor.isPluginAvailable(name);

export function hasNativeMethod(plugin: string, method: string): boolean {
  if (!Capacitor.isNativePlatform()) return false; // native-only check; web needs its own capability test
  const headers = (Capacitor as unknown as { PluginHeaders?: { name: string; methods: { name: string }[] }[] }).PluginHeaders ?? [];
  return headers.some((h) => h.name === plugin && h.methods.some((m) => m.name === method));
}
```

`isPluginAvailable` is true when the native binary registered the plugin, or when a JS implementation exists for the current platform (web). Calling a method missing from the native header rejects with code `UNIMPLEMENTED`; it does not crash. Prefer checking first so the UI never offers a feature that will fail.

### Step 4: Gate on native plugin version when behavior changed

Capgo plugins (`@capgo/*`) expose `getPluginVersion()`, which returns the **native** version compiled into the binary, not the npm version bundled in JS. A few plugins only gain it in their first release after December 2026, so check that the installed version declares it in its typings (`node_modules/<package>/dist/esm/definitions.d.ts`); binaries built with older versions of those plugins do not have it:

```ts
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { nativePluginAtLeast } from './native-capabilities';

// Declare once at module scope: the function reference is the per-launch cache key.
const updaterVersion = () => CapacitorUpdater.getPluginVersion();

if (await nativePluginAtLeast(updaterVersion, '7.10.0')) {
  // use the new option
} else {
  // old path
}
```

Treat a missing `getPluginVersion` (older plugin builds) as "older than required". Cache the result once per launch. For plugins without such a method (in their typings or in the binary you must support), gate on the binary version (`CapacitorUpdater.getBuiltinVersion()` returns the version of the bundle shipped inside the binary; `App.getInfo()` from `@capacitor/app` returns store version and build) and record in a comment which binary first shipped the plugin version.

### Step 5: Degrade in the UI, not in a catch block

- Hide or disable the entry point (button, menu, route) when the capability is missing. Do not show a feature that errors on tap.
- Optionally show "Update the app to use this feature" with a store link, only where users expect the feature.
- Keep imports static. Importing a plugin package on an old binary is harmless; only calls fail.
- Listeners: guard `addListener` with the same check.
- Never block app start or `notifyAppReady()` on a capability check; run checks after the shell renders.

### Step 6: Remove plugins in two steps

1. OTA: delete every JS call to the plugin (or guard it if old bundles might come back after a rollback). Upload normally; removals are compatible.
2. Next store release: remove the native package. Older bundles that still call it are protected only if they were guarded, so prefer guarding before removal.

### Step 7: Upload

```bash
npm run build
npx @capgo/cli@latest bundle upload --channel production --accept-incompatible
```

Use `--accept-incompatible` only after Steps 3-5 cover every row the CLI flags. In CI, keep `--fail-on-incompatible` on jobs that have no guards review, and add the flag explicitly in the job or PR that ships guarded code. The three flags `--accept-incompatible`, `--fail-on-incompatible`, `--ignore-metadata-check` cannot be combined. Avoid `--ignore-metadata-check`: it skips the check and stops recording native packages, so later uploads lose the comparison.

Also check the channel's `disable_auto_update` policy: the default `major` blocks a bundle whose major version is higher than the binary's. Do not bump the bundle's major version for a guarded release.

On a `metadata` channel, every upload needs a minimum version, and the guarded bundle must keep the oldest binary it supports:

```bash
npx @capgo/cli@latest bundle upload --channel production --accept-incompatible --min-update-version <oldest-supported-native-version>
```

Do not use `--auto-min-update-version` for a guarded release. When native packages changed, it raises the minimum to the new bundle's version, which excludes the older binaries the guards are meant to keep supporting.

## Verification

1. Build the **previous** store binary (or install it from TestFlight / internal testing) on a device.
2. Point it at a test channel and upload the guarded bundle there.
3. Confirm the new feature is hidden or degraded, no `UNIMPLEMENTED` errors surface to users, and the app reaches `notifyAppReady()` (no rollback).
4. Install the new binary with the same bundle: the feature appears and works.
5. Web or PWA build, if any: same checks.
6. Only then promote the bundle to production.

## Error Handling

| Problem | Fix |
|---|---|
| `"Name.method()" is not implemented on ios/android` | Missing guard; add `hasNativeMethod` or `hasPlugin` before the call |
| `"Name" plugin is not implemented on ios` | Plugin not in this binary; guard with `hasPlugin('Name')` |
| `isPluginAvailable` always false | Used the npm name; use the `registerPlugin` name |
| `isPluginAvailable` true on web but calls fail | Plugin has a partial web implementation; also check `Capacitor.isNativePlatform()` |
| Feature works on new binary only after restart | Expected for a newly installed binary; nothing to fix |
| Upload says `Bundle NOT compatible` | Guard the flagged plugins, then `--accept-incompatible`; or ship native first, set the channel to `metadata`, and upload with `--min-update-version <first-native-version>` |
| `getPluginVersion` rejects with `UNIMPLEMENTED` | Native plugin predates the method; treat as too old |
| Change needs a new permission or entitlement | Cannot be guarded; ship a store release first, then use a `metadata` channel and a min update version |
