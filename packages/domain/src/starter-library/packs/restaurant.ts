import { pack, type ItemRow } from '../build';

/**
 * CQ-17b: Indian restaurant, the dishes of the API's "Indian Restaurant"
 * menu template (`menu-templates.ts`) and the staples beside them. Food
 * served by a restaurant is a restaurant service (SAC 996331), 5% without
 * input tax credit whatever the dish (18% with ITC only at a hotel with a
 * room tariff above ₹7,500 a night: set the rate by hand there).
 */
const SERVICE = { note: 'no-itc' } as const;

// prettier-ignore
const rows: readonly ItemRow[] = [
  // Starters.
  ['paneer-tikka', 'starters', 'Paneer tikka', 'पनीर टिक्का', 'पनीर टिक्का', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['chicken-65', 'starters', 'Chicken 65', 'चिकन 65', 'चिकन 65', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['chicken-tikka', 'starters', 'Chicken tikka', 'चिकन टिक्का', 'चिकन टिक्का', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['samosa', 'starters', 'Samosa (2)', 'समोसा (2)', 'सामोसा (2)', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['aloo-tikki', 'starters', 'Aloo tikki', 'आलू टिक्की', 'आलू टिक्की', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['veg-pakora', 'starters', 'Veg pakora', 'वेज पकौड़ा', 'व्हेज भजी', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['tandoori-prawns', 'starters', 'Tandoori prawns', 'तंदूरी झींगे', 'तंदुरी कोळंबी', '996331', 5, 'plate', 'restaurant', SERVICE],

  // Main course.
  ['butter-chicken', 'mains', 'Butter chicken', 'बटर चिकन', 'बटर चिकन', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['paneer-butter-masala', 'mains', 'Paneer butter masala', 'पनीर बटर मसाला', 'पनीर बटर मसाला', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['dal-makhani', 'mains', 'Dal makhani', 'दाल मखनी', 'दाल मखनी', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['dal-tadka', 'mains', 'Dal tadka', 'दाल तड़का', 'दाल तडका', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['chole', 'mains', 'Chole masala', 'छोले मसाला', 'छोले मसाला', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['palak-paneer', 'mains', 'Palak paneer', 'पालक पनीर', 'पालक पनीर', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['kadai-paneer', 'mains', 'Kadai paneer', 'कड़ाही पनीर', 'कढई पनीर', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['mix-veg', 'mains', 'Mix veg', 'मिक्स वेज', 'मिक्स व्हेज', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['chicken-curry', 'mains', 'Chicken curry', 'चिकन करी', 'चिकन करी', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['mutton-rogan-josh', 'mains', 'Mutton rogan josh', 'मटन रोगन जोश', 'मटण रोगन जोश', '996331', 5, 'plate', 'restaurant', SERVICE],

  // Rice and biryani.
  ['chicken-biryani', 'rice', 'Chicken biryani', 'चिकन बिरयानी', 'चिकन बिर्याणी', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['veg-biryani', 'rice', 'Veg biryani', 'वेज बिरयानी', 'व्हेज बिर्याणी', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['jeera-rice', 'rice', 'Jeera rice', 'जीरा राइस', 'जिरा राईस', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['steamed-rice', 'rice', 'Steamed rice', 'सादा चावल', 'साधा भात', '996331', 5, 'plate', 'restaurant', SERVICE],

  // Breads.
  ['butter-naan', 'breads', 'Butter naan', 'बटर नान', 'बटर नान', '996331', 5, 'pc', 'restaurant', SERVICE],
  ['garlic-naan', 'breads', 'Garlic naan', 'गार्लिक नान', 'गार्लिक नान', '996331', 5, 'pc', 'restaurant', SERVICE],
  ['tandoori-roti', 'breads', 'Tandoori roti', 'तंदूरी रोटी', 'तंदुरी रोटी', '996331', 5, 'pc', 'restaurant', SERVICE],
  ['laccha-paratha', 'breads', 'Laccha paratha', 'लच्छा पराठा', 'लच्छा पराठा', '996331', 5, 'pc', 'restaurant', SERVICE],

  // Beverages.
  ['masala-chai', 'drinks', 'Masala chai', 'मसाला चाय', 'मसाला चहा', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['mango-lassi', 'drinks', 'Mango lassi', 'मैंगो लस्सी', 'आंबा लस्सी', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['sweet-lassi', 'drinks', 'Sweet lassi', 'मीठी लस्सी', 'गोड लस्सी', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['chaas', 'drinks', 'Masala chaas', 'मसाला छाछ', 'मसाला ताक', '996331', 5, 'cup', 'restaurant', SERVICE],
  ['lime-soda', 'drinks', 'Fresh lime soda', 'फ़्रेश लाइम सोडा', 'फ्रेश लाईम सोडा', '996331', 5, 'cup', 'restaurant', SERVICE],

  // Desserts.
  ['gulab-jamun', 'desserts', 'Gulab jamun (2)', 'गुलाब जामुन (2)', 'गुलाबजाम (2)', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['rasmalai', 'desserts', 'Rasmalai', 'रसमलाई', 'रसमलाई', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['gajar-halwa', 'desserts', 'Gajar halwa', 'गाजर का हलवा', 'गाजर हलवा', '996331', 5, 'plate', 'restaurant', SERVICE],
  ['kulfi', 'desserts', 'Kulfi', 'कुल्फ़ी', 'कुल्फी', '996331', 5, 'pc', 'restaurant', SERVICE],
];

export const RESTAURANT_PACK = pack(
  'restaurant',
  { name: 'Indian restaurant', hi: 'भारतीय रेस्टोरेंट', mr: 'भारतीय रेस्टॉरंट' },
  [
    ['starters', 'Starters', 'स्टार्टर', 'स्टार्टर'],
    ['mains', 'Main course', 'मेन कोर्स', 'मुख्य जेवण'],
    ['rice', 'Rice and biryani', 'चावल और बिरयानी', 'भात आणि बिर्याणी'],
    ['breads', 'Breads', 'रोटियाँ', 'रोटी आणि नान'],
    ['drinks', 'Beverages', 'पेय', 'पेये'],
    ['desserts', 'Desserts', 'मिठाई', 'मिष्टान्न'],
  ],
  rows,
);
