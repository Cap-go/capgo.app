import type { Tab } from '~/components/comp_def'
import IconKey from '~icons/heroicons/key'
import IconSimulator from '~icons/heroicons/device-phone-mobile'
import IconBuild from '~icons/heroicons/wrench-screwdriver'

// Sub-tabs of Builds: the build history first, then cloud simulators, then the
// signing and OTA keys builds use.
export const buildTabs: Tab[] = [
  { label: 'builds', icon: IconBuild, key: '' },
  { label: 'simulators-tab', icon: IconSimulator, key: '/simulators' },
  { label: 'build-credentials-tab', icon: IconKey, key: '/credentials' },
]
