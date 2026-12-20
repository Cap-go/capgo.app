# Frontend UI Components & Reuse Guide

Reference catalog for `src/components/` and `src/composables/`. Use this alongside [DESIGN.md](../DESIGN.md) and [AGENTS.md](../AGENTS.md) before creating or modifying console UI.

## Core Rule: Reuse & Compose First

Before creating a new `.vue` component in `src/components/`:

1. **Check the catalog below and `src/components/` first.** Components in `src/components/` are auto-registered via `unplugin-vue-components` (see `src/components.d.ts`).
2. **Reuse an existing component as-is** whenever it already covers the layout, state, or interaction.
3. **Extend an existing component to be more composable** when it almost fits:
   - Add named slots (`header`, `actions`, `footer`, `prefix`, `suffix`, `trigger`), optional props (`size`, `variant`, `align`, `density`, `flush`), or shared composables instead of cloning a similar component with a new name.
   - Keep new props optional with backward-compatible defaults so existing callers keep working without changes.
   - Use `defineOptions({ inheritAttrs: false })` + `v-bind="attrs"` when wrapping native form controls (as in `FormField.vue` and `FormCheckbox.vue`).
4. **Only add a new shared component** when no existing primitive fits the role AND the pattern is reused across 2+ screens (or replaces duplicated markup across existing screens).
5. **Do not duplicate base primitives inside feature components.** Never hand-roll a new modal backdrop (`fixed inset-0` / raw `<dialog>`), floating popover positioning, page loader, empty state, table toolbar, or clipboard helper when a canonical primitive or composable exists.

---

## Component Decision Matrix (What to Use for What)

### Page & Layout Shells

| Need | Use | Notes / How to Compose |
| --- | --- | --- |
| Standard `/app/:app/...` page wrapper with loading & not-found handling | `src/components/dashboard/AppPageFrame.vue` + `src/composables/useAppPage.ts` | Supports `card` and `flush` props. Do not manually repeat `v-if="found \|\| loading" ... <AppPageNotFound v-else />`. |
| Missing/unknown app state | `src/components/dashboard/AppPageNotFound.vue` | Thin wrapper around `EmptyState.vue`. |
| Auth / login / signup / password pages | `src/components/auth/AuthPageShell.vue` | Two-column hero + card shell with `cardTitle`, `cardDescription`, `cardKicker`, `cardWidthClass`, and slots. |
| App onboarding full-page frame | `src/components/dashboard/AppOnboardingPageFrame.vue` + `AppOnboardingHeader.vue` | Use for onboarding flows instead of duplicating centered onboarding chrome. |

### Headers, Intros & Navigation

| Need | Use | Notes / How to Compose |
| --- | --- | --- |
| Canonical console page or section header with title, collapsible "(i)" explanation pill, docs link, badges, and right-aligned actions | `src/components/PageHeader.vue` | Single source of truth for every page title (`size="page"` default: `text-2xl font-bold tracking-tight text-slate-900 dark:text-white`) and nested panel heading (`size="section"`). Pass `help` (+ optional `helpLabel`, `helpGroup`, `docsUrl`) for the standardized collapsed-by-default `(i)` explanation pill and expandable card. Use `description` only for urgent inline status/error context. Supports `#badges`, `#actions`, `#help-extra`, and default slot. Never hand-roll ad hoc `<h1>`/`<h2>` page headers. |
| Educational intro wrapper with docs link for top-level/app sections | `src/components/SectionIntro.vue` | Composes `PageHeader` with `help` / `docsUrl` (collapsed by default behind the "What is ...?" pill); supports `#actions`. |
| Single-row horizontal tab bar or in-page segmented toggle (with native Capacitor navbar segment support) | `src/components/Tabs.vue` | Supports `tabs`, `noWrap`, tab `group` dividers, `#primary-end`, `inline` (segmented pill switch for sibling views inside a page), and native-only `secondaryTabs` for Capacitor navbar segments. Never stack two horizontal tab rows on web; use `SectionSubNav.vue` for sub-pages. |
| Contextual left sub-navigation (desktop) and grouped section picker (mobile) | `src/components/SectionSubNav.vue` + `src/utils/sectionSubNav.ts` | Standard DevTools pattern for Settings (Organization + Account groups) and App sub-sections (`Observe`, `Builds`, `Settings`, resource details). Shows all items with full labels and group headings on desktop, and a compact labeled dropdown picker on mobile. |

