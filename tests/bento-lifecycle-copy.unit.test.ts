import { readFileSync } from 'node:fs'
import { Liquid } from 'liquidjs'
import { describe, expect, it } from 'vitest'

const base = new URL('../backend/templates/bento/', import.meta.url)
const templates = JSON.parse(readFileSync(new URL('templates.json', base), 'utf8')) as { id: number, workflow: string, file: string, subject: string, inbox_snippet?: string }[]
const engine = new Liquid()
const read = (file: string) => readFileSync(new URL(file, base), 'utf8')

async function render(id: number, tags: string[] = [], details: Record<string, unknown> = {}) {
  const template = templates.find(template => template.id === id)!
  const context = {
    visitor: { tags, first_name: '<img src=x>', unsubscribe_url: 'https://example.com/unsubscribe' },
    event: { details },
  }
  return {
    html: await engine.parseAndRender(read(template.file), context),
    subject: await engine.parseAndRender(template.subject, context),
    snippet: await engine.parseAndRender(template.inbox_snippet ?? '', context),
  }
}

describe('Bento templates', () => {
  it('lists unique ids and files', () => {
    expect(new Set(templates.map(t => t.id)).size).toBe(templates.length)
    expect(new Set(templates.map(t => t.file)).size).toBe(templates.length)
  })

  // Bento's layout already adds the signature, the unsubscribe and preference
  // links and the postal address after every template: never repeat them.
  it.concurrent.each(templates)('template $id ($file) renders without layout duplicates or dashes', async ({ id, file, subject, inbox_snippet: snippet = '' }) => {
    const source = read(file)
    expect(source).not.toMatch(/[—–]/)
    expect(subject).not.toMatch(/[—–]/)
    expect(snippet).not.toMatch(/[—–]|\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u)
    const emptyContext = { visitor: { tags: [] }, event: { details: {} } }
    const renderedSnippet = await engine.parseAndRender(snippet, emptyContext)
    expect(renderedSnippet).not.toMatch(/\{[{%]/)
    // Gated templates render an empty subject until their gate passes; every
    // other template must keep a preview line for unknown or missing data.
    if ((await engine.parseAndRender(subject, emptyContext)).trim())
      expect(renderedSnippet.trim()).not.toBe('')
    expect(source).not.toContain('unsubscribe_url')
    expect(source).not.toMatch(/>\s*Unsubscribe\s*</i)
    expect(source).not.toMatch(/Founder|^\s*<p[^>]*>\s*(?:-\s*)?Martin\b/im)
    expect(source).not.toMatch(/<p[^>]*>\s*<\/p>/)
    for (const tags of [[], ['onboarding_intent:builder']]) {
      const { html, subject: renderedSubject } = await render(id, tags)
      expect(html).not.toContain('{{')
      expect(html).not.toContain('{%')
      expect(renderedSubject).not.toContain('{%')
    }
  })

  it.concurrent('escapes the visitor name in templates that greet by name', async () => {
    const { html } = await render(85770)
    expect(html).toContain('&lt;img')
    expect(html).not.toContain('<img')
  })

  it.concurrent('offers setup help to direct-offer users without promising a trial or account closure', async () => {
    const { html, subject } = await render(43121, ['offer=direct', 'onboarding_intent:builder'])
    expect(html).toContain('first native build')
    expect(html + subject).not.toMatch(/trial|close.*account|15-min|book/i)
  })

  it.concurrent('uses the matching product intent and one plan destination', async () => {
    const builder = await render(110589, ['onboarding_intent:builder'])
    const updater = await render(110589)
    expect(builder.html).toContain('iOS or Android')
    expect(builder.subject).toContain('native build')
    expect(updater.html).toContain('test channel')
    expect(updater.subject).toContain('live update')
    for (const { html } of [builder, updater]) {
      expect(html.match(/href="https:\/\/console.capgo.app\/settings\/organization\/plans\/"/g)).toHaveLength(1)
      expect(html).not.toContain('<button')
      expect(html).not.toMatch(/trial ended|paused|one minute/i)
    }
  })

  it.concurrent('escapes bundle names and encodes the destination', async () => {
    const { html } = await render(85770, [], { app_id: 'com.example.app', bundle_id: '123', bundle_name: '<script>test</script>' })
    expect(html).toContain('/app/com.example.app/bundle/123')
    expect(html).toContain('&lt;script&gt;test&lt;/script&gt;')
    expect(html).not.toContain('<script>')
    const encoded = await render(85770, [], { app_id: 'example/app', bundle_id: 'id?x="test"' })
    expect(encoded.html).toContain('/app/example%2Fapp/bundle/id%3Fx%3D%22test%22')
  })

  it.concurrent.each([{}, { app_id: 'com.example.app' }, { bundle_id: '123' }, { app_id: '', bundle_id: '123' }])('uses the app list when the bundle destination is incomplete: %j', async (details) => {
    const { html } = await render(85770, [], details)
    expect(html).toContain('href="https://console.capgo.app/apps"')
    expect(html).not.toContain('/app/')
  })

  it.concurrent('names only the exceeded limit in the plan limit email', async () => {
    const { html, subject } = await render(43125, [], { is_trial: 'true', plan_name: 'Solo', best_name: 'Team', trial_days_left: 409, build_time_exceeded: 'true', mau_exceeded: 'false', storage_exceeded: 'false' })
    expect(subject).toBe('Your Capgo trial reached a plan limit')
    expect(html).toContain('new native builds are paused')
    expect(html).not.toMatch(/live updates are paused|uploads are paused|409/)
  })

  // An MAU overage blocks every update check (plugin_runtime/utils/update.ts) and
  // bundle uploads (files/files.ts, private/request_manifest_upload.ts).
  it.concurrent('says an MAU overage pauses live updates for every user and uploads', async () => {
    const limit = await render(43125, [], { is_trial: 'false', plan_name: 'Maker', mau_exceeded: 'true' })
    expect(limit.html).toContain('live updates are paused for all your users, and new bundle uploads are blocked')
    const alert = await render(43124, [], { threshold: 90, metric: 'mau' })
    expect(alert.html).toContain('live updates for all your users and new bundle uploads will pause')
    for (const { html } of [limit, alert])
      expect(html).not.toMatch(/new devices|Everything else keeps working/)
  })

  it.concurrent('does not claim every action is blocked when the exceeded limit is unknown', async () => {
    const { html } = await render(43125, [], { is_trial: 'false', plan_name: 'Maker', best_name: 'Team' })
    expect(html).toContain('What is paused depends on the limit')
    expect(html).not.toContain('<ul>')
  })

  it.concurrent.each([
    { stage: '90d', urgency_prefix: 'Action required', days_remaining: 92, expectSubject: 'Action required: com.example.app old channel system shuts down March 31, 2027', expectBody: '(92 days left)', expectSnippet: 'shuts down on March 31, 2027' },
    { stage: '30d', urgency_prefix: '30 days left', days_remaining: 30, expectSubject: '30 days left: com.example.app old channel system shuts down March 31, 2027', expectBody: '(30 days left)', expectSnippet: 'shuts down on March 31, 2027' },
    { stage: '2d', urgency_prefix: 'Final notice', days_remaining: 2, expectSubject: 'Final notice: com.example.app old channel system shuts down March 31, 2027', expectBody: '(2 days left)', expectSnippet: 'shuts down on March 31, 2027' },
    { stage: '2d', urgency_prefix: 'Final day', days_remaining: 1, expectSubject: 'Final day: com.example.app old channel system shuts down March 31, 2027', expectBody: '(1 day left)', expectSnippet: 'shuts down on March 31, 2027' },
    { stage: 'past', urgency_prefix: 'Urgent', days_remaining: 0, expectSubject: 'Urgent: com.example.app still calls the shut down channel system', expectBody: 'passed its March 31, 2027 shutdown date', expectSnippet: 'passed its March 31, 2027 shutdown date' },
  ])('renders legacy channel shutdown email (117710) for stage $stage ($days_remaining days)', async ({ stage, urgency_prefix, days_remaining, expectSubject, expectBody, expectSnippet }) => {
    const { html, subject, snippet } = await render(117710, [], {
      app_id: 'com.example.app',
      channel: 'beta',
      plugin_version: '7.33.0',
      cutoff_date_display: 'March 31, 2027',
      upgrade_command: 'npx @capgo/cli@latest channel-self upgrade',
      stage,
      urgency_prefix,
      days_remaining,
    })
    expect(subject).toBe(expectSubject)
    expect(html).toContain(expectBody)
    expect(html).toContain('Check your other apps in Capgo')
    expect(html).toContain('npx @capgo/cli@latest channel-self upgrade')
    expect(html).toContain('https://console.capgo.app/app/com.example.app')
    expect(snippet).toContain(expectSnippet)
    if (days_remaining === 1)
      expect(html).not.toContain('1 days left')
    if (stage === 'past') {
      expect(html).not.toContain('before March 31, 2027')
      expect(html).not.toContain('keep sending reminders')
      expect(snippet).not.toContain('shuts down on')
    }
  })

  it.concurrent('escapes details and falls back to apps list for legacy channel shutdown email (117710)', async () => {
    const escaped = await render(117710, [], {
      app_id: 'example/app',
      channel: '<script>x</script>',
      plugin_version: '<b>7.33.0</b>',
    })
    expect(escaped.html).toContain('https://console.capgo.app/app/example%2Fapp')
    expect(escaped.html).toContain('&lt;script&gt;x&lt;/script&gt;')
    expect(escaped.html).toContain('&lt;b&gt;7.33.0&lt;/b&gt;')
    expect(escaped.html).not.toContain('<script>')

    const empty = await render(117710, [], {})
    expect(empty.subject).toBe('Action required: Your app old channel system shuts down March 31, 2027')
    expect(empty.html).toContain('https://console.capgo.app/apps')
    expect(empty.html).toContain('One of your Capgo apps')
    expect(empty.html).not.toContain('/app/')
  })
})
