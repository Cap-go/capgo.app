# @capgo/capacitor-notifications

First-party Capgo native notification plugin for Capacitor apps.

It handles:

- iOS and Android push token registration with Capgo
- Foreground notification receive events
- Notification open tracking
- Badge count reads and writes
- Background data notification callbacks
- Silent Capgo live update checks through `@capgo/capacitor-updater`

## Setup

Install the plugin from npm with the Capgo updater peer dependency when you want silent live-update checks from push notifications.

The plugin major must match your Capacitor major. Install both packages at the same major:

```bash
# Capacitor 9
npm install @capgo/capacitor-notifications@9 @capgo/capacitor-updater@9

# Capacitor 8 (8.4.2 or newer)
npm install @capgo/capacitor-notifications@8 @capgo/capacitor-updater@8

# Capacitor 7
npm install @capgo/capacitor-notifications@7 @capgo/capacitor-updater@7
```

Then sync the native projects:

```bash
npx cap sync
```

For iOS silent/background notifications, enable the `remote-notification` background mode and forward remote notifications from `ios/App/App/AppDelegate.swift`:

```swift
import CapgoNotificationsPlugin // CocoaPods: import CapgoCapacitorNotifications

func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any], fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
    CapgoNotificationsPlugin.didReceiveRemoteNotification(userInfo, fetchCompletionHandler: completionHandler)
}
```

The static entry point keeps pushes that arrive before the Capacitor bridge has loaded the plugin (cold background launch). Posting a `CapgoNotificationsRemoteNotification` `NotificationCenter` notification with `userInfo` and `completionHandler` still works, but pushes posted before the plugin loads are dropped.

Or let the Capgo CLI patch the app entrypoint:

```bash
npx @capgo/cli@latest notifications setup
```

On Android, keep app backup and data-extraction policy in the host app manifest. The plugin manifest only declares the Android push messaging service.

## Usage

```ts
import { CapgoNotifications } from '@capgo/capacitor-notifications'

await CapgoNotifications.configure({
  appId: 'com.example.app',
  autoUpdater: true,
  updateInstallMode: 'next',
})

await CapgoNotifications.register({
  externalId: 'customer-user-123',
  identityProof: '<server-minted-proof>',
  tags: ['paid'],
  attributes: { plan: 'team' },
  consent: true,
})

CapgoNotifications.addListener('notificationReceived', (notification) => {
  console.log('Received', notification)
})

CapgoNotifications.addListener('notificationOpened', (event) => {
  console.log('Opened', event)
})
```

Mint `identityProof` from your backend with `POST /notifications/recipients/proof` using your Capgo API key, then pass it to the app after your own user authentication succeeds.

## Event delivery and upgrades

The plugin keeps up to 512 queued events and replays up to 50 per pass. Events tracked with an app ID before configuration wait for `configure()` or `register()` to select the server. On upgrade, select the original server first. Legacy storage has no server identifier, so the first selected origin for each app keeps those records. If the origin marker cannot be read, new events stay in memory until the same app and server are configured or registered again with readable storage.

If the stored queue contains invalid JSON, the plugin treats it as empty. If storage access throws, the plugin keeps up to 512 new IDs in memory for that queue and also writes a backup copy when another store accepts it. A later successful read merges them as space becomes available, preserving stored retry counts. Early events stay assigned to the first selected server during recovery. A JavaScript restart recovers that backup when local or session storage still holds it. Events remain only in memory if every store rejects the write.

For early delivery events, pass the recipient and device keys from the notification along with its event proof. The plugin fills missing keys from a compatible cached registration on the selected server. Without any identity fields it cannot distinguish accounts from the proof alone.

Delivery stops after **five failed attempts per event**, including transport failures. The previous limit was twelve. The plugin preserves the attempt count on upgrade and retires entries already at five or more without sending them again. HTTP 4xx responses retire the event immediately.

Automatic retries normally wait 30 seconds for a later trigger. There is no background timer. A successful badge sync can allow one earlier retry. If that retry also fails, repeated calls to `sync()` respect the delay. When the primary queue write fails, the plugin stores a backup copy for the next JavaScript start. Registration credential writes that fail still last only for the current session.