### Modals & Dialogs

| Need | Use | Notes / How to Compose |
| --- | --- | --- |
| Confirmations, destructive warnings, alerts, or single-step prompts | `useDialogV2Store()` (`src/stores/dialogv2.ts`) + global `src/components/DialogV2.vue` | Supports `size` (`sm`–`4xl`), `buttons` with roles (`primary`, `secondary`, `danger`, `cancel`), `placement: 'start'`, async pending state, focus trap, and Escape/route-change close. Use `<Teleport to="#dialog-v2-content" defer>` only when custom body controls are needed. **Singleton:** never stack two `DialogV2` modals. |
| Declarative slot-based modal (multi-section forms, embedded iframes, or modals that must not clobber `DialogV2`) | `src/components/billing/BillingModal.vue` *(generalize into a shared `ModalDialog.vue` when touching non-billing modals)* | Provides `title`, `description`, `size`, `busy`, `flush`, `headerless`, `#default`, `#footer`, focus restore, and Escape/backdrop handling. Do **not** add new hand-rolled `<Teleport to="body"><dialog>` or `fixed inset-0` modals. |
| Table filter modal | `src/components/FilterModal.vue` + `src/composables/useFilterModal.ts` | Used by `DataTable.vue` and `TableLog.vue`. |

### Popovers & Floating Panels

| Need | Use | Notes / How to Compose |
| --- | --- | --- |
| Inline "?" / info explanation popover next to a label or heading | `src/components/InfoPopover.vue` | Supports `label`, `align` (`left` \| `right`), and default slot. |
| Viewport-clamped floating panel anchored to a trigger (e.g., inside overflowing tables/scroll containers) | `src/composables/useAnchorPopover.ts` *(wrap into a shared `AnchorPopover.vue` when adding another anchored popover)* | Handles fixed positioning, viewport clamping, hover/click on fine vs coarse pointers, click-outside, Escape, and resize/scroll repositioning. Never write a new `getBoundingClientRect()` placement loop. |

### Tables & Key-Value Rows

| Need | Use | Notes / How to Compose |
| --- | --- | --- |
| Paginated, searchable, sortable, filterable, or exportable data table | `src/components/DataTable.vue` + `src/components/RenderCell.ts` (`TableColumn` in `src/components/comp_def.ts`) | Includes toolbar, search, `FilterModal`, CSV export, column sorting, skeleton loading, empty state, mass-select, and responsive mobile cards. Prefer extending `DataTable.vue` with slots/props over writing raw `<table>` markup. |
| Time-range log/deployment tables with "Load older" pagination | `src/components/TableLog.vue` | Used by `LogTable.vue` and `DeploymentTable.vue`. |
| Settings or detail key-value row (read-only, link, inline-editable, or paired with a `Toggle`) | `src/components/package/InfoRow.vue` | Responsive phone/desktop layout with `label`, `value`, `editable`, `readonly`, `stacked`, `#start`, and default slot. |

### Forms & Controls

| Need | Use | Notes / How to Compose |
| --- | --- | --- |
| Labelled text, email, password, number, url, search, or tel input with help & validation | `src/components/forms/FormField.vue` | Supports `prefixIcon`, `#prefix`, `#suffix`, `help`, `errors`, `validationVisibility`, and forwarded native attributes. |
| Labelled checkbox with optional help text | `src/components/forms/FormCheckbox.vue` | Supports `label`, `#label`, `help`, `disabled`. |
| On/off switch (e.g., settings rows) | `src/components/Toggle.vue` | Emits `update:value` and `change`. |
| Standalone search input with magnifying glass icon | `src/components/forms/SearchInput.vue` | Accessible `sr-only` label + `d-input`. |
| Organization/app RBAC role selector | `src/components/forms/RoleSelect.vue` + `RoleCapabilitiesHint.vue` | Supports `showCapabilities` to explain permissions for the selected role. |
| Date range selector with presets | `src/components/DateRangePicker.vue` | Used with log/analytics ranges. |
| CAPTCHA widget | `src/components/VueTurnstile.vue` | Standard Turnstile wrapper. |
| Buttons, native selects, badges | DaisyUI `d-btn`, `d-select`, `d-badge` | Follow color/radius rules in [DESIGN.md](../DESIGN.md). |

