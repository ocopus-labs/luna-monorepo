---
title: Restaurant sales analytics and GST return (GSTR-1) data
description: "GSTR-1 data from your invoices (B2B, B2CL, B2CS, HSN/SAC, credit notes), sales analytics, and exports to CSV, with Tally and Zoho Books files on Pro."
h1: GST returns and sales analytics
label: GST and analytics
summary: "The GST page builds the month's return data from your invoices: B2B, B2C large, B2C small, the HSN/SAC summary and credit notes, in GSTR-1 order. Export it, with payments and expenses, to CSV on any plan, or to Tally or Zoho Books on Pro and above, for your accountant."
updated: 2026-10-11
author: "The {name} team"
reviewer: "Reviewed against the app on 11 October 2026"
claims: [gst, exports, analytics, full-analytics, credit-notes, accounting-integrations, daily-summary-email, daily-summary]
tierOf: full-analytics
shot: gst-month
shotAlt: "The GST page for the month: tax payable split into CGST, SGST and IGST, with the B2B, B2CL, B2CS and HSN summary sections."
order: 10
faqs:
  - q: "Does it file my GST return?"
    a: "No. It prepares the GSTR-1 data from your invoices (B2B, B2CL, B2CS, HSN/SAC summary and credit notes) and exports it as CSV or JSON. You or your accountant file it on the GST portal."
  - q: "Does it generate e-invoices (IRN)?"
    a: "Not yet. There's no connection to the GST portal's invoice registration system, so it can't issue an IRN."
  - q: "Can I export to Tally?"
    a: "Yes, on Pro and above: Tally XML, Zoho Books CSV, QuickBooks IIF and Xero CSV. Plain CSV is on every plan, and payments and expenses download as CSV, up to 50,000 rows."
  - q: "Which analytics are on Free?"
    a: "The home dashboard, which compares today with the same day last week, is on every plan. Full analytics (trends, item and staff breakdowns, the builder and exports) is on Growth and above."
related:
  features: [pos-billing, expenses-cash-drawer, multi-outlet]
  guides: [gst-on-restaurant-bills, e-invoicing-for-restaurants]
  terms: [gstin, hsn-sac, b2cl, credit-note, itc]
---

## The GST page

For each month, the GST page reads your invoices and credit notes and lays out the return data in GSTR-1 order:

- **B2B:** invoices to customers with a GSTIN.
- **B2C large (B2CL):** inter-state invoices to unregistered customers above ₹1 lakh.
- **B2C small (B2CS):** everything else to unregistered customers, by rate.
- **HSN/SAC summary:** totals by code. Restaurant service is SAC 996331.
- **Credit notes:** one for every refund, against its original invoice.

It also shows the tax payable for the month. Export it as CSV or JSON.

## Analytics

| What | Plan |
|---|---|
| Home dashboard: today against the same day last week | Every plan |
| Trends, item and staff breakdowns, a heatmap, the builder | Growth and above |

## Daily summary

Each morning, yesterday's sales, orders and stock arrive by email at the time you set, on every plan. On Starter and above the summary can go to WhatsApp as well.

## Exports

Accounting exports: generic CSV on every plan; Tally XML, Zoho Books CSV, QuickBooks IIF and Xero CSV on Pro and above.

## What it doesn't do yet

- File returns on the GST portal.
- E-invoicing (IRN), GSTR-3B, or billing under the composition scheme.

For what e-invoicing means for a restaurant, see [e-invoicing for restaurants](/guides/e-invoicing-for-restaurants).
