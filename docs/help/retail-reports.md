# Retail reports and salespeople: help for owners, managers and accountants

*Finance › Reports* has two sets of reports for shops: the **Retail** reports (stock and sales by style, size and season) and **Salespeople** (sales and commission per person). Owners, managers and the accountant can open them; staff see "Retail reports are for managers and accountants". Both are part of full analytics (Growth plan and above); on a lower plan they show an upgrade prompt.

## Retail reports

On *Reports*, scroll to *Retail* and press *Open* beside a report. The reports are tabs, so you can move between them: *Sell-through*, *Size curve*, *Stock ageing*, *ABC analysis*, *Stock valuation* and *GMROI*. Most reports also have *Group by* (*Style*, *Category* or *Variant*). Every report has *Download CSV*; a long one shows the first rows and says "Download the CSV for every row".

| Report | What it shows | Choose |
|---|---|---|
| *Sell-through* | Units sold ÷ (stock at the start + received in the period), with *Opening*, *Received*, *Sold* and *Closing* | Period; *Group by* *Style*, *Category* or *Variant*; *Category*; *Collection (season)* |
| *Size curve* | How each size sells (*Share of sales*) against how much of it you hold (*Share of stock*). Above zero in *Stock vs sales* means you hold more of that size than it sells | Period; a *Style* or a *Category* |
| *Stock ageing* | Today's stock split by when it came in, oldest last | *Age buckets (days)*; *Category*; *Collection (season)* |
| *ABC analysis* | Styles ranked into A (the few lines that make most of your sales), B and C (the long tail) | Period; *Rank by* *Sales* or *Margin*; *Class split (A / B / C %)* |
| *Stock valuation* | What your stock is worth today at weighted average cost | *Category*; *Collection (season)* |
| *GMROI* | Gross margin ÷ average stock at cost. Above 1 means the stock earned more than it cost to hold | Period; *Category*; *Collection (season)* |

A few rules worth knowing:

- Sold is net of voids and restocked returns, from the stock ledger. Stock items not linked to a catalog variant are left out.
- Ageing comes from goods receipts and transfers in, newest first (FIFO), valued at today's weighted average cost, so the buckets add up to the stock valuation.
- Sales are after line discounts. Sales in another currency are left out and named.
- *Stock valuation* ends with *Check against the books*: the valuation, the stock ledger and *Stock in hand* in your books (see [Books](books.md)), with any difference explained (rounding, stock with no movement behind it, documents still posting). Clear the category and collection filters to compare.

A season is a collection: set an item's collection in the catalog, then pick it under *Collection (season)*.

## Salespeople

On *Reports*, find *Salespeople and commission* and press *Open salespeople*. Pick the period.

The table shows, per salesperson, *Units*, *Gross*, *Line discounts*, *Net sales* and *Commission*, then *No salesperson* and a *Total*. A line counts for the person who sold it, else for the bill's salesperson. Net sales are line values after line discounts and offers, before the bill discount, tax and returns. Commission is what was earned in the period less what returns in it took back ("reversed by returns").

*By variant* below lists the sizes and colours sold, best sellers first; pick one *Salesperson* or *Everyone*.

Salespeople are picked at the till on each bill or line. There is no screen to set commission rates yet.
