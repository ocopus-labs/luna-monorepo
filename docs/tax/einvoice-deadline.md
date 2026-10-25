# E-invoice IRN reporting deadline (TAX-3)

Researched 2026-10-24 from the GST e-invoice portal and secondary sources. No CA has reviewed this yet. The open questions are listed at the end.

## The rule

- **Who must e-invoice.** Since 1 Aug 2023, every business whose aggregate turnover exceeded ₹5 crore in any financial year from 2017-18 onward must issue an e-invoice for B2B supplies. The basis is Notification 13/2020-CT, as amended by Notification 10/2023-CT of 10 May 2023. The test is aggregate turnover across the whole PAN, not one GSTIN.
- **The 30-day limit.** Since 1 Apr 2025, a taxpayer with an AATO of ₹10 crore or more cannot report an invoice, credit note or debit note on the IRP more than 30 days after the document date. The IRP refuses it and no IRN can be generated. This comes from a GSTN advisory of 5 Nov 2024, which lowered the threshold from the ₹100 crore limit in force since 1 Nov 2023. The IRP release notes of 31 Mar 2025 confirm the portal enforces it.
- **How the days are counted.** The document date is day 1. Per the advisory, an invoice dated 1 April 2025 cannot be reported after 30 April 2025.
- **Businesses between ₹5 crore and ₹10 crore** must still generate IRNs, but the 30-day block does not apply to them.
- **Changes since then.** We found none to either threshold or to the day count as of October 2026.

Sources:
- GST e-invoice portal, "Revised time limit for e-invoice reporting for businesses with AATO of ₹10 crores & above": https://einvoice6.gst.gov.in/content/revised-time-limit-for-e-invoice-reporting-for-businesses-with-aato-of-%E2%82%B910-crores-above/
- TaxGuru, "GST E-Invoice in October 2026: ₹5 Crore Coverage and 30-Day IRN Reporting Rule" (12 Oct 2026): https://taxguru.in/goods-and-service-tax/gst-invoice-october-2026-rs-5-crore-coverage-30-day-irn-reporting-rule.html
- TaxReply, GSTN advisory text (threshold lowered to AATO ₹10 crore): https://taxreply.com/gst/GSTN_Advisory__Time_Limit_for_Reporting_e-Invoice_on_the_IRP_Portal_-_Lowering_of_Threshold_to_AATO_10_Crores_and_Above-1455.html
- SAG Infotech, advisory no. 543 summary: https://blog.saginfotech.com/gst-advisory-no-543-no-permission-report-older-e-invoices-businesses-aato-10-crores

## What Luna does (alert only; foundations-plan §9)

Luna does not talk to an IRP or GSP. It never generates an IRN. Since RX-24 the IRN comes from the portal through the bulk upload flow (`docs/tax/einvoice-bulk.md`): importing the portal's response (or pasting an IRN) makes the order `generated`, which clears the alert.

### Settings

The setting lives in `settings.tax.gstConfig`. It reaches Luna through the Settings › Tax page or `PUT …/tax/settings`.

| Field | Meaning |
|---|---|
| `eInvoiceEnabled` | Turns e-invoicing on or off (`einvoice.enabled`). |
| `einvoice.aatoBand` | One of `under_5cr`, `5cr_to_10cr` or `10cr_plus`. Unset means unknown, and no alerts are sent. |
| `einvoice.reportingDeadlineDays` | Defaults to 30. Clamped to 2–30. |
| `einvoice.warnAfterDays` | Defaults to 20. Clamped to 1 to (deadline − 1). |

The deadline applies only when all of these are true:
- tax is on;
- the regime is `gst_india`;
- `eInvoiceEnabled` is on;
- the band is `10cr_plus`.

The rule lives in `@ocopus/domain` `einvoiceDeadlineSettingsOf`. A business below the threshold is never classified, flagged or alerted.

### Order state

This needs no migration. It uses the existing columns `orders.einvoice_status`, `irn` and `irn_generated_at`.

| `einvoice_status` | Meaning |
|---|---|
| NULL | Not classified, or not B2B. |
| `pending` | A B2B order that needs an IRN. The TAX-3 job stamps it. |
| `failed` | Treated like `pending`. |
| `generated` | The portal issued the IRN (imported from its response or pasted; RX-24). |
| `registered` | The same, recorded before RX-24. |
| `not_required` / `cancelled` | Never flagged. |
| `simulated` | The dev-only test value. Never flagged. |

An order is B2B when its customer's tax id decrypts to a valid GSTIN. This is the same test the GSTR-1 B2B table uses (`loadBuyers`). App orders under s.9(5) (`tax_regime = 'ecom_9_5'`) are excluded.

The stamp is written with raw SQL so that `orders.updated_at` does not move. That column is the till's `expectedUpdatedAt` token. A `pending` order that loses its GSTIN buyer goes back to NULL.

