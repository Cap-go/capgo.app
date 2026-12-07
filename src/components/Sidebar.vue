<script setup lang="ts">
import { onClickOutside } from '@vueuse/core'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { isSpoofTab, useAppNavigation } from '~/composables/useAppNavigation'
import { useMainStore } from '~/stores/main'
import DropdownProfile from '../components/dashboard/DropdownProfile.vue'
import GettingStartedNav from '../components/dashboard/GettingStartedNav.vue'
import LogAsDialogField from './LogAsDialogField.vue'

const props = defineProps<{
  sidebarOpen: boolean
  sidebarCollapsed?: boolean
}>()

const emit = defineEmits(['closeSidebar'])
const main = useMainStore()
const isRail = computed(() => !!props.sidebarCollapsed)
const { t } = useI18n()
const sidebar = useTemplateRef('sidebar')
// Help, community and staff links live in the account menu at the bottom.
const {
  tabs,
  openTab,
  isTabActive,
  tabLabel,
  spoofLoading,
} = useAppNavigation({ onNavigate: () => emit('closeSidebar') })

// The account menu is teleported to the body, so clicks inside it are not outside the drawer.
onClickOutside(sidebar, () => emit('closeSidebar'), { ignore: ['[data-test="sidebar-account-menu"]'] })
</script>

<template>
  <div>
    <!-- Sidebar backdrop (mobile only) -->
    <div
      class="fixed inset-0 transition-opacity duration-200 lg:hidden z-60"
      :class="{
        'bg-slate-900/50 cursor-pointer': props.sidebarOpen,
        'bg-slate-900/0 pointer-events-none': !props.sidebarOpen,
      }"
      aria-hidden="true"
      @click="emit('closeSidebar')"
    />

    <!-- Sidebar -->
    <div
      id="sidebar"
      ref="sidebar"
      class="fixed z-60 left-4 top-16 h-[calc(100%-4rem)] w-64 flex shrink-0 flex-col overflow-x-hidden bg-slate-800 rounded-xl shadow-lg transition-transform duration-200 ease-out motion-reduce:!transition-none lg:static lg:left-0 lg:top-0 lg:h-full lg:overflow-hidden lg:bg-slate-800 lg:rounded-none lg:shadow-none lg:translate-x-0 lg:transition-[width] lg:duration-500 lg:ease-in-out"
      :class="{
        'translate-x-0': props.sidebarOpen,
        '-translate-x-[120%]': !props.sidebarOpen,
        'lg:w-64': !isRail,
        'lg:w-12': isRail,
      }"
    >
      <div
        class="flex h-full w-64 min-w-64 flex-col transition-[padding-inline] duration-500 ease-in-out motion-reduce:!transition-none"
        :class="isRail ? 'px-0' : 'px-3'"
      >
        <!-- Sidebar header -->
        <div class="flex border-b shrink-0 border-slate-800 lg:border-slate-700 py-4">
          <router-link
            class="group flex items-center rounded-lg cursor-pointer focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-none focus:ring-offset-slate-800"
            to="/apps"
            aria-label="Capgo - Go to dashboard"
          >
            <span class="flex w-12 h-11 shrink-0 items-center justify-center">
              <img src="/capgo.webp" alt="Capgo logo" class="w-8 h-8 shrink-0">
            </span>
            <!-- The rail is 48px wide: hide the wordmark so its first letter does not peek past the logo. -->
            <CapgoWordtype
              class="-ml-1 h-6 w-auto shrink-0 text-slate-200 transition-[opacity,translate,color] duration-300 ease-in-out group-hover:text-white motion-reduce:transition-none"
              :class="isRail ? 'pointer-events-none -translate-x-3 opacity-0' : 'translate-x-0 opacity-100'"
              :aria-hidden="isRail"
            />
          </router-link>
        </div>

        <GettingStartedNav :compact="isRail" />

        <!-- Organization dropdown -->
        <div class="shrink-0 py-2">
          <dropdown-organization v-if="main.user" :compact="isRail" />
        </div>

        <!-- Navigation: the few destinations people use most, in usage order -->
        <nav
          class="flex-1 overflow-y-auto py-2"
          :aria-label="t('pages')"
        >
          <ul class="space-y-1" data-test="sidebar-nav">
            <li v-for="tab in tabs" :key="tab.key">
              <button
                type="button"
                class="group relative min-h-11 d-btn d-btn-ghost flex justify-start items-center w-full h-auto p-0 rounded-md border-none shadow-none transition-colors duration-150 ease-out cursor-pointer lg:rounded-lg active:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-azure-500 text-slate-200 lg:text-slate-200 lg:hover:bg-slate-700/50 hover:bg-slate-700/50"
                :class="{
                  'hover:bg-slate-700/50 lg:hover:bg-slate-700/50': !isTabActive(tab.key),
                  'bg-slate-700 text-white lg:bg-slate-700 lg:text-white': isTabActive(tab.key),
                  'cursor-default': isTabActive(tab.key),
                  'opacity-50 cursor-not-allowed': isSpoofTab(tab) && spoofLoading,
                }"
                :disabled="isSpoofTab(tab) && spoofLoading"
                :title="isRail ? tabLabel(tab) : undefined"
                :aria-label="tabLabel(tab)"
                :aria-current="isTabActive(tab.key) ? 'page' : undefined"
                @click="openTab(tab)"
              >
                <span
                  v-if="isTabActive(tab.key)"
                  class="absolute left-1 w-1 h-5 -translate-y-1/2 rounded-full top-1/2 bg-azure-500"
                  aria-hidden="true"
                />
                <span class="flex w-12 h-10 shrink-0 items-center justify-center">
                  <Spinner v-if="isSpoofTab(tab) && spoofLoading" size="w-5 h-5" />
                  <component :is="tab.icon" v-else class="w-5 h-5 transition-colors duration-150 shrink-0" :class="{ 'text-azure-500': isTabActive(tab.key), 'text-slate-400 group-hover:text-slate-300 lg:text-slate-400 lg:group-hover:text-slate-300': !isTabActive(tab.key) }" />
                </span>
                <span
                  class="flex items-center pr-3 font-medium capitalize whitespace-nowrap text-sm"
                  :class="[
                    isTabActive(tab.key) ? 'text-white' : 'text-slate-300 group-hover:text-white',
                  ]"
                >
                  {{ isSpoofTab(tab) && spoofLoading ? t('loading') : tabLabel(tab) }}
                </span>
              </button>
            </li>
          </ul>
        </nav>

        <!-- User menu -->
        <div class="mt-auto shrink-0 pt-2 lg:border-t lg:border-slate-700 lg:mt-0">
          <div v-if="main.user" class="flex items-center">
            <DropdownProfile class="w-full" :compact="isRail" @navigate="emit('closeSidebar')" />
          </div>
        </div>
      </div>
    </div>
    <LogAsDialogField />
  </div>
</template>
