import type { Tab } from '~/components/comp_def'
import IconKey from '~icons/heroicons/key'
import IconBuild from '~icons/heroicons/wrench-screwdriver'

// Sub-tabs of Builds: the build history first, then the signing and OTA keys
// builds use.
export const buildTabs: Tab[] = [
  { label: 'builds', icon: IconBuild, key: '' },
  { label: 'build-credentials-tab', icon: IconKey, key: '/credentials' },
]
