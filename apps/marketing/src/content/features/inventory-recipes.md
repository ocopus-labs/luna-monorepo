---
title: Restaurant inventory software with recipes
description: "Stock comes off by recipe as you sell. Blind counts with tolerance bands, suppliers, purchase orders and wastage with reasons. Growth and above."
h1: Inventory that follows your recipes
label: Inventory and recipes
summary: "Give each dish a recipe and stock comes off as you sell it. Count stock with tolerance bands per ingredient, buy through purchase orders, record wastage with a reason, and see where food cost goes."
updated: 2026-10-11
author: "The {name} team"
reviewer: "Reviewed against the app on 11 October 2026"
claims: [inventory, purchasing]
tierOf: inventory
shot: inventory-count
shotAlt: "Reviewing a stock count: ingredient lines with counted and expected quantities, and the lines outside tolerance flagged for approval."
order: 6
faqs:
  - q: "How does stock come off when I sell?"
    a: "Each menu item (and each modifier option, like extra cheese) can have a recipe. When the item is sold, the recipe's ingredients come off stock."
  - q: "What is a tolerance band?"
    a: "The difference between counted and expected stock you accept before a manager has to look. Defaults depend on the ingredient group: vegetables 3% or 50 g, meat 2%, spices 5% or 10 g, packaging none."
  - q: "Can staff see the expected quantity while counting?"
    a: "Not by default. Counts are blind, so staff record what they find, not what the system expects."
  - q: "Which plan has inventory?"
    a: "Growth and above."
related:
  features: [pos-billing, gst-and-analytics, expenses-cash-drawer]
  guides: [reducing-food-cost-with-recipes]
  terms: [food-cost-percentage, par-level, wastage]
---

## Recipes

Give a dish its recipe once: 180 g basmati rice, 120 g paneer, 15 ml oil. Modifier options can have their own recipe too. Prep items (a gravy base, a dosa batter) can be produced in batches with their own costing, then used in dishes.

## Counts

Run a full count, a cycle count of some items, or a spot check. A count moves from counting to submitted to posted.

- **Blind by default:** staff see what to count, not what the system expects.
- **Tolerance bands** per ingredient group decide which lines need a manager's approval.

| Default | Value |
|---|---|
| Receiving tolerance | 2%, with over-delivery up to 10% |
| Prep yield tolerance | 5% |
| Variance target | 3% |
| Food cost target | 35% |

These are starting values; change them in inventory settings.

## Buying and wastage

- **Suppliers and purchase orders:** create, send, receive (with scan-to-receive) and cancel, plus auto-reorder rules.
- **Wastage with reasons:** expired, spoiled, spilled, burnt or remade, over-produced, staff meal, tasting, other.

To see how this lowers food cost, read [reducing food cost with recipe-based inventory](/guides/reducing-food-cost-with-recipes).

## What it doesn't do yet

- It doesn't read supplier invoices from a photo.
