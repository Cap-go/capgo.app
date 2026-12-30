import { defineComponent, h } from 'vue'

// Give the slot its own render effect so toolbar changes skip unchanged rows.
// Vue still tracks reactive reads inside the slot, including in-place row edits.
export default defineComponent({
  name: 'TableSection',
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})
