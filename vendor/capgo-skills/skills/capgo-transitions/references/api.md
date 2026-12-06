# API Reference (@capgo/capacitor-transitions 9.0.x)

Verified against the 9.0.1 source (`src/components`, `src/core`, `src/{react,vue,svelte,solid}`).

## Entry points

| Import | Contents |
|--------|----------|
| `@capgo/capacitor-transitions` | Web components (registered on import), `TransitionController`, animation and View Transitions helpers, platform detection, types |
| `@capgo/capacitor-transitions/react` | Framework helpers + React JSX typings for `cap-*` tags |
| `@capgo/capacitor-transitions/vue` | Framework helpers |
| `@capgo/capacitor-transitions/svelte` | Framework helpers + Svelte actions `routerOutlet`, `page` |
| `@capgo/capacitor-transitions/solid` | Framework helpers |

Every adapter subpath imports `../components`, so importing the adapter registers the elements. Peer deps (all optional): `react`/`react-dom` >= 18, `vue` >= 3, `svelte` >= 4, `solid-js` >= 1.

## `<cap-router-outlet>`

Attributes (observed):

| Attribute | Values | Default | Effect |
|-----------|--------|---------|--------|
| `platform` | `ios` \| `android` \| `auto` | `auto` | Animation style; `auto` uses user agent |
| `duration` | ms | platform default | Overrides duration for all navigations of this outlet |
| `keep-in-dom` | `true` \| `false` | `true` | Keep previous pages in DOM; `false` removes pages no longer in the stack (children with `data-keep-in-dom` are kept) |
| `max-cached` | number | `10` | Oldest inactive pages beyond this are removed |
| `swipe-gesture` | `true` \| `false` \| `auto` | `auto` | Edge swipe-back. `auto` = only native iOS Capacitor. Any value other than `false`/`auto` means `true` |

Data attributes (set by helpers, consumed on the next added page): `data-direction`, `data-navigation-action`.

Inline styles applied on connect: `display:block; position:relative; width:100%; height:100%; overflow:hidden; overscroll-behavior-x:contain`.

Methods and properties:

| Member | Description |
|--------|-------------|
| `push(el, config?: TransitionConfig): Promise<void>` | Appends `el` and animates forward |
| `pop(config?): Promise<void>` | Animates back to the previous stacked page. With `keep-in-dom=false`, removes the last child |
| `setRoot(el, config?): Promise<void>` | Appends `el`, clears the stack, removes all old children. Default direction `root` (fade); pass `{ direction: 'forward' }` to slide |
| `setNavigation(action, direction?)` | Sets intent for the next router-driven page. `direction` defaults to `action` |
| `setSwipeGesture(value: boolean \| 'auto')` | Same as setting the attribute; also a `swipeGesture` getter/setter |
| `stackLength: number` (getter) | Pages in the controller stack |
| `canGoBack: boolean` (getter) | Whether swipe-back has a destination |
| `getController(): TransitionController` | This outlet's controller |

## `<cap-page>`

Shadow DOM with `header`, `content` (plus default slot) and `footer` slots. Parts: `::part(header)`, `::part(content)`, `::part(footer)`. CSS variables: `--cap-page-background` (default `Canvas`), `--cap-page-color` (default `CanvasText`). Host is a full-size column flex box with `overflow: hidden` (visible while class `cap-transition-active` is set during a transition).

Observed attributes: `key`, `cache-scroll` (declared; no behavior in 9.0.1).

Events (bubbling `CustomEvent`, `detail: NavigationEvent`): `cap-will-enter`, `cap-did-enter`, `cap-will-leave`, `cap-did-leave`. Also `cap-page-connected` / `cap-page-disconnected` (`detail: { page }`, bubbling, composed).

Methods: `willEnter(e)`, `didEnter(e)`, `willLeave(e)`, `didLeave(e)` (each calls `lifecycle.onX` then dispatches the event), `lifecycle` setter/getter (`TransitionLifecycle`), `isActive`, `headerElement`, `contentElement`, `footerElement`, `saveScrollPosition()`, `restoreScrollPosition({x, y})`.

Caveat: in 9.0.1 nothing in the outlet or controller calls `willEnter`/`didEnter`/`willLeave`/`didLeave`, so the four `cap-*` events fire only if your code calls those methods.

## `<cap-header>` / `<cap-footer>`

Auto-assign `slot="header"` / `slot="footer"` when a direct child of `cap-page` without a slot. Inline `display:block; position:relative; z-index:10`. Attributes: `translucent` (sets `data-translucent`), header only `collapse` (sets `data-collapse`); both are markers for your CSS, no built-in behavior. Getter `height` (offsetHeight).

## `<cap-content>`

Auto-assigns `slot="content"`. Inline `display:block; position:relative; flex:1; overflow:auto; overscroll-behavior:contain; -webkit-overflow-scrolling:touch`.

| Attribute | Effect |
|-----------|--------|
| `fullscreen` | Sets `data-fullscreen="true"` only |
| `scroll-x="false"` | `overflow-x: hidden` |
| `scroll-y="false"` | `overflow-y: hidden` |

Event `cap-scroll` (bubbling, `detail: { x, y }`). Members: `scrollPosition`, `saveScrollPosition()`, `restoreScrollPosition(pos?)`, `scrollToTop(smooth = true)`, `scrollToBottom(smooth = true)`, `scrollToElement(el, smooth = true)`.

Part detection also accepts `[data-cap-header]`, `.cap-header`, `[slot="header"]` (same for content/footer), so plain elements work as parts.

## Framework helpers (react, vue, svelte, solid)

Identical in all four unless noted:

