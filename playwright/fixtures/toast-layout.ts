import { createPinia } from 'pinia'
import { createApp, defineComponent, h, markRaw, nextTick } from 'vue'
import { toast } from 'vue-sonner'
import Toast from '../../src/components/Toast.vue'
import IconNotifications from '../../src/icons/notifications.svg?component'
import IconTerminal from '../../src/icons/terminal.svg?component'
import { i18n } from '../../src/modules/i18n'
import { showUploadReplicationToast } from '../../src/services/updateReplicationToast'
import '../../src/styles/style.css'

const state = {
  actions: [] as string[],
  cancels: [] as string[],
  mounted: false,
  showUpdate() {
    return toast('Capgo was updated to v30.4.0.', {
      duration: Number.POSITIVE_INFINITY,
      action: {
        label: 'What\'s new',
        onClick: () => state.actions.push('update'),
      },
    })
  },
  showCliFeed() {
    return toast('Bundle uploaded', {
      description: 'App: com.example.production-mobile-app',
      duration: Number.POSITIVE_INFINITY,
      icon: markRaw(IconTerminal),
      action: {
        label: 'View',
        onClick: () => state.actions.push('cliFeed'),
      },
    })
  },
  showLongAction() {
    return toast.info('Bundle deployment ready for rollout', {
      duration: Number.POSITIVE_INFINITY,
      action: {
        label: 'Open compatibility and rollout report details',
        onClick: () => state.actions.push('longAction'),
      },
    })
  },
  showDualButtons() {
    return toast.warning('Channel rollout paused', {
      description: 'Devices on production will stay on v30.3.1 until resumed.',
      duration: Number.POSITIVE_INFINITY,
      cancel: {
        label: 'Later',
        onClick: () => state.cancels.push('dualButtons'),
      },
      action: {
        label: 'Resume rollout',
        onClick: () => state.actions.push('dualButtons'),
      },
    })
  },
  showSimpleSuccess() {
    return toast.success('Bundle promoted to production channel successfully', {
      duration: Number.POSITIVE_INFINITY,
    })
  },
  showNoClose() {
    return toast.error('Signing credentials failed to load', {
      duration: Number.POSITIVE_INFINITY,
      dismissible: false,
      closeButton: false,
    })
  },
  showReplication() {
    showUploadReplicationToast({
      eventLabel: 'Bundle uploaded',
      route: '/app/com.example.app',
      actionLabel: 'View',
      onAction: () => state.actions.push('replication'),
    })
  },
  setDir(dir: 'ltr' | 'rtl') {
    document.documentElement.dir = dir
  },
  dismissAll() {
    toast.dismiss()
    state.actions.length = 0
    state.cancels.length = 0
  },
}

Object.assign(window, { toastLayoutPreview: state })

const PreviewNavbar = defineComponent({
  setup() {
    return () => h('header', {
      'data-test': 'preview-navbar',
      'class': 'sticky top-0 z-40 w-full shrink-0 border-b border-slate-700/80 bg-slate-800 px-2 sm:px-4',
    }, [
      h('div', { class: 'relative flex h-14 items-center justify-between gap-2 lg:h-12' }, [
        h('div', { class: 'flex min-w-0 items-center gap-2 text-sm font-medium text-white' }, [
          h('span', { class: 'truncate' }, 'Demo Org / My App'),
        ]),
        h('div', { class: 'flex shrink-0 items-center gap-1.5' }, [
          h('span', { class: 'd-badge d-badge-sm border-none bg-orange-500 font-semibold text-white' }, 'Free trial'),
          h('span', { class: 'hidden text-xs font-semibold text-amber-300 sm:inline sm:text-sm' }, '14 days left'),
          h('button', {
            type: 'button',
            class: 'd-btn d-btn-xs sm:d-btn-sm shrink-0 whitespace-nowrap border-none bg-orange-500 text-white',
          }, 'Upgrade'),
          h('button', {
            'type': 'button',
            'aria-label': 'Notifications',
            'class': 'd-btn d-btn-ghost d-btn-square d-btn-sm text-slate-300',
          }, [h(IconNotifications, { class: 'size-5' })]),
        ]),
      ]),
    ])
  },
})

const app = createApp(defineComponent({
  setup() {
    return () => h('div', { class: 'flex min-h-screen flex-col bg-slate-100 text-slate-700' }, [
      h(PreviewNavbar),
      h('main', { class: 'mx-auto w-full max-w-4xl flex-1 px-4 py-8' }, [
        h('div', { class: 'rounded-xl border border-slate-200 bg-white p-6 shadow-xs' }, [
          h('h1', { class: 'text-lg font-semibold text-slate-900' }, 'Toast layout preview'),
          h('p', { class: 'mt-1 text-sm text-slate-500' }, 'Triggers sonner notifications under the console header across desktop and mobile viewports.'),
        ]),
      ]),
      h(Toast),
    ])
  },
}))

app.use(createPinia())
app.use(i18n)
app.mount('#app')
void nextTick().then(() => {
  state.mounted = true
})
