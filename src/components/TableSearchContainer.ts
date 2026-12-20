import { defineComponent, h } from 'vue'

// Read the search model in its own render effect. Typing should update the
// field without evaluating every table cell before the debounced reload.
export default defineComponent({
  name: 'TableSearchContainer',
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})
