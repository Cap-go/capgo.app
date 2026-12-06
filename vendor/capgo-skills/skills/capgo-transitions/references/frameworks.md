# Framework and Router Integration

Patterns taken from the repository `examples/` (react-app, tanstack-app, tanstack-start-app, nextjs-app, vue-app, nuxt-app, svelte-app, sveltekit-app, solid-app, angular-app) and `example-app/` (vanilla). Common rules:

- Render the router's view as the direct child of `<cap-router-outlet>`; each route renders one `<cap-page>` root.
- Call `setDirection(...)` or `setNavigation(...)` immediately before every programmatic navigation.
- Browser/system back (`popstate`) resolves to `back` automatically.
- Remove any framework page-transition wrapper.

## React + React Router

```tsx
import { BrowserRouter, Routes, Route, useNavigate, useLocation } from 'react-router-dom';
import { setupRouterOutlet, setupPage, setDirection, setNavigation } from '@capgo/capacitor-transitions/react';

function App() {
  const location = useLocation();
  const outletRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (outletRef.current) setupRouterOutlet(outletRef.current, { platform: 'auto', swipeGesture: 'auto' });
  }, []);
  return (
    <cap-router-outlet ref={outletRef}>
      <Routes location={location}>
        <Route path="/" element={<HomePage />} />
        <Route path="/details/:id" element={<DetailsPage />} />
      </Routes>
    </cap-router-outlet>
  );
}

function DetailsPage() {
  const navigate = useNavigate();
  const pageRef = useRef<HTMLElement>(null);
  useEffect(() => (pageRef.current ? setupPage(pageRef.current, { onDidEnter: () => {} }) : undefined), []);
  return (
    <cap-page ref={pageRef}>
      <cap-header slot="header">
        <div className="toolbar">
          <button onClick={() => { setDirection('back'); navigate(-1); }}>‹ Back</button>
          <h1>Details</h1>
        </div>
      </cap-header>
      <cap-content slot="content">...</cap-content>
    </cap-page>
  );
}
// Reset: setNavigation('root', 'forward'); navigate('/', { replace: true });
```

JSX typing: importing `@capgo/capacitor-transitions/react` adds `JSX.IntrinsicElements` entries (global, `react`, `react/jsx-runtime`) for all five tags with typed attributes (`platform`, `duration`, `keep-in-dom`, `max-cached`, `swipe-gesture`, `cache-scroll`, `translucent`, `collapse`, `fullscreen`, `scroll-x`, `scroll-y`). If TS still errors, add `src/capgo-transitions.d.ts` with `import '@capgo/capacitor-transitions/react';` and include it in `tsconfig.json`.

## TanStack Router / TanStack Start

Root route wraps `<Outlet />`. This client-only (SPA) setup imports at the top level. With TanStack Start SSR or prerendering, the package defines custom elements that extend `HTMLElement` and crashes in Node, so use the browser-only loading pattern from the Next.js section below (dynamic `import()` inside `useEffect`, and `setDirection` imported inside handlers), or run Start in SPA mode.

```tsx
import { createRootRoute, Outlet } from '@tanstack/react-router';
import { initTransitions, setupRouterOutlet } from '@capgo/capacitor-transitions/react';
import '@capgo/capacitor-transitions';

if (typeof window !== 'undefined') initTransitions({ platform: 'auto' });

function RootComponent() {
  const outletRef = useRef<HTMLElement>(null);
  useEffect(() => { if (outletRef.current) setupRouterOutlet(outletRef.current, { platform: 'auto' }); }, []);
  return <cap-router-outlet ref={outletRef}><Outlet /></cap-router-outlet>;
}
export const Route = createRootRoute({ component: RootComponent });

// in pages:
setDirection('forward'); navigate({ to: '/details/$id', params: { id } });
setDirection('root');    navigate({ to: '/' });
```

## Next.js (App Router, static export)

`next.config.js`: `output: 'export'`, `images: { unoptimized: true }`.

Static export still prerenders every page in Node, and `'use client'` does not stop that. The package defines custom elements (`class ... extends HTMLElement`), so a top-level import throws `ReferenceError: HTMLElement is not defined` during the build. A `typeof window` guard after the import is too late. Load the package only in the browser:

