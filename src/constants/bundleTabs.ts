import type { Tab } from '~/components/comp_def'
import IconManifest from '~/icons/clipboard-list.svg?component'
import IconHistory from '~/icons/clock.svg?component'
import IconEye from '~/icons/eye.svg?component'
import IconInfo from '~/icons/info.svg?component'
import IconPuzzle from '~/icons/puzzle.svg?component'

export const bundleTabs: Tab[] = [
  { label: 'info', icon: IconInfo, key: '' },
  { label: 'manifest', icon: IconManifest, key: '/manifest' },
  { label: 'dependencies', icon: IconPuzzle, key: '/dependencies' },
  { label: 'history', icon: IconHistory, key: '/history' },
  { label: 'preview-tab', icon: IconEye, key: '/preview' },
]
