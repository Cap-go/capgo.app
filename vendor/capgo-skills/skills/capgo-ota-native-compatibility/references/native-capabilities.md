# Native capability module

Drop this file into the app (for example `src/native-capabilities.ts`) and route every guarded call through it. It has no dependencies beyond `@capacitor/core`.

```ts
import { Capacitor } from '@capacitor/core';

type PluginHeader = { name: string; methods: { name: string }[] };

/** True when the plugin is registered natively in this binary, or has a JS implementation on this platform. */
export function hasPlugin(name: string): boolean {
  return Capacitor.isPluginAvailable(name);
}

/**
 * True when the installed binary exposes this native method. Uses the header Capacitor injects at startup.
 * Always false on web: a registered web class does not prove the method is implemented there.
 */
export function hasNativeMethod(plugin: string, method: string): boolean {
  if (!Capacitor.isNativePlatform()) return false;
  const headers = (Capacitor as unknown as { PluginHeaders?: PluginHeader[] }).PluginHeaders ?? [];
  return headers.some((h) => h.name === plugin && h.methods.some((m) => m.name === method));
}

/** True for errors Capacitor raises when the plugin or method is missing on this platform. */
export function isUnimplemented(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'UNIMPLEMENTED';
}

/** Compares dotted numeric versions; prerelease suffixes are ignored. */
export function versionAtLeast(actual: string, required: string): boolean {
  const parse = (v: string) => v.split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(actual);
  const b = parse(required);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
}

const versionCache = new Map<() => Promise<{ version: string }>, Promise<string | null>>();

/**
 * Reads the native plugin version once per launch (Capgo plugins expose getPluginVersion()).
 * A missing method or any error counts as "too old".
 */
export async function nativePluginAtLeast(
  getVersion: () => Promise<{ version: string }>,
  required: string,
): Promise<boolean> {
  if (!versionCache.has(getVersion)) {
    versionCache.set(
      getVersion,
      Promise.resolve()
        .then(getVersion)
        .then((r) => r.version)
        .catch(() => null),
    );
  }
  const version = await versionCache.get(getVersion)!;
  return version !== null && versionAtLeast(version, required);
}
```

Pass a stable function reference to `nativePluginAtLeast` (for example `const updaterVersion = () => CapacitorUpdater.getPluginVersion()` declared once) so the cache hits.

## Usage patterns

New plugin:

```ts
import { NativeBiometric } from '@capgo/capacitor-native-biometric';
import { Capacitor } from '@capacitor/core';
import { hasPlugin } from './native-capabilities';

// The plugin's web implementation does not authenticate, so require a native platform.
// Browsers need a separate, real authentication path.
export const canUseBiometrics = () => Capacitor.isNativePlatform() && hasPlugin('NativeBiometric');

// In the UI: render the "Unlock with Face ID" button only when canUseBiometrics() is true.
export async function unlock() {
  if (!canUseBiometrics()) return false;
  await NativeBiometric.verifyIdentity({ reason: 'Unlock' });
  return true;
}
```

New method on an existing plugin:

```ts
if (hasNativeMethod('CapacitorUpdater', 'setChannel')) {
  await CapacitorUpdater.setChannel({ channel: 'beta' });
}
```

Binary version gate for app-owned native code:

```ts
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { versionAtLeast } from './native-capabilities';

// First shipped in store release 2.4.0.
const { version } = await CapacitorUpdater.getBuiltinVersion();
const hasWidgetBridge = versionAtLeast(version, '2.4.0');
```

`getBuiltinVersion()` reports the bundle version embedded in the binary at build time, which matches the store version when you keep `package.json` and native versions aligned. If they drift, use `App.getInfo()` from `@capacitor/app` (needs that plugin in the binary) and compare `version` or `build`.

## Testing the guards

Mock `Capacitor.isPluginAvailable` and `Capacitor.PluginHeaders` in unit tests to cover both branches:

```ts
vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => true,
    isPluginAvailable: (name: string) => name !== 'NativeBiometric',
    PluginHeaders: [{ name: 'CapacitorUpdater', methods: [{ name: 'getLatest' }] }],
  },
}));
```

Unit tests prove the branches; the old-binary device check in `SKILL.md` proves the release.
