# Bento email templates

Every live Bento email template is versioned here. `templates.json` maps each
Bento template id to its workflow, file, subject and inbox preview line
(`inbox_snippet`). Bento is not updated from
this folder automatically: after a change, upload the HTML and subject with the
Bento MCP `update_email_template` tool, fetch the template again and compare.
That tool cannot set the inbox preview line: update `inbox_snippet` with a
`PATCH /api/v1/fetch/emails/templates/<id>?site_uuid=<site_uuid>` call to the Bento API
(`{"email_template": {"inbox_snippet": "..."}}`).
When you edit a template in the Bento editor, copy it back here in the same
change so the two never drift.

## Bento's layout already adds the footer

Bento wraps every template in a layout that appends, after the body:

- the signature (Martin, Founder, Capgo)
- the "Manage preferences" and "Unsubscribe" links
- the postal address

So a template must not contain a sign-off, signature, unsubscribe link,
`visitor.unsubscribe_url`, preferences link or address. Adding one shows it
twice. `tests/bento-lifecycle-copy.unit.test.ts` enforces this for every file
listed in `templates.json`.

## Writing rules

- One purpose per email: what happened, why it matters, one clear action.
- Short paragraphs, plain words, no em or en dashes, no emoji in subjects.
- One primary button (the blue inline-styled link used across templates).
- Escape user-controlled text with `| escape`.
- Never state a fact the event does not carry. For example, the plan limit
  email (43125) names only the limits flagged by `build_time_exceeded`,
  `mau_exceeded` and `storage_exceeded`, because each limit only pauses its
  own actions (an MAU overage pauses live updates and uploads).

`store_release_validation_needed.html` has no live Bento template and no sender
yet, so it is not in `templates.json`.
