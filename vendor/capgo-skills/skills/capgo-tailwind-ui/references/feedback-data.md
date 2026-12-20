# Feedback and data display

Conventions: see the top of [layout-navigation.md](layout-navigation.md).

## capacitor-badge (Badge)

Props: `component = 'span'`, `small: Boolean = false`. Slot: default. Colors: `bg`, `text`.

```vue
<Badge :colors="{ bg: 'bg-red-500' }">3</Badge>
```

## capacitor-chip (Chip)

Props: `component = 'div'`, `outline: Boolean = false`, `deleteButton: Boolean = false`, `deleteLabel: String = 'Remove'` (Vue). Emits `delete` (delete button click). Slots: `media`, default. React: `media` prop, `onDelete`.
Colors: `fillBgIos`, `fillBgMaterial`, `fillTextIos`, `fillTextMaterial`, `outlineBorderIos`, `outlineBorderMaterial`, `outlineTextIos`, `outlineTextMaterial`.

```vue
<Chip delete-button @delete="removeTag(tag)">{{ tag }}</Chip>
```

## capacitor-preloader (Preloader)

Spinner (iOS 8-spoke activity indicator or Material circular SVG). Props: `component = 'span'`, `size: String = 'w-8 h-8'` (Vue). Slot: default. Colors: `iconIos`, `iconMaterial`. Angular: theme classes on the host only, no SVG.

## capacitor-progressbar (Progressbar)

Linear bar. Props: `component = 'span'`, `progress: Number = 0` (fraction 0 to 1). Colors: `bgIos`, `bgMaterial`, `trackBgIos`, `trackBgMaterial`.

```vue
<Progressbar :progress="0.4" />
```

## capacitor-card (Card)

Props: `margin: String = 'm-4'` (Vue), `header`, `footer: String`, `contentWrap: Boolean = true`, `contentWrapPadding: String = 'p-4'`, `raised`, `outline` (+ twins), `headerDivider`, `footerDivider: Boolean = false`. React adds `headerFontSizeIos = 'text-[17px]'`, `headerFontSizeMaterial = 'text-[22px]'`. Slots: `header`, default, `footer` (React: props).
Colors: `bgIos`, `bgMaterial`, `textIos`, `textMaterial`, `footerTextIos`, `footerTextMaterial`, `outlineIos`, `outlineMaterial`.

```vue
<Card outline header="Plan" footer="Billed monthly" header-divider>Pro, 10 apps</Card>
```

## capacitor-fab (Fab)

Floating action button. Props: `component` (Vue `'button'`, React `'a'`; renders `a` when `href` set), `href: String`, `text: String`, `textPosition: String = 'after'` (`before` | `after`), `touchRipple = true`. Slots: `icon`, `text`, default. React: `icon`, `text` props. Colors: `bgIos`, `bgMaterial`, `textIos`, `textMaterial`, `activeBgIos`, `activeBgMaterial`, `touchRipple`. Position it yourself, e.g. `class="fixed right-4-safe bottom-20-safe z-20"`.

```vue
<Fab class="fixed right-4-safe bottom-4-safe z-20" text="New" @click="create">
  <template #icon><PlusIcon class="w-6 h-6" /></template>
</Fab>
```

## capacitor-messages, -messages-title, -message

Chat thread.
- `Messages`: container. Props: `id`. Slot: default.
- `MessagesTitle`: centered date/section label. Props: `id`. Slot: default.
- `Message`: props `id`, `type: String = 'sent'` (`sent` | `received`), `name`, `text`, `header`, `footer`, `textHeader`, `textFooter`, `avatar: String`. Slots: `avatar`, `name`, `header`, `textHeader`, `text`, `textFooter`, `footer` (no default slot). React: same names as props.

```vue
<Messages>
  <MessagesTitle>Today</MessagesTitle>
  <Message type="received" name="Ana" text="Hi!" />
  <Message type="sent" text="Hello" />
</Messages>
```

Pair with `Messagebar` ([forms.md](forms.md)).

## capacitor-table, -table-head, -table-body, -table-row, -table-cell

Renders native `table`, `thead`, `tbody`, `tr`, `td`/`th` with theme styling. Props: `ios`, `material` on all; `colors` and `header: Boolean = false` on `TableRow` and `TableCell` (header styling). No `component` prop. Slot: default.

```vue
<Table>
  <TableHead><TableRow header><TableCell header>Name</TableCell><TableCell header>Size</TableCell></TableRow></TableHead>
  <TableBody><TableRow><TableCell>app.zip</TableCell><TableCell>2 MB</TableCell></TableRow></TableBody>
</Table>
```

## Style shells: capacitor-alert, -note, -avatar, -thumbnail, -skeleton

Base props only (`component = 'div'`, Avatar `'span'`), default slot (Skeleton has none):

| Slug | Look |
|------|------|
| `capacitor-alert` | inline banner `px-4 py-3 text-sm font-medium`, iOS `rounded-xl`, Material `rounded-lg elevation-1`. Not a dialog: use `Dialog` for alerts that block |
| `capacitor-note` | `text-xs uppercase font-medium tracking-wide px-4` helper text |
| `capacitor-avatar` | round initials/image holder, iOS `w-12 h-12`, Material `w-10 h-10` |
| `capacitor-thumbnail` | square media holder, iOS `w-14 h-14 rounded-lg`, Material `w-12 h-12 rounded-md` |
| `capacitor-skeleton` | `animate-pulse` block (`motion-reduce:animate-none`); size it with classes |

```vue
<Avatar>MD</Avatar>
<Skeleton class="h-4 w-32" />
```
