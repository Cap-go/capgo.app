# Framework Wiring

All adapters are the same small helper: `setupSheet(element, options)` writes `SheetOptions` to attributes (via `applySheetOptions`) and subscribes three callbacks. It returns a cleanup function that removes the listeners.

```ts
setupSheet(element: HTMLElement, options?: Partial<SheetOptions> & {
  onPresentedChange?: (e: { presented: boolean; source: 'programmatic' | 'trigger' | 'gesture' | 'escape' | 'outside' }) => void;
  onActiveDetentChange?: (e: { activeDetent: number; previousActiveDetent: number }) => void;
  onTravel?: (e: { progress: number; activeDetent: number; offset: number; status: SheetTravelStatus }) => void;
}): () => void
```

Rules for every framework:
- Render the custom elements in the template; call `setupSheet` after the element exists; call the cleanup on unmount and before re-running with new options.
- `setupSheet` does not apply `enteringAnimationSettings`, `exitingAnimationSettings`, `steppingAnimationSettings`, or `componentId`. Use `(el as CapSheet).configure({...})` for animation settings and the `id` attribute for the id.
- Other events (`cap-sheet-travel-status-change`, `cap-sheet-drag-start`, ...) need `addEventListener` on the `cap-sheet` element.
- For controlled state, pass `presented` (boolean) and update your state in `onPresentedChange`; for detents pass `activeDetent` and listen to `onActiveDetentChange`.
- `cap-sheet-portal` moves its children to `<body>`. Framework-rendered content inside still updates (the nodes are the same), and the portal moves them back when it disconnects. Use `<cap-sheet-portal disabled>` if the framework must own the DOM position.
- Imports: `@capgo/capacitor-sheets` (elements + core API) and one adapter subpath. Peer dependencies (react, vue, @angular/core, svelte, solid-js) are all optional.

Types re-exported by every adapter: `SheetOptions`, `SheetPresentedChangeEvent`, `SheetActiveDetentChangeEvent`, `SheetTravelEvent`, `SheetSafeAreaEdge`, `SheetSafeAreaMode`, `SheetContainerOffset`, `SheetInsetValue`. React also exports `Track` and `Placement`; Svelte exports `SheetActionOptions`. Element classes such as `CapSheet` come from the root package.

## Server rendering and static export (Next.js, Nuxt, SvelteKit, Angular SSR)

The package defines custom elements (`class ... extends HTMLElement`), so importing it in Node throws `ReferenceError: HTMLElement is not defined` during prerender or SSR. `'use client'` does not prevent prerendering. Import it only in the browser: a dynamic `import('@capgo/capacitor-sheets')` inside `useEffect` / `onMounted` / `onMount`, or turn SSR off for the app (Nuxt `ssr: false`, SvelteKit `export const ssr = false`). Capacitor apps ship a static bundle, so SSR adds nothing in the native shell.

## React (>= 18)

`@capgo/capacitor-sheets/react` exports `setupSheet`, `presentSheet(id)`, `dismissSheet(id)` and augments `JSX.IntrinsicElements` (global, `react`, `react/jsx-runtime`) with typed attributes for every `cap-*` tag.

```tsx
import '@capgo/capacitor-sheets';
import { setupSheet, presentSheet } from '@capgo/capacitor-sheets/react';
import { useEffect, useRef, useState } from 'react';

export function RouteSheet() {
  const ref = useRef<HTMLElement>(null);
  const [detent, setDetent] = useState(0);

  useEffect(() => {
    if (!ref.current) return;
    return setupSheet(ref.current, {
      detents: ['18em', '32em'],
      onActiveDetentChange: ({ activeDetent }) => setDetent(activeDetent),
    });
  }, []);

  return (
    <>
      <button onClick={() => presentSheet('route-sheet')}>Open</button>
      <cap-sheet ref={ref} id="route-sheet">
        <cap-sheet-portal>
          <cap-sheet-view>
            <cap-sheet-backdrop />
            <cap-sheet-content class="sheet">
              <cap-sheet-handle />
              <cap-sheet-title>Route</cap-sheet-title>
              <p>Detent {detent}</p>
              <cap-sheet-trigger action="dismiss">Close</cap-sheet-trigger>
            </cap-sheet-content>
          </cap-sheet-view>
        </cap-sheet-portal>
      </cap-sheet>
    </>
  );
}
```

- Use `class`, not `className`, on `cap-*` elements. React 18 passes custom-element props through as attributes, so `className` renders a useless `classname` attribute. `class` works in React 18 and 19. Use `for="<id>"` on triggers.
- Pass boolean attributes as strings (`swipe-dismissal="false"`) or through `setupSheet`; the official example converts booleans with `String(value)` for this reason.
- Outlet animations: set `travelAnimation` as a property in an effect, e.g. `Object.assign(outletRef.current, { travelAnimation: {...} })`.

## Vue (>= 3)

Tell the compiler the tags are custom elements:

```ts
// vite.config.ts
vue({ template: { compilerOptions: { isCustomElement: (tag) => tag.startsWith('cap-') } } })
```

