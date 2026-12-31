import { defineComponent, h } from 'vue'

// Render the slot independently so typing in search or opening log filters
// skips unchanged cells. Vue still tracks row edits inside the table slot.
export default defineComponent({
  name: 'TableSearchContainer',
  // Changing this prop refreshes local dates without remounting focused rows.
  props: { timeZone: String },
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})