```tsx
// app/transition-shell.tsx
'use client';
import { useEffect, useRef } from 'react';

export default function TransitionShell({ children }: { children: React.ReactNode }) {
  const outletRef = useRef<HTMLElement>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await import('@capgo/capacitor-transitions');                 // registers cap-* elements
      const { initTransitions, setupRouterOutlet } = await import('@capgo/capacitor-transitions/react');
      if (cancelled || !outletRef.current) return;
      initTransitions({ platform: 'auto' });
      setupRouterOutlet(outletRef.current, { platform: 'auto' });
    })();
    return () => { cancelled = true; };
  }, []);
  return <cap-router-outlet ref={outletRef}>{children}</cap-router-outlet>;
}
```

```tsx
// app/layout.tsx (server component)
import TransitionShell from './transition-shell';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en"><body>
      <TransitionShell>{children}</TransitionShell>
    </body></html>
  );
}
```

Before upgrading the element, `<cap-router-outlet>` renders as an unknown element, so the prerendered HTML still shows the page.

Pages are `'use client'` and use `useRouter()` from `next/navigation`. Load the direction helper inside the handler, not at module top level: `const { setDirection } = await import('@capgo/capacitor-transitions/react'); setDirection('forward'); router.push(...)`. Next.js may wrap `children` in its own layout/boundary elements, so confirm in DevTools that each route's `cap-page` (or its wrapper) is what gets added/removed under the outlet. The same browser-only rule applies to Nuxt and SvelteKit; their sections below turn SSR off.

## Vue 3 + Vue Router

`vite.config.ts`:

```ts
vue({ template: { compilerOptions: { isCustomElement: (tag) => tag.startsWith('cap-') } } })
```

`App.vue` wraps `<router-view />` in the outlet (see SKILL.md). Page:

```vue
<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { setupPage, setDirection } from '@capgo/capacitor-transitions/vue';
const router = useRouter();
const pageRef = ref<HTMLElement | null>(null);
let cleanup: (() => void) | undefined;
onMounted(() => { if (pageRef.value) cleanup = setupPage(pageRef.value, { onDidEnter: () => {} }); });
onUnmounted(() => cleanup?.());
const goDeeper = (id: string) => { setDirection('forward'); router.push(`/nested/${id}`); };
const goBack = () => { setDirection('back'); router.back(); };
</script>
<template>
  <cap-page ref="pageRef">
    <cap-header slot="header">...</cap-header>
    <cap-content slot="content">...</cap-content>
  </cap-page>
</template>
```

Do not wrap `<router-view>` in `<Transition>` / `<KeepAlive>` around the outlet children.

## Nuxt 3

`nuxt.config.ts`: `ssr: false`, plus `vue.compilerOptions.isCustomElement` and `vite.vue.template.compilerOptions.isCustomElement` for `cap-`. `app.vue`: `<cap-router-outlet ref="outletRef"><NuxtPage /></cap-router-outlet>` with `setupRouterOutlet` in `onMounted`. Client plugin `plugins/transitions.client.ts`:

```ts
import { initTransitions } from '@capgo/capacitor-transitions/vue';
import '@capgo/capacitor-transitions';
export default defineNuxtPlugin(() => { initTransitions({ platform: 'auto' }); });
```

Do not enable `app.pageTransition` / `layoutTransition`.

## Svelte (no router)

The example switches views with `{#if}` blocks inside the outlet; each branch is a `<cap-page>`:

```svelte
<script lang="ts">
  import { routerOutlet, page, setDirection } from '@capgo/capacitor-transitions/svelte';
  import '@capgo/capacitor-transitions';
  let view: 'home' | 'details' = 'home';
  const open = () => { setDirection('forward'); view = 'details'; };
  const back = () => { setDirection('back'); view = 'home'; };
</script>

<cap-router-outlet use:routerOutlet>
  {#if view === 'home'}
    <cap-page use:page={{ onDidEnter: () => {} }}>...</cap-page>
  {:else}
    <cap-page use:page>...</cap-page>
  {/if}
</cap-router-outlet>
```

Without URL changes the outlet cannot infer direction, so always set it. The Svelte example's Vite config uses `resolve.conditions: ['browser']`.

