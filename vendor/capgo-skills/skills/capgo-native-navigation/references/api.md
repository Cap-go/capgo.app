# API: methods, events, helpers

Package `@capgo/capacitor-native-navigation`, plugin id `NativeNavigation`. Everything below is from `src/definitions.ts` and `src/index.ts` of v9.1.0. Option shapes are in [options.md](options.md).

```typescript
import {
  NativeNavigation,
  beginZoomTransition,
  finishZoomTransition,
  getNativeNavigationRect,
  defineNativeNavigationElements,
} from '@capgo/capacitor-native-navigation';
```

## Methods

| Method | Returns | Notes |
|--------|---------|-------|
| `configure(options?: NativeNavigationConfigureOptions)` | `Promise<{ insets }>` | Global host settings. `enabled: false` turns the chrome host off (use `hidden` for overlays instead). `animationDuration` sets the default transition duration in ms (native default 350). Omitting `verticalBarBehavior` keeps the current Duo preference. |
| `setNavbar(options: NativeNavigationNavbarOptions)` | `Promise<{ insets }>` | Render or update the navbar. Full state per call on iOS/Android. |
| `setTabbar(options: NativeNavigationTabbarOptions)` | `Promise<{ insets }>` | Render or update the tab bar. Full state per call; `tabs` omitted clears the bar. |
| `reportNavbarScroll({ offsetY, deltaY })` | `Promise<void>` | CSS px. Only for scroll roots not already bound (`window`, `#app`, `[data-cap-native-navigation-scroll]`). Also feeds pull-to-refresh top detection for custom roots. |
| `setPullToRefresh({ enabled, tintColor?, backgroundColor? })` | `Promise<void>` | Since 8.11.0. Off by default; `false` restores the original view setup. iOS: system activity indicator below the navbar with a haptic. Android: wraps the WebView in `SwipeRefreshLayout`; `backgroundColor` is Android only. No-op on web. |
| `endPullToRefresh()` | `Promise<void>` | Since 8.11.0. Stops the spinner. |
| `beginTransition(options?)` | `Promise<NativeNavigationTransitionResult>` | Snapshots the WebView, puts the snapshot above it, sets the live WebView almost transparent, fires `transitionStart`. Lands any running transition first. `id` defaults to a generated `transition-<ms>`, `direction` to `forward`. |
| `finishTransition(options?)` | `Promise<NativeNavigationTransitionResult>` | Animates from the snapshot to the live WebView, fires `transitionEnd`. `direction` defaults to the active one. |
| `getPluginVersion()` | `Promise<{ version }>` | `'web'` on web. |
| `addListener(event, fn)` | `Promise<PluginListenerHandle>` | See events. Call `handle.remove()` on teardown. |

`NativeNavigationInsetsResult` = `{ insets: NativeNavigationInsets }` (fields in [platform-behavior.md](platform-behavior.md)).

`NativeNavigationTransitionResult` = `{ id: string; direction: NativeNavigationTransitionDirection; duration: number }` (duration in ms).

## Events

| Event | Payload | Fired when |
|-------|---------|-----------|
| `navbarBack` | `{ source: 'navbar' }` | User taps the native back / close control. Not fired by the Android system back button. |
| `navbarItemTap` | `{ id: string; title?: string; placement: 'left' \| 'right' }` | User taps a `leftItems` / `rightItems` button. |
| `navbarSearch` | `{ text: string; reason: 'input' \| 'submit' \| 'cancel' }` | Search field changes (since 8.14.0). `submit` from the search key, `cancel` from the platform cancel action. |
| `navbarSegmentSelect` | `{ groupId: string; id: string; index: number }` | User selects an item in a segment row (since 8.13.0). Selection moves natively. |
| `tabSelect` | `{ id: string; index: number; title?: string }` | User selects a tab (also on drag-to-select release). |
| `safeAreaChanged` | `{ insets: NativeNavigationInsets }` | Insets change (bars shown/hidden/resized, rotation, rail, fold). |
| `verticalBarChanged` | `{ edge: 'leading' \| 'trailing' \| null; active: boolean }` | iPhone Duo rail appears, disappears, or changes edge (since 8.14.0). `active` = system tab bar is a vertical rail. |
| `hingeChanged` | `{ hinge: { angle: number; status: 'unknown' \| 'closed' \| 'partiallyOpen' \| 'fullyOpen' } \| null }` | iPhone Duo hinge changes; `null` when updates stop (since 8.14.0). `angle` in radians; prefer `status`. |
| `transitionStart` | `{ id; direction; duration }` | `beginTransition` ran. |
| `transitionEnd` | `{ id; direction; duration }` | `finishTransition` ran. |
| `pullToRefresh` | none | User pulled to refresh. Spinner stays until `endPullToRefresh()`. |

