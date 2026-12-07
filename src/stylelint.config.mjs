// Systomic design-system rules (https://systomic.dev) for `src/styles/*.css`
// and the `<style>` blocks of Vue SFCs. Limits follow DESIGN.md.
// Run by `bun lint` with `--max-warnings 0`, so warnings fail CI too.
// It lives in `src/` so that changing it re-runs the frontend CI lint job.
// Globs in `overrides` are relative to this folder.
const BASELINE_MOCKUPS = 'components/dashboard/*Mockup.vue'

export default {
  extends: ['systomic/configs/stylelint.mjs'],
  rules: {
    // DESIGN.md: fast state motion around 150-200ms for feedback and navigation,
    // short entrance fades, and dialogs that open quickly (150-180ms today).
    'systomic/animation-duration': [true, {
      severity: 'warning',
      limits: { default: 300, dropdown: 200, modal: 300, press: 160, toast: 400, tooltip: 200 },
    }],
    // DESIGN.md typography tracking: -0.02em (display) to 0 (labels).
    'systomic/letter-spacing': [true, { severity: 'warning', min: '-0.02em', max: '0' }],
  },
  overrides: [
    {
      files: ['**/*.vue'],
      customSyntax: 'postcss-html',
    },
    // Baseline: findings that existed when systomic was added. Fixing them changes
    // how these screens look, so they need their own PR with screenshots.
    {
      // Illustrated onboarding mockups, drawn at a smaller scale than the real UI.
      files: [BASELINE_MOCKUPS],
      rules: {
        'systomic/concentric-radius': null,
        'systomic/hit-slop': null,
        'systomic/letter-spacing': null,
        'systomic/prefer-dvh': null,
      },
    },
    {
      // Launch animation of the builder presentation, longer on purpose.
      files: ['components/dashboard/BuilderPresentationModal.vue'],
      rules: { 'systomic/animation-duration': null },
    },
    {
      // Uppercase calendar header labels.
      files: ['components/DateRangePicker.vue'],
      rules: { 'systomic/letter-spacing': null },
    },
    {
      // Trial CTA draws its ring on `:focus`. Moving it to `:focus-visible`
      // changes what mouse users see, so it needs screenshots of its own.
      files: ['components/dashboard/TrialBanner.vue'],
      rules: { 'systomic/focus-visible': null },
    },
  ],
}
