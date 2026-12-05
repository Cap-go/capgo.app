# Options and types

All option interfaces and type aliases from `src/definitions.ts` (v9.1.0). Sizes are native points (iOS) / dp (Android). Colors are hex strings `#RRGGBB` or `#AARRGGBB`.

## NativeNavigationConfigureOptions (`configure`)

| Field | Type | Notes |
|-------|------|-------|
| `enabled` | `boolean` | Enable/disable the native chrome host (native default `true`). |
| `platformStyle` | `'auto' \| 'ios' \| 'android'` | Style preference; `auto` = current platform. |
| `contentInsetMode` | `'css' \| 'none'` | `css` writes CSS variables on `document.documentElement`. |
| `animationDuration` | `number` | Default transition duration in ms (default 350). |
| `colors` | `NativeNavigationColors` | Shared color hints. |
| `glass` | `NativeNavigationGlassOptions` | Shared glass defaults. |
| `verticalBarBehavior` | `'automatic' \| 'disabled'` | iPhone Duo rail, iOS 27.1+, since 8.14.0. Starts `automatic`; omitting it later keeps the current value. |

## NativeNavigationColors

| Field | Notes |
|-------|-------|
| `dynamic` | Android 12+: derive unspecified colors from Material You. Explicit fields win. |
| `tint` | Active buttons/items. |
| `inactiveTint` | Inactive tabs. Ignored on iOS 26+ unless `experimentalBakedTintColors`. |
| `background` | Ignored on iOS 26+ (keeps Liquid Glass). Alpha honored on Android. Floating tab bars without `liquidGlass` still apply `glass.surfaceAlpha`. |
| `foreground` | Title/label text where supported. |
| `badgeBackground`, `badgeText` | Tab badge colors. |
| `indicator` | Android active tab indicator. |
| `ripple` | Android tab press ripple. |

## NativeNavigationGlassOptions

| Field | Type | Notes |
|-------|------|-------|
| `effect` | `'none' \| 'liquidGlass'` | iOS: platform Liquid Glass. Android: translucent tint, no live blur. |
| `blurRadius` | `number` | Default 18. Currently unused (Android draws no live blur). |
| `surfaceAlpha` | `number` | Tint alpha multiplier, default 0.62. Ignored on Android 11 and older (solid bars). |

## NativeNavigationNavbarOptions (`setNavbar`)

| Field | Type | Notes |
|-------|------|-------|
| `hidden` | `boolean` | Hide the navbar (immediate on iOS/Android). Use while a web overlay is open; resend the same options with `hidden: false`. |
| `title`, `subtitle` | `string` | Subtitle where supported. |
| `large` | `boolean` | Large title. Android grows the bar by 52dp with the title in its own row. Send `large: false` with the same title to collapse (animated on Android). |
| `transparent` | `boolean` | Transparent / scroll-edge style. |
| `blurEffect` | `NativeNavigationBlurEffect` | iOS material when glass unavailable; default `systemChromeMaterial` for transparent bars. |
| `glass` | `NativeNavigationGlassOptions` | Overrides `configure({ glass })`. |
| `edgeBlur` | `boolean` | Progressive CSS `backdrop-filter` blur below the navbar. Default `true` on iOS 26+, else `false`. Not drawn on Android 11 and older. |
| `backButton` | `NativeNavigationBackButton` | See below. |
| `verticalBarCompression` | `'automatic' \| 'preferItems' \| 'preferTabs'` | Duo rail, iOS 27.1+, since 8.14.0. |
| `leftItems`, `rightItems` | `NativeNavigationBarButton[]` | Android without a visible back button: first left item with an Android-resolvable icon goes in the leading navigation slot; others in the toolbar menu. |
| `search` | `NativeNavigationNavbarSearch` | Since 8.14.0. Adds 52pt/52dp to the bar and top inset while visible. |
| `segments` | `NativeNavigationNavbarSegmentGroup[]` | Since 8.13.0. Each row adds 44pt (iOS) / 48dp (Android) to bar and insets. `[]` removes. |
| `colors` | `NativeNavigationColors` | |
| `animated` | `boolean` | Animate title/item changes while visible. Not used for `hidden`. |
| `scrollBehavior` | `'none' \| 'hideOnScrollDown' \| 'revealOnScrollUp' \| 'both'` | Default `none`. Binds `window`, `#app`, `[data-cap-native-navigation-scroll]`. |
| `scrollThreshold` | `number` | Min scroll delta in CSS px, default 8. |
| `resetScrollCollapsed` | `boolean` | Clear scroll-collapsed state before applying. Use on route changes. |

### NativeNavigationBackButton

| Field | Type | Notes |
|-------|------|-------|
| `visible` | `boolean` | Show the back control. |
| `title` | `string` | Text or accessibility label. Without `display`, a non-empty title (including default `Back`) is drawn as text. |
| `role` | `'back' \| 'close'` | Since 8.14.0. Chevron (default) or xmark; Android back arrow or close icon. |
| `display` | `'icon' \| 'title'` | Since 8.14.0. `icon` can join the Duo rail. Default: `close` or empty title = icon, otherwise text. |
| `supplements` | `boolean` | Since 8.14.0. Keep `leftItems` beside the back button. Android shows `leftItems` with a visible back only when `true`. Default `false`. |

