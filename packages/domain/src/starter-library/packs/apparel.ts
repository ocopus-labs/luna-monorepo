import { pack, type ItemRow, type RowExtra } from '../build';
import type { StarterAxis } from '../types';

/**
 * Apparel and footwear. Every garment (ch. 61 / 62), made-up (ch. 63) and
 * shoe (6401–6405) carries a value rule: 5% up to ₹2,500 a piece (pair),
 * 18% above, decided per sale by the tax-rule engine. Sizes become variants
 * (RX-13) once the item is created. Sarees are woven fabric (flat 5%).
 */
const size = (...values: string[]): StarterAxis => ({ key: 'size', values });
const waist = (...values: string[]): StarterAxis => ({ key: 'waist', values });

const ADULT = size('S', 'M', 'L', 'XL', 'XXL');
const WAIST = waist('28', '30', '32', '34', '36', '38', '40');
const KIDS = size('2-3Y', '4-5Y', '6-7Y', '8-9Y', '10-11Y');
const BABY = size('0-3M', '3-6M', '6-12M', '12-18M');
const BRA = size('32', '34', '36', '38', '40');
const MEN_SHOES = size('6', '7', '8', '9', '10', '11');
const WOMEN_SHOES = size('3', '4', '5', '6', '7', '8');
const KID_SHOES = size('10C', '11C', '12C', '13C', '1', '2');

const wear = (axis?: StarterAxis): RowExtra => ({
  valueRule: 'apparel-2500',
  ...(axis && { axes: [axis] }),
});
const shoe = (axis: StarterAxis): RowExtra => ({ valueRule: 'footwear-2500', axes: [axis] });