### Loading, Empty, Error & Gated States

| Need | Use | Notes / How to Compose |
| --- | --- | --- |
| Full-page loading state | `src/components/PageLoader.vue` | Wraps `CapgoLoader.vue` with accessible `<output>` and optional `label`. |
| Branded card/panel loading mark | `src/components/CapgoLoader.vue` | Quarter-turn Capgo mark for major waits. |
| Inline or in-button loading spinner | `src/components/Spinner.vue` | Accepts `size` and `color`. Do not paste new raw animated `<svg>` spinners. |
| Page or section empty / not-found state | `src/components/EmptyState.vue` | Accepts `title`, `description`, `icon`, `iconClass`, and `#action`. Extend with a `compact` prop when needed inside cards rather than duplicating empty-state markup. |
| Org access failure card (password policy / 2FA / subscription required) | `src/components/FailedCard.vue` | Handles prioritized org-level blockers. |
| Unpaid organization gate | `src/components/UnpaidState.vue` (full-page) / `src/components/PaymentRequiredModal.vue` (overlay) | Keep copy variants unified via `src/services/paymentRequired.ts`. |

### Charts, KPI Tiles & Analytics Controls

| Need | Use | Notes / How to Compose |
| --- | --- | --- |
| Dashboard/analytics chart container (title, total, unit, evolution badge, loading/refreshing/error/demo/empty states) | `src/components/dashboard/ChartCard.vue` + `chartCardDensity.ts` | Supports `compact`/`dense` density via provide/inject and `#header` slot. Always wrap charts in `ChartCard.vue`. |
| Lazy-loaded Chart.js components | `src/components/dashboard/lazyCharts.ts` | Always import `Bar`, `Line`, etc. from `lazyCharts.ts` to keep initial bundles small. |
| Scrollable horizontal chart legend | `src/components/dashboard/ChartLegend.vue` + `chartLegend.ts` | Use with multi-series app/channel charts. |
| Day-window segmented control (`1d` / `3d` / `7d` / `30d`) | `src/components/dashboard/PeriodDaySelector.vue` + `src/composables/usePeriodDaysQuery.ts` | Reuse instead of writing a custom period pill bar. |
| Refresh / reload toolbar button | `src/components/RefreshButton.vue` | Unified quiet-surface refresh control (`size`: `'md'` matches `PeriodDaySelector` height, `'sm'` matches compact/table toolbars; `variant`: `'surface'` \| `'embedded'`; `iconOnly`, `hideLabelOnMobile`, `loading`, `label`). Reuse instead of hand-coding `d-btn-outline` refresh buttons. |
| Billing-period vs 30-day & daily vs cumulative chart controls | `src/components/dashboard/BuildChartControls.vue` | Reuse/extend for billing-cycle analytics toolbars. |
| Single KPI summary tile (title, formatted number, delta badge, subtitle, loading state) | `src/components/dashboard/NativeDeviceMetricCard.vue` | Extend (e.g., string values/slots) rather than hand-coding another `p-4 bg-white border rounded-xl` KPI tile. |
| Scoped async request loading/refreshing/error state | `src/composables/useDashboardRequestState.ts` | Prevents stale response races across org/app/period switches. |

### Notifications, Banners & Prompts

| Need | Use | Notes / How to Compose |
| --- | --- | --- |
| Transient toast messages | `toast.success/error/info(...)` from `vue-sonner` (mounted via `src/components/Toast.vue`) | Never build custom toast UI. |
| Org billing status banner in navbar/shell | `src/components/Banner.vue` | Single source of truth for trial/limit/upgrade status. |
| App-level clickable status banners | `src/components/dashboard/CompatibilityBanner.vue`, `ReleaseBanner.vue` | Share the same clickable banner structure; generalize before adding a 3rd variant. |
| Dismissible tip that collapses to a re-openable pill | `src/components/CreditsOnlyTip.vue` / `src/components/SectionIntro.vue` | Extract a shared `DismissibleTip.vue` if adding another dismiss-to-pill callout. |