### NativeNavigationBarButton

| Field | Type | Notes |
|-------|------|-------|
| `id` | `string` | Required; returned in `navbarItemTap`. |
| `title` | `string` | Visible label. |
| `accessibilityLabel` | `string` | Defaults to `title`, then `id`. Set for icon-only buttons. |
| `icon` | `NativeNavigationIcon` | |
| `enabled` | `boolean` | Default `true`. |
| `dock` | `'shared' \| 'detached' \| 'prominent'` | Since 8.14.0. `detached` draws alone (iOS 26+); `prominent` pins past overflow/search (e.g. Done). Android keeps all in the toolbar menu. |
| `group` | `string` | Since 8.14.0. Same group collapses into one control (iOS 16+). Ignored for detached/prominent. |
| `axis` | `'automatic' \| 'horizontal' \| 'vertical'` | Since 8.14.0. Duo rail axis, iOS 27.1+. |

### NativeNavigationNavbarSearch

| Field | Type | Notes |
|-------|------|-------|
| `hidden` | `boolean` | `true` shows no field. |
| `placeholder` | `string` | Default `Search`. |
| `text` | `string` | Query to show; native edits kept while focused until this value changes. |
| `enabled` | `boolean` | Default `true`. |
| `placement` | `'stacked' \| 'button'` | `button` = detached button on the Duo rail on iOS 26+; elsewhere stacked. |
| `hidesWhenCollapsed` | `boolean` | Hide once a large title collapses. Default `true` when `large`, else `false`. Does not hide the rail button. |

### NativeNavigationNavbarSegmentGroup / Item

Group: `id: string` (required, returned as `groupId`), `items: NativeNavigationNavbarSegmentItem[]` (required), `selectedId?: string` (none selected when omitted), `style?: 'auto' | 'segmented' | 'scroll'` (default `auto`: `segmented` up to 4 items, else `scroll`).

Item: `id: string` (required), `title?`, `icon?: NativeNavigationIcon`, `accessibilityLabel?` (defaults to `title`), `enabled?` (default `true`).

iOS renders `UISegmentedControl` / glass pills; Android renders Material segmented buttons and filter chips.

## NativeNavigationTabbarOptions (`setTabbar`)

