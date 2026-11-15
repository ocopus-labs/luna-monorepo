import { pack, type ItemRow } from '../build';

/**
 * Kirana / grocery: the packs a neighbourhood store stocks first. Pack sizes
 * are in the name because shops sell packs; the few loose goods are sold by
 * the kg. Rates and their sources: `../sources.ts`.
 */
const LOOSE = { note: 'loose-nil' } as const;

// prettier-ignore
const rows: readonly ItemRow[] = [
  // Staples: pre-packaged and labelled (5%); the same goods loose are Nil.
  ['atta-5kg', 'staples', 'Wheat atta 5 kg', 'गेहूं का आटा 5 किलो', 'गव्हाचे पीठ 5 किलो', '110100', 5, 'pack', 'cereals', LOOSE],
  ['atta-10kg', 'staples', 'Wheat atta 10 kg', 'गेहूं का आटा 10 किलो', 'गव्हाचे पीठ 10 किलो', '110100', 5, 'pack', 'cereals', LOOSE],
  ['maida-1kg', 'staples', 'Maida 1 kg', 'मैदा 1 किलो', 'मैदा 1 किलो', '110100', 5, 'pack', 'cereals', LOOSE],
  ['sooji-1kg', 'staples', 'Sooji (rava) 1 kg', 'सूजी 1 किलो', 'रवा 1 किलो', '110311', 5, 'pack', 'cereals', LOOSE],
  ['besan-1kg', 'staples', 'Besan 1 kg', 'बेसन 1 किलो', 'बेसन 1 किलो', '110610', 5, 'pack', 'cereals', LOOSE],
  ['basmati-5kg', 'staples', 'Basmati rice 5 kg', 'बासमती चावल 5 किलो', 'बासमती तांदूळ 5 किलो', '100630', 5, 'pack', 'cereals', LOOSE],
  ['sona-masoori-5kg', 'staples', 'Sona masoori rice 5 kg', 'सोना मसूरी चावल 5 किलो', 'सोना मसुरी तांदूळ 5 किलो', '100630', 5, 'pack', 'cereals', LOOSE],
  ['rice-loose', 'staples', 'Rice (loose)', 'चावल (खुला)', 'तांदूळ (सुटा)', '100630', 0, 'kg', 'cereals'],
  ['toor-dal-1kg', 'staples', 'Toor dal 1 kg', 'तूर दाल 1 किलो', 'तूर डाळ 1 किलो', '071360', 5, 'pack', 'pulses', LOOSE],
  ['moong-dal-1kg', 'staples', 'Moong dal 1 kg', 'मूंग दाल 1 किलो', 'मूग डाळ 1 किलो', '071331', 5, 'pack', 'pulses', LOOSE],
  ['masoor-dal-1kg', 'staples', 'Masoor dal 1 kg', 'मसूर दाल 1 किलो', 'मसूर डाळ 1 किलो', '071340', 5, 'pack', 'pulses', LOOSE],
  ['chana-dal-1kg', 'staples', 'Chana dal 1 kg', 'चना दाल 1 किलो', 'चणा डाळ 1 किलो', '071320', 5, 'pack', 'pulses', LOOSE],
  ['urad-dal-1kg', 'staples', 'Urad dal 1 kg', 'उड़द दाल 1 किलो', 'उडीद डाळ 1 किलो', '071331', 5, 'pack', 'pulses', LOOSE],
  ['rajma-1kg', 'staples', 'Rajma 1 kg', 'राजमा 1 किलो', 'राजमा 1 किलो', '071333', 5, 'pack', 'pulses', LOOSE],
  ['kabuli-chana-1kg', 'staples', 'Kabuli chana 1 kg', 'काबुली चना 1 किलो', 'काबुली चणे 1 किलो', '071320', 5, 'pack', 'pulses', LOOSE],
  ['dal-loose', 'staples', 'Toor dal (loose)', 'तूर दाल (खुली)', 'तूर डाळ (सुटी)', '071360', 0, 'kg', 'pulses'],
  ['poha-500g', 'staples', 'Poha 500 g', 'पोहा 500 ग्राम', 'पोहे 500 ग्रॅम', '190490', 5, 'pack', 'poha', LOOSE],
  ['sugar-1kg', 'staples', 'Sugar 1 kg', 'चीनी 1 किलो', 'साखर 1 किलो', '170199', 5, 'pack', 'sugar'],
  ['sugar-loose', 'staples', 'Sugar (loose)', 'चीनी (खुली)', 'साखर (सुटी)', '170199', 5, 'kg', 'sugar'],
  ['jaggery-1kg', 'staples', 'Jaggery 1 kg', 'गुड़ 1 किलो', 'गूळ 1 किलो', '170113', 5, 'pack', 'jaggery', LOOSE],
  ['salt-1kg', 'staples', 'Iodised salt 1 kg', 'आयोडीन युक्त नमक 1 किलो', 'आयोडीनयुक्त मीठ 1 किलो', '250100', 0, 'pack', 'salt'],

  // Oils and ghee.
  ['mustard-oil-1l', 'oils', 'Mustard oil 1 L', 'सरसों का तेल 1 लीटर', 'मोहरीचे तेल 1 लिटर', '151499', 5, 'bottle', 'oils'],
  ['sunflower-oil-1l', 'oils', 'Sunflower oil 1 L', 'सूरजमुखी तेल 1 लीटर', 'सूर्यफूल तेल 1 लिटर', '151219', 5, 'pack', 'oils'],
  ['sunflower-oil-5l', 'oils', 'Sunflower oil 5 L', 'सूरजमुखी तेल 5 लीटर', 'सूर्यफूल तेल 5 लिटर', '151219', 5, 'pack', 'oils'],
  ['groundnut-oil-1l', 'oils', 'Groundnut oil 1 L', 'मूंगफली का तेल 1 लीटर', 'शेंगदाणा तेल 1 लिटर', '150890', 5, 'pack', 'oils'],
  ['soyabean-oil-1l', 'oils', 'Soyabean oil 1 L', 'सोयाबीन तेल 1 लीटर', 'सोयाबीन तेल 1 लिटर', '150790', 5, 'pack', 'oils'],
  ['ghee-1l', 'oils', 'Ghee 1 L', 'घी 1 लीटर', 'तूप 1 लिटर', '040590', 5, 'pack', 'dairy-fats'],
  ['ghee-500ml', 'oils', 'Ghee 500 ml', 'घी 500 मिली', 'तूप 500 मिली', '040590', 5, 'pack', 'dairy-fats'],

  // Spices.
  ['turmeric-200g', 'spices', 'Turmeric powder 200 g', 'हल्दी पाउडर 200 ग्राम', 'हळद पावडर 200 ग्रॅम', '091030', 5, 'pack', 'spices'],
  ['chilli-200g', 'spices', 'Red chilli powder 200 g', 'लाल मिर्च पाउडर 200 ग्राम', 'लाल तिखट 200 ग्रॅम', '090422', 5, 'pack', 'spices'],
  ['coriander-200g', 'spices', 'Coriander powder 200 g', 'धनिया पाउडर 200 ग्राम', 'धणे पावडर 200 ग्रॅम', '090922', 5, 'pack', 'spices'],
  ['cumin-100g', 'spices', 'Cumin seeds 100 g', 'जीरा 100 ग्राम', 'जिरे 100 ग्रॅम', '090931', 5, 'pack', 'spices'],
  ['garam-masala-100g', 'spices', 'Garam masala 100 g', 'गरम मसाला 100 ग्राम', 'गरम मसाला 100 ग्रॅम', '091091', 5, 'pack', 'spices'],
  ['sambar-masala-100g', 'spices', 'Sambar masala 100 g', 'सांबर मसाला 100 ग्राम', 'सांबार मसाला 100 ग्रॅम', '091091', 5, 'pack', 'spices'],
  ['pepper-100g', 'spices', 'Black pepper 100 g', 'काली मिर्च 100 ग्राम', 'काळी मिरी 100 ग्रॅम', '090411', 5, 'pack', 'spices'],
  ['cardamom-50g', 'spices', 'Green cardamom 50 g', 'हरी इलायची 50 ग्राम', 'हिरवी वेलची 50 ग्रॅम', '090831', 5, 'pack', 'spices'],

  // Dairy and eggs.
  ['milk-500ml', 'dairy', 'Milk 500 ml', 'दूध 500 मिली', 'दूध 500 मिली', '040120', 0, 'pack', 'milk'],
  ['milk-1l', 'dairy', 'Milk 1 L', 'दूध 1 लीटर', 'दूध 1 लिटर', '040120', 0, 'pack', 'milk'],
  ['uht-milk-1l', 'dairy', 'UHT milk 1 L (tetra pack)', 'यूएचटी दूध 1 लीटर (टेट्रा पैक)', 'यूएचटी दूध 1 लिटर (टेट्रा पॅक)', '040120', 0, 'pack', 'milk'],
  ['curd-400g', 'dairy', 'Curd 400 g', 'दही 400 ग्राम', 'दही 400 ग्रॅम', '040320', 5, 'pack', 'curd', LOOSE],
  ['buttermilk-200ml', 'dairy', 'Buttermilk 200 ml', 'छाछ 200 मिली', 'ताक 200 मिली', '040390', 5, 'pack', 'curd', LOOSE],
  ['paneer-200g', 'dairy', 'Paneer 200 g', 'पनीर 200 ग्राम', 'पनीर 200 ग्रॅम', '04061000', 0, 'pack', 'paneer'],
  ['butter-100g', 'dairy', 'Butter 100 g', 'मक्खन 100 ग्राम', 'लोणी 100 ग्रॅम', '040510', 5, 'pack', 'dairy-fats'],
  ['cheese-slices-200g', 'dairy', 'Cheese slices 200 g', 'चीज़ स्लाइस 200 ग्राम', 'चीज स्लाइस 200 ग्रॅम', '040630', 5, 'pack', 'cheese'],
  ['milk-powder-500g', 'dairy', 'Milk powder 500 g', 'दूध पाउडर 500 ग्राम', 'दूध पावडर 500 ग्रॅम', '040221', 5, 'pack', 'milk-powder'],
  ['condensed-milk-400g', 'dairy', 'Condensed milk 400 g', 'कंडेंस्ड मिल्क 400 ग्राम', 'कंडेन्स्ड मिल्क 400 ग्रॅम', '040299', 5, 'pack', 'milk-powder'],
  ['eggs-6', 'dairy', 'Eggs (6)', 'अंडे (6)', 'अंडी (6)', '040721', 0, 'pack', 'fresh'],
  ['eggs-30', 'dairy', 'Eggs tray (30)', 'अंडे ट्रे (30)', 'अंड्यांचा ट्रे (30)', '040721', 0, 'pack', 'fresh'],

  // Bakery and breakfast.
  ['bread-white', 'bakery', 'White bread 400 g', 'सफ़ेद ब्रेड 400 ग्राम', 'पांढरा ब्रेड 400 ग्रॅम', '19059010', 0, 'pack', 'bread'],
  ['bread-brown', 'bakery', 'Brown bread 400 g', 'ब्राउन ब्रेड 400 ग्राम', 'ब्राऊन ब्रेड 400 ग्रॅम', '19059010', 0, 'pack', 'bread'],
  ['khakhra-200g', 'bakery', 'Khakhra 200 g', 'खाखरा 200 ग्राम', 'खाकरा 200 ग्रॅम', '19059090', 0, 'pack', 'bread'],
  ['rusk-300g', 'bakery', 'Rusk 300 g', 'रस्क 300 ग्राम', 'टोस्ट 300 ग्रॅम', '190540', 5, 'pack', 'biscuits-cakes'],
  ['glucose-biscuits', 'bakery', 'Glucose biscuits', 'ग्लूकोज़ बिस्कुट', 'ग्लुकोज बिस्किटे', '190531', 5, 'pack', 'biscuits-cakes'],
  ['marie-biscuits', 'bakery', 'Marie biscuits', 'मैरी बिस्कुट', 'मारी बिस्किटे', '190531', 5, 'pack', 'biscuits-cakes'],
  ['cream-biscuits', 'bakery', 'Cream biscuits', 'क्रीम बिस्कुट', 'क्रीम बिस्किटे', '190531', 5, 'pack', 'biscuits-cakes'],
  ['cake-loaf', 'bakery', 'Fruit cake 250 g', 'फ्रूट केक 250 ग्राम', 'फ्रूट केक 250 ग्रॅम', '19059020', 5, 'pack', 'biscuits-cakes'],
  ['cornflakes-500g', 'bakery', 'Cornflakes 500 g', 'कॉर्नफ्लेक्स 500 ग्राम', 'कॉर्नफ्लेक्स 500 ग्रॅम', '190410', 5, 'pack', 'breakfast-cereals'],
  ['muesli-500g', 'bakery', 'Muesli 500 g', 'मूसली 500 ग्राम', 'म्युसली 500 ग्रॅम', '190420', 5, 'pack', 'breakfast-cereals'],
  ['jam-500g', 'bakery', 'Mixed fruit jam 500 g', 'मिक्स फ्रूट जैम 500 ग्राम', 'मिक्स फ्रूट जॅम 500 ग्रॅम', '200799', 5, 'bottle', 'preserves'],
  ['honey-500g', 'bakery', 'Honey 500 g', 'शहद 500 ग्राम', 'मध 500 ग्रॅम', '040900', 5, 'bottle', 'honey', LOOSE],

  // Snacks, sweets and ready to cook.
  ['bhujia-400g', 'snacks', 'Bhujia 400 g', 'भुजिया 400 ग्राम', 'भुजिया 400 ग्रॅम', '210690', 5, 'pack', 'namkeen'],
  ['mixture-200g', 'snacks', 'Namkeen mixture 200 g', 'नमकीन मिक्सचर 200 ग्राम', 'चिवडा 200 ग्रॅम', '210690', 5, 'pack', 'namkeen'],
  ['chips-50g', 'snacks', 'Potato chips 50 g', 'आलू चिप्स 50 ग्राम', 'बटाटा चिप्स 50 ग्रॅम', '200520', 5, 'pack', 'namkeen'],
  ['noodles-70g', 'snacks', 'Instant noodles 70 g', 'इंस्टेंट नूडल्स 70 ग्राम', 'इन्स्टंट नूडल्स 70 ग्रॅम', '190230', 5, 'pack', 'pasta-noodles'],
  ['pasta-500g', 'snacks', 'Pasta 500 g', 'पास्ता 500 ग्राम', 'पास्ता 500 ग्रॅम', '190219', 5, 'pack', 'pasta-noodles'],
  ['vermicelli-400g', 'snacks', 'Vermicelli 400 g', 'सेवई 400 ग्राम', 'शेवया 400 ग्रॅम', '190219', 5, 'pack', 'pasta-noodles'],
  ['chocolate-bar', 'snacks', 'Milk chocolate bar', 'मिल्क चॉकलेट बार', 'मिल्क चॉकलेट बार', '180632', 5, 'pc', 'chocolate'],
  ['toffees', 'snacks', 'Toffees (pack)', 'टॉफ़ी (पैक)', 'टॉफी (पॅक)', '170490', 5, 'pack', 'chocolate'],
  ['ice-cream-1l', 'snacks', 'Ice cream tub 1 L', 'आइसक्रीम टब 1 लीटर', 'आईस्क्रीम टब 1 लिटर', '210500', 5, 'pack', 'ice-cream'],
  ['ketchup-1kg', 'snacks', 'Tomato ketchup 1 kg', 'टमाटर केचप 1 किलो', 'टोमॅटो केचप 1 किलो', '210320', 5, 'bottle', 'preserves'],
  ['pickle-500g', 'snacks', 'Mango pickle 500 g', 'आम का अचार 500 ग्राम', 'आंब्याचे लोणचे 500 ग्रॅम', '200190', 5, 'bottle', 'preserves'],
  ['cashew-250g', 'snacks', 'Cashews 250 g', 'काजू 250 ग्राम', 'काजू 250 ग्रॅम', '080132', 5, 'pack', 'dry-fruits'],
  ['almonds-250g', 'snacks', 'Almonds 250 g', 'बादाम 250 ग्राम', 'बदाम 250 ग्रॅम', '080212', 5, 'pack', 'dry-fruits'],
  ['raisins-250g', 'snacks', 'Raisins 250 g', 'किशमिश 250 ग्राम', 'मनुका 250 ग्रॅम', '080620', 5, 'pack', 'dry-fruits'],
  ['dates-500g', 'snacks', 'Dates 500 g', 'खजूर 500 ग्राम', 'खजूर 500 ग्रॅम', '080410', 5, 'pack', 'dry-fruits'],

  // Beverages.
  ['tea-250g', 'beverages', 'Tea 250 g', 'चाय पत्ती 250 ग्राम', 'चहा पावडर 250 ग्रॅम', '090230', 5, 'pack', 'tea-coffee'],
  ['tea-500g', 'beverages', 'Tea 500 g', 'चाय पत्ती 500 ग्राम', 'चहा पावडर 500 ग्रॅम', '090230', 5, 'pack', 'tea-coffee'],
  ['filter-coffee-200g', 'beverages', 'Filter coffee 200 g', 'फ़िल्टर कॉफ़ी 200 ग्राम', 'फिल्टर कॉफी 200 ग्रॅम', '090121', 5, 'pack', 'tea-coffee'],
  ['instant-coffee-50g', 'beverages', 'Instant coffee 50 g', 'इंस्टेंट कॉफ़ी 50 ग्राम', 'इन्स्टंट कॉफी 50 ग्रॅम', '210111', 5, 'bottle', 'tea-coffee'],
  ['malt-drink-500g', 'beverages', 'Malt health drink 500 g', 'माल्ट हेल्थ ड्रिंक 500 ग्राम', 'माल्ट हेल्थ ड्रिंक 500 ग्रॅम', '190190', 5, 'pack', 'malt-drinks'],
  ['water-1l', 'beverages', 'Drinking water 1 L', 'पीने का पानी 1 लीटर', 'पिण्याचे पाणी 1 लिटर', '220110', 5, 'bottle', 'water'],
  ['water-20l', 'beverages', 'Drinking water jar 20 L', 'पीने का पानी जार 20 लीटर', 'पिण्याच्या पाण्याचा जार 20 लिटर', '220110', 5, 'pc', 'water'],
  ['cola-750ml', 'beverages', 'Cola 750 ml', 'कोला 750 मिली', 'कोला 750 मिली', '22021010', 40, 'bottle', 'aerated'],
  ['lemon-soda-600ml', 'beverages', 'Lemon soft drink 600 ml', 'नींबू सॉफ़्ट ड्रिंक 600 मिली', 'लिंबू सॉफ्ट ड्रिंक 600 मिली', '22021020', 40, 'bottle', 'aerated'],
  ['energy-drink-250ml', 'beverages', 'Energy drink 250 ml', 'एनर्जी ड्रिंक 250 मिली', 'एनर्जी ड्रिंक 250 मिली', '220299', 40, 'pc', 'caffeinated'],
  ['fruit-juice-1l', 'beverages', 'Fruit juice 1 L', 'फलों का रस 1 लीटर', 'फळांचा रस 1 लिटर', '200989', 5, 'pack', 'juices'],
  ['mango-drink-600ml', 'beverages', 'Mango drink 600 ml', 'मैंगो ड्रिंक 600 मिली', 'आंबा पेय 600 मिली', '220299', 5, 'bottle', 'fruit-drinks'],

  // Personal care.
  ['bath-soap', 'personal-care', 'Bath soap 100 g', 'नहाने का साबुन 100 ग्राम', 'आंघोळीचा साबण 100 ग्रॅम', '340111', 5, 'pc', 'toiletries'],
  ['toothpaste-150g', 'personal-care', 'Toothpaste 150 g', 'टूथपेस्ट 150 ग्राम', 'टूथपेस्ट 150 ग्रॅम', '330610', 5, 'pc', 'toiletries'],
  ['toothbrush', 'personal-care', 'Toothbrush', 'टूथब्रश', 'टूथब्रश', '960321', 5, 'pc', 'toiletries'],
  ['shampoo-180ml', 'personal-care', 'Shampoo 180 ml', 'शैम्पू 180 मिली', 'शॅम्पू 180 मिली', '330510', 5, 'bottle', 'toiletries'],
  ['hair-oil-200ml', 'personal-care', 'Hair oil 200 ml', 'बालों का तेल 200 मिली', 'केसांचे तेल 200 मिली', '330590', 5, 'bottle', 'toiletries'],
  ['talc-100g', 'personal-care', 'Talcum powder 100 g', 'टैल्कम पाउडर 100 ग्राम', 'टाल्कम पावडर 100 ग्रॅम', '330491', 5, 'pc', 'toiletries'],
  ['shaving-cream', 'personal-care', 'Shaving cream 70 g', 'शेविंग क्रीम 70 ग्राम', 'शेव्हिंग क्रीम 70 ग्रॅम', '330710', 5, 'pc', 'toiletries'],
  ['face-cream-50g', 'personal-care', 'Face cream 50 g', 'फ़ेस क्रीम 50 ग्राम', 'फेस क्रीम 50 ग्रॅम', '330499', 18, 'pc', 'cosmetics'],
  ['deodorant-150ml', 'personal-care', 'Deodorant 150 ml', 'डिओडोरेंट 150 मिली', 'डिओडोरंट 150 मिली', '330720', 18, 'pc', 'cosmetics'],
  ['sanitary-pads', 'personal-care', 'Sanitary pads (pack)', 'सैनिटरी पैड (पैक)', 'सॅनिटरी पॅड (पॅक)', '96190010', 0, 'pack', 'hygiene-nil'],
  ['baby-diapers', 'personal-care', 'Baby diapers (pack)', 'बच्चों के डायपर (पैक)', 'बाळांचे डायपर (पॅक)', '96190030', 5, 'pack', 'hygiene'],

  // Household.
  ['detergent-1kg', 'household', 'Detergent powder 1 kg', 'डिटर्जेंट पाउडर 1 किलो', 'डिटर्जंट पावडर 1 किलो', '340250', 18, 'pack', 'cleaning'],
  ['liquid-detergent-1l', 'household', 'Liquid detergent 1 L', 'लिक्विड डिटर्जेंट 1 लीटर', 'लिक्विड डिटर्जंट 1 लिटर', '340250', 18, 'bottle', 'cleaning'],
  ['dishwash-bar', 'household', 'Dishwash bar', 'बर्तन धोने की टिकिया', 'भांडी घासण्याचा साबण', '340250', 18, 'pc', 'cleaning'],
  ['dishwash-liquid-500ml', 'household', 'Dishwash liquid 500 ml', 'बर्तन धोने का लिक्विड 500 मिली', 'भांडी धुण्याचे लिक्विड 500 मिली', '340250', 18, 'bottle', 'cleaning'],
  ['floor-cleaner-1l', 'household', 'Floor cleaner 1 L', 'फ़र्श क्लीनर 1 लीटर', 'फरशी क्लीनर 1 लिटर', '380894', 18, 'bottle', 'cleaning'],
  ['toilet-cleaner-500ml', 'household', 'Toilet cleaner 500 ml', 'टॉयलेट क्लीनर 500 मिली', 'टॉयलेट क्लीनर 500 मिली', '380894', 18, 'bottle', 'cleaning'],
  ['mosquito-coil', 'household', 'Mosquito coils (10)', 'मच्छर कॉइल (10)', 'डासांच्या कॉईल (10)', '380891', 18, 'pack', 'cleaning'],
  ['agarbatti', 'household', 'Agarbatti (pack)', 'अगरबत्ती (पैक)', 'अगरबत्ती (पॅक)', '330741', 5, 'pack', 'pooja'],
  ['matchbox', 'household', 'Matchboxes (10)', 'माचिस (10)', 'काडेपेट्या (10)', '360500', 5, 'pack', 'pooja'],
  ['candles', 'household', 'Candles (pack)', 'मोमबत्ती (पैक)', 'मेणबत्त्या (पॅक)', '340600', 5, 'pack', 'pooja'],
  ['toilet-paper', 'household', 'Toilet paper rolls (4)', 'टॉयलेट पेपर रोल (4)', 'टॉयलेट पेपर रोल (4)', '481810', 18, 'pack', 'paper'],
  ['paper-napkins', 'household', 'Paper napkins (100)', 'पेपर नैपकिन (100)', 'पेपर नॅपकिन (100)', '481830', 18, 'pack', 'paper'],
  ['garbage-bags', 'household', 'Garbage bags (30)', 'कचरा बैग (30)', 'कचऱ्याच्या पिशव्या (30)', '392321', 18, 'pack', 'plastics'],

  // Fresh produce, sold loose by the kg (Nil).
  ['onion', 'fresh', 'Onion', 'प्याज़', 'कांदा', '070310', 0, 'kg', 'fresh'],
  ['potato', 'fresh', 'Potato', 'आलू', 'बटाटा', '070190', 0, 'kg', 'fresh'],
  ['tomato', 'fresh', 'Tomato', 'टमाटर', 'टोमॅटो', '070200', 0, 'kg', 'fresh'],
  ['green-chilli', 'fresh', 'Green chillies', 'हरी मिर्च', 'हिरवी मिरची', '070960', 0, 'kg', 'fresh'],
  ['lemon', 'fresh', 'Lemons', 'नींबू', 'लिंबू', '080550', 0, 'kg', 'fresh'],
  ['banana-dozen', 'fresh', 'Bananas (dozen)', 'केले (दर्जन)', 'केळी (डझन)', '080390', 0, 'pack', 'fresh'],
];

