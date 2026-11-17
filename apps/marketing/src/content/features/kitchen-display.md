---
title: KOT and kitchen display system (KDS) for restaurants
description: "KOTs on every plan, plus a kitchen display: tickets by station, late tickets flagged, ready-to-serve items that skip the kitchen."
h1: Kitchen tickets and a kitchen display, by station
label: KOT and kitchen display
summary: "Every order prints a kitchen order ticket (KOT) on every plan. On Starter and above, the kitchen display shows each order on a screen (one screen on Starter, a screen per station from Growth), flags late tickets, and keeps ready-to-serve items like bottled drinks off the kitchen's list."
updated: 2026-10-11
author: "The {name} team"
reviewer: "Reviewed against the app on 11 October 2026"
claims: [kds, kot, kitchen-stations, ready-to-serve, orders]
tierOf: kds
shot: kds-queue
shotAlt: "The kitchen display in dark mode: order tickets in columns with their items and timers; one ticket is marked late."
order: 2
faqs:
  - q: "What is the difference between a KOT and a kitchen display?"
    a: "A KOT is the printed ticket that tells the kitchen what to cook. A kitchen display shows the same orders on a screen instead, with timers, and lets cooks mark items as they go. KOT printing is on every plan; the kitchen display is on Starter and above."
  - q: "What screen do I need for the kitchen display?"
    a: "Any TV, tablet or computer with a browser. Open the kitchen display page on it and leave it running."
  - q: "Can the bar or the dosa counter get only their own items?"
    a: "Yes. Route each menu category to a station, and each station's screen shows only its own items. The main kitchen doesn't see another station's items."
  - q: "What does ready to serve mean?"
    a: "Items that need no cooking, like bottled water or a packaged dessert, can be marked ready to serve. They skip the kitchen ticket and the kitchen display, and never hold up the rest of the order."
  - q: "When is a ticket late?"
    a: "The display warns at 10 minutes and marks a ticket critical at 15. A guest's QR order waiting for staff to accept it warns at 2 minutes and goes critical at 5."
related:
  features: [pos-billing, qr-table-ordering, tables-floor-plan]
  guides: [what-is-a-kot, table-turnover]
  terms: [kot, kds, bot, ready-to-serve]
---

## Kitchen order tickets on every plan

When an order is sent, the app prints a kitchen order ticket (KOT) from the browser, sized for 80 mm thermal rolls. It lists the table or order type, the items, quantities and notes ("less spicy"). Reprints are logged. This is part of billing, so it is on every plan, including Free.

## The kitchen display (Starter and above)

The kitchen display shows open orders as tickets on a screen. Cooks mark lines as preparing and ready, then complete the ticket.

- **Timers:** a ticket shows a warning at 10 minutes and turns critical at 15.
- **All-day counts:** a toggle shows how many of each item are waiting across all tickets.
- **Undo and recall:** a completed ticket can be undone for 3 seconds, and recalled from the last 30 minutes.
- **Bump-bar keys:** 1 to 9 select a ticket, arrows move, Enter completes, B steps back, U undoes, A shows all-day counts, F goes full screen and M mutes.

## Stations and counters

Each menu category goes to one station, such as a tandoor, a dosa counter, a tea counter or the bar. Each station gets its own screen and sees only its own items. Set it up in settings under kitchen stations.

## Ready-to-serve items

Some items need no cooking: bottled water, a packaged dessert, a can of soda. Mark a category as ready to serve, or override it per item. These items:

- start as ready the moment they're ordered;
- stay off the KOT, the kitchen display and station screens;
- never hold up the order.

## What it doesn't do yet

- There's no printer setup screen for kitchen printers. Tickets print through the browser's print dialog, to whichever printer you choose.