---

## Known Mutualization Opportunities (Refactor Backlog)

When modifying any area below, prefer consolidating toward the target shared primitive instead of adding another copy:

1. **Generalize `BillingModal.vue` → `ModalDialog.vue`**
   - *Current duplication*: `ChannelSetupOnboardingDialog.vue`, `LegacyChannelSelfModal.vue`, `WebhookForm.vue`, `WebhookDeliveryLog.vue`, `FilterModal.vue`, `DateRangePicker.vue`, `RoleCapabilitiesHint.vue`, `ApiKeys.vue`, `Groups.[id].vue`, and `login-cli.vue` each hand-roll `<Teleport to="body"><dialog>` or `fixed inset-0` modals.
   - *Target*: Extract a general `ModalDialog.vue` (sizes, `busy`, `flush`, `headerless`, `#header`/`#default`/`#footer`, focus management, Escape/backdrop) and keep `BillingModal.vue` as a thin wrapper that toggles `setBillingModalOpen`.
2. **Unify daily/cumulative stacked charts (`*Chart.vue` and `*StatsCard.vue`)**
   - *Current duplication*: `BundleUploadsChart.vue` (208L) and `DeploymentStatsChart.vue` (240L) share ~90% of their dataset, color, `todayLineOptions`, `chartOptions`, `ChartLegend`, and `Bar`/`Line` toggle code; `UpdateStatsChart.vue` (211L), `LineChartStats.vue` (391L), `BuildStatsChart.vue` (80L), and `BuildTimeChart.vue` (56L) repeat the same Chart.js shell. `BundleUploadsCard.vue`, `DeploymentStatsCard.vue`, and `UpdateStatsCard.vue` also repeat `useDashboardRequestState` + demo-mode + `ChartCard` wiring.
   - *Target*: A composable `DailySeriesChart.vue` (taking normalized series, breakdown click handler, legend flag, and chart options) and a shared composable for org/app daily stats + demo fallback.
3. **Extract `useCopyToClipboard` + `CopyButton.vue` / `CommandBlock.vue`**
   - *Current duplication*: 28 `.vue` files (32 call sites) re-implement `navigator.clipboard.writeText(...)` + `try/catch` + `toast.success/error` + copied state, and onboarding/docs screens (`AppOnboardingSetupChecklist.vue`, `AppOnboardingFlow.vue`, `StepsBuild.vue`, `StepsBundle.vue`, `CiCdSetupGuide.vue`, `LegacyChannelSelfModal.vue`, `McpConnectCard.vue`, `mcp.vue`, `PluginAdoptionPanel.vue`) duplicate the dark `bg-slate-950` copyable CLI command box.
   - *Target*: A shared `useCopyToClipboard()` composable + `CopyButton.vue` and `CommandBlock.vue` primitives.
4. **Wrap `useAnchorPopover.ts` into a composable `AnchorPopover.vue` (or extend `InfoPopover.vue`)**
   - *Current duplication*: `BundleChannelsPopover.vue` and `LogMetadataPopover.vue` repeat identical `useAnchorPopover` + finePointer hover/click + `<Teleport to="body"><div role="dialog">` markup; `ChannelOverrideRetentionNotice.vue` (166L) and `AuditLogTable.vue` re-implement fixed viewport positioning from scratch.
   - *Target*: One composable popover primitive supporting trigger slot, `align`, `width`, `mode` (`click` \| `hover`), and `teleport`.
5. **Unify segmented controls & analytics toolbars**
   - *Current duplication*: `Usage.vue` (lines 954–1015) duplicates the exact Daily/Cumulative + Billing Period/Last 30 Days + Reload toolbar from `BuildChartControls.vue`; `NativeReleaseStatsPanel.vue` duplicates `PeriodDaySelector.vue`'s segmented pill styling.
   - *Target*: A generic `SegmentedControl.vue` primitive used by `PeriodDaySelector.vue` and `BuildChartControls.vue`, and reuse `BuildChartControls.vue` in `Usage.vue`.
