## Components

Components in this dir will be auto-registered and on-demand, powered by [`unplugin-vue-components`](https://github.com/antfu/unplugin-vue-components).

### Reuse & Composability First

Before creating a new component, check **[docs/frontend-ui-components.md](../../docs/frontend-ui-components.md)** and **[DESIGN.md](../../DESIGN.md)**:

- Reuse an existing component whenever it fits the role.
- If an existing component almost fits, make it more composable (add backward-compatible optional props, slots, variants, or a shared composable) instead of creating a parallel near-duplicate.
- Follow the component decision matrix and reuse rules in [AGENTS.md](../../AGENTS.md#frontend-ui-components--reuse).

### Icons

You can use icons from almost any icon sets by the power of [Iconify](https://iconify.design/).

It will only bundle the icons you use. Check out [`unplugin-icons`](https://github.com/antfu/unplugin-icons) for more details.