```ts
initTransitions(config?: TransitionGlobalConfig): TransitionController // creates a module-level controller (not used by outlets)
getController(): TransitionController                                   // that module-level controller
getDirection(): TransitionDirection                                     // last value set (default 'forward')
setDirection(direction: TransitionDirection): void                      // sets data-direction on every cap-router-outlet
setNavigation(action: NavigationAction, direction = action): void       // sets data-navigation-action + data-direction on every outlet
createTransitionNavigate(navigate: (to: string) => void): (to: string, direction = 'forward') => void
```

React, Vue, Solid:

```ts
setupRouterOutlet(el, { keepInDom = true, maxCached = 10, platform = 'auto', duration?, swipeGesture? }): void // writes attributes
setupPage(el, { onWillEnter?, onDidEnter?, onWillLeave?, onDidLeave? }): () => void                          // event listeners + cleanup
```

React writes `duration` when defined; Vue/Solid only when truthy.

Svelte:

```ts
routerOutlet(node, options)   // action, same options as setupRouterOutlet; update() re-applies, removes swipe-gesture if omitted
page(node, callbacks)         // action, same callbacks as setupPage; update() swaps callbacks, destroy() removes listeners
navigateWithTransition(navigate, to, direction = 'forward')
```

All adapters re-export types `TransitionGlobalConfig`, `TransitionDirection`, `NavigationEvent`, `SwipeGestureOption`, `NavigationAction` and the class `TransitionController`.

## Core exports (root entry)

Components: `CapRouterOutlet`, `CapPage`, `CapHeader`, `CapContent`, `CapFooter`; `initCapTransitions()` (dynamic import that registers components).

Controller: `TransitionController`, `createTransitionController(config?)` (new instance), `getTransitionController(config?)` (module singleton; reconfigures when `config` passed).

`TransitionController` members: `platform` (resolved), `currentPage`, `stack`, `animating`, `configure(partial)`, `registerLifecycle(pageId, lifecycle)`, `unregisterLifecycle(pageId)`, `createPageState(el, { id?, data? })`, `push(el, config)`, `pop(config)`, `setRoot(el, config)`, `navigate(el, config)`, `beginInteractiveBack(config)`, `stepInteractiveBack(step 0..1)`, `endInteractiveBack(shouldComplete, releaseDuration, commitStack)`, `cancelInteractiveBack()`, `saveScrollPosition(pageId)`, `restoreScrollPosition(pageId)`, `removePage(pageId)`, `clear()`. `push`/`pop`/`setRoot`/`navigate` resolve to `TransitionResult { success, duration, error? }`; `pop` fails with "Cannot pop: no page to go back to" at depth 1.

Animation helpers: `createTransition(options, platform)`, `createIOSTransition`, `createAndroidTransition`, `createNoneTransition`, `createReducedMotionTransition`, `createHeaderTransition`, `createFooterTransition`, `waitForAnimations`, `cancelAnimations`, `resolveEasing`, `detectPlatform`, `getDefaultDuration(platform, direction)`, `getDefaultEasing(platform, direction)`, `prefersReducedMotion()`.

Constants: `IOS_EASING = 'cubic-bezier(0.32, 0.72, 0, 1)'`, `ANDROID_EASING = 'cubic-bezier(0.36, 0.66, 0.04, 1)'`, `IOS_DURATION = 540`, `ANDROID_DURATION = 280`, `REDUCED_MOTION_DURATION = 200`. (Android back uses 200ms and `cubic-bezier(0.47, 0, 0.745, 0.715)` internally.)

View Transitions: `supportsViewTransitions()`, `runViewTransition({ update, direction?, skipAnimation?, ignoreReducedMotion? })`, `setViewTransitionName(el, name)`, `clearViewTransitionName(el)`, `VIEW_TRANSITIONS_CSS`, `injectViewTransitionsCSS()`.

Native detection: `detectNativePlatform(): { platform: 'ios'|'android'|'web'|'unknown', isNative }` (reads `globalThis.Capacitor`), `isNativeSwipeGesturePlatform()` (native and ios).

## Types

```ts
type TransitionDirection = 'forward' | 'back' | 'root' | 'none';
type NavigationAction = 'forward' | 'back' | 'root' | 'none';
type TransitionPlatform = 'ios' | 'android' | 'auto';
type SwipeGestureOption = boolean | 'auto';
type TransitionEasing = 'linear' | 'ease' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'ios' | 'android' | string;

interface TransitionConfig {
  duration?: number; easing?: TransitionEasing; direction?: TransitionDirection;
  navigationAction?: NavigationAction; // default: follows direction; 'none' direction still pushes
  onStart?: () => void; onComplete?: () => void; useViewTransitions?: boolean;
  targets?: TransitionTarget[]; enterKeyframes?: Keyframe[]; leaveKeyframes?: Keyframe[]; // declared, unused in 9.0.1
}

interface TransitionGlobalConfig {
  platform?: TransitionPlatform; duration?: number; easing?: TransitionEasing;
  useViewTransitions?: boolean;          // default false
  detectPlatform?: () => 'ios' | 'android';
  respectReducedMotion?: boolean;        // default true
  manageFocus?: boolean;                 // default true
}

interface NavigationEvent { direction: TransitionDirection; from?: PageState; to: PageState; skipAnimation?: boolean }
interface TransitionLifecycle { onWillEnter?; onDidEnter?; onWillLeave?; onDidLeave? } // (event: NavigationEvent) => void | Promise<void>
interface PageState { id; element; header?; content?; footer?; isActive; scrollPosition?; data? }
```

Also exported: `ResolvedPlatform`, `TransitionTarget`, `NativePlatform`, `NativePlatformInfo`, `AnimationBuilder`, `TransitionAnimationOptions`, `TransitionResult`, `RouterOutletOptions` (`animation` field unused in 9.0.1), `PageOptions`.
