# @capgo/capacitor-pretty-toast API Reference

Source of truth: `src/definitions.ts`, `src/controller.ts`, `src/icons.ts`, `src/web-renderer.ts` and the native code in https://github.com/Cap-go/capacitor-pretty-toast (v9.1.0).

## Import

```ts
import { toast } from '@capgo/capacitor-pretty-toast';
import type {
  ToastConfig, ToastAction, ShowOptions, PromiseMessages, IconSource,
  PrettyToastPlugin, ToastRef,
} from '@capgo/capacitor-pretty-toast';
```

`toast` is a module-level singleton (`ToastRef`, alias of `PrettyToastPlugin`). All methods are synchronous except `promise()`.

## Methods

```ts
show(config: ToastConfig, options?: ShowOptions): string
success(title: string, config?: ToastConfig, options?: ShowOptions): string
error(title: string, config?: ToastConfig, options?: ShowOptions): string
info(title: string, config?: ToastConfig, options?: ShowOptions): string
warning(title: string, config?: ToastConfig, options?: ShowOptions): string
loading(title: string, config?: ToastConfig, options?: ShowOptions): string
update(id: string, partial: ToastConfig): void
promise<T>(promise: Promise<T>, messages: PromiseMessages<T>): Promise<T>
dismiss(id?: string): void
dismissAll(): void
```

### Variants

The `title` argument overrides `config.title`. `config.icon` overrides the preset icon.

| Method | Preset icon symbol | Haptic | Extra default |
|--------|--------------------|--------|---------------|
| `success` | `checkmark.circle.fill` | success | |
| `error` | `xmark.circle.fill` | error | |
| `info` | `info.circle.fill` | none | |
| `warning` | `exclamationmark.triangle.fill` | warning | |
| `loading` | `arrow.triangle.2.circlepath` | none | `autoDismiss: false` |
| `show` | `bell.badge.fill` when no `icon` | from icon | |

### `update(id, partial)`

- Shallow-merges `partial` into the toast (`id` cannot change). Works for the visible toast and for queued ones; unknown ids are ignored.
- On the visible toast it re-renders in place (no new enter animation) and restarts the auto-dismiss timer with the merged `autoDismiss` / `duration`.
- Re-announces only when the announcement text changes; plays a haptic only when the icon kind changes (for example loading -> checkmark).
- Pass `message: ''` to clear a message. Pass a new `icon` and `autoDismiss: true` when turning a loading toast into a result.

### `promise(promise, messages)`

```ts
type PromiseMessages<T> = {
  loading: string | ToastConfig;
  success: string | ((value: T) => string | ToastConfig);
  error: string | ((error: unknown) => string | ToastConfig);
};
```

1. Shows `loading` (string becomes `{ title }`) with `autoDismiss: false` and the loading icon unless given.
2. On resolve: updates the same toast with `success`; defaults `icon: 'checkmark.circle.fill'`, `autoDismiss: true`, `duration: 3000` when not set.
3. On reject: updates with `error`; defaults `icon: 'xmark.circle.fill'`, `autoDismiss: true`, `duration: 3000`.
4. Returns the original promise. A rejection still rejects the returned promise: handle it.

`promise()` does not accept `ShowOptions`; the loading toast queues normally.

### `dismiss(id?)` / `dismissAll()`

- `dismiss()` with no id, or with the visible toast's id: animates the visible toast out. Then `onHide` fires and the next queued toast shows.
- `dismiss(id)` for a queued toast: removes it from the queue silently (no `onShow` / `onHide`).
- `dismissAll()`: empties the queue, then dismisses the visible toast.
- Programmatic dismissal never fires `onAutoDismiss`.

## ToastConfig

