# Foundation, layout and navigation

Conventions for all reference files:
- Props are listed as `name: Type = default` from the Vue source (`src/vue/components/*.vue`). React uses the same names except `class` -> `className`, `xxxClass` -> `xxxClassName`, `readonly` -> `readOnly`, slots -> ReactNode props or `children`, events -> `onXxx`.
- Every component also takes `component: String` (root tag), `colors: Object` (per-component color class overrides), `ios: Boolean`, `material: Boolean` unless stated.
- `Ios`/`Material` twins: plain prop wins when set; otherwise the twin for the active theme.
- Angular: selector `c-<slug>`; unless an Angular row is given, the Angular item is a class host wrapper with inputs `ios`, `material`, `colors`, `class` and `<ng-content />` only.
- Availability: every slug exists for Vue, React and Angular, except `capacitor-tailwind` and `capacitor-shared` (shared root items).

## Foundation items

| Slug | Installs | Notes |
|------|----------|-------|
| `capacitor-tailwind` | `src/capacitor/styles/*.css` (`tailwind-capacitor.css`, `theme-tokens.css`, `variants.css`, `safe-areas-*.css`, `utilities.css`, `line-clamp.css`, tonal/progressbar scan CSS), `src/capacitor/config/plugin-base.js`, `plugin-colors.js`, color helpers | Import `@/capacitor/styles/tailwind-capacitor.css` once |
| `capacitor-shared` | `src/capacitor/shared/` class maps (`classes/*Classes.js`), color maps (`colors/*Colors.js`), `cls.js`, popover position, touch ripple helpers, `.d.ts` | Used by every framework |
| `capacitor-provider` | Vue: `vue/shared/TailwindCapacitorProvider.vue` + composables. React: `react/shared/TailwindCapacitorProvider.tsx`, `CapacitorContext.ts`, hooks. Angular: `angular/shared/tailwind-capacitor-provider.component.ts`, `capacitor-context.ts` | Theme, dark, touchRipple context |
| `capacitor-icons` | `BackIcon`, `CheckboxIcon`, `ChevronIcon`, `DeleteIcon`, `DropdownIcon`, `PreloaderIOS`, `PreloaderMaterial`, `SearchIcon` (React adds `SearchDisableIcon`) | Internal inline SVGs used by other items |

### TailwindCapacitorProvider

Props: `theme: String = 'material'` (`ios` | `material` | `parent`), `dark: Boolean = undefined` (undefined follows `prefers-color-scheme`), `touchRipple: Boolean = true`, `autoThemeDetection: Boolean = true`. Slot: default. Renders `<div class="min-h-full w-full">` plus `dark` when dark is effective.
React: same props, `theme` has no default. Angular: inputs `theme: 'ios'|'material' = 'material'`, `dark?`, `touchRipple = true`.

## capacitor-app (App)

Root app element. Props: `theme: String = 'material'`, `dark: Boolean = true`, `touchRipple: Boolean = true`, `safeAreas: Boolean = true`. React adds `touchHighlight = true`. Slot: default.
Adds `c-ios`/`c-material`, `c-app w-full h-full min-h-dvh`, `safe-areas` (when `safeAreas`), `relative` unless your class sets a position. Wraps children in a provider with `autoThemeDetection=false`.
Angular: host classes only, no `c-ios`/`c-material`/`safe-areas`.

```vue
<App :theme="theme" :dark="isDark"><Page>...</Page></App>
```

## capacitor-page (Page)

Scroll container: `absolute h-full w-full left-0 top-0 overflow-auto overscroll-y-contain`, theme background. Props: base only. Slot: default. Colors: `bgIos`, `bgMaterial`.

## capacitor-navbar (Navbar)

Sticky top bar with `pt-safe`. Props: `bgClass`, `innerClass`, `leftClass`, `titleClass`, `subtitleClass`, `rightClass`, `subnavbarClass: String = ''`; `centerTitle: Boolean = undefined` (centered on iOS when unset); `translucent: Boolean = true` (Vue only); `outline: Boolean`; `medium`, `large`, `transparent: Boolean = false`; font sizes `fontSizeIos = 'text-[17px]'`, `fontSizeMaterial = 'text-[16px]'`, `titleFontSizeIos = 'text-[17px]'`, `titleFontSizeMaterial = 'text-[22px]'`, `titleMediumFontSize{Ios,Material} = 'text-[24px]'`, `titleLargeFontSizeIos = 'text-[34px]'`, `titleLargeFontSizeMaterial = 'text-[28px]'`; `scrollEl: Object|String` (element or ref whose scroll collapses `medium`/`large` titles and fades `transparent` background); `title`, `subtitle`.
Slots: `left`, `title`, `subtitle`, `right`, `subnavbar`, default. React: `left`, `title`, `subtitle`, `right`, `subnavbar` as props. Colors: `bgIos`, `bgMaterial`, `textIos`, `textMaterial`.

```vue
<Navbar title="Settings" large :scroll-el="pageEl">
  <template #left><NavbarBackLink @click="router.back()" /></template>
  <template #right><Link navbar>Edit</Link></template>
</Navbar>
```

