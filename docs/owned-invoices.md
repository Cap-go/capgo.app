# Capgo invoice documents

The billing page generates its own PDF when a customer selects **PDF**. The
layout matches the existing Stripe invoice: US Letter paper, Inter typography,
Capgo logo, compact address blocks, line-item tax column, totals and footer.
The earlier [worker-invoices](https://github.com/Cap-go/worker-invoices/blob/main/src/pdf.ts)
project informed the implementation; the final renderer uses the issued Stripe
PDF as its visual reference and loads locally on demand.
No customer data is sent to a PDF service.

Stripe still owns subscriptions, taxes, payments, and finalized invoice records.
The document uses the finalized Stripe invoice number verbatim, including its
prefix and zero padding. Stripe continues advancing the existing EE or US
sequence. There is no new numbering scheme, counter reset, or duplicate invoice
issuance. Disabling Stripe's subscription invoice creation is not part of this
change: [subscriptions automatically generate invoices](https://docs.stripe.com/invoicing).

Monthly and yearly subscriptions, one-time credit purchases and automatic credit
top-ups use the same document pipeline. Each line keeps its issued period,
quantity, unit price and amount; subscription duration is not inferred. Capgo's
credit grants, balances and usage deductions are unchanged. These downloads
still require Stripe invoice records; this PR does not remove paid one-time
invoice creation or Stripe Billing fees.

The authenticated `private/stripe_billing/invoice-document` endpoint requires
`org.read_invoices`, resolves the customer and Stripe account server-side, then
checks that the requested invoice belongs to that customer. It returns only the
document fields, with `Cache-Control: private, no-store`. It does not return
Stripe payment URLs or private metadata. Drafts cannot be downloaded. Line items
are paginated, with a 1,000-line bound that fails explicitly instead of producing
a partial invoice.

Customer name, address and tax ID corrections are read together from the saved
billing profile whenever an invoice is downloaded or emailed, within the
[country boundaries](#billing-details-and-country-boundaries) below. Email, periods, discounts,
credits, taxes, totals and payment status come from the issued invoice record.
Seller contact/address come from the issuing Stripe account; seller tax IDs are
those referenced by the invoice. Updating the seller's account address can change
its address on a downloaded PDF, so retain previously issued documents when
changing legal details. Existing account routing and invoice-history scope are
unchanged; this does not merge historical invoices between Stripe entities.

The renderer embeds Inter 4.1 (SIL Open Font License; see
`public/invoice/INTER-LICENSE.txt`) and supports its Latin, Greek and Cyrillic
glyphs. Chinese, Japanese and Korean text and common CJK symbols that Inter lacks
use a Noto Sans CJK SC subset (SIL Open Font License; see
`cloudflare_workers/api/assets/invoice/NOTO-SANS-CJK-LICENSE.txt`), chosen per run of characters, so Latin
text on the same line keeps Inter. CJK text has one weight and uses the Simplified
Chinese shape of characters whose form differs by region. Rare ideographs that Noto
Sans CJK does not include, mostly from U+20000 up, still print as boxes. Other
scripts (for example Arabic, Hebrew or Thai) are not bundled. PDF regressions cover
accented and CJK names, long descriptions and automatic multi-page layout.

The console and the email sender fetch that 8.5 MB file only when the invoice
contains CJK text, and the PDF embeds only the glyphs it uses. On Capgo Cloud it is a
static asset of the API Worker (`cloudflare_workers/api/assets`), not part of the
Worker script. It is not in the web build, so the mobile apps and the live update
bundle do not carry it. The email sender reads it through the Worker's `ASSETS`
binding and the console from `<API host>/invoice/`, which allows any origin. The Inter
files and the logo stay in the console build (`public/invoice`).

Cloudflare publishes a Worker version and its assets together, so the email sender
always has the font its version needs, whichever of the API Worker and the console is
deployed first. If the console with this feature goes live before the API Worker, a
CJK download in between shows boxes and the warning below.

A self-hosted install has no `ASSETS` binding: the capgo-proxy image contains the font
and serves it at `/invoice/` for the email sender and `/api/invoice/` for the console.
The local API Worker does not serve it, so local CJK invoices show boxes.

When the font cannot be loaded, the console allows it 3 minutes, then saves the PDF
with boxes instead of CJK text and warns the user to download again. The email sender
allows 8 seconds, then fails so that the queue retries. On the last of the five queue
reads it sends the PDF with boxes and logs `invoice email rendered without the CJK
font` with the delivery ID. A sent email is not sent again: the customer can download
the invoice from the billing page.

## Billing details and country boundaries

Customers use the ordinary invoice number or PDF link. Every download reads the
saved billing details; there is no separate regeneration action or details mode.
The endpoint requires `org.read_invoices` and `org.read_billing`, checks invoice
ownership, and reads only the server-resolved customer's profile and tax IDs.
Caller-supplied replacement identities, addresses and tax IDs are ignored.

The name, address and tax IDs change together or not at all, so one document
never mixes the issued identity with the current one:

- **Same country.** When the saved address has the issued billing country, the
  saved name and address are printed with the tax ID rules below. If the saved
  name or street (`line1`) is blank and the invoice has one, or an issued tax ID
  has no match, the whole invoice keeps its issued details.
- **Different country, not approved.** The invoice prints entirely original
  details: issued name, address and tax IDs. The new tax ID is not added. The
  same applies when the issued or saved country is missing, even with an approval;
  it is never inferred.
- **Different country, approved by staff.** The invoice prints the saved name and
  address with the approved tax ID rules below. If the saved name or street is
  missing, or an issued tax ID has no match, it stays entirely original.

Tax IDs on a same-country correction:

- Each issued tax number must still be saved unchanged, or be replaced by a
  single saved ID of the same tax type and country. If one was removed, is
  ambiguous, or has only a different-country, different-type or
  unknown-jurisdiction replacement, the invoice stays entirely original. A
  removed ID is therefore never erased from a past invoice, and never printed
  beside a new name or address. For EU VAT, the number's
  prefix identifies the country, including Greece (`EL`) and Northern Ireland
  (`XI`); see [Stripe's tax ID formats](https://docs.stripe.com/tax/invoicing/tax-ids).
- When the invoice has no tax IDs, saved IDs can be added only if they belong to
  its billing country.

Tax IDs on an approved country change:

- Each issued tax ID is replaced by the single saved ID of the same kind in the
  new country. The kind is Stripe's tax ID type without its two-letter prefix, so
  a UK `gb_vat` or a German `eu_vat` is replaced by an Italian `eu_vat`, but not
  by an Italian `it_cf`. An ID that is already saved for the new country is kept.
- If an issued ID has no replacement, or several issued or saved IDs of the same
  kind make the match ambiguous, the invoice stays entirely original.
- Saved IDs of another kind, such as an `it_cf` next to an `eu_vat`, are left out
  and do not block the correction. Old-country IDs are never printed.
- When the invoice has no tax IDs, all saved IDs of the new country are added. If
  the profile only has IDs that are not recognized for it, the invoice stays
  original. A customer with no tax ID on either side can still be corrected.

### Approving a country change

Approval is per invoice and needs no migration or Capgo admin endpoint:

1. Check the customer's request, and that their saved billing profile has the
   right name, full address and tax ID for the new country. Tax IDs are matched
   to the country by their own prefix or type. A Monaco customer with an `FR` VAT
   number is not matched, so that invoice stays original even when approved. The
   same applies when the new country has no ID of the same kind, for example a UK
   VAT number and a US employer identification number.
2. In the Stripe account that issued the invoice (EE or US), open the invoice and
   add the metadata key `capgo_approved_billing_country` with the new two-letter
   country code, for example `IT`. Confirm the key is shown on the invoice
   before continuing.
3. Ask the customer to download the invoice again from the billing page.

The value must match the country currently saved on the profile. If the customer
later moves to another country, the approval stops matching and the invoice prints
its original details until staff approve the new country. Remove the key to
revoke approval.

Approval covers the country, not the exact details staff checked. After it, the
customer can change the name, address or tax ID within the approved country and
the invoice follows without a new review, as for any same-country correction.

Customers cannot set the key: it is read only from the invoice's own
metadata, never from the request, the customer or the subscription.

Downloads and invoice emails build the document with the same function, so both
follow these rules. Approval does not resend an email that was already delivered.

The issued number, dates, tax treatment, line items, payments and amounts are
never recalculated or rewritten. Adding a VAT number does not retroactively apply
reverse charge or issue a refund. The same boundaries
apply to every later billing profile change. A deleted customer retains the issued
details; a failed profile read returns an error instead of serving stale data.

### Reissuing a past invoice PDF

Nothing is stored: every download builds the PDF again from the issued Stripe
invoice and the organization's saved billing profile. To reissue one:

1. Check that the organization's saved billing name, address and tax ID are right.
   The customer edits them in the console billing settings.
2. Compare the saved country with the country on the issued invoice.
   - **Same country:** ask a member who can read the organization's invoices and
     billing to download the invoice again from the billing page. No Stripe change
     or metadata is needed. This is also how to replace a PDF that showed square
     boxes instead of Chinese, Japanese or Korean text: download it again once both
     the API Worker and the console with the CJK font are deployed.
   - **Different country:** do not reissue yet. A new download prints the saved name
     with the issued address, so it mixes the two identities. Tax IDs do not depend on
     the saved address country: they follow the tax type and country rules above, so
     an issued ID can still be replaced by a saved one of the same type and country.
     Printing the new country needs the staff approval proposed in
     [#4768](https://github.com/Cap-go/capgo.app/pull/4768), which is not part of
     this version. With it, staff set the metadata key
     `capgo_approved_billing_country` to the new two-letter country code on that
     invoice, in the Stripe account that issued it, and the customer downloads the
     invoice again. The code must match the saved country. The name, address and
     tax IDs then change together, or not at all.

The invoice number, dates, lines, taxes and amounts stay as issued. A download does
not send the invoice email again.

## Comparison

Both examples use fictional customer details, invoice number, and amounts.
The before image preserves the Stripe layout with identifying content replaced;
it is published as a newly rasterized PDF to remove source metadata, hidden text,
links, and attachments. No original customer PDF is committed. The after PDF is
produced by the same renderer as the billing download.

| Before: Stripe | After: Capgo |
| --- | --- |
| ![Stripe invoice with fictional data](https://raw.githubusercontent.com/Cap-go/pr-screenshots/5f7b16cbb01f7a8087ba14cbebb98474c2003444/capgo.app/4161/owned-invoices/before.png) | ![Capgo invoice with fictional data](https://raw.githubusercontent.com/Cap-go/pr-screenshots/5f7b16cbb01f7a8087ba14cbebb98474c2003444/capgo.app/4161/owned-invoices/after.png) |

[Before PDF](https://raw.githubusercontent.com/Cap-go/pr-screenshots/5f7b16cbb01f7a8087ba14cbebb98474c2003444/capgo.app/4161/owned-invoices/before.pdf) ·
[After PDF](https://raw.githubusercontent.com/Cap-go/pr-screenshots/5f7b16cbb01f7a8087ba14cbebb98474c2003444/capgo.app/4161/owned-invoices/after.pdf)

Regenerate the after PDF with `bun scripts/generate-invoice-example.ts`.

## Legacy billing domain

`pay.capgo.app` was the Estonian Stripe custom domain for checkout, payment links,
and the customer portal. On November 16, 2026 it was removed from that Stripe
account, and Cloudflare was configured as follows:

- Single Redirect: `Legacy Stripe billing to Capgo`.
- Match: `(http.host eq "pay.capgo.app")`.
- Static 301 destination: `https://console.capgo.app/settings/organization/billing`.
- Do not preserve the path or query string: old Stripe session tokens are not
  Capgo credentials and must not be forwarded.
- DNS: `pay` is a proxied A record targeting `192.0.2.1`; the redirect terminates
  the request at Cloudflare without an origin connection.

Mail-related DNS records were left intact. This is a live configuration change,
independent of merging this PR. A request to an old `/p/` path was checked and
returned the exact 301 destination above. Old links cannot identify the Capgo
organization from opaque Stripe tokens: users authenticate and use the console's
organization selector. New PDF payment links include the authorized org ID.

## Rollout

Merge and deploy the API and frontend together. Verify a billing-admin download
and an unauthorized request in the deployed environment. This PR adds automatic invoice emails enabled by default after deployment. Review any Stripe invoice
email shutdown separately after the replacement is deployed, so customers do
not lose their existing invoice delivery before the new download is available.


## Paid invoice emails

Organization billing settings include **Invoice emails**, enabled by default.
An empty recipient list uses the invoice billing email, falling back to the
organization management email. Users with `org.update_billing` can turn delivery
off or choose up to five mailboxes; addresses are syntax-checked and deduplicated,
with no verification or Capgo membership requirement. Reading settings requires
`org.read_billing`.

Confirmed paid invoices with a positive paid amount enqueue the Capgo PDF as an
attachment, including monthly/yearly subscriptions, credit purchases and auto
top-ups. Zero-value trial invoices and unpaid invoices do not send emails.
Recipients receive separate messages, without disclosing the other addresses.
The PDF uses the same layout and billing-detail correction rules as downloads.

A durable delivery decision is unique per Stripe entity and invoice, covering
both `invoice.paid` and `invoice.payment_succeeded`. It snapshots the recipients
at payment time and records opt-outs or missing mailboxes so webhook replay cannot
send an old invoice after settings change. Without selected recipients or either
default mailbox, the PDF remains available in billing and no email is queued. Paid access is
committed before email queuing; transient outbox failures still fail the webhook
so Stripe retries the email. The sender also honors an opt-out while queued.
Partial provider acceptances are committed before retrying failures; already
accepted recipients are skipped. Provider acceptance followed by a process crash
or failed database commit can still produce a duplicate (at-least-once delivery).
Acceptance does not prove inbox delivery. Preparation is bounded to 20 seconds,
provider calls run in parallel with an 8-second bound, and SQL/lock waits are
bounded to 2 seconds in the sender. A timed-out preparation cannot send later;
a provider timeout is an uncertain outcome and may duplicate on retry. Delivery uses the existing `send_email`
queue and its maximum five attempts, without a new cron or queue.

Deploy the migration before the API Worker and console. The Worker uses the
existing Cloudflare `AUTH_EMAIL` binding and fetches the Inter fonts and logo from
`WEBAPP_URL`; deploy those console assets before enabling the new sender. After
verifying a paid invoice delivery in each Stripe entity, disable Stripe's
successful-payment/invoice emails to avoid duplicate customer messages. This PR
does not change those live Stripe email settings or eliminate Stripe invoice fees.
