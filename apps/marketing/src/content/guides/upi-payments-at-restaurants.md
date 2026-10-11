---
title: Taking UPI payments at a restaurant
description: "Static UPI QR, a QR with the amount, or a gateway: how restaurants in India take UPI, how to confirm payment, and where UPI AutoPay fits."
summary: "Most restaurants take UPI by showing a QR code linked to their UPI ID; a QR that carries the bill amount saves the customer typing it and avoids wrong amounts. Confirm every payment on your own bank or UPI app before handing over, because a screenshot on the customer's phone isn't proof. UPI AutoPay is for recurring charges, not restaurant bills."
updated: 2026-10-11
published: 2026-10-11
author: "The {name} team"
reviewer: "Reviewed against the app on 11 October 2026"
kind: Article
sources:
  - title: "RBI raises the e-mandate limit without additional authentication to ₹1 lakh for some categories (8 December 2023)"
    url: "https://www.business-standard.com/amp/economy/interviews/rbi-raises-limit-of-e-mandates-for-recurring-online-transactions-to-1-lakh-123120801110_1.html"
    publisher: "Business Standard"
    kind: secondary
    accessed: 2026-10-11
faqs:
  - q: "Is a static UPI QR safe for a restaurant?"
    a: "Yes, as long as staff check that the money has arrived in your account (on your bank or UPI app, or a soundbox) before closing the bill."
  - q: "Do I need a payment gateway for UPI?"
    a: "Not at the counter: a QR linked to your UPI ID is enough. A gateway (such as Razorpay or Stripe) is for online payments, like a guest paying a QR order or a takeaway order ahead."
  - q: "Can I use UPI AutoPay for restaurant bills?"
    a: "No. UPI AutoPay is a mandate for recurring debits, like a subscription. A restaurant bill is a one-off payment."
related:
  features: [pos-billing, online-ordering, qr-table-ordering]
  guides: [gst-on-restaurant-bills, choosing-a-restaurant-pos-in-india]
  terms: [upi-autopay]
---

## Three ways to take UPI

| Way | How it works | Watch out for |
|---|---|---|
| Static QR (your UPI ID) | The customer scans and types the amount | Wrong amounts; check every payment arrived |
| QR with the amount | The QR carries the bill amount, so the customer just confirms | Still check that it arrived |
| Payment gateway | The payment is confirmed to your system online | Gateway fees; needs setup |

## Confirming the payment

The customer's "payment successful" screen isn't proof: it can be the wrong account, an old screenshot or a failed payment. Before closing the bill, check that the payment arrived on your own UPI or bank app, or a payment soundbox.

## Where UPI AutoPay fits

UPI AutoPay is a recurring mandate. The customer approves it once with their UPI PIN. Under RBI's e-mandate rules, later debits up to ₹15,000 go through without the PIN, with a notice before each one. For mutual funds, insurance premiums and credit card bills the limit is ₹1 lakh (source 1). It's for subscriptions, not a dinner bill.

## In the app

Add your UPI ID once. The payment screen then shows a UPI QR with the bill amount filled in. Staff record the payment, with an optional reference. The app doesn't confirm UPI payments automatically, so staff check your own app.

For online payments (QR orders paid ahead, takeaway paid online), connect your own Razorpay or Stripe account. The money goes to you, and we take no cut.
