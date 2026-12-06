# @capgo/capacitor-sheets API (v9.x)

Source of truth: `src/core/types.ts`, `src/components/*`, `src/core/sheet-controller.ts`, `src/core/styles.ts`.

## Package exports

| Path | Exports |
|------|---------|
| `@capgo/capacitor-sheets` | Side effect: defines all elements. `initCapSheets()`, `injectCapSheetStyles(document?)`, `CAP_SHEETS_CSS`, `updateThemeColor(color, document?)`, `SheetController`, `applySheetOptions(el, options)`, `getSheetFromElement(el)`, all element classes, all types below |
| `@capgo/capacitor-sheets/react` | `setupSheet`, `presentSheet(id)`, `dismissSheet(id)`, JSX `IntrinsicElements` for every `cap-*` tag, types |
| `@capgo/capacitor-sheets/vue` | `setupSheet`, types |
| `@capgo/capacitor-sheets/angular` | `setupSheet`, types |
| `@capgo/capacitor-sheets/svelte` | `sheet` action, `setupSheet`, `SheetActionOptions`, types |
| `@capgo/capacitor-sheets/solid` | `setupSheet`, Solid JSX `IntrinsicElements`, types |

Every subpath also imports the element definitions, so the root side-effect import is optional when an adapter is imported.

Utility functions:
- `initCapSheets()`: imports the components and injects styles. Equivalent to the side-effect import; styles are also injected automatically when any element connects.
- `injectCapSheetStyles(doc = document)`: adds `<style id="capgo-capacitor-sheets-styles">` once. `CAP_SHEETS_CSS` is the raw string.
- `updateThemeColor(color, doc = document)`: sets `<meta name="theme-color">`; while a sheet dims it, stores the color as the base restored after dismiss.
- `applySheetOptions(el, options)`: writes `SheetOptions` to attributes (what `setupSheet` uses). Does not handle `componentId` or the three animation-settings objects.
- `getSheetFromElement(el)`: returns the `cap-sheet` referenced by `el`'s `for` id, else the closest `cap-sheet` ancestor, else `null`.
- `SheetController`: the engine behind `<cap-sheet>`, available as `sheetEl.controller`. Prefer the element methods; `controller.remeasure()` recalculates detent offsets after a manual layout change.

## `<cap-sheet>` (root)

`display: contents`. Gets an id automatically when none is set. Reflects the `presented` attribute.

### Attributes and `SheetOptions`

| Attribute | Option | Type / values | Default |
|-----------|--------|---------------|---------|
| `id` / `component-id` | `componentId` | string, target of `for` | generated |
| `stack` | `stack` | stack id | closest `cap-sheet-stack` id |
| `default-presented` | `defaultPresented` | boolean | `false` |
| `presented` | `presented` | presence = presented (controlled) | absent |
| `default-active-detent` | `defaultActiveDetent` | integer index | `1` if detents exist, else last |
| `active-detent` | `activeDetent` | integer index (controlled) | - |
| `detents` | `detents` | space/comma separated CSS lengths, or `string[]` | none |
| `sheet-role` | `sheetRole` | `dialog`, `alertdialog`, `status`, any role | `dialog` |
| `content-placement` | `contentPlacement` | `bottom`, `top`, `left`, `right`, `center` | `bottom` |
| `safe-area` | `safeArea` | `auto`, `all`/`true`, `none`/`false`/`off`, or edge list `"bottom left right"` | `auto` |
| `detached` | `detached` | boolean, floating sheet with full rounding | `false` |
| `top-inset` `bottom-inset` `left-inset` `right-inset` | `topInset` ... `rightInset` | CSS length or number (px) | `0em` |
| - | `containerOffset` | `{ top?, bottom?, left?, right? }`, added to the edge insets | - |
| `tracks` | `tracks` | edge(s) that can dismiss: `top`, `bottom`, `left`, `right` | placement (`bottom` for center) |
| `swipe` | `swipe` | pointer/touch/wheel/trackpad travel | `true` |
| `swipe-dismissal` | `swipeDismissal` | allow travel to detent 0 | `true` |
| `swipe-overshoot` | `swipeOvershoot` | rubber band past the ends (max 4em) | `true` |
| `swipe-trap` | `swipeTrap` | `preventDefault` on drag moves | `true` |
| `inert-outside` | `inertOutside` | inert + `aria-hidden` on other `<body>` children; also sets `aria-modal` | `true` |
| `native-edge-swipe-prevention` | `nativeEdgeSwipePrevention` | `preventDefault` pointerdown within max(20px, 4% width) of the view edge | `true` |
| `native-focus-scroll-prevention` | `nativeFocusScrollPrevention` | keyboard offset from `visualViewport`, focus with `preventScroll`, scroll focused field into view | `true` |
| `close-on-outside-click` | `closeOnOutsideClick` | click on view or backdrop dismisses | `true` |
| `close-on-escape` | `closeOnEscape` | Escape dismisses front-most sheet | `true` |
| `focus-trap` | `focusTrap` | Tab cycles inside content | `true` |
| `restore-focus` | `restoreFocus` | refocus the element focused before present | `true` |
| `theme-color-dimming` | `themeColorDimming` | `auto` or `false` | `auto` |
| - | `enteringAnimationSettings` | `SheetAnimationSettings` | `smooth` |
| - | `exitingAnimationSettings` | `SheetAnimationSettings` | `smooth` |
| - | `steppingAnimationSettings` | `SheetAnimationSettings` | `smooth` |

