# Platform behavior, insets and the WebView

## How the chrome sits on the WebView

- One full-screen WebView. Native bars are drawn above it; the page scrolls behind them.
- iOS: UIKit `UINavigationBar`, `UISearchBar`, `UITabBar` / `UITabBarController`. The system owns tab interaction, Liquid Glass rendering (iOS 26+), sidebar placement (iOS 18+) and safe areas.
- iOS 26+ system tab bar (floating shape, no `minimizeBehavior: 'onScrollDown'`): the WebView is hosted inside the tab content controller, so it ends above the bar.
- Android: AppCompat `Toolbar`, a text field under it for search, and a native tab surface. `sidebar` placement is a trailing rail; the navbar stays full width.
- Web: no bars. Mirrors CSS variables, search field preview, sidebar insets, floating alignment and events for local development.

## Insets

`NativeNavigationInsets` (returned by `configure`, `setNavbar`, `setTabbar`, and in `safeAreaChanged`):

| Field | Meaning |
|-------|---------|
| `top` | Status bar + navbar + search/segment rows when the navbar is visible and not scroll-collapsed; `0` when hidden. |
| `bottom` | Tab bar + bottom system inset (home indicator / navigation bar) when visible; `0` when hidden. Android sidebar: navigation bar inset only. |
| `left`, `right` | Sidebar rail or iPhone Duo rail thickness on that side, else `0`. |
| `navbarHeight` | Navbar overlap (equals `top`). |
| `tabbarHeight` | Bottom overlap the page must avoid. `0` on the iOS 26+ hosted system tab bar so content is not lifted twice. |
| `systemTabbarHeight` | Nominal bar height (bar + home-indicator padding on iOS) even when `tabbarHeight` is `0`; kept during an animated soft hide. On a Duo rail: rail thickness. |
| `verticalBarEdge` | `'leading' \| 'trailing' \| null`. |
| `reservedRegions` | Fold / occlusion rects in root view points (iOS). Empty when none. |
| `hinge` | Latest hinge sample or `null`. Angle updates arrive via `hingeChanged`. |

Values are CSS px (Android converts from device pixels). They follow the target state, so the page moves once instead of per animation frame.

### CSS variables (`contentInsetMode: 'css'`)

Written on `document.documentElement`:

- `--cap-native-navigation-top`, `--cap-native-navigation-right`, `--cap-native-navigation-bottom`, `--cap-native-navigation-left`
- `--cap-native-navbar-height`, `--cap-native-tabbar-height`, `--cap-native-system-tabbar-height`
- `--cap-native-navigation-vertical-bar-edge` (`leading`, `trailing` or empty)
- `--cap-native-navigation-division-x`, `--cap-native-navigation-division-width` (fold, or `0px`)

While `scrollBehavior` is active, web also toggles the class `cap-native-navbar-scroll-collapsed` on `<html>`.

Declare fallbacks so the first paint before `configure` resolves is stable:

```css
:root {
  --cap-native-navigation-top: 0px;
  --cap-native-navigation-right: 0px;
  --cap-native-navigation-bottom: 0px;
  --cap-native-navigation-left: 0px;
}
.page {
  min-height: 100dvh;
  padding-top: max(env(safe-area-inset-top), var(--cap-native-navigation-top));
  padding-bottom: max(env(safe-area-inset-bottom), var(--cap-native-navigation-bottom));
  padding-inline-start: max(env(safe-area-inset-left), var(--cap-native-navigation-left));
  padding-inline-end: max(env(safe-area-inset-right), var(--cap-native-navigation-right));
}
```

`max()` keeps the status bar clear when a bar is hidden (variable `0`) without adding the system inset twice when it is shown. Use `contentInsetMode: 'none'` only when you apply `insets` yourself from the returned values / `safeAreaChanged`.

## Liquid Glass and backgrounds

| Platform | Behavior |
|----------|----------|
| iOS 26+ | System Liquid Glass bars. `colors.background` ignored; `inactiveTint` ignored unless `experimentalBakedTintColors`. Navbar `edgeBlur` defaults on to match the scroll edge effect. |
| iOS < 26 | Standard UIKit bars; `blurEffect` material (navbar default `systemChromeMaterial` when transparent). Custom floating capsule uses blur material. |
| Android 12+ | `glass.effect: 'liquidGlass'` = translucent tint, no live blur (native sampling of the WebView breaks scrolling). Floating tab bars default to it. Add a CSS `backdrop-filter` element or `edgeBlur` for blur. Tune `colors.background` alpha with `glass.surfaceAlpha`. |
| Android 11 and older | Solid bars, no edge blur. |

Android floating tab bar geometry for a hand-made blur layer: 64px tall, 24px side margins, max 430px wide, 10px above the system navigation bar. It grows with system font scale and the reported insets follow.

## Hiding bars for overlays

