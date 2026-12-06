# Patterns

Recipes match the repo's 16-usecase gallery (`examples/*-app`). Base anatomy everywhere:

```html
<cap-sheet id="x" ...options>
  <cap-sheet-portal>
    <cap-sheet-view>
      <cap-sheet-backdrop></cap-sheet-backdrop>
      <cap-sheet-content class="sheet">...</cap-sheet-content>
    </cap-sheet-view>
  </cap-sheet-portal>
</cap-sheet>
```

## Bottom sheet with detents

```html
<cap-sheet id="contacts" detents="18em 32em" default-active-detent="1">
  <cap-sheet-portal>
    <cap-sheet-view>
      <cap-sheet-backdrop></cap-sheet-backdrop>
      <cap-sheet-content class="sheet" style="height: 90dvh">
        <cap-sheet-bleeding-background></cap-sheet-bleeding-background>
        <cap-sheet-handle></cap-sheet-handle>
        <cap-sheet-title>Contacts</cap-sheet-title>
        <cap-sheet-trigger action="step" direction="up">More</cap-sheet-trigger>
        <cap-sheet-trigger action="step" detent="3">Full</cap-sheet-trigger>
      </cap-sheet-content>
    </cap-sheet-view>
  </cap-sheet-portal>
</cap-sheet>
```

- Stops: `0` dismissed, `1` = 18em, `2` = 32em, `3` = full content (90dvh here).
- Content height decides the last stop; give it an explicit height when detents must be reachable.
- `cap-sheet-bleeding-background` fills the gap below the sheet during overshoot.
- React to snaps with `cap-sheet-active-detent-change` or `onActiveDetentChange`.

## Side drawer / sidebar

```html
<cap-sheet id="nav" content-placement="left" detents="20.25em">
  ... <cap-sheet-content class="drawer"> <cap-scroll>...</cap-scroll> </cap-sheet-content> ...
</cap-sheet>
```

- Default drawer width is `min(88%, 28em)` at full height; `safe-area="auto"` protects top, bottom, and the attached edge.
- `content-placement="right"` with `detents="100dvw"` gives a route-like page sliding from the right.

## Top sheet

`content-placement="top"`; rounding flips to the bottom corners; `auto` safe area protects the notch.

## Centered dialog, card, lightbox

```html
<cap-sheet id="confirm" content-placement="center" sheet-role="alertdialog">
  <cap-sheet-portal>
    <cap-sheet-view>
      <cap-sheet-backdrop></cap-sheet-backdrop>
      <cap-sheet-content class="card">
        <cap-sheet-title>Delete project?</cap-sheet-title>
        <cap-sheet-description>This cannot be undone.</cap-sheet-description>
        <cap-sheet-trigger action="dismiss">Cancel</cap-sheet-trigger>
        <button id="confirm-delete">Delete</button>
      </cap-sheet-content>
    </cap-sheet-view>
  </cap-sheet-portal>
</cap-sheet>
```

- Center content is `min(90%, 30em)` wide, `min(90%, 42em)` tall; it scales 0.96 to 1 and fades. No swipe.
- Alert dialogs: consider `close-on-outside-click="false"` so a stray tap does not cancel.
- Lightbox: `center` + `safe-area="none"` + full-bleed media; a comments sheet on top goes in the same `cap-sheet-stack`.

## Detached / floating sheet

```html
<cap-sheet detached bottom-inset="1rem" detents="18em"></cap-sheet>
```

```ts
setupSheet(el, { detached: true, bottomInset: '1rem', containerOffset: { left: '1rem', right: '1rem' } });
```

- `detached` rounds every corner (`--cap-sheet-detached-radius`, falls back to `--cap-sheet-radius`). Insets add to safe areas, no CSS margins needed. Numbers are treated as px.

## Toast-like non-blocking sheet

```ts
setupSheet(el, {
  detents: ['8em'],
  sheetRole: 'status',
  inertOutside: false,
  closeOnOutsideClick: false,
  focusTrap: false,
  restoreFocus: false,
  detached: true,
  bottomInset: '1em',
  containerOffset: { left: '1em', right: '1em' },
});
```

Omit `cap-sheet-backdrop`. For real notification toasts prefer `capgo-pretty-toast`.

## Persistent sheet with detent (mini player)

```ts
setupSheet(el, {
  defaultPresented: true,
  detents: ['4.75em', '100dvh'],
  defaultActiveDetent: 1,
  swipeDismissal: false,
  inertOutside: false,
  closeOnOutsideClick: false,
  focusTrap: false,
});
```

- Stays open at the mini detent; swipe up expands. `stepTo(0)` clamps to 1; `dismiss()` still closes.
- Presented sheets lock `html`/`body` scroll; keep the page's scrollable area in its own container.

