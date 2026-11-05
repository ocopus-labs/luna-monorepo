import type { StarterGstSource } from './types';

/**
 * The legal basis of every rate in the starter library (RX-71), by source
 * group. Read from the Gazette texts on 2026-11-05:
 *
 * - N9: Notification 9/2025-Central Tax (Rate), G.S.R. 641(E), 17 Sep 2025,
 *   in force 22 Sep 2025. Schedule I = 2.5% CGST (5% GST), Schedule II = 9%
 *   (18%), Schedule III = 20% (40%). Sch II S. No. 639 makes anything not
 *   named elsewhere 18%.
 * - N10: Notification 10/2025-Central Tax (Rate), G.S.R. 660(E), the Nil list
 *   (supersedes 2/2017).
 * - N11/2017 as amended by 15/2025-CT(Rate) (restaurant service), and
 *   6/2026-CT(Rate) of 27 Oct 2026 (ITC wording, rate unchanged).
 *
 * Checked for later changes: 19/2025 (tobacco only), 1/2026 (tariff codes
 * renumbered, no rate change; the library uses 6-digit 2202 99 for that
 * reason), 2/2026–6/2026 (57th Council: no food, cosmetic, medicine,
 * electronics, stationery or apparel rate changed). Integrated tax (IGST)
 * notifications carry the same serial numbers at the full rate. Discussion
 * and residual doubts: `docs/tax/starter-library-gst.md`.
 */
const N9 = 'https://cdn.taxo.online/wp-content/uploads/2025/09/09_2025-CTR.pdf';
const N10 = 'https://taxinformation.cbic.gov.in/view-pdf/1010437/ENG/Notifications';
const N15_RESTAURANT =
  'https://taxguru.in/goods-and-service-tax/gst-rate-hotels-restaurants-effective-22nd-september-2025.html';

const s = (basis: string, url = N9): StarterGstSource => ({ basis, url });

