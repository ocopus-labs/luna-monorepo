---
title: Restaurant billing software with GST and UPI
description: "Restaurant POS for India: GST on each line, a UPI QR with the amount, split bills by item or payment method, and manager approval for big discounts."
h1: Restaurant billing with GST, UPI and split bills
label: POS and billing
summary: "Take dine-in, takeaway and table orders on one screen, and bill them with GST worked out on each line. Customers pay by cash, card, UPI or a mix, and every refund issues a credit note."
updated: 2026-10-11
author: "The {name} team"
reviewer: "Reviewed against the app on 11 October 2026"
claims: [pos, menu, menu-import, payments, kot, manager-approval, credit-notes]
tierOf: pos
shot: pos-payment-upi
shotAlt: "Taking payment for a takeaway order: UPI selected with the restaurant's UPI QR code, and the bill showing CGST, SGST and the total."
order: 1
faqs:
  - q: "Does it work out CGST and SGST on the bill?"
    a: "Yes. Each line is taxed at its own rate and the bill shows CGST and SGST. A restaurant bill is taxed where the meal is served, so it stays CGST and SGST even when the guest is from another state."
  - q: "Can customers pay by UPI?"
    a: "Yes. Add your UPI ID once, and the payment screen shows a UPI QR with the bill amount filled in. The customer scans it with any UPI app and staff record the payment. The app does not confirm the UPI payment automatically."
  - q: "Can I split a bill?"
    a: "Yes, two ways. Split the payment across methods (some cash, some UPI), or move items from one table's order to another."
  - q: "Do I need a special billing machine?"
    a: "No. It runs in the browser on the phone, tablet or laptop you have. Bills and kitchen tickets print from the browser, sized for 80 mm thermal rolls."
  - q: "What stops staff giving away big discounts?"
    a: "A discount above 20% needs a manager's PIN on the cashier's device. The PIN issues a one-time approval that lasts two minutes, five wrong PINs lock it for 15 minutes, and every step is logged."
related:
  features: [kitchen-display, gst-and-analytics, expenses-cash-drawer]
  guides: [gst-on-restaurant-bills, upi-payments-at-restaurants, choosing-a-restaurant-pos-in-india]
  terms: [kot, gstin, hsn-sac, credit-note]
---

## What happens at the counter

The till shows your menu as photo tiles with category chips. Tap items to add them, pick dine-in, takeaway or a table, and the bill builds on the right with its taxes. On a phone the bill opens as a sheet.

- **Order types:** dine-in, takeaway and table orders on the same screen.
- **Kitchen tickets:** sending an order prints a kitchen order ticket (KOT) for the kitchen, on every plan. With the kitchen display switched on, the order also appears on the kitchen screen.
- **Keyboard:** F1 to F10 shortcuts, a quantity prefix (type `3*` before an item), Alt+1 to Alt+5 for the payment method, and a barcode scanner if you use one.

## The menu

Items, categories and modifiers (sizes, add-ons, "less spicy"), each with its own tax rate and photo. Start from a menu template, or import up to 500 items from a CSV during setup.

## How GST is worked out

Each line is taxed at the rate set on its item, then the bill shows CGST and SGST. Invoice numbers follow the format `PREFIX/FY/0001`, with one series per outlet, and the financial year follows the outlet's timezone. You set the prefix in tax settings.

When a payment is refunded, the app issues a credit note against the original invoice, dated on the refund day, with the tax split in proportion. The month's GST return reads these directly; see [GST and analytics](/features/gst-and-analytics).

For the rules behind the rates, see [GST on restaurant bills](/guides/gst-on-restaurant-bills).

## Payments

| Method | How it works |
|---|---|
| Cash | Recorded against the bill; it counts towards the drawer total. |
| Card | Taken on your own card machine, then recorded. |
| UPI | A UPI QR with the amount filled in, from your UPI ID. Staff record the payment, with an optional reference. |
| Split | Part by one method, part by another, on one bill. |

For online payments from your customers (QR orders paid ahead, or takeaway orders paid online), connect your own Razorpay or Stripe account. The money goes to your account, and we take no cut of it.

## Discounts and approvals

Discounts can be a percentage or a fixed amount. Staff can give up to 20%. Above that, a manager enters their PIN on the cashier's device to approve it, without logging the cashier out.

## What it doesn't do yet

- It needs an internet connection. A phone hotspot keeps the counter running if the line drops.
- Bills don't go out on WhatsApp or SMS. They print, or go by email.
- It doesn't confirm UPI payments automatically. Staff check the customer's payment screen and record it.
