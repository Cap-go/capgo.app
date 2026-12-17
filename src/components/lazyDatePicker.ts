import { defineAsyncComponent } from 'vue'

export const VueDatePicker = defineAsyncComponent(async () => {
  const [picker] = await Promise.all([
    import('@vuepic/vue-datepicker'),
    import('@vuepic/vue-datepicker/dist/main.css'),
  ])
  return picker.VueDatePicker
})
