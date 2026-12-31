import type { Component } from 'vue'
import { defineAsyncComponent, defineComponent, h } from 'vue'
import { useI18n } from 'vue-i18n'
import EmptyState from '~/components/EmptyState.vue'
import Spinner from '~/components/Spinner.vue'

// The console retries stale chunks with one page reload. Keep a way back
// if that retry also fails, even when setup replaces the whole page.
const BuildLoadError = defineComponent(() => {
  const { t } = useI18n()
  return () => h(EmptyState, { title: t('error-loading-data') }, {
    action: () => h('button', {
      type: 'button',
      class: 'mt-4 d-btn d-btn-primary',
      onClick: () => window.location.reload(),
    }, t('reload')),
  })
}, { inheritAttrs: false })

export function asyncBuildComponent<T extends Component>(loader: () => Promise<{ default: T }>) {
  return defineAsyncComponent({
    loader,
    loadingComponent: () => h(Spinner, { class: 'flex justify-center py-10' }),
    delay: 0,
    errorComponent: BuildLoadError,
  })
}