On web, `safeAreaChanged`, `navbarSearch`, `transitionStart` and `transitionEnd` are also dispatched as `window` `CustomEvent`s named `capNativeNavigation:<event>` with the payload in `detail`.

## Event handling pattern

```typescript
const handles = await Promise.all([
  NativeNavigation.addListener('tabSelect', ({ id }) => router.push(`/${id}`)),
  NativeNavigation.addListener('navbarBack', () => goBack()),
  NativeNavigation.addListener('navbarItemTap', ({ id }) => actions[id]?.()),
  NativeNavigation.addListener('safeAreaChanged', ({ insets }) => layout.update(insets)),
]);
// teardown (HMR, unmount)
handles.forEach((h) => h.remove());
```

Android system back (not covered by the plugin):

```typescript
import { App } from '@capacitor/app';
App.addListener('backButton', ({ canGoBack }) => (canGoBack ? goBack() : App.exitApp()));
```

## Zoom helpers

```typescript
getNativeNavigationRect(target: Element | DOMRect | NativeNavigationRect): NativeNavigationRect
beginZoomTransition(target, options?: Omit<BeginOptions, 'direction' | 'sourceRect'>)
finishZoomTransition(target?, options?: Omit<FinishOptions, 'direction' | 'targetRect'>)
```

`beginZoomTransition` calls `beginTransition({ ...options, direction: 'zoom', sourceRect })` measured with `getBoundingClientRect()`. `finishZoomTransition` calls `finishTransition({ ...options, direction: 'zoom', targetRect })`.

```typescript
const card = document.querySelector('[data-photo-card]');
if (card) {
  const t = await beginZoomTransition(card, { cornerRadius: 18 });
  try {
    await router.push('/photo/42');
  } finally {
    // Always finish: the live WebView stays nearly transparent until this runs.
    // If navigation rejected, the hero is absent and the zoom lands without a target rect.
    await finishZoomTransition(document.querySelector('[data-photo-hero]') ?? undefined, { id: t.id, cornerRadius: 18 });
  }
}
```

## Search field

```typescript
let query = '';
const renderNavbar = () =>
  NativeNavigation.setNavbar({
    title: 'Settings',
    large: true,
    search: { placeholder: 'Search', text: query, hidesWhenCollapsed: true },
  });

await NativeNavigation.addListener('navbarSearch', async ({ text, reason }) => {
  query = reason === 'cancel' ? '' : text;
  await renderNavbar();
});
await renderNavbar();
```

Send the latest `text` back on every `setNavbar`. While focused, an unchanged `text` is left alone. Native: omitting `search` removes the field. Web keeps the previous `search`, so pass `search: { hidden: true }` to clear it everywhere.

## Segment rows

```typescript
const selection = { scope: 'account', section: 'general' };
const renderNavbar = () =>
  NativeNavigation.setNavbar({
    title: 'Settings',
    segments: [
      { id: 'scope', selectedId: selection.scope,
        items: [{ id: 'account', title: 'Account' }, { id: 'organization', title: 'Organization' }] },
      { id: 'section', style: 'scroll', selectedId: selection.section, items: sectionItems(selection.scope) },
    ],
  });

await NativeNavigation.addListener('navbarSegmentSelect', async ({ groupId, id }) => {
  if (groupId === 'scope') { selection.scope = id; selection.section = 'general'; }
  else selection.section = id;
  await renderNavbar();
});
```

