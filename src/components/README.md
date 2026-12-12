## Components

Components in this dir will be auto-registered and on-demand, powered by [`unplugin-vue-components`](https://github.com/antfu/unplugin-vue-components).

### Reuse & Composability First

Before creating a new component, check **[docs/frontend-ui-components.md](../../docs/frontend-ui-components.md)** and **[DESIGN.md](../../DESIGN.md)**:

- Reuse an existing component whenever it fits the role.
- If an existing component almost fits, make it more composable (add backward-compatible optional props, slots, variants, or a shared composable) instead of creating a parallel near-duplicate.
- Follow the component decision matrix and reuse rules in [AGENTS.md](../../AGENTS.md#frontend-ui-components--reuse).

### Icons

Import console icons from `~icons/capgo/<name>`. The SVGs in `src/icons` use a 24 × 24 viewBox, rounded 1.85-unit strokes and `currentColor` for contrast. Use Capgo blue (`#119eff`) for one distinguishing detail. Keep status indicators and small controls monochrome so they inherit their context. Reserve external collections for third-party logos.