Boolean parsing: attribute absent = default, `""` or `"true"` = true, `"false"` = false.

### Properties and methods

| Member | Description |
|--------|-------------|
| `presented` (get/set) | setter calls `present()` / `dismiss()` |
| `activeDetent` (get/set) | setter calls `stepTo()` |
| `controller` | `SheetController` instance |
| `configure(options: Partial<SheetOptions>)` | merge options without attributes (the only way to set animation settings declaratively) |
| `present({ source?, animation?, detent? })` | resolves after the entrance settles |
| `dismiss({ source?, animation? })` | resolves after exit; restores focus, inert, scroll lock |
| `toggle({ source?, animation? })` | |
| `stepTo(detent, { source?, animation? })` | `0` dismisses (clamped to `1` when `swipe-dismissal="false"`); presents if closed |
| `step('up' \| 'down', { source?, animation? })` | one detent |

### `SheetAnimationSettings`

| Field | Type | Notes |
|-------|------|-------|
| `preset` | `'smooth' \| 'gentle' \| 'snappy'` | default `smooth` |
| `duration` | ms | explicit value wins over preset |
| `easing` | CSS easing string | WAAPI |
| `skip` | `boolean \| 'auto'` | `true` snaps; `auto` fades (180ms) under reduced motion |
| `track` | `SheetTrack` | track for dual-track sheets |
| `contentMove` | boolean | `false` keeps content still while backdrop/outlets animate |

Presets: `smooth` 420ms enter / 300ms exit `cubic-bezier(0.22, 1, 0.36, 1)`; `gentle` 520 / 380 `cubic-bezier(0.16, 1, 0.3, 1)`; `snappy` 260 / 200 `cubic-bezier(0.2, 0, 0, 1)`.

### Gesture behavior

- Drag starts after 6px along the track axis, and only if cross-axis movement is under 1.25x the main delta. Pointer capture is used.
- Release faster than 700 px/s picks the detent ahead in the swipe direction (momentum projected 0.15s); slower releases snap to the nearest. Fast releases shorten the settle down to 180ms.
- Wheel/trackpad: positive delta raises the sheet; a scrollable ancestor of the target inside the content scrolls first. Settles to the nearest detent 120ms after the last wheel event.
- A tap during an animation pauses it on pointerdown and resumes on pointerup.
- `center` placement ignores swipe and wheel.

### Events (all `CustomEvent`, `bubbles: true`, `composed: true`, dispatched on `<cap-sheet>`)

| Event | `detail` | When |
|-------|----------|------|
| `cap-sheet-present` | `SheetTravelEvent` | present starts |
| `cap-sheet-dismiss` | `SheetTravelEvent` | dismiss starts |
| `cap-sheet-presented-change` | `{ presented, source }`, source = `programmatic`, `trigger`, `gesture`, `escape`, `outside` | after enter/exit completes |
| `cap-sheet-active-detent-change` | `{ activeDetent, previousActiveDetent }` | after settle |
| `cap-sheet-travel` | `SheetTravelEvent` | every frame of motion or drag |
| `cap-sheet-travel-status-change` | `{ previousStatus, status }` | status change |
| `cap-sheet-travel-range-change` | `{ offsets: number[] (em), count }` | after remeasure |
| `cap-sheet-drag-start` / `cap-sheet-drag-end` | `SheetTravelEvent` | drag begins / released |

`SheetTravelEvent` = `{ progress: 0..1, activeDetent, offset (em from presented position), status }`. `SheetTravelStatus` = `idle`, `entering`, `exiting`, `dragging`, `settling`.

## Parts