Web modals, sheets, dialogs and popovers render inside the WebView, under the bars. Hide each bar the overlay meets; restore with the same full options. Count stacked overlays so an inner dismiss does not restore early. Call hide before present (`ionModalWillPresent`, before `dialog.showModal()`) and restore after dismiss (`ionModalDidDismiss`, dialog `close`).

| Bar | `animated: true` hide | `animated` omitted/false |
|-----|----------------------|--------------------------|
| iOS 26+ system tab bar (not `curve`, no minimize) | `UITabBarController.setTabBarHidden(_:animated:)`; controller and hosted WebView stay; `systemTabbarHeight` kept. | Tears the tab controller down and moves the WebView back to the bridge. |
| Other iOS bars (older iOS, curve, minimize capsule) | Fade in 200ms / out 160ms, stay mounted. | Immediate. |
| Android tab bar | Slide and fade 200ms, then removed from layout; insets drop to `0` immediately. | Immediate. |
| Navbar (both) | Always immediate; `animated` only animates title/button changes. | Immediate. |

Insets update when the call resolves, while the animation still runs. A hidden navbar sets top/navbar height to `0`; scroll-linked changes wait for the next showing `setNavbar`.

## Scroll binding

`scrollBehavior`, tab `minimizeBehavior` and pull-to-refresh listen on `window`, `#app` and `[data-cap-native-navigation-scroll]` elements (rescanned on each `setNavbar`). Pull-to-refresh starts only when that root is at the top. Use `reportNavbarScroll()` for anything else, never for an already-bound root.

## Transitions

- `beginTransition`: snapshot placed above the WebView (zoom: cropped to `sourceRect`), chrome brought to front, live WebView alpha set to 0.01, `transitionStart` fired.
- `finishTransition`: animates snapshot to live WebView, `transitionEnd` fired. A new `beginTransition` lands any running one first.
- Default duration 350ms (`configure({ animationDuration })` or per call `duration`).
- Web: only emits events and returns results; no animation.
- With `@capgo/capacitor-transitions`, let that package animate normal page pushes (`setDirection('forward' | 'back' | 'root')`) and keep native chrome updates in the same router action. Use this plugin's zoom only for shared-element routes, without a web page transition on that navigation.

## Back navigation

- `navbarBack` = tap on the native back/close control only (`source: 'navbar'`).
- Android system back button / predictive back gesture is not handled by the plugin. Wire `@capacitor/app` `backButton` to the same back function.
- The plugin does not add an iOS edge-swipe back gesture.

## iPhone Duo (iOS 27.1+)

- Folded, and open in landscape: status bar and system tab bar form a vertical rail on the camera's physical edge; open portrait stays horizontal. `verticalBarEdge` is semantic (flips with RTL).
- Navbar icon buttons join the rail; the title stays horizontal. A back control needs `display: 'icon'` or `role: 'close'` to sit at the top of the rail. `dock`, `group`, `axis`, `search.placement: 'button'` and `verticalBarCompression` control the rail layout.
- Curve and custom capsules stay on the bottom. Segment rows stay horizontal and clear the rail.
- `configure({ verticalBarBehavior: 'disabled' })` keeps horizontal bars for a screen (video, calculator); it persists until `automatic` is passed.
- Pad content with `--cap-native-navigation-left/right`; split layouts around the fold with `--cap-native-navigation-division-x/width`. Still one WebView.
- Events: `verticalBarChanged`, `hingeChanged`; `safeAreaChanged` carries the edge, `reservedRegions` and `hinge`.

## Web fallback differences

- `configure`, `setNavbar`, `setTabbar` merge into previous state (native replaces). Do not rely on merge.
- Previous `search` is kept when omitted; pass `search: { hidden: true }`.
- `setPullToRefresh` / `endPullToRefresh` are no-ops.
- Inset estimates: navbar 44, tab bar 49 plus extras; no `reservedRegions` or hinge.
- `getPluginVersion()` returns `'web'`.

## Debugging checklist

| Symptom | Cause / fix |
|---------|-------------|
| Content under the navbar | Page not using `--cap-native-navigation-top`, or the real scroll container ignores it. |
| Gap above content equal to status bar | `env(safe-area-inset-top)` added on top of the plugin variable. Use `max()`. |
| Extra gap above the iOS 26 tab bar | Added `--cap-native-system-tabbar-height` to bottom padding; the hosted WebView already ends above the bar. |
| Tabs vanish after hiding/showing | `setTabbar({ hidden: false })` without `tabs`. Spread last options. |
| Wrong tab highlighted after back/deep link | `selectedId` only updated in `tabSelect`. Derive it from the route. |
| Blank page after navigation | `beginTransition` without `finishTransition` (error path). Finish in `finally`. |
| Navbar never hides on scroll | Scroll container not bound. Add `data-cap-native-navigation-scroll` or `reportNavbarScroll()`. |
| Modal under the bars | Overlay is in the WebView; hide bars while it is open. |
| Android bar not blurred | Expected; add CSS `backdrop-filter` / `edgeBlur`. |
