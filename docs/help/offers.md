# Offers and discounts: help for owners and managers

Luna has two ways to take money off a sale:

- **Promotions** are offers you set up once, such as "Buy 2, get 1 free" or "10% off all kurtas this weekend". The till applies them by itself to every bill they fit. They are prices, not staff discounts.
- **Discounts** are given by a person at the till, on one item or on the whole bill, within that person's limit.

## Promotions

You find them in *Settings › Promotions*. Owners and managers add and change them; others see the list read-only with "Only owners and managers can change this."

Promotions is a feature on the Growth plan and above, offered to retail businesses. An owner turns it on in *Settings › Features*. Promotions are not part of the restaurant till.

### Types of offer

| Type of offer | What it does | Example |
|---|---|---|
| *% off* | A percentage off each matching item, up to 100. | 20% off |
| *₹ off each item* | An amount off each matching item. It never takes an item below zero. | ₹100 off each |
| *Buy X, get Y* | Buy a number, get more at a percentage off. 100 means free. | Buy 2, get 1 free |
| *N for a set price* | A set number of matching items for one price. | 3 for ₹999 |
| *Offer on the bill's value* | Tiers by bill value; the highest tier the bill reaches applies. Each tier is a percentage or an amount off. | ₹5,000 → 10% off, ₹10,000 → ₹1,500 off |

For *Buy X, get Y* and *N for a set price*, items are grouped dearest first, and the cheapest in each group get the offer. On the bill the saving is shared across every item in the set by price, not put on the "free" item alone. So if a customer returns one item from a set, they get back that item's share of what they paid.

### Adding a promotion

1. Press *Add promotion*.
2. Give it a name, for example "Diwali buy 2 get 1".
3. Pick the *Type of offer* and fill in its values.
4. Under *Applies to*, pick *Everything*, *Categories* or *Items*. With *Items* you can search by name, style code or SKU and pick an item, a style or one size. An offer on the bill's value can be limited the same way; then the bill's value counts only the items it covers, after other offers.
5. Choose when it runs (all optional):
   - *Starts on* and *Ends on* dates;
   - *Days* of the week ("None ticked means every day");
   - *From* and *Until* times. An *Until* earlier than *From* runs past midnight.
   Times are in your business's own time zone.
6. Turn on *Combine with other offers* if it should apply on top of other offers (see below).
7. Leave *Running* on, or turn it off to save it paused.
8. Press *Save promotion*.

Tax is charged on the price after the promotion.

### The list

Each promotion shows its offer, what it applies to, when it runs, "Combines" if it stacks, and its state: *Running*, *Scheduled*, *Ended* or *Paused*.

- *Edit* changes it.
- *Pause* stops it at the till without losing it; *Resume* starts it again.
- *Remove* takes it off for good: "The till stops applying it. Bills already rung up keep what they were charged."

### When offers overlap

Without *Combine with other offers*, each item gets only the offer that saves the customer most. One offer on the bill's value then applies on top, to the items that don't already have an offer.

An offer with *Combine with other offers* on applies on top, on what is left of each item's price after the other offers.

Promotions and coupons combine: a coupon (and its minimum order) is worked out on the total after promotions.

### Promotions from your brand

If your outlet sells from a brand catalog, head office can set promotions for every outlet in *Brand HQ › Promotions*. They show in your *Settings › Promotions* under *From your brand*, read-only. They apply at your outlet while Promotions is on there. Only the brand owner adds or changes brand promotions, and it needs at least one outlet of the brand on Enterprise. See [Brand HQ](brand-hq.md#promotions).

### At the till

The till applies promotions as items are added. Each line with an offer shows the offer's name and the amount off. Promotions also apply when the till is offline.

Under the total, the till shows up to two *Offers you're close to*, for example "Add 1 more to get 1 free" or "Add ₹500 more to get 10% off the bill", so staff can tell the customer.

### Offers report

*Settings › Promotions*, then *Offers report*, shows how each offer did. Pick *Today*, *Yesterday*, *7 days*, *30 days* or *90 days*. You see *Offers used* and *Discount given*, and for each offer the *Bills* it was on, *Units*, *Discount* and *Sales*. Brand offers are marked *Brand*; your own *Outlet's own*.

Sales are what the items with the offer sold for after it, before the bill discount (GST included where your prices include it). Returns aren't taken off here.

## Discounts at the till

### Discount on one item

On the shop till, a cart line has a *Discount* button (*Change discount* once it has one). Pick *Percent* or *Amount* and enter it. It comes off that item before the bill's discount and GST, and after any promotion.

### Discount on the bill

The bill's *Discount* button takes a percentage or amount off the whole bill, with an optional reason. A coupon and a bill discount can't be combined: with a coupon on the bill you'll see "Remove the coupon first."

### Who may give how much

| Who | Limit |
|---|---|
| Owner or manager | No limit |
| Staff | Up to 20% of the bill without a manager |

For staff, the item discounts and the bill discount are added up and judged as one share of the bill. A 10% item discount and a 15% bill discount on the rest come to 23.5%: over the limit. Promotions never count towards this limit.

Above 20%, the discount box says "Over 20% needs a manager." and then either "A manager can approve it with their PIN on this till." or "Ask a manager to apply it from the order page." If staff try to go ahead, Luna refuses with "Discounts above 20% need a manager." Removing an item from a bill with item discounts can also push the share over 20%; then staff see "Taking this off would leave more than 20% of the bill discounted. Ask a manager."