If a `sync()` response arrives while a later `setBadge()` or `clearBadge()` is still pending, sync finishes without waiting for the native write. It returns `appliedBadge: false` and the count may still be provisional. If the write fails, the next sync fetches the latest server badge and applies it if its revision is newer. Call `sync()` after the rejection to request that update immediately. A sync that starts while the native write is still pending applies a newer server badge if that write then fails.

### Switching servers and downgrading

Pass `serverUrl` explicitly when switching servers. If omitted on `register()`, a previously selected app keeps its server and a new app inherits the currently configured server. Switching alone leaves the old server registration active.

On the same app and server, switching accounts waits for earlier registration requests from other accounts and for sign-out to finish. If an earlier registration succeeds during the switch, the plugin keeps its keys in memory so the next registration or sign-out can deactivate that account on this installation. Refreshes for the same account can still overlap. Registration requests abort after 15 seconds, and a switch or sign-out stops waiting after that same bound. A late success for a released account is deactivated and cannot restore the superseded session. Another app or server can register independently.

Before leaving a server where you no longer want pushes, use the current plugin while online and with storage available.

1. Select the exact app and server with `await CapgoNotifications.configure({ appId, serverUrl })`. Pause new registration calls for that account.
2. Run `await CapgoNotifications.unregister()` on that server. Leave `dropToken` off when another registration needs the shared native token. Sign-out waits up to 15 seconds for dispatched registration requests for that app and origin. An explicit token removal still runs after reconfiguration or repeated sign-out unless a new registration has started.
3. Verify that the server accepted `POST /notifications/register` with `active: false` and `consent: false` for the intended account and installation. A resolved call alone cannot confirm deactivation if cached credentials were missing. If the request failed or was skipped, stay on this version, restore that account's registration on the same origin with a valid identity proof, then repeat and verify sign-out. Local credentials are cleared even on failure.

**Before downgrading**, repeat this procedure for every active alternate origin on each affected device. Return to the original server and configure it explicitly before installing the older version. Older versions only read the original app keys. They cannot manage alternate registrations or replay their queues. Do not copy credentials between origins or downgrade with unverified alternate registrations.

## Silent Update Checks

When Capgo sends a silent notification with `capgoAction=update_check`, the native plugin calls the native update pipeline of `@capgo/capacitor-updater` (`triggerUpdateCheck`, updater 8.52 or newer, or 7.53 or newer on Capacitor 7). No JavaScript runs: the update works while the WebView is suspended or a preview bundle is loaded. The updater downloads the bundle for the device's own channel and installs it with its own `autoUpdate` / `directUpdate` policy. The outcome is added to the payload as `capgoNativeUpdateCheck` (`queued`, `already_running`, `unavailable`, `preview_session`, `failed`).

With an older updater the native call reports `unsupported` and the JavaScript layer falls back to `getLatest` + `download` + `next`/`set`.

Limits:

- iOS background pushes are best-effort and can be throttled by the OS.
- Android delivers the push to a killed app without starting an Activity, so no Capacitor bridge exists. Pass the messaging service as context (`CapgoNotificationsPlugin.sendRemoteMessage(this, message)`, done by the bundled service) and the plugin starts the updater's `HeadlessUpdateWorker`: it downloads the bundle and makes it current for the next launch. Updaters without this worker apply the update at the next launch instead.

## Versioning

The major version follows the Capacitor major it targets: `9.x.y` supports Capacitor 9 (`8.x.y` supports Capacitor 8, `7.x.y` supports Capacitor 7).

Capacitor 7 releases use the npm tag `lts-v7`. They come from the `notifications-v7` branch, which receives the plugin changes of each release of the current major. The minor and patch numbers normally match: `9.2.0` is also published as `7.2.0`. When that version is not newer than the last Capacitor 7 release, the next patch is used instead. Documentation changes ship with the next plugin release. Editing the README alone does not publish either version.