6. **Generalize `NativeDeviceMetricCard.vue` into a shared `MetricCard.vue`**
   - *Current duplication*: Inline KPI tile grids (`p-4 bg-white border rounded-xl shadow-sm ...`) are repeated across `OrgNativeBuildStatsPanel.vue`, `OrgNotificationStatsPanel.vue`, `DevicesStats.vue`, `NativeReleaseStatsPanel.vue`, and `BundleInstallStatsPanel.vue`.
   - *Target*: Promote/extend `NativeDeviceMetricCard.vue` (accepting formatted `string | number`, optional `hint`/`subtitle`, `evolution`, `loading`, and `#default` slot) for all KPI grids.
7. **Consolidate clickable banners, dismiss-to-pill tips, and gated overlay cards**
   - *Current duplication*: `CompatibilityBanner.vue` and `ReleaseBanner.vue` share an identical clickable full-width banner structure differing only by tone (`amber` vs `emerald`); `SectionIntro.vue` and `CreditsOnlyTip.vue` duplicate the dismiss-to-pill pattern; `PaymentRequiredModal.vue` and `AppNotFoundModal.vue` share the exact frosted overlay card shell, while `UnpaidState.vue` duplicates `PaymentRequiredModal`'s copy logic and `EmptyState.vue`'s layout.
   - *Target*: Composable `ActionBanner.vue` (tone prop), `DismissibleCallout.vue` (storage key + collapsed pill label), and `EmptyState.vue` with an `overlay` / `compact` variant.
8. **Adopt `AppPageFrame.vue` + `useAppPage.ts` across remaining app pages**
   - *Current duplication*: 8+ pages under `src/pages/app/` (`[app].bundles.vue`, `[app].channels.vue`, `[app].devices.vue`, `[app].builds.vue`, `[app].notifications.vue`, `[app].observe.errors.vue`, `[app].observe.compatibility.vue`, `[app].channel.[channel].preview.vue`) manually import `AppPageNotFound.vue` and repeat the frame markup.
   - *Target*: Extend `useAppPage.ts` route typing and wrap those pages with `AppPageFrame.vue`.
9. **Mutualize onboarding checklists, CLI step flows, and email preference groups**
   - *Current duplication*: `AppOnboardingSetupChecklist.vue` (390L) and `AppOnboardingBuilderChecklist.vue` (605L) duplicate the two-column step nav, task detail header, live status `<output>`, skip/retry controls, and completion panel; `StepsBuild.vue` (615L) and `StepsBundle.vue` (363L) share API-key lookup, realtime/poll watching, and copyable command steps; `OrgEmailNotificationsPanel.vue` and `src/pages/settings/account/Notifications.vue` duplicate grouped `InfoRow` + `Toggle` preference lists.
   - *Target*: Shared `OnboardingChecklistShell.vue` (step list + active/completed slots), shared CLI-step watcher composable, and a data-driven `PreferenceToggleGroups.vue` list.
10. **Converge `TableLog.vue` and raw `<table>` screens onto `DataTable.vue` primitives**
    - *Current duplication*: `TableLog.vue` (523L) forks `DataTable.vue` (974L) for toolbar, search, `FilterModal`, sorting, export, and `RenderCell`; `AuditLogTable.vue` (710L) and 10+ other files render raw `<table>` elements with bespoke headers/empty/loading states.
    - *Target*: Share table toolbar/header/empty/skeleton sub-parts (or add date-range + load-older modes to `DataTable.vue`) and use `DataTable.vue` for new tabular screens.
11. **Remove confirmed unused components & merge duplicate directories**
    - *Zero-reference components (verify before deleting)*: `src/components/dashboard/StoreReleaseValidationModal.vue` (686L), `src/components/TabSidebar.vue` (75L), `src/components/dashboard/WelcomeBanner.vue` (64L), `src/components/StatsBar.vue` (50L), `src/components/BlurBg.vue` (45L), `src/components/dashboard/OnboardingPublishIntentIconWebPage.vue` (24L), `src/components/dashboard/OnboardingPublishIntentIconMobileApp.vue` (16L).
    - *Directory hygiene*: `src/components/organization/` (1 file: `GroupsRbacManager.vue`) and `src/components/organizations/` (2 files: `SsoConfiguration.vue`, `SsoRoleMappingDialog.vue`) split the same domain across singular/plural folders — consolidate into one folder when touching them.