| Prop | Type | Default | Behavior |
|------|------|---------|----------|
| `id` | `string` | generated `toast-<n>-<timestamp>` | Stable id; returned by the call |
| `title` | `string` | `''` | Main line; hidden when empty |
| `message` | `string` | `''` | Secondary line; hidden when empty |
| `icon` | `string` | variant preset / `bell.badge.fill` | Symbol name, or raw SVG markup if it starts with `<svg` after trim |
| `iconSource` | `string \| { uri: string }` | | Image URI; always wins over `icon` |
| `duration` | `number` (ms) | `3000` | `<= 0` disables auto-dismiss |
| `autoDismiss` | `boolean` | `true` (`false` for `loading`) | Dismiss after `duration` |
| `enableSwipeDismiss` | `boolean` | `true` | Swipe / flick up dismisses (iOS, Android, web). Native reads it at show time only |
| `accentColor` | `string` | from icon symbol | Action label color, outline on dark backdrops; on web also tints glyph icons |
| `strokeColor` | `string` | sampled | Fixed 2 pt/dp outline; bypasses backdrop sampling |
| `disableBackdropSampling` | `boolean` | `false` | Stop sampling pixels under the pill; outline falls back to a neutral faint color |
| `action` | `ToastAction` | | One button `{ label: string; onPress: () => void }` |
| `accessibilityAnnouncement` | `string` | `` `${title}. ${message}` `` (non-empty parts) | Screen reader text; `''` disables |
| `haptics` | `boolean` | `true` | Success / warning / error notification haptic; no effect on web |
| `onPress` | `() => void` | | Body tap. The toast is dismissed after it runs, even when omitted |
| `onShow` | `() => void` | | When the toast is presented (before native animation completes) |
| `onHide` | `() => void` | | After every dismissal path (timer, swipe, tap, action, `dismiss`, `dismissAll`, `force`) |
| `onAutoDismiss` | `() => void` | | Only when the timer ran out; fires before `onHide` |

### ShowOptions

| Prop | Type | Behavior |
|------|------|----------|
| `force` | `boolean` | If a toast is visible: insert this one at the front of the queue and dismiss the visible one; it appears after the exit animation. If none is visible: shows immediately like a normal call |

## Queue model

- Exactly one toast visible. Calls while one is visible append to a FIFO queue.
- Each queued toast keeps its own config; `update()` can edit it before it shows.
- No max-queue length and no de-duplication: identical calls queue identical toasts. Pass a fixed `id` and use `update()` or `dismiss(id)` to avoid duplicates.

## Icons

Resolution order: `iconSource` > raw SVG `icon` > symbol `icon` > variant preset > `bell.badge.fill`.

### Symbol names

| Substring in name | iOS | Android drawable / tint | Web glyph / color | Haptic |
|-------------------|-----|-------------------------|-------------------|--------|
| `checkmark` | SF Symbol, green | check circle `#4CAF50` | ✓ `#30D158` | success |
| `xmark` | SF Symbol, red | cancel `#F44336` | ✕ `#FF453A` | error |
| `exclamation` | SF Symbol, orange | warning `#FF9800` | ! `#FF9F0A` | warning (iOS needs `exclamationmark`) |
| `info` | SF Symbol, blue | info `#2196F3` | ℹ `#0A84FF` | none |
| `heart` | SF Symbol, pink | favorite `#E91E63` | ♥ `#FF375F` | none |
| `arrow.down` | SF Symbol, blue | arrow down `#2196F3` | ↓ | none |
| `arrow` (other) | SF Symbol, blue | arrow up `#2196F3` | ↑ | none |
| `envelope` / `mail` | SF Symbol, gray | mail `#2196F3` | ✉ white | none |
| `wifi` | SF Symbol, gray | wifi white | ◉ white | none |
| `hand` / `tap` | SF Symbol, gray | touch white | bell | none |
| anything else | SF Symbol by name, gray | bell gray | bell SVG | none |

iOS renders any valid SF Symbol name via `Image(systemName:)`; other platforms only map the substrings above.

### Raw SVG (`icon: '<svg ...>'`)

- Web: parsed with `DOMParser`, rendered at 40x40; markup containing `<script>` or parse errors falls back to a glyph.
- iOS / Android: rasterized in the WebView to a PNG data URL (longest side 128 px) and sent asynchronously; the toast first shows a transparent placeholder, then updates. `xmlns` is added if missing.
- Haptic/color kind comes from the variant preset (for `success()` etc.) or `bell.badge.fill` for `show()`.

