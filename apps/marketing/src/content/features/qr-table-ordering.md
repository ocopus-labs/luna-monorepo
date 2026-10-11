---
title: QR code table ordering for restaurants
description: "Guests scan the table's QR, order on their phone, staff accept the order and the guest pays at the end. Seated-table rule and spam limits."
h1: QR table ordering, with staff in control
label: QR table ordering
summary: "Each table gets its own QR code. A guest scans it, orders from their phone, and the order waits for staff to accept it before it reaches the kitchen. By default the guest pays at the end, at the counter, as they would anyway."
updated: 2026-10-11
author: "The {name} team"
reviewer: "Reviewed against the app on 11 October 2026"
claims: [qr-ordering, qr-approval, tables]
tierOf: qr-ordering
shot: store-cart
shotAlt: "A guest's phone at table T4: the cart with masala dosa, paneer tikka and filter coffee, the total and a button to continue."
shotFrame: phone
order: 4
faqs:
  - q: "Does the guest need to download an app?"
    a: "No. The QR opens a page in the phone's browser with your menu."
  - q: "Can a guest place a fake order from outside the restaurant?"
    a: "Every QR order waits for staff to accept it, so nothing reaches the kitchen unchecked. You can also allow orders only from seated tables, or ask for a 4-digit table PIN that changes each seating. Each device and phone number is limited to 6 orders an hour, and an order rejected as spam blocks that device and number for 30 days."
  - q: "When does the guest pay?"
    a: "By default at the end, like a normal dine-in bill. You can instead ask for payment before the kitchen starts, or only for orders above an amount you set."
  - q: "Which plan includes QR ordering?"
    a: "Starter and above. It needs tables switched on."
related:
  features: [tables-floor-plan, kitchen-display, online-ordering]
  guides: [how-qr-table-ordering-works, upi-payments-at-restaurants]
  terms: [kot, covers]
---

## How it works, step by step

1. **Print the codes.** Each table gets its own QR code. Print them as table tents from the tables screen. You can rotate a table's code if it's copied.
2. **The guest scans and orders.** The code opens your menu in the phone's browser. The guest adds items, enters a name and mobile number, and sends the order.
3. **Staff accept it.** The order lands in the approvals queue. A manager or waiter accepts or rejects it. The queue warns when an order has waited 2 minutes, and marks it critical at 5.
4. **The kitchen gets it.** Once accepted, it prints a KOT or appears on the kitchen display like any other order.
5. **The guest pays at the end.** By default, the guest chooses "Pay at the counter" or reports a UPI or bank payment, which staff confirm.

The guest's phone shows the order's status as it moves along.

## Rules you can switch on

| Setting | What it does |
|---|---|
| Only seated tables can order | A table must have a party seated by staff before its code takes orders. Off by default. |
| Ask for the table PIN | A 4-digit PIN per seating, which staff give the party. |
| Pay before the kitchen starts | The guest pays online first; staff can't accept the order until it's paid. |
| Prepay above an amount | Only orders above the amount you set must be paid first. |

Online payment goes through your own Razorpay or Stripe account.

## Limits that stop abuse

- At most 2 orders waiting per table.
- 6 orders an hour per device, and 6 per phone number.
- Five wrong PINs in 10 minutes locks the device out.
- Rejecting an order as spam blocks that device and phone number for 30 days. Three spam rejections on a table within an hour pause QR ordering on that table.

## What it doesn't do yet

- Orders can't skip the staff check. That's deliberate: a person accepts every QR order.
