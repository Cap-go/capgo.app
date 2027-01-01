declare module '*.vue' {
  import type { Component } from 'vue'

  const component: Component
  export default component
}

declare module '*.svg?component' {
  import type { FunctionalComponent } from 'vue'

  const component: FunctionalComponent
  export default component
}
