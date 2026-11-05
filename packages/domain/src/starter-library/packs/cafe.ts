import { pack, type ItemRow } from '../build';

/**
 * Cafe: food and drink served by a cafe is a restaurant service (SAC 996331),
 * 5% without input tax credit, whatever the dish. (Inside a hotel with a room
 * tariff above ₹7,500 a night it is 18% with ITC: set the rate by hand there.)
 */
const SERVICE = { note: 'no-itc' } as const;

// prettier-ignore
const rows: readonly ItemRow[] = [
  // Hot drinks.
  ['espresso', 'hot', 'Espresso', 'एस्प्रेसो', 'एस्प्रेसो', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['americano', 'hot', 'Americano', 'अमेरिकानो', 'अमेरिकानो', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['cappuccino', 'hot', 'Cappuccino', 'कैपुचीनो', 'कॅपुचिनो', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['latte', 'hot', 'Cafe latte', 'कैफ़े लाटे', 'कॅफे लाते', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['mocha', 'hot', 'Mocha', 'मोका', 'मोका', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['filter-coffee', 'hot', 'Filter coffee', 'फ़िल्टर कॉफ़ी', 'फिल्टर कॉफी', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['hot-chocolate', 'hot', 'Hot chocolate', 'हॉट चॉकलेट', 'हॉट चॉकलेट', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['masala-chai', 'hot', 'Masala chai', 'मसाला चाय', 'मसाला चहा', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['ginger-tea', 'hot', 'Ginger tea', 'अदरक वाली चाय', 'आल्याचा चहा', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['green-tea', 'hot', 'Green tea', 'ग्रीन टी', 'ग्रीन टी', '996331', 5, 'cup', 'restaurant', SERVICE],

  // Cold drinks.
  ['cold-coffee', 'cold', 'Cold coffee', 'कोल्ड कॉफ़ी', 'कोल्ड कॉफी', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['iced-latte', 'cold', 'Iced latte', 'आइस्ड लाटे', 'आइस्ड लाते', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['cold-brew', 'cold', 'Cold brew', 'कोल्ड ब्रू', 'कोल्ड ब्रू', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['iced-tea', 'cold', 'Lemon iced tea', 'लेमन आइस्ड टी', 'लेमन आइस्ड टी', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['lime-soda', 'cold', 'Fresh lime soda', 'फ़्रेश लाइम सोडा', 'फ्रेश लाईम सोडा', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['mango-shake', 'cold', 'Mango shake', 'मैंगो शेक', 'आंबा शेक', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['chocolate-shake', 'cold', 'Chocolate shake', 'चॉकलेट शेक', 'चॉकलेट शेक', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['banana-smoothie', 'cold', 'Banana smoothie', 'केला स्मूदी', 'केळी स्मूदी', '996331', 5, 'cup', 'restaurant', SERVICE],

  // Snacks.
  ['veg-sandwich', 'snacks', 'Veg sandwich', 'वेज सैंडविच', 'व्हेज सँडविच', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['grilled-cheese', 'snacks', 'Grilled cheese sandwich', 'ग्रिल्ड चीज़ सैंडविच', 'ग्रिल्ड चीज सँडविच', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['paneer-sandwich', 'snacks', 'Paneer tikka sandwich', 'पनीर टिक्का सैंडविच', 'पनीर टिक्का सँडविच', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['chicken-sandwich', 'snacks', 'Chicken sandwich', 'चिकन सैंडविच', 'चिकन सँडविच', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['veg-burger', 'snacks', 'Veg burger', 'वेज बर्गर', 'व्हेज बर्गर', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['french-fries', 'snacks', 'French fries', 'फ़्रेंच फ़्राइज़', 'फ्रेंच फ्राईज', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['garlic-bread', 'snacks', 'Garlic bread', 'गार्लिक ब्रेड', 'गार्लिक ब्रेड', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['masala-noodles', 'snacks', 'Masala noodles', 'मसाला नूडल्स', 'मसाला नूडल्स', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['veg-puff', 'snacks', 'Veg puff', 'वेज पफ़', 'व्हेज पफ', '996331', 5, 'pc', 'restaurant', SERVICE],
  ['samosa', 'snacks', 'Samosa (2)', 'समोसा (2)', 'सामोसा (2)', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['vada-pav', 'snacks', 'Vada pav', 'वड़ा पाव', 'वडापाव', '996331', 5, 'plate', 'restaurant', SERVICE],

  // Bakery and desserts.
  ['croissant', 'bakery', 'Butter croissant', 'बटर क्रोसां', 'बटर क्रोसाँ', '996331', 5, 'pc', 'restaurant', SERVICE],
  ['muffin', 'bakery', 'Blueberry muffin', 'ब्लूबेरी मफ़िन', 'ब्लूबेरी मफिन', '996331', 5, 'pc', 'restaurant', SERVICE],
  ['brownie', 'bakery', 'Chocolate brownie', 'चॉकलेट ब्राउनी', 'चॉकलेट ब्राउनी', '996331', 5, 'pc', 'restaurant', SERVICE],
  ['cookie', 'bakery', 'Choco-chip cookie', 'चोको-चिप कुकी', 'चोको-चिप कुकी', '996331', 5, 'pc', 'restaurant', SERVICE],
  ['banana-bread', 'bakery', 'Banana bread slice', 'बनाना ब्रेड स्लाइस', 'बनाना ब्रेड स्लाइस', '996331', 5, 'pc', 'restaurant', SERVICE],
  ['cheesecake', 'bakery', 'Cheesecake slice', 'चीज़केक स्लाइस', 'चीजकेक स्लाइस', '996331', 5, 'pc', 'restaurant', SERVICE],
  ['donut', 'bakery', 'Glazed donut', 'ग्लेज़्ड डोनट', 'ग्लेझ्ड डोनट', '996331', 5, 'pc', 'restaurant', SERVICE],
];

export const CAFE_PACK = pack(
  'cafe',
  { name: 'Cafe', hi: 'कैफ़े', mr: 'कॅफे' },
  [
    ['hot', 'Hot drinks', 'गर्म पेय', 'गरम पेये'],
    ['cold', 'Cold drinks', 'ठंडे पेय', 'थंड पेये'],
    ['snacks', 'Snacks', 'नाश्ता', 'नाश्ता'],
    ['bakery', 'Bakery and desserts', 'बेकरी और मिठाई', 'बेकरी आणि मिष्टान्न'],
  ],
  rows,
);
