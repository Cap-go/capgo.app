import type { Component, FunctionalComponent, Ref, ShallowRef, VNodeChild } from 'vue'
import type { ComposerTranslation } from 'vue-i18n'
import type { NavigationTarget } from '~/utils/navigationLink'

/**
 * Default table row type stays permissive so existing unparameterized
 * `TableColumn[]` call sites keep working. Prefer `TableColumn<MyRow>` when
 * typing a specific table.
 */
export type TableRow = any

export interface Stat {
  label: string | ComposerTranslation
  value: string | Ref<string> | number | Ref<number> | undefined
  link?: string
  hoverLabel?: string
  informationIcon?: FunctionalComponent | ShallowRef<FunctionalComponent>
}
export interface TableSort {
  [key: string]: 'asc' | 'desc' | null
}

/**
 * Defines a single action button configuration.
 */
export interface TableAction<T = TableRow> {
  icon: FunctionalComponent | ShallowRef<FunctionalComponent>
  onClick?: (item: T) => void
  to?: NavigationTarget | ((item: T) => NavigationTarget | null | undefined)
  visible?: (item: T) => boolean
  disabled?: (item: T) => boolean
  /** Accessible name and tooltip of the icon-only button. */
  title: string | ((item: T) => string)
  testId?: string | ((item: T) => string)
}

export interface TableColumn<T = TableRow> {
  label: string
  key: string
  mobile?: boolean
  sortable?: boolean | 'asc' | 'desc'
  head?: boolean
  icon?: FunctionalComponent | ShallowRef<FunctionalComponent>
  onClick?: (item: T) => void
  to?: (item: T) => NavigationTarget | null | undefined
  actions?: TableAction<T>[] // New property for multiple actions
  class?: string
  allowHtml?: boolean
  displayFunction?: (item: T) => string | number
  // Preferred way to render complex cell content without v-html
  renderFunction?: (item: T) => VNodeChild
}

export interface Tab<T = TableRow> {
  label: string
  icon?: FunctionalComponent | ShallowRef<FunctionalComponent>
  key: string
  to?: NavigationTarget
  href?: string
  badge?: string
  /** i18n key for a one-line, plain-language explanation of the destination. */
  description?: string
  /** Tabs sharing a group are rendered together, with a divider between groups. */
  group?: string
  onClick?: (elem: T | undefined) => void
  redirect?: boolean
  children?: Tab<T>[]
}

export interface BreadcrumbOption {
  id: string
  label: string
  subtitle?: string
  icon?: Component
  iconUrl?: string | null
  iconLoading?: boolean
  iconFallback?: string
  badge?: string
  active: boolean
  groupLabel?: string
  dividerBefore?: boolean
  to?: NavigationTarget
  onSelect: () => void
  action?: {
    label: string
    title?: string
    icon: Component
    to?: NavigationTarget
    onClick: () => void
  }
}

export interface BreadcrumbFooterAction {
  id: string
  label: string
  count?: number
  icon?: Component
  testId?: string
  to?: NavigationTarget
  onSelect: () => void
}

export interface BreadcrumbSegment {
  id: string
  label: string
  iconUrl?: string | null
  iconLoading?: boolean
  iconFallback?: string
  to?: NavigationTarget
  options?: BreadcrumbOption[]
  searchable?: boolean
  footerActions?: BreadcrumbFooterAction[]
  testId?: string
}
