# Buttons and form controls

Conventions: see the top of [layout-navigation.md](layout-navigation.md). Inputs are controlled by props (`checked`, `value`); there is no `v-model`. Update state from events.

## capacitor-button (Button)

Props: `component: String = 'button'` (renders `a` when `href` set), `href: Boolean|String`, `disabled: Boolean = false`, `touchRipple: Boolean = true`, `inline: Boolean = false`, style flags `outline`, `clear`, `tonal`, `rounded`, `small`, `large`, `raised` (each with `Ios`/`Material` twins, default undefined), segmented flags `segmented`, `segmentedStrong`, `segmentedActive: Boolean = false`. Slot: default.
Style resolution: outline > clear > tonal > fill. Size: large > small > medium.
Colors: `fillBgIos`, `fillBgMaterial`, `fillTextIos`, `fillTextMaterial`, `fillActiveBgIos`, `fillActiveBgMaterial`, `fillTouchRipple`, `textIos`, `textMaterial`, `outlineBorderIos`, `outlineBorderMaterial`, `tonalBgIos`, `tonalBgMaterial`, `tonalTextIos`, `tonalTextMaterial`, `tonalActiveBgIos`, `activeBgIos`, `activeBgMaterial`, `disabledBg`, `disabledText`, `disabledBorder`, `touchRipple`.
Angular: all style/segmented flags + `disabled` as inputs; renders a real `<button type="button">`; bind `(click)` on the host.

```vue
<Button large rounded @click="save">Save</Button>
<Button outline small>Cancel</Button>
<Button tonal :colors="{ tonalBgIos: 'bg-pink-500/15', tonalActiveBgIos: 'active:!bg-pink-500/25' }">Tonal</Button>
```

## capacitor-checkbox (Checkbox)

Props: `component = 'label'`, `checked: Boolean = false`, `indeterminate: Boolean = false`, `name`, `value: String|Number`, `disabled`, `readonly: Boolean = false`, `touchRipple = true`. Emits `change(event)`. Slot: default (label text). React: `checked`/`defaultChecked`, `readOnly`, `onChange`. Angular inputs `checked`, `indeterminate`, `name`, `value`, `disabled`, `readonly`; output `checkedChange`.
Colors: `bgCheckedIos`, `bgCheckedMaterial`, `borderIos`, `borderMaterial`, `borderCheckedIos`, `borderCheckedMaterial`.

```vue
<Checkbox :checked="agree" @change="agree = $event.target.checked">I agree</Checkbox>
```

## capacitor-radio (Radio)

Props: `component = 'label'`, `checked`, `name`, `value`, `disabled`, `readonly`, `touchRipple = true`. Emits `change`. React `onChange`, `defaultChecked`, `readOnly`. Angular output `checkedChange`.

## capacitor-toggle (Toggle)

Switch (`input type="checkbox" role="switch"`). Props: `component = 'label'`, `checked: Boolean = false`, `name`, `value`, `disabled`, `readonly`, `touchRipple = true`. Vue: no declared emit; the native `change` from the inner input bubbles to the root, so `@change` works. React `onChange`, `defaultChecked`. Angular output `checkedChange`.
Colors: `bgIos`, `bgMaterial`, `checkedBgIos`, `checkedBgMaterial`, `thumbBgIos`, `thumbBgMaterial`, `checkedThumbBgIos`, `checkedThumbBgMaterial`, `borderMaterial`, `checkedBorderMaterial`.

```vue
<Toggle :checked="wifi" @change="wifi = !wifi" />
```

## capacitor-range (Range)

Native range input. Props: `inputId`, `name`, `value: Number`, `readonly`, `disabled: Boolean = false`, `step = 1`, `min = 0`, `max = 100`. Emits `input`, `change`, `focus`, `blur`. No slots. React adds `defaultValue`. Angular outputs `valueChange`, `checkedChange`, `focus`, `blur`. Colors: `valueBgIos`, `valueBgMaterial`, `thumbBgIos`, `thumbBgMaterial`.

```vue
<Range :value="vol" :min="0" :max="100" @input="vol = Number($event.target.value)" />
```

## capacitor-stepper (Stepper)

Props: `value: Number = 0`, `input: Boolean = false`, `inputType = 'text'`, `inputPlaceholder`, `inputDisabled`, `inputReadonly`, `buttonsOnly`, style flags `rounded`, `small`, `large`, `raised`, `outline` (+ twins), `touchRipple = true`, `minusLabel = 'Decrease'`, `plusLabel = 'Increase'`. Emits `input`, `change`, `focus`, `blur`, `minus`, `plus`. React: `onMinus`, `onPlus`, `inputReadOnly`, `defaultValue`.