### Job

`EinvoiceDeadlineScheduler` runs hourly under `@CronLock('tax:einvoice-deadline')`.

- **Classification.** Each run classifies the orders touched in the last 2 hours, so an open B2B order is stamped before a till can take its payment offline.
- **Paging.** Every opted-in business is processed each tick, 500 per page.
- **Daily scan.** Once per business-calendar day, on the first tick from 09:00 business time, it runs the daily scan. The day is claimed in `notice_deliveries` with the key `einvoice:scan:<business>:<day>`. A scan that fails gives the day back, so the next tick retries. The scan:
  - classifies the whole window;
  - flags issued invoices that are `pending`/`failed`;
  - emails each active owner.
- **Tax point.** The tax point is `COALESCE(supplied_at, invoiced_at, created_at)` (`INVOICE_TIME_SQL`), read as a date in the business time zone. A sale taken offline is therefore dated by its time of supply.
- **Stages.** A document is `warn` from age 20, which leaves 10 days. It is `expired` after `date + deadline − 1`.
- **Window.** The window keeps expired documents for 30 days after the deadline so the owner sees what was missed.
- **Email idempotency.** Each email is idempotent per (invoice, stage) and owner. The key `einvoice:<orderId>:<stage>` is claimed before sending. A failed send releases the claim so the next day retries.
- **Email content.** The email goes out in the owner's language (en/hi/mr, through `EMAIL_COPY.einvoiceDeadline`). It carries counts and dates only: no buyer, GSTIN, invoice number or amount.
- **Billing caps.** These rows do not count against the billing notice caps.

### Finance › GST

- `GET …/tax/einvoice/deadlines` (MANAGER+, ACCOUNTANT) returns the badge counts (`warn`, `expired`) and the list.
- `POST …/tax/einvoice/irn/:orderId` records the 64-hex IRN from the portal (with the ack and signed QR when at hand, on `einvoice_documents`) and sets the order `generated` (RX-24; `registered` before). It writes the audit row `tax.einvoice_irn_recorded`. Retrying with the same IRN returns the same answer. An IRN already recorded on another invoice of the business is refused.
- The GST page shows the badge and the list only when the deadline applies and something is in `warn` or `expired`.

### Devices (§9 Q13)

- **Marking B2B orders.** The outbox marks an order B2B when its server copy carries `einvoiceStatus` `pending`/`failed` (or `b2b: true`). Offline creates cannot carry a customer (`OUTBOX_UNSUPPORTED`), so offline B2B work is always a command on an order the server made.
- **Status.** The replayer `status` exposes `oldestB2bPendingAt` and `einvoice`:
  - `warn` from day 3 offline;
  - `block` from day 20.
- **The sync indicator** adds a calm line when the device is offline.
- **At `block`,** an offline `order.addItems` or `order.discount` on a B2B order is refused before anything is stored (`OUTBOX_B2B_SYNC_OVERDUE`; the web shows `offline_einvoice_blocked`). Payments and voids are still recorded, so money already received always reaches the drawer. KOTs, statuses, B2C sales and online capture continue.
- **What counts as unsynced.** Commands that are `pending`, `stuck` or `needs_review` count toward the age. A `failed` command, which the server refused for good, does not: it can never become an invoice.
- **The signed command envelope is unchanged.**

## Residual doubts (for a CA)

1. **Document date versus tax point.** The IRP's 30 days run from the document (invoice) date. For a sale taken offline and invoiced at sync, Luna counts from the earlier time of supply (`supplied_at`). That is conservative: the alert comes early. A CA should confirm whether the invoice date or the time of supply goes on the IRN for such sales.
2. **Credit and debit notes.** The rule covers them too. TAX-3 tracks B2B invoices only. Refund credit notes on B2B invoices are not flagged yet.
3. **AATO is self-declared.** Luna does not compute it, because aggregate turnover is PAN-wide and includes supplies made outside Luna. The owner picks a band in Settings › Tax.
4. **What to do with a missed invoice.** Luna only says "talk to your accountant". The usual course (issuing a fresh document, ITC impact for the buyer) needs professional advice.
5. **Stamping delay.** The `pending` stamp is applied hourly and emits no change-feed event. A till therefore learns that an open order is B2B on its next order read after the stamp, up to about an hour after the customer was attached. Stamping when a GSTIN customer is attached is an order-path change, left to a follow-up.
6. **A crash in the middle of a send** can leave an owner's (invoice, stage) claim recorded without the email ever going out.
7. **A future change** to the threshold or the day count is config only (`EINVOICE_DEADLINE_BANDS`, `EINVOICE_DEADLINE_DEFAULTS`). Check the e-invoice portal's advisories before relying on these values.
