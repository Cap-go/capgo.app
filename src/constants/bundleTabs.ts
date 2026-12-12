import type { Tab } from '~/components/comp_def'
import IconManifest from '~icons/capgo/clipboard-list'
import IconHistory from '~icons/capgo/clock'
import IconEye from '~icons/capgo/eye'
import IconInfo from '~icons/capgo/info'
import IconPuzzle from '~icons/capgo/puzzle'

export const bundleTabs: Tab[] = [
  { label: 'info', icon: IconInfo, key: '' },
  { label: 'manifest', icon: IconManifest, key: '/manifest' },
  { label: 'dependencies', icon: IconPuzzle, key: '/dependencies' },
  { label: 'history', icon: IconHistory, key: '/history' },
  { label: 'preview-tab', icon: IconEye, key: '/preview' },
]
