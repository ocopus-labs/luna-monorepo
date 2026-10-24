# GST rate rules (TAX-1)

Some GST rates depend on the price of each unit sold, not only on the item. The rate-rules engine handles this. It lives in `packages/domain/src/pricing-tax-rules.ts` and runs inside `priceOrder`. The API, the offline reducer and the LAN hub (the QuickJS bundle) therefore apply the same rules.

This file covers the one rule set that ships today, India GST v1 (the apparel and footwear slab), and the sources behind it. It also lists what is still uncertain.

> We did not wait for a CA. This is our reading of the notification text and of practitioner summaries, cited below. If a CA reads it differently, the fix is a new rule-set version, not a code change.

## 1. How the engine works

- **Rule:** `TaxRule { id, match: { hsnPrefix | taxCategory, excludeHsnPrefixes? }, perUnitTaxable?: { lte?, gt? }, rate, effectiveFrom, effectiveTo? }`.
- **Rule set:** `TaxRuleSet { id, version, regime, utcOffsetMinutes, rules }`. Sets are defined in code, versioned, and grouped per regime in `TAX_RULE_SETS`. A published version is never edited; a change ships as a new version.
- **Order of rules:** the first rule that matches wins.
- **What a rule reads from each line:** a plain `{ hsn?, taxCategory?, configuredRate, quantity?, taxableValue }`. HSN is the item's `taxCode` from today's JSON menu (`menu.interface.ts`: `taxCode`, `taxCategory`, `customTaxRate`). The relational catalog (CAT-1+) will later supply the same fields from table rows. The engine does not depend on where they come from.
- **When rules are evaluated:** in `priceOrder`, step 6.
  - This happens after the order discount, loyalty points and the service charge have been spread across the lines pro rata.
  - The slab test uses the **per-unit** taxable value: the line's taxable value divided by its quantity, rounded to the paisa.
  - So a discount can move a piece from one side of the slab to the other.
- **What changes:** the re-rated line feeds the calculator, the rate summary, and the CX5 delivery-fee "principal supply" rate.
- **What does not change:** GST rounding stays exactly as before. CGST and SGST (or IGST) are each rounded on each line.
- **Lines with no matching rule** keep their configured rate (`customTaxRate`, else the regime default). They price exactly as they did before TAX-1.
- **Where rules apply:** only under the regime the set belongs to (`gst_india`).
- **Where rules never apply:**
  - a flat-rate business;
  - an s.9(5) app order (it has no output tax).
- **Per-item override:** the item's own HSN and rate. To keep an item off a rule, give it a more precise HSN, such as one of the carved-out codes.

### Which date applies, and how it is recorded

- **The order stamp:** when the server creates an order (POS, QR, online), it stamps the order's `pricing.taxContext.taxRules = { set, version, supplyAt }` (`withTaxRules`).
  - `supplyAt` is the current time for an online order.
  - For an offline capture it is the capture time, but only when the server trusts that time (`OrderService.trustedCaptureAt`: inside the grant, no suspect clock, not in the future). Otherwise it is the current time. A device clock can never choose an older, lower rate.
- **Re-prices** (lines added, voided, discounted, split, merged) read the same stamp. This uses the existing `pricing` JSON, so **no migration** is needed.
- **Lines a rule re-rated:**
  - each such breakdown line carries `taxRule: <rule id>`;
  - the pricing carries `taxRules: { set, version, supplyDate }`.
- **Device-made orders:** the reducer and the hub price them with `supplyAt` set to the capture time. The server re-prices every synced command anyway.
- **Orders priced before TAX-1** have no stamp. They re-price exactly as before, without rules.
- **The statutory clock:**
  - Effective dates are read on the rule set's fixed UTC offset. India uses IST, +05:30, with no daylight saving.
  - That is the business time zone of every Indian GST business. The `Intl` API is not used, because QuickJS on the hub does not have it.
  - Example: 23:59:59 IST on 21 Sep 2025 is before the slab, and 00:00 IST on 22 Sep 2025 is under it.
- **Tax settings history:** the rule-set version is **not** written to `tax_settings_history`.
  - That table is filled by a database trigger from the business's settings JSON.
  - Rule sets are defined in code, not settings, so recording them there would need a migration to change the plpgsql function.
  - The per-order stamp is the record that matters for audit.

## 2. India GST v1: the apparel and footwear slab

**Legal basis:**
- Notification No. 9/2025-Central Tax (Rate), dated 17 Sep 2025, as corrected by the corrigendum of 18 Sep 2025.
- It supersedes Notification 1/2017-CT(Rate).
- It is in force **from 22 Sep 2025** (para 2: "This notification shall come into force with effect from the 22nd day of September, 2025").
- The IGST twin is 9/2025-Integrated Tax (Rate), with the same serial numbers at double the rate. We read the IGST text from ICAI's updated copy.