// prettier-ignore
const rows: readonly ItemRow[] = [
  // Men.
  ['men-tshirt', 'men', 'Round-neck T-shirt', 'राउंड-नेक टी-शर्ट', 'राउंड-नेक टी-शर्ट', '610910', 5, 'pc', 'apparel', wear(ADULT)],
  ['men-polo', 'men', 'Polo T-shirt', 'पोलो टी-शर्ट', 'पोलो टी-शर्ट', '610510', 5, 'pc', 'apparel', wear(ADULT)],
  ['men-formal-shirt', 'men', 'Formal shirt', 'फ़ॉर्मल शर्ट', 'फॉर्मल शर्ट', '620520', 5, 'pc', 'apparel', wear(ADULT)],
  ['men-casual-shirt', 'men', 'Casual shirt', 'कैज़ुअल शर्ट', 'कॅज्युअल शर्ट', '620520', 5, 'pc', 'apparel', wear(ADULT)],
  ['men-jeans', 'men', 'Jeans', 'जींस', 'जीन्स', '620342', 5, 'pc', 'apparel', wear(WAIST)],
  ['men-trousers', 'men', 'Formal trousers', 'फ़ॉर्मल पतलून', 'फॉर्मल पँट', '620343', 5, 'pc', 'apparel', wear(WAIST)],
  ['men-chinos', 'men', 'Chinos', 'चिनोज़', 'चिनोज', '620342', 5, 'pc', 'apparel', wear(WAIST)],
  ['men-track-pants', 'men', 'Track pants', 'ट्रैक पैंट', 'ट्रॅक पँट', '610343', 5, 'pc', 'apparel', wear(ADULT)],
  ['men-shorts', 'men', 'Shorts', 'शॉर्ट्स', 'शॉर्ट्स', '620342', 5, 'pc', 'apparel', wear(ADULT)],
  ['men-kurta', 'men', 'Kurta', 'कुर्ता', 'कुर्ता', '621132', 5, 'pc', 'apparel', wear(ADULT)],
  ['men-hoodie', 'men', 'Hoodie', 'हुडी', 'हुडी', '611020', 5, 'pc', 'apparel', wear(ADULT)],
  ['men-sweater', 'men', 'Sweater', 'स्वेटर', 'स्वेटर', '611030', 5, 'pc', 'apparel', wear(ADULT)],
  ['men-jacket', 'men', 'Jacket', 'जैकेट', 'जॅकेट', '620130', 5, 'pc', 'apparel', wear(ADULT)],
  ['men-blazer', 'men', 'Blazer', 'ब्लेज़र', 'ब्लेझर', '620333', 5, 'pc', 'apparel', wear(ADULT)],

  // Women.
  ['women-kurti', 'women', 'Kurti', 'कुर्ती', 'कुर्ती', '621142', 5, 'pc', 'apparel', wear(ADULT)],
  ['women-salwar-suit', 'women', 'Salwar suit set', 'सलवार सूट सेट', 'सलवार सूट सेट', '620422', 5, 'set', 'apparel', wear(ADULT)],
  ['women-leggings', 'women', 'Leggings', 'लेगिंग्स', 'लेगिंग्ज', '610463', 5, 'pc', 'apparel', wear(ADULT)],
  ['women-top', 'women', 'Top', 'टॉप', 'टॉप', '620630', 5, 'pc', 'apparel', wear(ADULT)],
  ['women-dress', 'women', 'Dress', 'ड्रेस', 'ड्रेस', '620442', 5, 'pc', 'apparel', wear(ADULT)],
  ['women-jeans', 'women', 'Women’s jeans', 'महिलाओं की जींस', 'महिलांची जीन्स', '620462', 5, 'pc', 'apparel', wear(WAIST)],
  ['women-lehenga', 'women', 'Lehenga choli', 'लहंगा चोली', 'लेहेंगा चोळी', '620423', 5, 'set', 'apparel', wear(ADULT)],
  ['women-nightgown', 'women', 'Nightgown', 'नाइटी', 'गाऊन', '610831', 5, 'pc', 'apparel', wear(ADULT)],
  ['women-dupatta', 'women', 'Dupatta', 'दुपट्टा', 'ओढणी', '621490', 5, 'pc', 'apparel', wear()],
  ['women-stole', 'women', 'Stole', 'स्टोल', 'स्टोल', '621440', 5, 'pc', 'apparel', wear()],
  ['saree-cotton', 'women', 'Cotton saree', 'सूती साड़ी', 'सुती साडी', '520852', 5, 'pc', 'fabric'],
  ['saree-silk', 'women', 'Silk saree', 'सिल्क साड़ी', 'रेशमी साडी', '500720', 5, 'pc', 'fabric'],
  ['saree-synthetic', 'women', 'Synthetic saree', 'सिंथेटिक साड़ी', 'सिंथेटिक साडी', '540754', 5, 'pc', 'fabric'],
  ['blouse-fabric', 'women', 'Blouse piece (fabric)', 'ब्लाउज़ पीस (कपड़ा)', 'ब्लाउज पीस (कापड)', '520832', 5, 'pc', 'fabric'],

  // Kids.
  ['kids-tshirt', 'kids', 'Kids’ T-shirt', 'बच्चों की टी-शर्ट', 'मुलांचा टी-शर्ट', '610910', 5, 'pc', 'apparel', wear(KIDS)],
  ['kids-shorts', 'kids', 'Kids’ shorts', 'बच्चों के शॉर्ट्स', 'मुलांच्या शॉर्ट्स', '620342', 5, 'pc', 'apparel', wear(KIDS)],
  ['kids-frock', 'kids', 'Frock', 'फ़्रॉक', 'फ्रॉक', '620442', 5, 'pc', 'apparel', wear(KIDS)],
  ['baby-romper', 'kids', 'Baby romper', 'बेबी रोम्पर', 'बेबी रॉम्पर', '611120', 5, 'pc', 'apparel', wear(BABY)],
  ['school-shirt', 'kids', 'School uniform shirt', 'स्कूल यूनिफ़ॉर्म शर्ट', 'शाळेचा गणवेश शर्ट', '620520', 5, 'pc', 'apparel', wear(KIDS)],
  ['kids-ethnic-set', 'kids', 'Kids’ kurta pyjama set', 'बच्चों का कुर्ता पायजामा सेट', 'मुलांचा कुर्ता पायजमा सेट', '620322', 5, 'set', 'apparel', wear(KIDS)],

  // Innerwear and socks.
  ['men-briefs', 'innerwear', 'Men’s briefs', 'पुरुषों के ब्रीफ़', 'पुरुषांची अंडरवेअर', '610711', 5, 'pc', 'apparel', wear(ADULT)],
  ['men-vest', 'innerwear', 'Vest (banian)', 'बनियान', 'बनियन', '610910', 5, 'pc', 'apparel', wear(ADULT)],
  ['bra', 'innerwear', 'Bra', 'ब्रा', 'ब्रा', '621210', 5, 'pc', 'apparel', wear(BRA)],
  ['panties', 'innerwear', 'Panties', 'पैंटी', 'पँटी', '610821', 5, 'pc', 'apparel', wear(ADULT)],
  ['socks', 'innerwear', 'Socks (pair)', 'मोज़े (जोड़ी)', 'मोजे (जोडी)', '611595', 5, 'pair', 'apparel', wear()],
  ['handkerchief', 'innerwear', 'Handkerchief', 'रूमाल', 'रुमाल', '621320', 5, 'pc', 'apparel', wear()],

  // Footwear (per pair).
  ['flip-flops', 'footwear', 'Flip-flops', 'हवाई चप्पल', 'स्लिपर', '640220', 5, 'pair', 'footwear', shoe(MEN_SHOES)],
  ['sports-shoes', 'footwear', 'Sports shoes', 'स्पोर्ट्स शूज़', 'स्पोर्ट्स शूज', '640411', 5, 'pair', 'footwear', shoe(MEN_SHOES)],
  ['leather-shoes', 'footwear', 'Leather formal shoes', 'चमड़े के फ़ॉर्मल जूते', 'चामड्याचे फॉर्मल बूट', '640359', 5, 'pair', 'footwear', shoe(MEN_SHOES)],
  ['women-sandals', 'footwear', 'Women’s sandals', 'महिलाओं की सैंडल', 'महिलांच्या सँडल', '640299', 5, 'pair', 'footwear', shoe(WOMEN_SHOES)],
  ['kids-shoes', 'footwear', 'Kids’ shoes', 'बच्चों के जूते', 'मुलांचे बूट', '640299', 5, 'pair', 'footwear', shoe(KID_SHOES)],
  ['school-shoes', 'footwear', 'School shoes', 'स्कूल के जूते', 'शाळेचे बूट', '640399', 5, 'pair', 'footwear', shoe(KID_SHOES)],

  // Home textiles (ch. 63, same slab per piece).
  ['bath-towel', 'home', 'Bath towel', 'नहाने का तौलिया', 'आंघोळीचा टॉवेल', '630260', 5, 'pc', 'madeups', wear()],
  ['hand-towel', 'home', 'Hand towel', 'हैंड टॉवल', 'हात पुसायचा टॉवेल', '630260', 5, 'pc', 'madeups', wear()],
  ['bedsheet-double', 'home', 'Double bedsheet with 2 pillow covers', 'डबल चादर, 2 तकिए के कवर के साथ', 'डबल बेडशीट, 2 उशीच्या कव्हरसह', '630231', 5, 'set', 'madeups', wear()],
  ['pillow-cover', 'home', 'Pillow cover', 'तकिए का कवर', 'उशीचे कव्हर', '630231', 5, 'pc', 'madeups', wear()],
  ['curtain', 'home', 'Door curtain', 'दरवाज़े का पर्दा', 'दाराचा पडदा', '630391', 5, 'pc', 'madeups', wear()],
];

export const APPAREL_PACK = pack(
  'apparel',
  { name: 'Clothing and footwear', hi: 'कपड़े और जूते', mr: 'कपडे आणि पादत्राणे' },
  [
    ['men', 'Men', 'पुरुष', 'पुरुष'],
    ['women', 'Women', 'महिलाएं', 'महिला'],
    ['kids', 'Kids', 'बच्चे', 'मुले'],
    ['innerwear', 'Innerwear and socks', 'इनरवियर और मोज़े', 'अंतर्वस्त्रे आणि मोजे'],
    ['footwear', 'Footwear', 'जूते-चप्पल', 'पादत्राणे'],
    ['home', 'Home textiles', 'घरेलू कपड़े', 'घरगुती कापड'],
  ],
  rows,
);