// prettier-ignore
export const STARTER_GST_SOURCES: Readonly<Record<string, StarterGstSource>> = {
  // Kirana: Nil goods (N10).
  fresh: s('Nil: N10 S. Nos. 18 (eggs), 27–29 (potato, tomato, onion), 35 (fresh vegetables 0709), 46 (bananas), 48 (citrus)', N10),
  milk: s('Nil: N10 S. No. 15 (fresh, pasteurised and UHT milk, 0401)', N10),
  paneer: s('Nil: N10 S. No. 17 (chena / paneer, pre-packaged or not, 0406)', N10),
  bread: s('Nil: N10 S. No. 100 (bread, pizza bread, khakhra, chapati, roti, 1905)', N10),
  salt: s('Nil: N10 S. No. 109 (salt, 2501)', N10),
  'hygiene-nil': s('Nil: N10 S. No. 165 (sanitary napkins and tampons, 9619 00 10/20)', N10),
  condoms: s('Nil: N10 S. No. 120 (rubber contraceptives, 4014)', N10),
  'stationery-nil': s('Nil: N10 S. Nos. 130 (exercise and note books, 4820), 163 (pencils, crayons, 9609), 121 (erasers, 4016), 156 (pencil sharpeners, 8214)', N10),
  // Kirana: 5%, with the loose / pre-packaged split.
  cereals: s('5% pre-packaged and labelled: N9 Sch I S. Nos. 48 (rice), 51 (atta, maida), 53 (sooji), 56 (besan); Nil loose: N10 S. Nos. 67, 70, 72, 75'),
  pulses: s('5% pre-packaged and labelled: N9 Sch I S. No. 20 (dried pulses, 0713); Nil loose: N10 S. No. 39'),
  poha: s('5% pre-packaged and labelled: N9 Sch I S. No. 121 (flattened rice, 1904); Nil loose: N10 S. No. 98'),
  jaggery: s('5% pre-packaged and labelled: N9 Sch I S. No. 106 (jaggery, khandsari); Nil loose: N10 S. No. 96'),
  curd: s('5% pre-packaged and labelled: N9 Sch I S. No. 5 (curd, lassi, buttermilk, 0403); Nil loose: N10 S. No. 16'),
  honey: s('5% pre-packaged and labelled: N9 Sch I S. No. 10 (natural honey, 0409); Nil loose: N10 S. No. 19'),
  // Kirana: 5%.
  'breakfast-cereals': s('5%: N9 Sch I S. No. 122 (cornflakes, muesli and other cereal-flake foods, 1904)'),
  sugar: s('5%: N9 Sch I S. No. 105 (cane sugar, 1701)'),
  oils: s('5%: N9 Sch I S. Nos. 84, 85, 89, 91 (soyabean, groundnut, sunflower, mustard oil, 1507–1514)'),
  'dairy-fats': s('5%: N9 Sch I S. No. 7 (butter, ghee, 0405)'),
  cheese: s('5%: N9 Sch I S. No. 8 (cheese, 0406)'),
  'milk-powder': s('5%: N9 Sch I S. No. 4 (milk powder, condensed milk, 0402)'),
  spices: s('5%: N9 Sch I S. Nos. 36 (pepper, chilli, 0904), 40 (cardamom, 0908), 41 (cumin, coriander, 0909), 42 (turmeric, curry and mixed spices such as garam masala, 0910)'),
  'tea-coffee': s('5%: N9 Sch I S. Nos. 33 (coffee, 0901), 34 (tea, 0902), 135 (instant coffee and extracts, 2101)'),
  'dry-fruits': s('5%: N9 Sch I S. Nos. 22 (cashew), 23 (almonds), 26 (dried dates), 28 (raisins)'),
  'biscuits-cakes': s('5%: N9 Sch I S. Nos. 123 (biscuits, cakes, pastries, 1905), 124 (rusk and toasted bread, 1905 40)'),
  'pasta-noodles': s('5%: N9 Sch I S. No. 119 (pasta, noodles, vermicelli, 1902)'),
  chocolate: s('5%: N9 Sch I S. Nos. 110 (sugar confectionery, 1704), 116 (chocolate, 1806)'),
  namkeen: s('5%: N9 Sch I S. Nos. 143 (namkeen, bhujia, mixture, 2106 90), 129 (potato chips, 2005)'),
  preserves: s('5%: N9 Sch I S. Nos. 125 (pickles, 2001), 131 (jams, 2007), 139 (sauces, ketchup, 2103)'),
  'ice-cream': s('5%: N9 Sch I S. No. 141 (ice cream, 2105)'),
  'malt-drinks': s('5%: N9 Sch I S. No. 118 (malt extract and food preparations of flour or milk, incl. health-drink powders and infant cereal, 1901)'),
  water: s('5%: N9 Sch I S. No. 146 (packaged drinking and mineral water, not sweetened or flavoured, 2201)'),
  juices: s('5%: N9 Sch I S. No. 133 (fruit and vegetable juices, 2009)'),
  'fruit-drinks': s('5%: N9 Sch I S. No. 150 (fruit pulp or juice based drinks, not carbonated, 2202 99)'),
  aerated: s('40%: N9 Sch III S. No. 1 (aerated waters with added sugar or flavour, 2202 10)'),
  caffeinated: s('40%: N9 Sch III S. No. 3 (caffeinated beverages, 2202 99)'),
  toiletries: s('5%: N9 Sch I S. Nos. 244 (talcum powder), 245 (shampoo, hair oil, 3305), 246–248 (toothpaste, 3306), 249 (shaving cream, 3307), 251 (toilet soap bars, 3401), 504 (toothbrushes, 9603 21)'),
  cosmetics: s('18%: N9 Sch II S. Nos. 61 (beauty and skin-care preparations, 3304), 64 (deodorants, 3307)'),
  mouthwash: s('18%: N9 Sch II S. No. 63 (oral hygiene preparations other than toothpaste and tooth powder, 3306)'),
  hygiene: s('5%: N9 Sch I S. No. 507 (baby diapers and adult diapers, 9619 00 30/40/90)'),
  cleaning: s('18%: N9 Sch II S. Nos. 67 (detergents and washing preparations, 3402), 95 (disinfectants, sanitisers, insecticides and repellents, 3808)'),
  pooja: s('5%: N9 Sch I S. Nos. 250 (agarbatti, 3307 41), 253 (candles, 3406), 256 (safety matches, 3605)'),
  paper: s('18%: N9 Sch II S. No. 184 (toilet paper, tissues, paper napkins, 4818)'),
  plastics: s('18%: N9 Sch II S. No. 124 (plastic sacks and bags, 3923)'),
  // Apparel.
  apparel: s('Ch. 61 / 62 apparel and clothing accessories: 5% up to ₹2,500 a piece (N9 Sch I S. Nos. 388–389), 18% above (Sch II S. Nos. 197–198); encoded as tax rules in-apparel-61/62'),
  madeups: s('Ch. 63 made-up textile articles (towels, bedsheets, curtains, masks): 5% up to ₹2,500 a piece (N9 Sch I S. No. 390), 18% above (Sch II S. No. 199); tax rule in-madeups-63'),
  footwear: s('Footwear 6401–6405: 5% up to ₹2,500 a pair (N9 Sch I S. No. 392), 18% above; tax rules in-footwear-*'),
  fabric: s('5% whatever the value: N9 Sch I S. Nos. 326 (woven silk fabric, 5007), 334 (woven cotton fabric, 5208–5212), 342 (woven synthetic fabric, 5407); sarees are classified as fabric'),
  // Pharmacy.
  medicines: s('5%: N9 Sch I S. Nos. 229, 233, 234 (medicaments incl. ayurvedic, homoeopathic and vitamins in dosage form, 3003 / 3004); the notified life-saving drugs are Nil (N10 S. No. 113) and not in the library'),
  glucose: s('5%: N9 Sch I S. No. 108 (glucose and dextrose, 1702)'),
  'first-aid': s('5%: N9 Sch I S. Nos. 235 (bandages, cotton wool, adhesive dressings, 3005), 236 (pharmaceutical goods of Note 4 to ch. 30 incl. first-aid boxes, 3006)'),
  gloves: s('5%: N9 Sch I S. No. 275 (surgical and examination gloves, 4015)'),
  devices: s('5%: N9 Sch I S. Nos. 475 (glucometers and test strips), 483 (medical instruments incl. BP monitors and syringes, 9018), 488 (thermometers, 9025), 489 (medical analysis apparatus, 9027), 263 (diagnostic kits, 3822)'),
  orthopaedic: s('5%: N9 Sch I S. No. 486 (orthopaedic appliances, surgical belts, supports, 9021)'),
  optical: s('5%: N9 Sch I S. No. 482 (corrective spectacles, 9004)'),
  rubber: s('18%: N9 Sch II S. No. 140 (hot-water bottles and other hygienic articles of rubber, 4014)'),
  'feeding-bottle': s('5%: N9 Sch I S. No. 265 (feeding bottles, 3926)'),
  // Cafe.
  restaurant: s('5% without input tax credit: restaurant service other than at specified premises (SAC 9963), Notification 11/2017-CT(Rate) as amended by 15/2025-CT(Rate) from 22 Sep 2025 and 6/2026-CT(Rate) from 1 Nov 2026 (rate unchanged); 18% with ITC at specified premises (room tariff above ₹7,500)', N15_RESTAURANT),
  // Electronics.
  electronics: s('18%: N9 Sch II S. Nos. 401 (fans, 8414), 407 (refrigerators, 8418), 437 (washing machines, 8450), 477 (chargers, 8504), 479–480 (cells, power banks, 8506–8507), 482 (mixers, 8509), 489 (irons, kettles, 8516), 490 (phones, 8517), 491 (earphones, speakers, 8518), 495 (memory cards, 8523), 516 (cables, 8544)'),
  durables: s('18% (28% before 22 Sep 2025): N9 Sch II S. Nos. 404 (air conditioners, 8415), 500 (television sets, 8528)'),
  lighting: s('18%: N9 Sch II S. No. 511 (LED lamps, 8539); only kerosene and hurricane lanterns are 5%'),
  // Stationery.
  'geometry-box': s('5%: N9 Sch I S. No. 410 (mathematical, geometry and colour boxes, 7310 / 7326)'),
  stationery: s('18%: N9 Sch II S. Nos. 626 (ball pens, 9608), 167 (copier paper, 4802), 75 (glues, 3506), 373 (scissors, 8213), 457 (staplers, 8472), 127 (plastic files and folders, 3926)'),
};
