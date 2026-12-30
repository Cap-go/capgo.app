import { defineComponent, h } from 'vue'

// Render the slot independently so typing in search or opening log filters
// skips unchanged cells. Vue still tracks row edits inside the table slot.
export default defineComponent({
  name: 'TableSearchContainer',
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})
