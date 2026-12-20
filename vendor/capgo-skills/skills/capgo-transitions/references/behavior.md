# Behavior and Internals

Verified against the 9.0.1 source. Load when navigation animates in the wrong direction, swipe-back misbehaves, or accessibility settings matter.

## How a router navigation is processed

1. Router mutates the outlet's children. The outlet's MutationObserver collects added and removed elements.
2. If the current page was removed and a new one added, the outlet re-inserts the old page before the new one so it can animate out.
3. Removed elements that are older stack entries are dropped from the controller stack.
4. Each added element (except one the outlet itself appended) gets `position:absolute; inset 0; 100%` and is navigated to.
5. After the animation the entering page gets `position: relative`, the leaving page `display: none; visibility: hidden` (kept in DOM). Then cache limits apply.

The first child present when the outlet connects becomes the initial page with no animation.

## Direction resolution (per added page)

1. `page.dataset.direction`, else outlet `data-direction` (set by `setDirection` / `setNavigation`). The outlet clears its own data attributes after reading.
2. Otherwise: current URL equals an earlier URL in the outlet's history list => `back`.
3. Current URL equals the last URL => `none`.
4. A `popstate` happened since the last navigation => `back` (or `forward` if the Navigation API / `history.state` index (`idx`, `position`, `index` keys) increased).
5. History index decreased => `back`; equal => `none`.
6. Else `forward`.

Navigation action: `page.dataset.navigationAction` or outlet `data-navigation-action`; otherwise `root`/`back` follow the direction, and `forward`/`none` push.

Stack effects in the controller:
- `forward`: push.
- `back`: pop the leaving page and the stale cached destination (removing the stale element if the router created a new one), push the new element.
- `none`: replace the top entry (removing the old element if different).
- `root`: stack becomes only the new page.

## Animations

- iOS forward: entering page slides from `99.5%` to `0` with a leading-edge shadow; leaving page moves to `-33%` and its content dims to opacity 0.8. Back is the reverse. Root: entering fades in, leaving fades out in at most 240ms.
- Header/footer elements of both pages are counter-translated (pinned). Toolbar items fade and slide.
- RTL documents (`dir="rtl"`) mirror offsets and the swipe edge.
- Android forward: entering rises from `translateY(40px)` with fade; back: leaving drops 40px and fades; root: entering rises, leaving fades.
- `none`: instant, no animation objects.
- `will-change` and `backface-visibility` hints are removed after each transition.
- A navigation started during another cancels the running animations; the superseded one does not clean up the newer transition.

## Swipe-back gesture

Enabled when `swipe-gesture` is `true`, or `auto` and `Capacitor.isNativePlatform()` and `Capacitor.getPlatform() === 'ios'`. Requires `PointerEvent`.

Start conditions:
- Not animating, no pending page, and a back destination exists (stack length > 1 and the outlet recorded at least one forward navigation since the last root reset).
- Primary pointer; for mouse, left button only.
- Pointer starts within 50px of the leading edge (left in LTR, right in RTL) and inside the outlet vertically.
- Target is not inside `a, button, input, textarea, select, option, [contenteditable="true"], [data-swipe-gesture-ignore], [data-swipe-back-ignore]`, and no ancestor is a horizontally scrollable element already scrolled (`scrollLeft > 0`).

Tracking:
- Vertical movement over 12px that dominates before dragging starts cancels the gesture (lets the page scroll).
- Drag starts after 10px horizontal; moving back past -10px cancels.
- Progress = deltaX / outlet width, applied once per animation frame; text selection is suppressed during the drag.

Release:
- Commit when velocity over the last ~100ms is > 0.2 px/ms toward back, or the drag passed half the width (and velocity is not negative).
- Remaining distance is animated at the release speed (minimum 0.5 px/ms, maximum 540ms). Cancel springs back.
- On commit with `window.history.length > 1`, the outlet sets direction `back`, calls `window.history.back()`, and the next router-rendered page is shown with duration 0 (no second animation). Without history, the controller commits the stack itself.

Consequences:
- The previous page must still be in the DOM (default `keep-in-dom`), because the gesture animates the cached element.
- The router must react to `popstate` (all mainstream routers in History mode do). Hash routers also work since `history.back()` fires `popstate`.
- After `setNavigation('root', ...)` or `setRoot`, swipe-back is disabled until the next forward navigation.

## Reduced motion

`respectReducedMotion` (default `true`) checks `matchMedia('(prefers-reduced-motion: reduce)')` at each navigation. When it matches and the direction is not `none` and duration > 0, push/pop/root become a crossfade of at most 200ms with `cubic-bezier(0.23, 1, 0.32, 1)`, and the View Transitions path is skipped. The interactive swipe still follows the finger. With `respectReducedMotion: false`, the View Transitions path also ignores reduced motion (`data-cap-full-motion` on `<html>`).

On device, the media query reflects iOS "Reduce Motion" in WKWebView. For Android "Remove animations", confirm on the target WebView that the media query reports `reduce`.

## Focus management

`manageFocus` (default `true`): if focus was inside the leaving page or nowhere (`body`), after the transition focus moves to the entering page (adds `tabindex="-1"` when missing, `preventScroll`). On back navigation to a cached page, the previously focused control in that page is restored. Focus that moved elsewhere during the transition (dialog, autofocus) is left alone.

## View Transitions API (optional)

Enable with `outlet.getController().configure({ useViewTransitions: true })` (adapters' `initTransitions` does not reach outlets). Used only when `document.startViewTransition` exists. The controller injects `VIEW_TRANSITIONS_CSS` once (slide/fade keyframes keyed on `html[data-transition-direction]`, 0.4s with the iOS curve, header 0.3s), assigns `view-transition-name` `cap-header`/`cap-content`/`cap-footer` to the leaving page parts, then moves them to the entering page parts inside the `startViewTransition` update callback. A per-navigation `useViewTransitions: false` in `TransitionConfig` opts out. Do not combine with a router's own View Transitions integration.

## Pairing with `@capgo/native-navigation`

From the package README: configure native chrome with `NativeNavigation.configure({ contentInsetMode: 'css' })` and `setNavbar(...)`, render pages with `<cap-content slot="content" fullscreen>` and no `<cap-header>`, pad with `--cap-native-navigation-top` / `--cap-native-navigation-bottom`, and drive both from the same router actions (`setDirection('forward')` + `router.push(...)` + `setNavbar({ backButton: { visible: true } })`; native `navbarBack` listener => `setDirection('back')` + `router.back()`; reset flows => `setNavigation('root', 'forward')` + `router.replace(...)`). Details belong to the `capgo-native-navigation` skill.
