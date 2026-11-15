# Starter item library: HSN codes and GST rates (RX-71)

The starter library (`packages/domain/src/starter-library/`) gives a new shop common items with the HSN/SAC code and GST rate already filled in. A shop picks what it sells during onboarding (catalog step) or from Products › Add from starter library. Every created item gets its `taxCode` (HSN) and `customTaxRate` from the library on the server; the request carries only item ids and optional prices.

GST rate data is a money-path input. This file records where each rate comes from and what is still uncertain.

> Rates were read from the Gazette texts on 2026-11-05. We did not wait for a CA. If a CA reads an entry differently, change the item, bump `STARTER_LIBRARY_VERSION` and note it here. Items already created keep the rate they were created with; the shop edits them like any item.

## 1. What ships (version 1)

| Pack | Offered to | Items | Categories |
|---|---|---|---|
| Kirana and grocery (`kirana`) | retail (first for `grocery`, `general` and no subtype), other | 117 | 10 |
| Clothing and footwear (`apparel`) | retail (first for `clothing`), other | 51 | 6 |
| Pharmacy (`pharmacy`) | retail, clinic, other | 44 | 5 |
| Cafe (`cafe`) | cafe, restaurant, food truck, bar, other | 36 | 4 |
| Mobiles and electronics (`electronics`) | retail (first for `electronics`), other | 20 | 4 |
| Stationery (`stationery`) | retail, other | 14 | 3 |
| **Total** | | **282** | 32 |

Salon, spa and gym get no pack: their templates already cover services. There is no `pharmacy` business type or retail subtype, so the pharmacy pack is offered to every retail shop and to clinics. A business that does not sell in rupees is not offered the library (web) and is refused by the API (`400`), as is one whose tax is on under a regime other than India GST (its rates would apply without the slab rules). Tax still off, as during onboarding, is allowed: the rates wait until GST is turned on. Names the catalog already has are skipped inside the catalog write (under its lock), so a retried request adds nothing twice.