| Schedule I (5%) S. No. | Chapter / heading | Description (verbatim) |
|---|---|---|
| 388 | 61 | Article of apparel and clothing accessories, knitted or crocheted, of sale value not exceeding Rs 2500 per piece |
| 389 | 62 | Articles of apparel and clothing accessories, not knitted or crocheted, of sale value not exceeding Rs. 2500 per piece |
| 390 | 63 [other than 6305 32 00, 6305 33 00, 6309] | Other made up textile articles, sets, of sale value not exceeding Rs. 2500 per piece |
| 391 | 6309 or 6310 | Worn clothing and other worn articles; rags |
| 392 | 64 | Footwear of sale value not exceeding Rs.2500 per pair |

| Schedule II (18%) S. No. | Chapter / heading | Description (verbatim) |
|---|---|---|
| 197 | 61 | Articles of apparel and clothing accessories, knitted or crocheted, of sale value exceeding Rs. 2500 per piece |
| 198 | 62 | Articles of apparel and clothing accessories, not knitted or crocheted, of sale value exceeding Rs. 2500 per piece |
| 199 | 63 [other than 6309] | Other made-up textile articles, sets of sale value exceeding Rs. 2500 per piece [other than worn clothing and other worn articles; rags] |
| 200 | 3923 or 6305 | Woven and non-woven bags and sacks of polyethylene or polypropylene strips or the like … of a kind used for packing of goods |
| 201 | 6305 32 00 | Flexible intermediate bulk containers |
| 202–206 | 6401, 6402, 6403, 6404, 6405 | Footwear (waterproof / rubber or plastics / leather uppers / textile uppers / other), with no value condition |
| 207 | 6406 | Parts of footwear … |

**What we encoded** (`IN_GST_V1`, rule ids `in-<group>-<prefix>-lte|gt`):

| HSN | ≤ ₹2,500 per unit | > ₹2,500 per unit | Notes |
|---|---|---|---|
| `61*` | 5% | 18% | per piece |
| `62*` | 5% | 18% | per piece |
| `63*` except `630532*`, `630533*`, `6309*`, `6310*` | 5% | 18% | per piece; the "sets" in S. No. 390 / 199 |
| `6401*`–`6405*` | 5% | 18% | per pair. Schedule II 202–206 carry no value condition; read with the more specific Schedule I S. No. 392, they leave the ≤ ₹2,500 pairs at 5% and the rest at 18%. |
| `6406*` (parts of footwear) | no rule | no rule | 18% whatever the value (S. No. 207); keeps the item's configured rate |
| `6309*`, `6310*` | no rule | no rule | 5% whatever the value (S. No. 391); keeps the configured rate |
| `630532*`, `630533*` | no rule | no rule | carved out of S. No. 390; 18% via S. Nos. 200/201; keeps the configured rate |

**How the threshold works:**
- "Not exceeding ₹2,500" means ≤ 2,500.00, so exactly ₹2,500 is 5% and ₹2,500.01 is 18%.
- "Exceeding" means > 2,500.00. The 18% applies to the whole value, not just the part above ₹2,500.
- The test uses the **pre-GST** value. Under CGST Act s.15, the value of supply excludes the tax itself. Today's prices are tax-exclusive, so the value is the line's taxable value. Tax-inclusive (MRP) pricing is TAX-2. Its back-calculation must work out the ex-tax value before the slab test, and that is circular at the boundary. TAX-2 owns that problem.

**Discounts:**
- A discount shown on the invoice at the time of supply reduces the transaction value (CGST Act s.15(3)(a)).
- The slab therefore follows the value after discount. Example: ₹2,800 less 15% is ₹2,380, which is 5%.
- A bill-level discount is first spread across the lines pro rata, which `priceOrder` already does.
- Discounts given after the sale (credit notes) do not re-rate the original invoice. The engine is never asked to price them.

**What "per piece" and "per pair" mean:**
- A line of N units is N pieces (or pairs) of equal value. Pricing units one at a time exists only on a line.
- A set sold as one article at one price is one piece and is tested on that price, as in "sets" in S. No. 390 / 199. To the engine, a set is one unit of its line.
- Footwear is tested per pair, which is the item's unit.

## 3. Sources

