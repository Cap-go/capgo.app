# Overlays: sheets, dialogs, menus, toasts

Conventions: see the top of [layout-navigation.md](layout-navigation.md).

All overlays are controlled. Pass `opened`, close on `backdropclick` (React `onBackdropClick`) or your own buttons. Nothing auto-closes and nothing auto-dismisses. Backdrops are rendered as siblings (`fixed z-40 bg-black/50`) when `backdrop` is true.

Angular: these items are host class wrappers only (no `opened`, `backdrop`, title slots or events). Toggle visibility with your own state and classes, or use Vue/React.

Prefer the native plugins when the app needs native presentation: `capgo-sheets` (sheets), `capgo-pretty-toast` (toasts).

## capacitor-sheet (Sheet)

Bottom sheet sliding from `top-full` with `-translate-y-full` when opened. Props: `opened: Boolean`, `backdrop: Boolean = true`. Emits `backdropclick`. Slot: default. Colors: `bgIos`, `bgMaterial`. iOS `rounded-t-4xl`, Material `rounded-t-2xl`. No safe-area padding: add `pb-safe` to content.

```vue
<Sheet :opened="open" @backdropclick="open = false">
  <Toolbar top><Link toolbar @click="open = false">Done</Link></Toolbar>
  <Block class="pb-safe">Sheet content</Block>
</Sheet>
```

## capacitor-popup (Popup)

Full-screen modal page. Props: `size: String = 'w-screen h-dvh md:w-160 md:h-160'` (Vue), `opened: Boolean`, `backdrop: Boolean = true`. Emits `backdropclick`. Slot: default (usually a `Page` with `Navbar`). Colors: `bg`.

```vue
<Popup :opened="open" @backdropclick="open = false">
  <Page><Navbar title="Popup"><template #right><Link navbar @click="open = false">Close</Link></template></Navbar></Page>
</Popup>
```

## capacitor-dialog (Dialog) and capacitor-dialog-button (DialogButton)

Dialog: `role="dialog"`, `aria-modal` when opened, focuses itself when opened. Props: `opened: Boolean`, `backdrop: Boolean = true`, `translucent: Boolean = true` (Vue), `titleFontSizeIos` (Vue `'text-[18px]'`, React `'text-[17px]'`), `titleFontSizeMaterial = 'text-[24px]'`, `sizeIos = 'w-[16.875rem]'`, `sizeMaterial = 'w-[19.5rem]'` (Vue). Emits `backdropclick`. Slots: `title`, default (content), `buttons`. React: `title`, `content`, `buttons` props + `children`. Colors: `bgIos`, `bgMaterial`, `titleIos`, `titleMaterial`, `contentTextIos`, `contentTextMaterial`.
DialogButton: props `strong` (+ twins, default false), `disabled: Boolean = false`. Slot: default.

```vue
<Dialog :opened="confirm" @backdropclick="confirm = false">
  <template #title>Delete item?</template>
  This cannot be undone.
  <template #buttons>
    <DialogButton @click="confirm = false">Cancel</DialogButton>
    <DialogButton strong @click="remove">Delete</DialogButton>
  </template>
</Dialog>
```

## capacitor-actions, -actions-group, -actions-button, -actions-label

Action sheet.
- `Actions`: `opened: Boolean`, `backdrop: Boolean = true`. Emits `backdropclick`. No `colors` prop.
- `ActionsGroup`: `dividers: Boolean = true`.
- `ActionsButton`: `component = 'button'`, `href`, `touchRipple = true`, `dividers`, `bold` (twins `boldIos`, `boldMaterial` = false), `fontSizeIos = 'text-xl'`, `fontSizeMaterial = 'text-base'`.
- `ActionsLabel`: `dividers`, `fontSizeIos = 'text-sm'`, `fontSizeMaterial = 'text-sm'`.

```vue
<Actions :opened="act" @backdropclick="act = false">
  <ActionsGroup>
    <ActionsLabel>Share photo</ActionsLabel>
    <ActionsButton @click="share">Share</ActionsButton>
    <ActionsButton bold @click="act = false">Cancel</ActionsButton>
  </ActionsGroup>
</Actions>
```

## capacitor-popover (Popover)

Anchored floating panel, `no-safe-areas`. Props: `size: String = 'w-64'` (Vue), `opened: Boolean`, `backdrop: Boolean = true`, `angle: Boolean` (Vue default `true`, React default `false`), `angleClass: String = ''` (React `angleClassName`), `target: Object|String` (element, React ref / Vue ref / component instance, or CSS selector), or coordinates `targetX`, `targetY`, `targetWidth`, `targetHeight: Number`, `translucent: Boolean = true` (Vue). Emits `backdropclick`. Slot: default.

```vue
<Link class="menu-link" @click="pop = true">Menu</Link>
<Popover :opened="pop" target=".menu-link" @backdropclick="pop = false">
  <List nested><ListItem title="Edit" link @click="pop = false" /></List>
</Popover>
```

## capacitor-panel (Panel)

Side drawer. Props: `size: String = 'w-72 h-dvh'` (Vue), `side: String = 'left'` (`left` | `right`), `opened: Boolean`, `floating: Boolean = false` (inset, rounded, `top-2-safe bottom-2-safe`), `backdrop: Boolean = true`. Emits `backdropclick`. Slot: default.

## capacitor-toast (Toast)

Bottom toast, full width on mobile, positioned from `sm:` up. Props: `position: String = 'left'` (`left` | `right` | `center`, applied at `sm:`), `opened: Boolean`, `translucent: Boolean = true` (Vue, iOS). Slots: default, `button`. React: `button` prop. No timer: close it yourself (`setTimeout`). Colors: `bgIos`, `bgMaterial`, `textIos`, `textMaterial`.

```vue
<Toast :opened="toast" position="center">
  Saved
  <template #button><Button clear inline @click="toast = false">Close</Button></template>
</Toast>
```

## capacitor-notification (Notification)

In-app notification banner (different layouts for iOS and Material). Props: `opened: Boolean`, `translucent: Boolean = true` (Vue), `button: String`, `icon: String`, `title`, `titleRightText`, `subtitle`, `text: String|Number`, `closeLabel: String = 'Close notification'`. Emits `close` (from the close button). Slots: `icon`, `title`, `titleRightText`, `subtitle`, `text`, `button`, default. React: same names as props, `onClose`.
In Vue `button` is a String: a bare `button` attribute is `''` and hides the close button. Pass a non-empty value or the `#button` slot.

```vue
<Notification :opened="n" title="Capgo" title-right-text="now" subtitle="Update ready" text="Restart to apply" button="close" @close="n = false" />
```

## capacitor-modal (Modal, style shell)

Padded rounded card (`px-4 py-3 text-sm mb-2`, theme bg/text). Base props, default slot. Not an overlay: use `Popup`, `Sheet` or `Dialog` for modal presentation.