| Field | Type | Notes |
|-------|------|-------|
| `hidden` | `boolean` | Hide. With `animated: true` plus the same `tabs` and `selectedId`, soft-hides and stays mounted. |
| `tabs` | `NativeNavigationTab[]` | Omitting clears the bar. |
| `selectedId` | `string` | Selected tab id. |
| `labels` | `boolean` | Default `true`. |
| `labelVisibilityMode` | `'auto' \| 'selected' \| 'labeled' \| 'unlabeled'` | Overrides `labels`. |
| `icons` | `boolean` | Default `true`. |
| `colors` | `NativeNavigationColors` | |
| `blurEffect` | `NativeNavigationBlurEffect` | iOS material when glass unavailable. |
| `glass` | `NativeNavigationGlassOptions` | Android 12+ floating bars default to `liquidGlass` when omitted; `{ effect: 'none' }` for flat fill. |
| `experimentalBakedTintColors` | `boolean` | iOS 26 tint workaround (baked images); may affect badges/icon size. Default off. |
| `disableTransparentOnScrollEdge` | `boolean` | Keep iOS scroll-edge appearance opaque. Default `false`. |
| `layoutDirection` | `'ltr' \| 'rtl'` | Since 8.12.0. For RTL app language on a non-RTL device. |
| `disableIndicator` | `boolean` | Android: no active indicator. |
| `indicatorColor`, `rippleColor` | `string` | Android; same as `colors.indicator` / `colors.ripple`. Ripple bounded to the selection capsule, defaults to theme `colorControlHighlight`. |
| `badgeBackgroundColor`, `badgeTextColor` | `string` | Same as `colors.badgeBackground` / `colors.badgeText`. |
| `style` | `NativeNavigationTabbarStyle` | Layout/shape. |
| `minimizeBehavior` | `'never' \| 'onScrollDown'` | Default `never`. Hides labels and shrinks the capsule on scroll down. Ignored for `curve`, when `icons: false`, and for `sidebar`. On iOS 26+ replaces the system bar with the plugin's glass capsule (no drag-to-select). Insets keep the expanded height. |
| `edgeBlur` | `boolean` | Adds fixed `#cap-native-navigation-edge-blur` CSS blur behind the bar. Default `false`, except `true` on iOS 26+ while `minimizeBehavior` replaces the system bar. Skipped on Android 11 and older. |
| `dragToSelect` | `boolean` | Android floating bar drag selection with haptic ticks; iOS 26+ system bars always support it. Ignored for `curve` and `sidebar`. Default `true`. |
| `haptics` | `boolean` | Since 9.1.0. iOS selection haptic on user tab switch (not re-tap or programmatic). Default `true`. |
| `animated` | `boolean` | See [platform-behavior.md](platform-behavior.md#hiding-bars-for-overlays). |

### NativeNavigationTab

| Field | Type | Notes |
|-------|------|-------|
| `id` | `string` | Required; returned in `tabSelect`. |
| `title` | `string` | |
| `icon`, `selectedIcon` | `NativeNavigationIcon` | |
| `badge` | `string \| number` | Numeric on both platforms; text depends on platform. |
| `enabled` | `boolean` | Default `true`. |
| `hidden` | `boolean` | Hide the item; a selected hidden tab may stay visible until another is selected. |
| `role` | `'normal' \| 'search' \| 'prominent'` | Detached trailing circular action on floating bars (iOS 26+ system bar via `UISearchTab`, `prominentTabIdentifier` on iOS 27+; Android floating; custom capsule). Must be last; last one wins. Curve ignores. Default `normal`. |

### NativeNavigationTabbarStyle

| Field | Type | Default / Notes |
|-------|------|-----------------|
| `shape` | `'floating' \| 'curve'` | `floating`: capsule; iOS 26+ uses the system Liquid Glass `UITabBarController` unless a custom capsule is required (custom capsule uses `UIGlassEffect` on iOS 26+, blur material otherwise). `curve`: full-width bar with included center action, always bottom. |
| `height` | `number` | Excludes system bottom inset. Curve: 49 iOS (83 with home indicator), 80 Android. Floating: 64. |
| `horizontalMargin` | `number` | 24 floating, 0 curve. |
| `maxWidth` | `number` | 430 floating; curve uses full width unless set. |
| `bottomGap` | `number` | Gap above safe area: 10 floating, 0 curve. |
| `cornerRadius` | `number` | Capsule radius floating, 0 curve. |
| `centerItemId` | `string` | Curve center tab; default middle tab. |
| `centerButtonDiameter` | `number` | 56. |
| `centerButtonLift` | `number` | Half the diameter. |
| `centerButtonColor` | `string` | Active tint. |
| `centerButtonIconColor` | `string` | White. |
| `alignment` | `'start' \| 'center' \| 'end'` | Since 8.14.0. Floating only, default `center`, follows `layoutDirection`. The iOS 26 system tab bar does not move with alignment; the custom capsule does. |
| `placement` | `'auto' \| 'bottom' \| 'sidebar'` | Since 8.14.0. `auto`: iOS 18+ decides (bottom on compact iPhone, trailing sidebar on iPad / iPhone Duo). `sidebar`: iOS 18+ system sidebar mode (iPad portrait shows a top tab bar with sidebar button; compact iPhone may stay bottom); Android 84dp rail inset 12dp from the trailing edge below the navbar. |

## NativeNavigationIcon

| Field | Notes |
|-------|-------|
| `src` | Cross-platform asset path or URL fallback. |
| `svg` | Inline SVG; supported shapes: `path`, `line`, `polyline`, `polygon`, `circle`, `rect` (Lucide/Feather style). |
| `width`, `height` | Default 24. |
| `template` | Apply native tint; default `true`. |
| `ios.sfSymbol` / `ios.image` / `ios.svg` | SF Symbol name, asset catalog image, iOS-specific SVG. |
| `android.resource` / `android.image` / `android.svg` | Drawable name without `R.drawable.`, bundled image asset, Android-specific SVG. |

## Transition options

`NativeNavigationBeginTransitionOptions`: `id?`, `direction?`, `duration?` (ms), `sourceRect?` (zoom source, viewport coords), `targetRect?`, `cornerRadius?`.

`NativeNavigationFinishTransitionOptions`: `id?`, `direction?`, `duration?`, `sourceRect?` (when no active source was recorded), `targetRect?`, `cornerRadius?`.

`NativeNavigationRect`: `{ x, y, width, height }` in WebView viewport coordinates.

`NativeNavigationTransitionDirection`: `'forward' | 'back' | 'root' | 'tab' | 'zoom' | 'none'`.

## Other type aliases

- `NativeNavigationBlurEffect`: `none`, `systemDefault`, `extraLight`, `light`, `dark`, `regular`, `prominent`, `systemUltraThinMaterial`, `systemThinMaterial`, `systemMaterial`, `systemThickMaterial`, `systemChromeMaterial`, and the `...Light` / `...Dark` variants of the five `system*Material` values.
- `NativeNavigationVerticalBarEdge`: `'leading' | 'trailing'` (or `null` when no rail).
- `NativeNavigationReservedRegion`: `{ kind: 'division' | 'occlusion'; x; y; width; height; active: boolean }`.
- `NativeNavigationHinge`: `{ angle: number /* radians */; status: 'unknown' | 'closed' | 'partiallyOpen' | 'fullyOpen' }`.
- `NativeNavigationNavbarScrollEvent`: `{ offsetY: number; deltaY: number }` (CSS px).
- `NativeNavigationPullToRefreshOptions`: `{ enabled: boolean; tintColor?: string; backgroundColor?: string /* Android */ }`.
- `PluginVersionResult`: `{ version: string }`.