| Element | Attributes | Behavior |
|---------|-----------|----------|
| `cap-sheet-trigger` | `for`, `action` = `present`, `dismiss`, `toggle` (default), `step`; with `step`: `detent` (index) or `direction` = `up` (default) / `down` | `role="button"`, `tabindex=0`, Enter/Space activate. Pressed state `opacity: 0.7` at zero specificity |
| `cap-sheet-portal` | `disabled` | moves children into a `<div data-cap-sheet-portal>` appended to `<body>`, adding `for` to the parts; `disabled` keeps them in place; moves them back on disconnect |
| `cap-sheet-view` | `for`, `content-placement` | fixed full-viewport grid, `pointer-events: none`; carries `role`, `aria-modal`, `aria-labelledby`, `aria-describedby`; padded by safe area + container offset + keyboard offset; `hidden` while dismissed |
| `cap-sheet-backdrop` | `for` | opacity follows progress x `--cap-sheet-backdrop-opacity`; click dismisses |
| `cap-sheet-content` | `for` | the moving surface, `tabindex=-1`, `aria-hidden` while dismissed, `overflow: auto`, `overscroll-behavior: contain`, default width `min(100%, 34em)` |
| `cap-sheet-bleeding-background` | - | marks its parent `data-cap-sheet-bleeds`, extending the surface color 8em beyond the attached edge (no gap during overshoot) |
| `cap-sheet-handle` | `for`, `action` = `step` (default) or `dismiss`, `detent`, `direction` | `role="button"`, `aria-label="Move sheet"` default; click steps; ArrowUp/ArrowDown step |
| `cap-sheet-title` | `for` | id auto-generated; linked as `aria-labelledby` |
| `cap-sheet-description` | `for` | linked as `aria-describedby` |
| `cap-auto-focus-target` | `for`, `hidden-target` | receives focus on present (else `[autofocus]`, else first focusable, else content); `hidden-target` hides it visually |
| `cap-sheet-special-wrapper` / `cap-sheet-special-wrapper-content` | - | `display: contents` composition hooks for detached sheets, cards, lightboxes, custom pages |
| `cap-sheet-stack` | `id` | groups child sheets into a stack (auto id) |
| `cap-sheet-outlet` | `for` | receives `--cap-sheet-progress`, `--cap-sheet-offset`, `data-sheet-status`; JS properties `travelAnimation` and `stackingAnimation` |
| `cap-scroll` | `axis` = `y` (default) / `x` | scroll container, `overscroll-behavior: contain`; emits `cap-scroll` |
| `cap-scroll-content` | - | `min-width/min-height: 100%` wrapper |
| `cap-fixed` | - | `position: fixed`, `z-index: calc(var(--cap-sheet-z-index) + 1)` |
| `cap-island` | `for` | subtree stays interactive while outside is inert; Tab is not trapped inside it |
| `cap-external-overlay` | `for`, `content-getter` (CSS selector) | registers the selected element (or itself) as an island |
| `cap-visually-hidden` | - | screen-reader-only text |

### `cap-scroll` API (`ScrollController`)

- `getProgress()` 0..1, `getDistance()` px, `getAvailableDistance()` px
- `scrollTo({ progress?, distance?, behavior? })`, `scrollBy({ progress?, distance?, behavior? })`; native `scrollTo(x, y)` / `{ top, left }` overloads still work
- Event `cap-scroll`: `detail = { progress, distance, availableDistance }`

### `SheetProgressAnimation` (outlet `travelAnimation` / `stackingAnimation`)

`Record<cssProperty, value>` written with `style.setProperty`, so keys are CSS property names (`transform`, `border-radius`, `--my-var`). Value forms:
- constant `string | number`
- `[start, end]` tweened numerically (unit taken from the strings)
- `({ progress, tween }) => string | number | null`

`travelAnimation` progress = sheet travel 0..1. `stackingAnimation` progress = stack depth / 4 (clamped 0..1).

## Safe area

`auto` protects: bottom placement `bottom left right`; top `top left right`; left `top bottom left`; right `top bottom right`; center all. Each inset = `max(env(safe-area-inset-*), var(--safe-area-inset-*))` (Capacitor SystemBars variables).

## CSS custom properties

Global tokens (override on `:root` or a sheet):
`--cap-sheet-backdrop-color` (`rgb(0 0 0)`), `--cap-sheet-backdrop-opacity` (`0.44`), `--cap-sheet-radius` (`1.5em`), `--cap-sheet-detached-radius`, `--cap-sheet-handle-color` (`rgb(115 115 115)`), `--cap-sheet-surface` (`Canvas`), `--cap-sheet-shadow`, `--cap-sheet-z-index` (`1000`), `--cap-sheet-content-border-radius`, `--cap-sheet-100-lvh-dvh-pct` (`100dvh` when supported).

Set by the runtime: `--cap-sheet-safe-area-{edge}`, `--cap-sheet-applied-safe-area-{edge}`, `--cap-sheet-container-offset-{edge}`, `--cap-sheet-keyboard-offset` (on the view), `--cap-sheet-z-index` (1000 + 2 x stack index), `--cap-sheet-stack-depth` (on content, fractional while sheets above travel), `--cap-sheet-progress` and `--cap-sheet-offset` (on outlets).

## Data attributes (style hooks)

- `cap-sheet-view`: `data-presented`, `data-status`, `data-active-detent`, `data-safe-area`, `data-detached`, `data-outside-interactive` (`true` only when `inert-outside` and `close-on-outside-click` are both `false`; then the view and backdrop let pointer events through to the page)
- `cap-sheet` and `cap-sheet-content`: `data-active-detent`
- `cap-sheet-outlet`: `data-sheet-status`
- `<body>`: `data-cap-sheet-scroll-locked="true"` while any sheet is presented (the lock is applied on every `present()`, modal or not; ref-counted across sheets) (html/body get `overflow: hidden; touch-action: none`, and `scrollbar-gutter: stable` when a classic scrollbar exists)