```vue
<script setup lang="ts">
import '@capgo/capacitor-sheets';
import { setupSheet } from '@capgo/capacitor-sheets/vue';
import { onMounted, onUnmounted, ref } from 'vue';

const sheetEl = ref<HTMLElement | null>(null);
const open = ref(false);
let cleanup: (() => void) | undefined;

onMounted(() => {
  if (!sheetEl.value) return;
  cleanup = setupSheet(sheetEl.value, {
    detents: ['18em', '32em'],
    onPresentedChange: ({ presented }) => (open.value = presented),
  });
});
onUnmounted(() => cleanup?.());
</script>

<template>
  <cap-sheet-trigger for="filters" action="present">Filters</cap-sheet-trigger>
  <cap-sheet ref="sheetEl" id="filters">
    <cap-sheet-portal>
      <cap-sheet-view>
        <cap-sheet-backdrop />
        <cap-sheet-content class="sheet">
          <cap-sheet-handle />
          <cap-sheet-title>Filters</cap-sheet-title>
        </cap-sheet-content>
      </cap-sheet-view>
    </cap-sheet-portal>
  </cap-sheet>
</template>
```

When options change, run cleanup then `setupSheet` again (the repo example does this in a `watch` + `nextTick`).

## Angular (>= 17)

```ts
import '@capgo/capacitor-sheets';
import { setupSheet } from '@capgo/capacitor-sheets/angular';
import type { AfterViewInit, ElementRef, OnDestroy } from '@angular/core';
import { Component, CUSTOM_ELEMENTS_SCHEMA, ViewChild } from '@angular/core';

@Component({
  selector: 'app-filters',
  standalone: true,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    <cap-sheet-trigger for="filters" action="present">Filters</cap-sheet-trigger>
    <cap-sheet #sheet id="filters">
      <cap-sheet-portal>
        <cap-sheet-view>
          <cap-sheet-backdrop></cap-sheet-backdrop>
          <cap-sheet-content class="sheet">
            <cap-sheet-handle></cap-sheet-handle>
            <cap-sheet-title>Filters</cap-sheet-title>
          </cap-sheet-content>
        </cap-sheet-view>
      </cap-sheet-portal>
    </cap-sheet>
  `,
})
export class FiltersComponent implements AfterViewInit, OnDestroy {
  @ViewChild('sheet', { static: true }) sheet?: ElementRef<HTMLElement>;
  private cleanup?: () => void;

  ngAfterViewInit(): void {
    if (!this.sheet) return;
    this.cleanup = setupSheet(this.sheet.nativeElement, { detents: ['18em', '32em'] });
  }

  ngOnDestroy(): void {
    this.cleanup?.();
  }
}
```

If callbacks update bound state in a zoneless app, trigger change detection yourself (signals or `ChangeDetectorRef.detectChanges()`). For sheets rendered in `*ngFor`/`@for`, re-run setup when the `ViewChildren` list changes, as the repo example does.

## Svelte (>= 4)

Use the `sheet` action. `update` re-runs setup with new options; `destroy` cleans up.

```svelte
<script lang="ts">
  import '@capgo/capacitor-sheets';
  import { sheet } from '@capgo/capacitor-sheets/svelte';

  let detent = 0;
</script>

<cap-sheet-trigger for="player" action="present">Open</cap-sheet-trigger>
<cap-sheet
  id="player"
  use:sheet={{ detents: ['18em', '32em'], onActiveDetentChange: (e) => (detent = e.activeDetent) }}
>
  <cap-sheet-portal>
    <cap-sheet-view>
      <cap-sheet-backdrop></cap-sheet-backdrop>
      <cap-sheet-content class="sheet">
        <cap-sheet-handle></cap-sheet-handle>
        <cap-sheet-title>Player (detent {detent})</cap-sheet-title>
      </cap-sheet-content>
    </cap-sheet-view>
  </cap-sheet-portal>
</cap-sheet>
```

`setupSheet` is also exported for `onMount`-style wiring.

## Solid (>= 1)

`@capgo/capacitor-sheets/solid` augments `solid-js` `JSX.IntrinsicElements` for every `cap-*` tag.

```tsx
import '@capgo/capacitor-sheets';
import { setupSheet } from '@capgo/capacitor-sheets/solid';
import { onCleanup, onMount } from 'solid-js';

export function Drawer() {
  let el!: HTMLElement;
  onMount(() => onCleanup(setupSheet(el, { contentPlacement: 'left', detents: ['20em'] })));

  return (
    <cap-sheet ref={el} id="nav">
      <cap-sheet-portal>
        <cap-sheet-view>
          <cap-sheet-backdrop />
          <cap-sheet-content class="drawer">
            <cap-sheet-title>Menu</cap-sheet-title>
          </cap-sheet-content>
        </cap-sheet-view>
      </cap-sheet-portal>
    </cap-sheet>
  );
}
```

## Vanilla / other frameworks

```ts
import '@capgo/capacitor-sheets';
import type { CapSheet } from '@capgo/capacitor-sheets';

const sheet = document.querySelector<CapSheet>('#booking')!;
sheet.configure({ detents: ['18em', '32em'], exitingAnimationSettings: { preset: 'snappy' } });
sheet.addEventListener('cap-sheet-presented-change', (e) => console.log((e as CustomEvent).detail));
await sheet.present();
```

`document.querySelector('cap-sheet')` is typed as `CapSheet` through the package's global `HTMLElementTagNameMap`.