### `iconSource`

| Value | Web | iOS / Android |
|-------|-----|---------------|
| `https://...`, `http://...` | `<img>` | Downloaded natively (iOS ATS rules apply to `http`) |
| `data:` URL | `<img>` | Decoded natively |
| `file://...` | `<img>` | Loaded from device file system |
| `/absolute/path` | `<img>` relative to web origin | Treated as device file path |
| `blob:` URL | `<img>` | Converted to a data URL in the WebView first |
| relative path / other schemes | `<img>` | Not loaded (blank icon) |
| `{ uri }` | same as the string | same as the string |

## Colors

| Format | iOS | Android | Web |
|--------|-----|---------|-----|
| `#RRGGBB` | yes | yes | yes |
| `#RGB`, `#RGBA` | yes | no | yes |
| `#RRGGBBAA` | yes (alpha last) | parsed as `#AARRGGBB` | yes |
| `rgb(r,g,b)`, `rgba(r,g,b,a)` (a 0-1) | yes | yes | yes |
| Named colors | white, black, red, green, blue, orange, yellow, gray/grey, pink, purple, clear | Android `Color.parseColor` names | all CSS |

Portable choice: `#RRGGBB` or `rgba()`. Invalid values are ignored (default color used).

## Platform behavior

### iOS (16+)

- Toast lives in a separate pass-through `UIWindow` above the app; touches outside the pill reach the WebView.
- On devices with a top safe area >= 59 pt (Dynamic Island) the pill expands out of the island; otherwise it slides in below the safe area.
- Status bar is hidden while a toast is visible and restored after the collapse.
- Reduce Motion: no morph/slide, plain cross-fade.
- Haptics: `UINotificationFeedbackGenerator` `.success` / `.warning` / `.error`.
- Accessibility: `UIAccessibility.post(.announcement, ...)`.
- Timer pauses while the pill is touched and while the app is inactive (app switcher, call, Control Center, background).

### Android (minSdk 26)

- Overlay view on the activity's decor view; pass-through outside the pill.
- Pill morphs out of the display cutout (centered or corner punch hole); without a cutout it morphs from a 120 dp pseudo-island at top center.
- `FLAG_FULLSCREEN` hides the status bar during the toast; cleared after dismiss.
- Haptics: `HapticFeedbackConstants.CONFIRM` (success) / `REJECT` (warning, error) on Android 11+ only; honors system haptic setting.
- Accessibility: `announceForAccessibility` on the pill (TalkBack).
- Animations follow the system Animator duration scale.
- Timer pauses on touch and while the activity is paused.
- Text sizes: title 15 sp, message 12 sp, action 13 sp.

### Web

- Fixed `div` at `top: calc(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) + 10px)`, centered, `width: min(360px, 100% - 20px)`, black background, 30 px radius, `z-index: 2147483647`.
- Outline: `strokeColor`, else faint white when sampling is disabled, else accent at 20% in dark color scheme, else none.
- Enter 350 ms / exit 200 ms; `prefers-reduced-motion: reduce` uses a 150 ms opacity fade.
- Swipe up past 40 px or a fast upward flick dismisses; downward drag rubber-bands.
- Timer pauses on pointer press, mouse hover, action button press, and `document.hidden`.
- Accessibility: one persistent visually hidden `role="status"` `aria-live="polite"` `aria-atomic="true"` region; identical consecutive messages are re-announced.
- Action button has a 44 px minimum hit target. Icon slot is `aria-hidden`.

## Events

No public `addListener`. Use the per-toast callbacks. Internally the native bridge (`PrettyToast`) emits `toastDismiss` (`{ id, autoDismissed }`), `toastPress` and `toastActionPress`, which the controller maps to `onAutoDismiss` / `onHide`, `onPress`, and `action.onPress`. Do not call `showCurrentToast` / `updateCurrentToast` / `dismissCurrentToast` directly.

## Configuration

None. No `capacitor.config` plugin keys, no Info.plist or AndroidManifest permissions.
