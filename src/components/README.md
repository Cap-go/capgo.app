## Components

Components in this dir will be auto-registered and on-demand, powered by [`unplugin-vue-components`](https://github.com/antfu/unplugin-vue-components).

### Reuse & Composability First

Before creating a new component, check **[docs/frontend-ui-components.md](../../docs/frontend-ui-components.md)** and **[DESIGN.md](../../DESIGN.md)**:

- Reuse an existing component whenever it fits the role.
- If an existing component almost fits, make it more composable (add backward-compatible optional props, slots, variants, or a shared composable) instead of creating a parallel near-duplicate.
- Follow the component decision matrix and reuse rules in [AGENTS.md](../../AGENTS.md#frontend-ui-components--reuse).

### Icons

Import local SVGs as Vue components, for example `import IconKey from '~/icons/key.svg?component'`. Reuse the same source with `?raw` for native tab bar descriptors. The console builds icons with Vue’s template compiler. Keep them static, with a square viewBox, no scripts, embedded styles or external assets.

Use `currentColor` so status, hover and disabled colors are inherited. A small secondary detail can use `var(--nav-icon-accent, currentColor)`. Only active sidebar items set the accent. Check new drawings at 14 and 20 pixels in light and dark themes.

Third-party marks in `src/icons/brands` are from [Simple Icons 16.27.0](https://github.com/simple-icons/simple-icons/tree/16.27.0) ([CC0](https://github.com/simple-icons/simple-icons/blob/16.27.0/LICENSE.md)). Trademarks belong to their respective owners.
