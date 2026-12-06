# Lists and list-like items

Conventions: see the top of [layout-navigation.md](layout-navigation.md).

## capacitor-list (List)

`ul` wrapper for `ListItem`, `ListInput`, `ListButton`. Props: `margin: String = 'my-8'` (Vue), `dividers: Boolean` (twins `dividersIos = true`, `dividersMaterial = false`), `inset`, `strong`, `outline` (+ twins, default false), `nested: Boolean = false`, `menuList: Boolean = false`. Slot: default.
Colors: `strongBgIos`, `strongBgMaterial`, `outlineIos`, `outlineMaterial`. Angular inputs: `nested`, `menuList`, `strong`, `inset`.

```vue
<List strong inset>
  <ListItem title="Wi-Fi" after="Home" link @click="open('wifi')" />
  <ListItem title="Notifications">
    <template #after><Toggle :checked="n" @change="n = !n" /></template>
  </ListItem>
</List>
```

## capacitor-list-item (ListItem)

Props:
- Content: `title`, `subtitle`, `text`, `after`, `media`, `header`, `footer: String`
- Link: `link: Boolean`, `href: Boolean|String`, `target: String`, `linkComponent = 'a'`, `linkProps: Object = {}`, `chevron: Boolean` (twins `chevronIos = true`, `chevronMaterial = true`; shown only for links). An item is a link when `href`, `link` or `menuListItem` is set.
- Label: `label: Boolean = false` (renders `<label>`, for wrapping a Checkbox/Radio)
- Group: `groupTitle: Boolean = false` (renders a section title row), `contacts: Boolean` (contacts-style group titles)
- Menu: `menuListItem`, `menuListItemActive: Boolean = false`
- Styling: `dividers: Boolean`, `strongTitle: String|Boolean = 'auto'`, `mediaClass`, `innerClass`, `contentClass`, `titleWrapClass: String = ''`, `titleFontSizeIos = 'text-[17px]'`, `titleFontSizeMaterial = 'text-[16px]'`, `touchRipple = true`
Slots: `media`, `header`, `title`, `after`, `subtitle`, `text`, `footer`, `inner`, `content`, default. React: same names as props (ReactNode), plus `innerChildren`, `contentChildren`, `chevronIcon`, `*ClassName`. Angular input: `menuListItem`.
Colors: `primaryTextIos`, `primaryTextMaterial`, `secondaryTextIos`, `secondaryTextMaterial`, `activeBgIos`, `activeBgMaterial`, `groupTitleBgIos`, `groupTitleBgMaterial`, `groupTitleContacts{Bg,Text}{Ios,Material}`, `menuListItem{Bg,Text}{Ios,Material}`, `menuListItemActive{Bg,Text}{Ios,Material}`, `touchRipple`.

```vue
<ListItem label title="Remember me">
  <template #media><Checkbox component="div" :checked="r" @change="r = !r" /></template>
</ListItem>
```

## capacitor-list-group (ListGroup)

`<li>` with a nested `List`. Props: List props (`margin`, `dividers`, `inset`, `strong`, `outline` + twins, `menuList`). Typical use: grouped sections with a `ListItem group-title` first.

```vue
<List strong>
  <ListGroup><ListItem group-title title="A" /><ListItem title="Aaron" /></ListGroup>
</List>
```

## capacitor-list-button (ListButton)

Full-width button row. Props: `component = 'li'`, `href: String`, `target`, `type`, `value`, `linkComponent = 'a'`, `linkProps = {}`, `touchRipple = true`. Slot: default.

## capacitor-menu-list / capacitor-menu-list-item

- `MenuList`: `List` with `menuList: true`, accepts List props.
- `MenuListItem`: `ListItem` with `menuListItem: true`; extra props `href: String`, `active` (maps to `menuListItemActive`). Same slots as ListItem.

```vue
<MenuList>
  <MenuListItem title="Inbox" :active="page === 'inbox'" @click="page = 'inbox'" />
</MenuList>
```

## Style shells (no behavior)

Base props only (`component = 'div'`, `colors`, `ios`, `material`), default slot:

| Slug | Look | Missing behavior |
|------|------|------------------|
| `capacitor-item-sliding` | `mb-2 overflow-hidden`, rounded theme bg | no swipe actions |
| `capacitor-reorder` | `mb-2`, rounded theme bg | no drag reorder |
| `capacitor-accordion` | `overflow-hidden`; iOS `rounded-xl hairline`, Material `rounded-2xl elevation-1` | no expand/collapse |
| `capacitor-accordion-item` | full-width row (`component = 'button'`) with trailing chevron; iOS hairline between items | no open state or content panel |
| `capacitor-infinite-scroll` | small centered text pill | no scroll detection or loading |
| `capacitor-refresher` | small centered text pill | no pull-to-refresh |

For expand/collapse, toggle content yourself under `AccordionItem` (or use `<details>`). For pull-to-refresh, swipe and reorder, implement gestures or use a plugin.
