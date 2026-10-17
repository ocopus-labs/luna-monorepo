---
title: Security
lastUpdated: 2026-10-17
---

This page summarises how we protect the data in {name} and what we do if something goes wrong. It describes the controls in place today; it is not a certification.

## Data in transit and at rest

- Every connection to {name} is encrypted with TLS.
- Guest phone numbers, email addresses, addresses and tax ids, and every copy of them on orders, payments, deliveries, bookings, the waitlist and receipts, are encrypted in our database with AES-256-GCM. Searches use keyed hashes, so we can find a guest without storing their number in the clear. Encryption keys are versioned so they can be rotated.
- Billing details, payment gateway secrets, push tokens, daily-summary addresses and assistant tool results are encrypted the same way.
- Passwords are stored only as one-way hashes. We never see or store card or UPI details: payments are handled by Razorpay or Stripe.

## Access

- Each person sees only what their role allows; staff don't see money totals, and guest contact details are masked in staff screens.
- Two-step sign-in is available to everyone, and we recommend it for owners and managers. Sign-in sessions can be reviewed and ended from the account.
- Every view of a customer record is logged. The audit log is append-only: rows are chained with hashes so any change is detectable, and the database refuses edits and early deletion.

## Apps and devices

- Each app install has its own key, kept in the device's secure hardware where it has it (Android Keystore, Windows CNG); requests from the device are signed with it.
- On a device set up to sell when the internet drops, unsent sales are kept in an encrypted store, device PINs are kept only as slow, salted hashes with lockouts, and no guest contact details are stored on the device.
- The outlet hub on a Windows computer talks to tills over TLS pinned to its own key, on the local network only.

## The assistant

The assistant is off unless a business turns it on. Phone numbers, emails, addresses and tax ids are replaced with placeholders before anything is sent to the model provider, which is used only with hosts that neither keep nor train on requests.

## Operations

- Changes go through code review and automated tests, including checks that each business's data stays separate.
- Database queries are never logged with their values.
- [Hosting region and backup schedule: production database, backups and logs planned in India (Mumbai); to be confirmed with the host.]
- [Log retention: application and access logs kept for at least 180 days, and one year in total; storage to be confirmed.]

## If something goes wrong

We keep an incident register and a written response plan, and practise it. If a breach affects personal data:

- we report it to CERT-In within 6 hours of noticing it, as its directions require;
- we tell affected restaurants without undue delay, aiming for within 24 hours, with what they need to inform their guests and the Data Protection Board;
- where we are responsible for the data (owner, staff and storefront accounts), we tell the people affected and the Data Protection Board without delay, with a detailed report within 72 hours.

## Report a vulnerability

Write to {securityEmail}. Please give us a reasonable time to fix an issue before you disclose it, and don't access more data than you need to show it. We will acknowledge your report and keep you updated.