## SvelteKit

`svelte.config.js` uses `@sveltejs/adapter-static` with `fallback: 'index.html'`. Turn off server rendering so the package is never imported in Node during the build (it defines custom elements that extend `HTMLElement`):

```ts
// src/routes/+layout.ts
export const ssr = false;
```

`src/routes/+layout.svelte`:

```svelte
<script lang="ts">
  import { onMount } from 'svelte';
  import { initTransitions, routerOutlet } from '@capgo/capacitor-transitions/svelte';
  import '@capgo/capacitor-transitions';
  onMount(() => initTransitions({ platform: 'auto' }));
</script>

<cap-router-outlet use:routerOutlet={{ platform: 'auto' }}>
  <slot />
</cap-router-outlet>
```

Pages: `import { goto } from '$app/navigation'`, then `setDirection('forward'); goto('/nested/1')`. Do not add an `onNavigate` + `document.startViewTransition` hook.

## Solid + @solidjs/router

```tsx
import { Router, Route, useNavigate } from '@solidjs/router';
import { initTransitions, setDirection, setupPage, setupRouterOutlet } from '@capgo/capacitor-transitions/solid';
import '@capgo/capacitor-transitions';

initTransitions({ platform: 'auto' });

function HomePage() {
  const navigate = useNavigate();
  let pageRef: HTMLElement | undefined;
  onMount(() => { if (pageRef) onCleanup(setupPage(pageRef, { onDidEnter: () => {} })); });
  return (
    <cap-page ref={pageRef}>
      <cap-content slot="content">
        <button onClick={() => { setDirection('forward'); navigate('/details/1'); }}>Open</button>
      </cap-content>
    </cap-page>
  );
}
```

The example's `App` (rendered inside `<Router>`) puts the `<Route>` elements inside `<cap-router-outlet ref={outletRef}>` and calls `setupRouterOutlet(outletRef, { platform: 'auto' })` in `onMount`. With a `root` layout component, wrap `props.children` in the outlet instead.

## Angular (standalone + Angular Router)

No Angular adapter. Import the root entry once and use `CUSTOM_ELEMENTS_SCHEMA`:

```ts
// main.ts
import '@capgo/capacitor-transitions';

// app.component.ts
@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `<cap-router-outlet platform="auto"><router-outlet></router-outlet></cap-router-outlet>`,
  styles: [`:host { display: block; height: 100%; width: 100%; }`],
})
export class AppComponent {}
```

Each routed component (also with `CUSTOM_ELEMENTS_SCHEMA`) renders `<cap-page>` in its template. Angular inserts the component host element (for example `<app-details>`) next to `<router-outlet>`, so the host element is the animated page; give hosts `display: block; height: 100%`.

To set direction, call the outlet directly (the repo's Angular `TransitionService` only stores a value and does not reach the outlet):

```ts
const outlet = document.querySelector('cap-router-outlet')!;
outlet.setNavigation('forward');           // then this.router.navigate(['/details', id])
outlet.setNavigation('back');              // then this.location.back()
outlet.setNavigation('root', 'forward');   // then this.router.navigate(['/home'], { replaceUrl: true })
```

The Angular wiring is the least exercised path in the repo; verify the first page and back navigation on device.

## Vanilla JS / custom router

```js
import '@capgo/capacitor-transitions';
import { initCapTransitions } from '@capgo/capacitor-transitions';
initCapTransitions();

const outlet = document.getElementById('outlet');
outlet.appendChild(buildPage('home'));                    // first child: no animation

// router-driven: set intent, then append
outlet.setNavigation('forward');
outlet.appendChild(buildPage('details'));
history.pushState({}, '', '#/details/1');

// or fully programmatic
await outlet.push(buildPage('details'));
await outlet.pop();
await outlet.setRoot(buildPage('home'), { direction: 'root' });

// configure non-attribute options
outlet.getController().configure({ easing: 'ios', useViewTransitions: false, respectReducedMotion: true });
outlet.setSwipeGesture('auto');
```

`example-app/src/main.js` shows a full hash router with `popstate` handling, `outlet.stackLength`, `outlet.canGoBack` and `controller.animating`.