```vue
<Stepper :value="qty" @minus="qty--" @plus="qty++" />
```

## capacitor-searchbar (Searchbar)

Props: `placeholder = 'Search'`, `value`, `inputId`, `inputStyle`, `disableButton: Boolean = false` (shows cancel button), `disableButtonText = 'Cancel'` (Vue), `clearButton: Boolean = true`. Emits `input`, `change`, `focus`, `blur`, `clear`, `disable`. No slots. React `onInput`, `onChange`, `onFocus`, `onBlur`, `onClear`, `onDisable`. Angular inputs `placeholder`, `value`, `inputId`, `clearButton`; outputs `valueChange`, `focus`, `blur`, `clear`.
Colors: `inputBgIos`, `inputBgMaterial`, `placeholderIos`, `placeholderMaterial`.

```vue
<Searchbar :value="q" disable-button @input="q = $event.target.value" @clear="q = ''" @disable="q = ''" />
```

## capacitor-list-input (ListInput)

Form row inside `List`. Props: `label`, `floatingLabel: Boolean`, `outline` (+ twins), `info: String`, `error: String`, `clearButton: Boolean`, `dropdown: Boolean`, `inputId`, `inputStyle`, `inputClass = ''`, native input attrs `name`, `value`, `type = 'text'` (also `'select'`, `'textarea'`), `inputmode`, `readonly`, `required`, `disabled`, `placeholder`, `size`, `accept`, `autocomplete`, `autocorrect`, `autocapitalize`, `spellcheck`, `autofocus`, `autosave`, `max`, `min`, `step`, `maxlength`, `minlength`, `multiple`, `pattern`, `tabindex`.
Emits `input`, `change`, `focus`, `blur`, `clear`. Slots: `label`, `media`, `info`, `error`, `input` (replaces the native control), default (`<option>`s when `type="select"`). React: camelCase attrs (`inputMode`, `readOnly`, `autoComplete`, `maxLength`...), `inputClassName`, `defaultValue`, `input` (custom input node), `onInput`, `onChange`, `onFocus`, `onBlur`, `onClear`. Angular inputs `label`, `placeholder`, `type`, `name`, `value`, `readonly`, `required`, `disabled`; outputs `valueChange`, `focus`, `blur`.

```vue
<List strong inset>
  <ListInput label="Email" type="email" placeholder="you@example.com" clear-button
    :value="email" @input="email = $event.target.value" @clear="email = ''" />
  <ListInput label="Country" type="select" dropdown :value="c" @change="c = $event.target.value">
    <option value="fr">France</option><option value="us">USA</option>
  </ListInput>
</List>
```

## capacitor-select (Select)

Vue: `List strong inset` + `ListInput type="select"`; prop `label = 'Select'`; default slot = `<option>`s; no value binding or events. React: style shell (`component = 'div'`, base props, children). Angular input: `label`. For bound selects use `ListInput type="select"`.

## capacitor-textarea (Textarea)

Vue: `List strong inset` + `ListInput type="textarea"`; props `label = 'Notes'`, `placeholder = ''`; no value binding or events. React: style shell. Angular inputs: `label`, `placeholder`. For bound text areas use `ListInput type="textarea"`.

## capacitor-messagebar (Messagebar)

Chat composer. Props: `id`, `name`, `value: String|Number`, `placeholder` (React default `'Message'`), `outline: Boolean = false`, `leftClass`, `rightClass = ''`, `disabled`, `textareaId`, `size`. Emits `input`, `change`, `focus`. Slots: `left`, `right`. React: `left`, `right` props, `leftClassName`, `rightClassName`.

```vue
<Messagebar :value="text" placeholder="Message" @input="text = $event.target.value">
  <template #right><Link toolbar @click="send">Send</Link></template>
</Messagebar>
```

## Style shells: capacitor-input-otp, capacitor-datetime, capacitor-picker

Base props only, default slot, no input logic:
- `InputOtp`: `flex gap-2 justify-center ... tracking-widest tabular-nums` card. Put your own `<input>`s inside.
- `Datetime`, `Picker`: padded rounded card. No calendar or wheel. Use native `<input type="date">` in a `ListInput` or a native picker plugin.