## Long sheet / scrollable content

```html
<cap-sheet-content class="sheet" style="height: 100dvh">
  <cap-sheet-handle></cap-sheet-handle>
  <cap-scroll class="list" style="flex: 1; overscroll-behavior: contain">
    <cap-scroll-content>...</cap-scroll-content>
  </cap-scroll>
</cap-sheet-content>
```

- `cap-scroll` and `cap-sheet-content` already default to `overscroll-behavior: contain`; keep it if you override styles. Wheel, trackpad, and drags scroll the inner list until its edge, then move the sheet.
- Read progress with `scroller.getProgress()` or the `cap-scroll` event; jump with `scroller.scrollTo({ progress: 1, behavior: 'smooth' })`.
- Horizontal carousels: `<cap-scroll axis="x">`.

## Sheet with keyboard (forms)

```html
<cap-sheet detents="24em 38em" default-active-detent="2">
  ... <cap-sheet-content>
        <cap-sheet-title>Destination</cap-sheet-title>
        <input placeholder="Where to?" />
        <textarea rows="3"></textarea>
      </cap-sheet-content> ...
</cap-sheet>
```

- `native-focus-scroll-prevention` (default on) computes `--cap-sheet-keyboard-offset` from `visualViewport` and pads the view, focuses with `preventScroll`, and scrolls the focused field into view (`block: 'nearest'`).
- Pair with `Keyboard: { resize: 'body', resizeOnFullScreen: true }` (README) and test on device. If the app already resizes for the keyboard natively and the sheet jumps twice, compare `resize` modes on both platforms (the repo demo app uses `resize: 'native'`).
- Use `cap-auto-focus-target` or `autofocus` to choose the first focused field.

## Nested / stacked sheets

```html
<cap-sheet-stack id="checkout">
  <cap-sheet id="cart" detents="20em 32em">...
    <cap-sheet-trigger for="address" action="present">Change address</cap-sheet-trigger>
  ...</cap-sheet>
  <cap-sheet id="address" detents="18em 28em">...</cap-sheet>
</cap-sheet-stack>
```

- Membership: closest `cap-sheet-stack` ancestor, or `stack="<stack id>"` on each `cap-sheet`.
- Order in the stack sets `--cap-sheet-z-index` (1000, 1002, ...). Lower sheets get `--cap-sheet-stack-depth` (fractional while the upper sheet travels):

```css
cap-sheet-content {
  scale: calc(1 - min(var(--cap-sheet-stack-depth, 0), 1) * 0.06);
  transform-origin: top center;
}
```

- Escape, the Tab trap, and inert ownership follow the front-most presented sheet, so one Escape closes one layer.
- Unrelated sheets opened from inside another sheet also work without a stack; the later view in the DOM paints on top at equal z-index.

## Depth and parallax behind a sheet (outlet)

```html
<cap-sheet-outlet for="profile" class="page">...app content...</cap-sheet-outlet>
```

```ts
const outlet = document.querySelector('cap-sheet-outlet')!;
outlet.travelAnimation = {
  transform: ({ progress }) => `translate3d(0, ${progress * 1.25}rem, 0) scale(${1 - progress * 0.14})`,
  'border-radius': ['0rem', '2rem'],
};
```

- CSS-only alternative: read `--cap-sheet-progress` (0..1) and `--cap-sheet-offset` in your styles.
- `stackingAnimation` works the same but follows stack depth.
- The outlet keeps `will-change: transform, opacity` permanently, so it is the containing block for `position: fixed` children; use `cap-fixed` for headers that must sit above sheets.

## Third-party overlays while a modal sheet is open

```html
<cap-sheet id="form">... <cap-island>...</cap-island> ...</cap-sheet>
<cap-external-overlay for="form" content-getter="#datepicker-root"></cap-external-overlay>
```

Islands and external overlays stay interactive and are skipped by the Tab trap.

## Theming

```css
:root {
  --cap-sheet-radius: 1.25rem;
  --cap-sheet-surface: #fff;
  --cap-sheet-backdrop-opacity: 0.5;
  --cap-sheet-handle-color: #999;
}
@media (prefers-color-scheme: dark) {
  :root { --cap-sheet-surface: #1c1c1e; }
}
```

Style states with `cap-sheet-view[data-status="dragging"]`, `[data-active-detent="2"]`, `[data-presented="true"]`.

## Animation tuning

```ts
const el = document.getElementById('x') as import('@capgo/capacitor-sheets').CapSheet;
el.configure({
  enteringAnimationSettings: { preset: 'gentle' },
  exitingAnimationSettings: { preset: 'snappy' },
  steppingAnimationSettings: { duration: 300, easing: 'ease-out' },
});
await el.present({ animation: { skip: true } }); // instant
```