## capacitor-navbar-back-link (NavbarBackLink)

Props: `text: String = 'Back'`, `showText: Boolean|'auto' = 'auto'` (text shown on iOS only when `auto`). Root is a `Link`; listen to native `click`.

## capacitor-toolbar (Toolbar)

Bar container, `relative`, `pb-safe` unless `top`. Props: `translucent: Boolean = true` (Vue), `bgClass`, `innerClass: String = ''`, `outline: Boolean`, `tabbar`, `tabbarLabels`, `tabbarIcons`, `top: Boolean = false`. Slot: default. Colors: `bgIos`, `bgMaterial`, `tabbarHighlightBgIos`, `tabbarHighlightBgMaterial`. Angular input: `tabbar`.

```vue
<Toolbar top class="fixed top-0 left-0"><Link toolbar>Left</Link><Link toolbar>Right</Link></Toolbar>
```

## capacitor-tabbar (Tabbar)

Toolbar with `tabbar` set. Props: all Toolbar props plus `labels: Boolean`, `icons: Boolean` (map to `tabbarLabels`/`tabbarIcons`). Slot: default (`TabbarLink`s).

## capacitor-tabbar-link (TabbarLink)

Props: `active: Boolean = false`, `label: String`, `linkProps: Object = {}`, `touchRipple: Boolean = true`. Slots: `icon`, `label`, default. React: `icon`, `label` props.

```vue
<Tabbar labels icons class="fixed bottom-0 left-0">
  <TabbarLink :active="tab === 'home'" label="Home" @click="tab = 'home'">
    <template #icon><HomeIcon class="w-6 h-6" /></template>
  </TabbarLink>
</Tabbar>
```

## capacitor-link (Link)

Props: `linkProps: Object = {}`, `navbar`, `toolbar`, `iconOnly`, `tabbar`, `tabbarActive: Boolean`, `touchRipple: Boolean`. Default tag `a`, `role="link"`. Slot: default. Colors: `textIos`, `textMaterial`, `navbarTextIos`, `navbarTextMaterial`.

## capacitor-segmented (Segmented)

Segmented control container. Vue props: `raised`, `outline`, `strong`, `rounded: Boolean = false`. React adds `Ios`/`Material` twins for each. Slot: default. Colors: `borderIos`, `borderMaterial`, `divideIos`, `divideMaterial`, `strongBgIos`, `strongBgMaterial`. Angular inputs: `strong`, `rounded`.

## capacitor-segmented-button (SegmentedButton)

A `Button` in segmented mode. Props: all Button props plus `active`, `outline`, `strong`, `clear`, `rounded: Boolean = false`. Angular inputs: `strong`, `rounded`, `active`.

```vue
<Segmented strong rounded>
  <SegmentedButton strong rounded :active="v === 'a'" @click="v = 'a'">A</SegmentedButton>
  <SegmentedButton strong rounded :active="v === 'b'" @click="v = 'b'">B</SegmentedButton>
</Segmented>
```

## capacitor-tabs / capacitor-tab (Tabs, Tab)

Shortcuts: `Tabs` = `Segmented strong rounded` (Vue adds `w-full`), forwards Segmented props. `Tab` = `SegmentedButton strong rounded`, prop `active: Boolean = false`. No panel switching: render content yourself. Angular `Tab` input: `active`.

## capacitor-block / -block-title / -block-header / -block-footer

- `Block`: content section. Props: `margin: String = 'my-8'`, `padding: String = 'py-4'` (Vue only), `inset`, `strong`, `outline` (+ `Ios`/`Material` twins, default false), `nested: Boolean = false`. Colors: `outlineIos`, `outlineMaterial`, `strongBgIos`, `strongBgMaterial`, `textIos`, `textMaterial`.
- `BlockTitle`: props `withBlock: Boolean = false` (Vue), `medium`, `large: Boolean = false`.
- `BlockHeader`, `BlockFooter`: props `inset` (+ twins).

```vue
<BlockTitle>About</BlockTitle>
<Block strong inset><p>Text</p></Block>
```

## capacitor-breadcrumbs, capacitor-breadcrumbs-item, capacitor-breadcrumbs-separator, capacitor-breadcrumbs-collapsed

- `Breadcrumbs`: `fontSizeIos = 'text-[17px]'`, `fontSizeMaterial = 'text-[16px]'`.
- `BreadcrumbsItem`: `active: Boolean = false`, `href: String`.
- `BreadcrumbsSeparator`: chevron icon, base props.
- `BreadcrumbsCollapsed`: button, `ariaLabel: String = 'Show more breadcrumbs'`.

## capacitor-icon (Icon)

Icon wrapper with optional badge. Props: `badge: String|Number`, `badgeColors: Object`. Slots: default, `badge`. No `colors` prop.

## capacitor-header, capacitor-footer, capacitor-split-pane, capacitor-touch-ripple (style shells)

Base props only, default slot. `Header`/`Footer`: `block` + theme bg/text colors. `SplitPane`: `flex flex-row gap-2 min-h-16`, no resizing or breakpoint logic. `TouchRipple`: theme classes only; actual ripple comes from `touchRipple` props on interactive items.