Each item has:
- names in English, Hindi and Marathi (stored as the item's `translations`, like menu translations);
- a category (created by name, or reused case-insensitively; the category also gets its hi/mr names);
- HSN/SAC at 6 digits or more (CQ-18: the 146 items that carried a 4-digit heading now carry its 6-digit subheading; 270 at 6, 12 at 8) and a GST rate from {0, 5, 18, 40}. Wherever two items in the library have different rates within one heading, they carry 6- or 8-digit codes that tell them apart (toothpaste 330610 / mouthwash 330690, condoms 401410 / hot-water bag 401490, pads 96190010 / diapers 96190030, bread 19059010 / cakes 19059020, paneer 04061000 / processed cheese 040630, feeding bottle 392690 / files 392610), so a future HSN-prefix rule can't re-rate the wrong one; a test holds that. Apparel carries 6-digit codes, assuming cotton (synthetic changes the subheading, not the rate);
- unit and sold-by (`unit`, `weight` for the few loose goods priced per kg);
- size axes for apparel (S–XXL, waist 28–40, kids' ages, shoe sizes), made into variants by the RX-13 generator;
- a source group (`sources.ts`) naming the notification entry.

The suggested price is always empty: the owner types prices in the grid or leaves them blank.

## 2. Legal basis

- **N9:** Notification No. 9/2025-Central Tax (Rate), G.S.R. 641(E), 17 Sep 2025, in force 22 Sep 2025. Schedule I = 2.5% CGST (5% GST), Schedule II = 9% (18%), Schedule III = 20% (40%). Schedule II S. No. 639 makes any good not named elsewhere 18%. Gazette text: <https://cdn.taxo.online/wp-content/uploads/2025/09/09_2025-CTR.pdf>; text with amendments: <https://taxcode.in/cgst-notification-no-no-09-2025-central-tax-rate-dated-17-09-2025/>.
- **N10:** Notification No. 10/2025-Central Tax (Rate), G.S.R. 660(E), the Nil list (supersedes 2/2017). CBIC copy: <https://taxinformation.cbic.gov.in/view-pdf/1010437/ENG/Notifications>.
- **Restaurant service:** Notification 11/2017-CT(Rate) as amended by 15/2025-CT(Rate) (from 22 Sep 2025) and 6/2026-CT(Rate) of 27 Oct 2026 (from 1 Nov 2026). Summary: <https://taxguru.in/goods-and-service-tax/gst-rate-hotels-restaurants-effective-22nd-september-2025.html>; 6/2026 text: <https://www.caalley.com/gst26/cgst-rate-notification-06.pdf>.
- **56th GST Council:** PIB press release <https://www.pib.gov.in/PressReleasePage.aspx?PRID=2163555>.
- IGST notifications carry the same serial numbers at the full rate.

Every item's `source` names one group in `sources.ts`, which quotes the schedule and serial numbers. The groups, in short:

| Group | Rate | Basis |
|---|---|---|
| Fresh produce, eggs, milk (incl. UHT), paneer, bread/khakhra, salt, sanitary napkins, condoms, exercise books, pencils, crayons, erasers, sharpeners | Nil | N10 S. Nos. 15, 17, 18, 27–29, 35, 46, 48, 100, 109, 120, 121, 130, 156, 163, 165 |
| Rice, atta, maida, sooji, besan, dal, poha, jaggery, curd/buttermilk, honey | 5% pre-packaged and labelled, Nil loose | N9 Sch I S. Nos. 5, 10, 20, 48, 51, 53, 56, 106, 121 / N10 S. Nos. 16, 19, 39, 67, 70, 72, 75, 96, 98 |
| Sugar, oils, ghee, butter, cheese, milk powder, spices, tea, coffee, instant coffee, dry fruits, biscuits, cakes, rusk, cornflakes, pasta, noodles, chocolate, toffee, namkeen, chips, jam, ketchup, pickle, ice cream, malt drinks, infant food, water, juices, fruit drinks | 5% | N9 Sch I (S. Nos. in `sources.ts`) |
| Aerated drinks with sugar, caffeinated/energy drinks | 40% | N9 Sch III S. Nos. 1, 3 |
| Soap bars, shampoo, hair oil, toothpaste, toothbrush, shaving cream, talc, agarbatti, candles, matches, diapers | 5% | N9 Sch I S. Nos. 244–251, 253, 256, 504, 507 |
| Face cream, deodorant, mouthwash, detergents, cleaners, sanitiser, mosquito repellents, toilet paper/napkins, garbage bags | 18% | N9 Sch II S. Nos. 61, 63, 64, 67, 95, 124, 184 |
| Apparel ch. 61/62, made-ups ch. 63 (towels, bedsheets, curtains, masks), footwear 6401–6405 | 5% up to ₹2,500 a piece (pair), 18% above | N9 Sch I S. Nos. 388–390, 392; Sch II S. Nos. 197–199 (see `gst-rate-rules.md`) |
| Sarees and fabric (5007, 5208, 5407) | 5% whatever the value | N9 Sch I S. Nos. 326, 334, 342 |
| Medicines (3003/3004), bandages and first aid (3005/3006), glucose (1702), surgical gloves, medical devices, test strips, orthopaedic supports, spectacles, feeding bottles | 5% | N9 Sch I S. Nos. 108, 229, 233–236, 263, 265, 275, 475, 482, 483, 486, 488, 489 |
| Hot-water bags (4014) | 18% | N9 Sch II S. No. 140 |
| Cafe: restaurant service, SAC 996331 | 5% without ITC | 11/2017 as amended by 15/2025 and 6/2026 |
| Phones, chargers, cables, power banks, batteries, memory cards, audio, appliances, fans, LED bulbs, TVs and ACs (both 28% before) | 18% | N9 Sch II S. Nos. 401, 404, 407, 437, 477, 479–480, 482, 489–491, 495, 500, 511, 516 |
| Geometry boxes | 5% | N9 Sch I S. No. 410 |
| Ball/gel pens, copier paper, glue, scissors, staplers, plastic files | 18% | N9 Sch II S. Nos. 75, 127, 167, 373, 457, 626 |

**Changes after 22 Sep 2025, checked:** 19/2025 (tobacco only), 1/2026 (tariff codes renumbered from 1 May 2026, no rate change: 2202 99 20/30/90 became 21/29, 31/39, 91/99, which is why the library uses the 6-digit `220299`), 2/2026–6/2026 (57th Council, from 1 Nov 2026: no change to any group above; the restaurant entry's ITC wording changed, the rate did not).

## 3. How the rates are applied

- **Flat rates** become the item's `customTaxRate`.
- **Value-based rates (apparel, made-ups, footwear)** are not a single rate. The item is created at the low side (5%) with its chapter-61/62/63/64 HSN, and the tax-rule engine (`pricing-tax-rules.ts`, `IN_GST_V1`) re-rates every sale by its per-unit value: 18% above ₹2,500 a piece or pair, after discounts. The picker says "5% up to ₹2,500 a piece, 18% above". A test checks that an item carries the value rule exactly when the engine has a rule for its HSN, and that the engine gives 5% at ₹2,500.00 and 18% at ₹2,500.01.
- **Loose vs pre-packaged:** the library sells packs, so those staples are 5% with the note "Nil if sold loose". The two loose items (rice, toor dal) are Nil and priced per kg.
- **Restaurant service:** 5% without input tax credit, outside "specified premises". A cafe inside a hotel that declared a room above ₹7,500 a night is 18% with ITC: that shop changes the rate by hand.

## 4. "Needs a price"

There was no existing concept, so RX-71 adds one without a column: an item left without a price is created at ₹0 and hidden (`isAvailable: false`). `catalogItemNeedsPrice` (`packages/domain/src/catalog-needs-price.ts`) recognises that pair:
- the till (`parsePosMenu`) and the guest menus (`publicMenuCategories`, `qrMenuCategories`) leave such items out altogether, rather than showing them sold out;
- order pricing refuses them anyway, because they are unavailable;
- Products tags them "Needs a price", under the Hidden view;
- giving one a price above zero (item edit or bulk price), without setting availability in the same change, puts it on the till (`pricedLeavesNeedsPrice`);
- nothing else can put it on the till at ₹0: the till toggle, an edit that only shows it and bulk "show" are refused with `ITEM_NEEDS_PRICE` (`showsUnpriced`), and Products hides the toggle on those rows.

Two side effects:
- A hidden ₹0 item made before RX-71 reads the same, so it now leaves the till and guest menus instead of showing as sold out, and pricing it shows it.
- An apparel style whose sizes are priced one by one (variant prices) stays hidden until the style itself has a price: the item price is what takes it out of "needs a price".

## 5. Residual doubts (for a CA when one is available)

1. **Curd, lassi, buttermilk, honey, poha** are 5% only when pre-packaged and labelled. A dairy selling them loose should set 0%.
2. **Sarees as fabric.** We class sarees under the fabric chapters (5007/5208/5407, flat 5%), as is common. An embroidered or stitched saree might be classified elsewhere.
3. **Infant cereal and formula** under 1901 (Sch I S. No. 118) rely on its general wording.
4. **Glucose powder** with flavour or vitamins (Glucon-D type) may be 2106, which is also 5%.
5. **First-aid kits (3006 50)**: S. No. 236's examples don't name them; practitioners all show 5%.
6. **Knee supports**: 9021 (5%) for orthopaedic supports. A plain elastic textile support classified under 6307 would fall in the textile slab instead (also 5% at ordinary prices).
7. **Potato chips (2005)** depend on the product being classified there; 2106 namkeen is also 5%.
8. **Geometry boxes** are listed under 7310/7326 (S. No. 410). A ruler or protractor sold on its own is 9017 at 18%.
9. **Restaurant ITC (from 1 Nov 2026).** 6/2026 lets a restaurant take ITC on restaurant services bought from another restaurant (not at specified premises). The "Without input tax credit" note still describes the usual case.
10. **6-digit HSN (CQ-18).** Every item carries at least the 6-digit subheading, which a business above ₹5 crore AATO needs on B2B invoices and e-invoices. Where a heading splits by material or form (sarees, lehenga, dal, oils, spices, medicaments), the library picks the common case (for example lehenga choli as an ensemble of synthetic fibres, 620423; medicaments in measured doses, 300490; vitamins, 300450); the owner refines it per item. The 6-digit code never changes the rate: every new code sits under the same heading and the same rate as before.
11. **Khakhra** carries 1905 90 90 ("other"). Its Nil entry (N10 S. No. 100) names the good, not a tariff line.
12. **Pillow covers and packs.** The ₹2,500 slab is tested per sold unit, so the library sells pillow covers per piece. A pack (face masks, 10) is one unit; at ordinary prices that is 5% either way.