1. Notification No. 9/2025-Integrated Tax (Rate), 17 Sep 2025, updated with the 18 Sep 2025 corrigendum. ICAI GST & Indirect Taxes Committee copy, via CBIC's courier: <https://courier.cbic.gov.in/ECCS/advisory/2025/NOTIFICATION%20NO.%209_2025-INTEGRATED%20TAX%20(RATE)%20-1759486719.pdf>. Used for the Schedule I S. Nos. 388–392, the Schedule II S. Nos. 197–207 and the Explanation and para 2 quoted above. The CT(Rate) and IT(Rate) notifications share serial numbers.
2. gstlearn, "CGST (R) NN 09/2025 seeks to supersede Notification No. 1/2017": <https://gstlearn.com/2025/09/17/cgst-r-nn-09-2025-seeks-to-supersede-notification-no-1-2017-central-tax-rate-dated-28-06-2017/>
3. TaxO, "17.09.2025: CBIC issued Notifications to give effect to the recommendations of the 56th Council Meeting": <https://taxo.online/latest-news/17-09-2025-cbic-issued-various-notifications-to-give-effect-to-the-recommendations-of-the-56th-council-meeting-in-respect-to-rate-on-goods/>
4. EY India tax alert, 4 Sep 2025 (56th GST Council recommendations; the previous ₹1,000 / 5% / 12% apparel slab and the footwear slab): <https://www.ey.com/content/dam/ey-unified-site/ey-com/en-in/alerts-hub/2025/09/gst-council-announces-major-rate-rationalization-and-trade-facilitation-measures.pdf>
5. TaxGuru, "GST on garments above Rs 2500 raised to 18%": <https://taxguru.in/goods-and-service-tax/gst-garments-rs-2500-raised-18-percent-rationalise-tax-structure.html>. Covers the ₹1,000 → ₹2,500 change, "exceeding", and the whole value at 18%.
6. Accountune, "GST on garments above ₹2,500: per-piece rule, not bill total": <https://accountune.com/gst-on-garments-above-2500>. Covers per piece rather than per bill, the post-discount value when the discount is on the invoice, bill discounts pushed down to lines, the pre-GST value, footwear per pair, and sets tested on the set price. The page says its view on sets is its own interpretation.
7. Pinbooks, HSN for readymade garments (cross-check of S. Nos. 389 / 198): <https://pinbooks.in/hsn-code/readymade-garments>

## 4. Residual doubts (for a CA when one is available)

1. **Paisa residue across one line.** Units of a line are treated as equal, at the per-unit value rounded to the paisa. Example: ₹7,500.01 for 3 pieces counts as ₹2,500.00 each, so all three are at 5%, although strictly one piece is ₹2,500.01. Only a discount residue that lands exactly on the threshold triggers this, and the exposure is 13% of one piece. Splitting a line into two breakdown entries would change the breakdown shape the reports read.
2. **Service charge.** The per-unit value includes the line's share of a dine-in service charge, as part of the transaction value under s.15(2)(c). A retail store rarely charges one. Where it does, it can move a piece up across the slab (₹2,400 + 10% = ₹2,640, which is 18%). A CA may prefer to exclude it.
3. **4-digit HSN.** The carve-outs (`630532`, `630533`) need 6+ digits. An item coded just `6305` is treated as an ordinary chapter 63 article. Shops should enter 6–8 digit HSN codes (B2B e-invoices and GSTR-1 above ₹5 crore already need 6).
4. **6310 (rags) above ₹2,500.** S. No. 391 makes 6309/6310 5%. S. No. 199 excludes only 6309 by heading, but excludes "rags" in its description. We keep 6310 out of the slab, at the configured rate (normally 5%).
5. **Footwear at 18% by default.** Schedule II 202–206 list footwear headings with no value condition. We read Schedule I S. No. 392 (≤ ₹2,500 per pair) as the specific entry that wins. This matches every summary we found, but no circular says so explicitly.
6. **Sets and combos.** Treating a set sold at one price as one piece follows from "sets" in S. Nos. 390 / 199 and from Accountune's reading. No circular addresses ensembles billed as one line versus separate lines. The engine taxes whatever the till sells as a line.
7. **9404 quilts** (S. No. 492–493: "products wholly made of quilted textile materials" / "cotton quilts" ≤ ₹2,500 per piece). The rate depends on the material, not only on the HSN, so it is not encoded. Those items keep their configured rate. A category-match rule could cover them later.
8. **Before 22 Sep 2025.** The old slab (₹1,000: apparel 5% / 12%, footwear 12% / 18%) is not encoded. Orders before the deploy have no stamp and are never re-rated. A stamped date before 22 Sep 2025 can only come from a trusted offline capture, which must fall inside a recent grant.
9. **Time of supply versus order creation.** The stamp is the order's creation time, or the trusted capture time. For goods, the time of supply is the invoice date (s.12). An order opened at 23:50 on the eve of a future rate change and invoiced after midnight would use the earlier date. This matters only at a rule's effective-date boundary.
10. **Merging a pre-TAX-1 order with a stamped one.** A merge re-prices with the target order's context. An open order from before the deploy (no stamp) that absorbs a stamped order's apparel lines prices them at their configured rate, and the reverse also happens. This only applies while orders opened before the deploy are still open. A split gives the new order the source's stamp.
11. **The rule wins over a configured rate.** An item with an apparel or footwear HSN is re-rated by the slab whatever its `customTaxRate` is (an old 12% included). From the deploy, new orders of an existing apparel catalogue change rate. Only a different HSN keeps an item off the rule.
12. **Devices on older builds.** APKs, desktop builds and hub bundles from before TAX-1 price apparel offline at the configured rate. The server re-prices every synced command, so the invoice is right, but a provisional bill printed offline on an old build can differ until the device updates.