Store selected ids and pass them on every later `setNavbar`. To reject a selection, send the previous `selectedId`. `segments: []` removes the rows.

## Scroll-driven chrome

```typescript
await NativeNavigation.setNavbar({ title: 'Feed', scrollBehavior: 'both', scrollThreshold: 8, resetScrollCollapsed: true });
await NativeNavigation.setTabbar({ ...tabbar, minimizeBehavior: 'onScrollDown' });
```

```html
<div class="list" data-cap-native-navigation-scroll>...</div>
```

Marked elements are rescanned on each `setNavbar`. For other containers:

```typescript
let last = 0;
el.addEventListener('scroll', () => {
  const y = el.scrollTop;
  NativeNavigation.reportNavbarScroll({ offsetY: y, deltaY: y - last });
  last = y;
}, { passive: true });
```

## Tab styling

```typescript
await NativeNavigation.setTabbar({
  selectedId: 'home',
  labelVisibilityMode: 'selected',
  indicatorColor: '#0A84FF',
  rippleColor: '#330A84FF',
  badgeBackgroundColor: '#FF3B30',
  badgeTextColor: '#FFFFFF',
  colors: { dynamic: true, tint: '#0A84FF', inactiveTint: '#8E8E93' },
  tabs: [
    { id: 'home', title: 'Home', badge: 3,
      icon: { ios: { sfSymbol: 'house' }, android: { resource: 'ic_home' } },
      selectedIcon: { ios: { sfSymbol: 'house.fill' }, android: { resource: 'ic_home_filled' } } },
    { id: 'search', title: 'Search', role: 'search', icon: { ios: { sfSymbol: 'magnifyingglass' } } },
  ],
  style: { shape: 'floating', alignment: 'center', placement: 'auto' },
});
```

A `search` / `prominent` role tab must be last; only one detached trailing role is used (last wins). Curve bars ignore `role` and use the center action:

```typescript
await NativeNavigation.setTabbar({
  ...tabbar,
  style: { shape: 'curve', centerItemId: 'camera', centerButtonDiameter: 56, centerButtonColor: '#0A84FF' },
});
```

## Web components

```typescript
defineNativeNavigationElements(); // no-op without customElements
```

```html
<cap-native-navigation-provider enabled="true" content-inset-mode="css"></cap-native-navigation-provider>
<cap-native-navbar title="Settings" large search='{"placeholder":"Search","hidesWhenCollapsed":true}'></cap-native-navbar>
<cap-native-tabbar
  selected-id="home"
  tabs='[{"id":"home","title":"Home","icon":{"ios":{"sfSymbol":"house.fill"}}}]'
  tabbar-style='{"shape":"floating","alignment":"center","placement":"auto"}'
></cap-native-tabbar>
```

Each element calls `configure` / `setNavbar` / `setTabbar` on connect and on every observed attribute change. Object/array values are JSON attributes (invalid JSON falls back to the default).

| Element | Attributes |
|---------|-----------|
| `cap-native-navigation-provider` | `enabled` (default true), `platform-style` (default `auto`), `content-inset-mode` (default `css`), `animation-duration`, `colors`, `glass`, `vertical-bar-behavior` |
| `cap-native-navbar` | `hidden`, `title`, `subtitle`, `large`, `transparent`, `blur-effect`, `back-button` (visible), `back-title`, `back-role`, `back-display`, `back-supplements`, `vertical-bar-compression`, `left-items`, `right-items`, `colors`, `glass`, `animated`, `scroll-behavior`, `scroll-threshold`, `search` |
| `cap-native-tabbar` | `hidden`, `tabs`, `selected-id`, `labels` (default true), `label-visibility-mode`, `icons` (default true), `colors`, `glass`, `blur-effect`, `disable-indicator`, `indicator-color`, `ripple-color`, `badge-background-color`, `badge-text-color`, `experimental-baked-tint-colors`, `animated`, `layout-direction`, `tabbar-style` |

Booleans: present / `""` / `true` / `1` = true. The elements do not expose `segments`, `edgeBlur`, `minimizeBehavior`, `dragToSelect`, `haptics` or `resetScrollCollapsed`; use the JS API for those.