export const KIRANA_PACK = pack(
  'kirana',
  { name: 'Kirana and grocery', hi: 'किराना और ग्रोसरी', mr: 'किराणा आणि ग्रोसरी' },
  [
    ['staples', 'Atta, rice and dal', 'आटा, चावल और दाल', 'पीठ, तांदूळ आणि डाळ'],
    ['oils', 'Oil and ghee', 'तेल और घी', 'तेल आणि तूप'],
    ['spices', 'Spices', 'मसाले', 'मसाले'],
    ['dairy', 'Dairy and eggs', 'डेयरी और अंडे', 'दुग्धजन्य आणि अंडी'],
    ['bakery', 'Bakery and breakfast', 'बेकरी और नाश्ता', 'बेकरी आणि नाश्ता'],
    ['snacks', 'Snacks and dry fruits', 'स्नैक्स और सूखे मेवे', 'खाऊ आणि सुका मेवा'],
    ['beverages', 'Beverages', 'पेय पदार्थ', 'पेये'],
    ['personal-care', 'Personal care', 'पर्सनल केयर', 'वैयक्तिक काळजी'],
    ['household', 'Household', 'घरेलू सामान', 'घरगुती सामान'],
    ['fresh', 'Fruit and vegetables', 'फल और सब्ज़ियां', 'फळे आणि भाज्या'],
  ],
  rows,
);
