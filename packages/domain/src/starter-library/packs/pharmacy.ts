import { pack, type ItemRow } from '../build';

/**
 * Chemist / pharmacy counter: common over-the-counter lines, first aid,
 * devices and baby care. Generic names only (no brands); a shop adds its
 * own brands and strengths. Medicines (3004) are 5% from 22 Sep 2025; the
 * notified life-saving drugs are Nil and are not in the library.
 */
// prettier-ignore
const rows: readonly ItemRow[] = [
  // Medicines (3004).
  ['paracetamol-500', 'medicines', 'Paracetamol 500 mg (10 tablets)', 'पैरासिटामोल 500 mg (10 गोलियां)', 'पॅरासिटामॉल 500 mg (10 गोळ्या)', '300490', 5, 'strip', 'medicines'],
  ['paracetamol-650', 'medicines', 'Paracetamol 650 mg (15 tablets)', 'पैरासिटामोल 650 mg (15 गोलियां)', 'पॅरासिटामॉल 650 mg (15 गोळ्या)', '300490', 5, 'strip', 'medicines'],
  ['cough-syrup', 'medicines', 'Cough syrup 100 ml', 'खांसी की दवा 100 मिली', 'खोकल्याचे सिरप 100 मिली', '300490', 5, 'bottle', 'medicines'],
  ['antacid-tablets', 'medicines', 'Antacid tablets (10)', 'एंटासिड गोलियां (10)', 'अँटासिड गोळ्या (10)', '300490', 5, 'strip', 'medicines'],
  ['antacid-liquid', 'medicines', 'Antacid liquid 170 ml', 'एंटासिड लिक्विड 170 मिली', 'अँटासिड लिक्विड 170 मिली', '300490', 5, 'bottle', 'medicines'],
  ['ors', 'medicines', 'ORS sachet', 'ओआरएस पाउच', 'ओआरएस पाकीट', '300490', 5, 'pc', 'medicines'],
  ['cetirizine', 'medicines', 'Cetirizine 10 mg (10 tablets)', 'सेटिरिज़िन 10 mg (10 गोलियां)', 'सेटिरिझिन 10 mg (10 गोळ्या)', '300490', 5, 'strip', 'medicines'],
  ['vitamin-c', 'medicines', 'Vitamin C tablets (15)', 'विटामिन सी गोलियां (15)', 'व्हिटॅमिन सी गोळ्या (15)', '300450', 5, 'strip', 'medicines'],
  ['multivitamin', 'medicines', 'Multivitamin capsules (15)', 'मल्टीविटामिन कैप्सूल (15)', 'मल्टीव्हिटॅमिन कॅप्सूल (15)', '300450', 5, 'strip', 'medicines'],
  ['calcium', 'medicines', 'Calcium + vitamin D3 tablets (15)', 'कैल्शियम + विटामिन डी3 गोलियां (15)', 'कॅल्शियम + व्हिटॅमिन डी3 गोळ्या (15)', '300450', 5, 'strip', 'medicines'],
  ['antiseptic-cream', 'medicines', 'Antiseptic cream 20 g', 'एंटीसेप्टिक क्रीम 20 ग्राम', 'अँटिसेप्टिक क्रीम 20 ग्रॅम', '300490', 5, 'pc', 'medicines'],
  ['pain-balm', 'medicines', 'Pain relief balm 10 g', 'दर्द निवारक बाम 10 ग्राम', 'वेदनाशामक बाम 10 ग्रॅम', '300490', 5, 'pc', 'medicines'],
  ['pain-spray', 'medicines', 'Pain relief spray 55 g', 'दर्द निवारक स्प्रे 55 ग्राम', 'वेदनाशामक स्प्रे 55 ग्रॅम', '300490', 5, 'pc', 'medicines'],
  ['eye-drops', 'medicines', 'Lubricating eye drops 10 ml', 'आंखों की ड्रॉप्स 10 मिली', 'डोळ्यांचे थेंब 10 मिली', '300490', 5, 'bottle', 'medicines'],
  ['chyawanprash', 'medicines', 'Chyawanprash 500 g', 'च्यवनप्राश 500 ग्राम', 'च्यवनप्राश 500 ग्रॅम', '300490', 5, 'pc', 'medicines'],
  ['ashwagandha', 'medicines', 'Ashwagandha tablets (60)', 'अश्वगंधा गोलियां (60)', 'अश्वगंधा गोळ्या (60)', '300490', 5, 'bottle', 'medicines'],
  ['glucose-powder', 'medicines', 'Glucose powder 500 g', 'ग्लूकोज़ पाउडर 500 ग्राम', 'ग्लुकोज पावडर 500 ग्रॅम', '170230', 5, 'pack', 'glucose'],

  // First aid.
  ['bandage-roll', 'first-aid', 'Gauze bandage roll', 'गॉज़ पट्टी रोल', 'गॉज बँडेज रोल', '300590', 5, 'pc', 'first-aid'],
  ['adhesive-bandages', 'first-aid', 'Adhesive bandages (pack of 20)', 'चिपकने वाली पट्टियां (20)', 'चिकट पट्ट्या (20)', '300510', 5, 'pack', 'first-aid'],
  ['cotton-wool', 'first-aid', 'Cotton wool 100 g', 'रुई 100 ग्राम', 'कापूस 100 ग्रॅम', '300590', 5, 'pack', 'first-aid'],
  ['crepe-bandage', 'first-aid', 'Crepe bandage 10 cm', 'क्रेप बैंडेज 10 सेमी', 'क्रेप बँडेज 10 सेमी', '300590', 5, 'pc', 'first-aid'],
  ['surgical-tape', 'first-aid', 'Surgical tape', 'सर्जिकल टेप', 'सर्जिकल टेप', '300510', 5, 'pc', 'first-aid'],
  ['first-aid-kit', 'first-aid', 'First-aid kit', 'फ़र्स्ट-एड किट', 'प्रथमोपचार पेटी', '300650', 5, 'box', 'first-aid'],
  ['surgical-gloves', 'first-aid', 'Surgical gloves (pair)', 'सर्जिकल दस्ताने (जोड़ी)', 'सर्जिकल हातमोजे (जोडी)', '401512', 5, 'pair', 'gloves'],
  ['face-masks', 'first-aid', '3-ply face masks (pack of 10)', '3-प्लाई फ़ेस मास्क (10)', '3-प्लाय फेस मास्क (10)', '630790', 5, 'pack', 'madeups', { valueRule: 'apparel-2500' }],
  ['sanitizer-100ml', 'first-aid', 'Hand sanitizer 100 ml', 'हैंड सैनिटाइज़र 100 मिली', 'हँड सॅनिटायझर 100 मिली', '380894', 18, 'bottle', 'cleaning'],

  // Devices.
  ['thermometer', 'devices', 'Digital thermometer', 'डिजिटल थर्मामीटर', 'डिजिटल थर्मामीटर', '902519', 5, 'pc', 'devices'],
  ['bp-monitor', 'devices', 'BP monitor', 'बीपी मॉनिटर', 'बीपी मॉनिटर', '901890', 5, 'pc', 'devices'],
  ['pulse-oximeter', 'devices', 'Pulse oximeter', 'पल्स ऑक्सीमीटर', 'पल्स ऑक्सिमीटर', '901819', 5, 'pc', 'devices'],
  ['glucometer', 'devices', 'Glucometer', 'ग्लूकोमीटर', 'ग्लुकोमीटर', '902789', 5, 'pc', 'devices'],
  ['test-strips', 'devices', 'Glucose test strips (50)', 'ग्लूकोज़ टेस्ट स्ट्रिप्स (50)', 'ग्लुकोज टेस्ट स्ट्रिप्स (50)', '382219', 5, 'box', 'devices'],
  ['syringe-5ml', 'devices', 'Syringe 5 ml', 'सिरिंज 5 मिली', 'सिरिंज 5 मिली', '901831', 5, 'pc', 'devices'],
  ['knee-support', 'devices', 'Knee support', 'घुटने का सपोर्ट', 'गुडघ्याचा सपोर्ट', '902110', 5, 'pc', 'orthopaedic'],
  ['hot-water-bag', 'devices', 'Hot water bag', 'गर्म पानी की थैली', 'गरम पाण्याची पिशवी', '401490', 18, 'pc', 'rubber'],
  ['reading-glasses', 'devices', 'Reading glasses', 'पढ़ने का चश्मा', 'वाचनाचा चष्मा', '900490', 5, 'pc', 'optical'],

  // Baby care.
  ['infant-cereal', 'baby', 'Infant cereal 300 g', 'शिशु आहार 300 ग्राम', 'बाळाचा आहार 300 ग्रॅम', '190110', 5, 'pack', 'malt-drinks'],
  ['infant-formula', 'baby', 'Infant formula 400 g', 'शिशु फ़ॉर्मूला 400 ग्राम', 'बाळाचे फॉर्म्युला दूध 400 ग्रॅम', '190110', 5, 'pack', 'malt-drinks'],
  ['baby-diapers-pharma', 'baby', 'Baby diapers (pack)', 'बच्चों के डायपर (पैक)', 'बाळांचे डायपर (पॅक)', '96190030', 5, 'pack', 'hygiene'],
  ['feeding-bottle', 'baby', 'Feeding bottle', 'दूध की बोतल', 'दुधाची बाटली', '392690', 5, 'pc', 'feeding-bottle'],

  // Personal health.
  ['sanitary-pads-pharma', 'personal', 'Sanitary pads (pack)', 'सैनिटरी पैड (पैक)', 'सॅनिटरी पॅड (पॅक)', '96190010', 0, 'pack', 'hygiene-nil'],
  ['adult-diapers', 'personal', 'Adult diapers (pack)', 'वयस्क डायपर (पैक)', 'प्रौढ डायपर (पॅक)', '96190040', 5, 'pack', 'hygiene'],
  ['condoms', 'personal', 'Condoms (pack of 10)', 'कंडोम (10)', 'कंडोम (10)', '401410', 0, 'pack', 'condoms'],
  ['mouthwash', 'personal', 'Mouthwash 250 ml', 'माउथवॉश 250 मिली', 'माउथवॉश 250 मिली', '330690', 18, 'bottle', 'mouthwash'],
  ['sensitive-toothpaste', 'personal', 'Sensitive toothpaste 70 g', 'सेंसिटिव टूथपेस्ट 70 ग्राम', 'सेन्सिटिव्ह टूथपेस्ट 70 ग्रॅम', '330610', 5, 'pc', 'toiletries'],
];

export const PHARMACY_PACK = pack(
  'pharmacy',
  { name: 'Pharmacy', hi: 'फ़ार्मेसी', mr: 'औषध दुकान' },
  [
    ['medicines', 'Medicines', 'दवाइयां', 'औषधे'],
    ['first-aid', 'First aid', 'प्राथमिक चिकित्सा', 'प्रथमोपचार'],
    ['devices', 'Health devices', 'स्वास्थ्य उपकरण', 'आरोग्य उपकरणे'],
    ['baby', 'Baby care', 'शिशु देखभाल', 'बाळाची काळजी'],
    ['personal', 'Personal health', 'व्यक्तिगत स्वास्थ्य', 'वैयक्तिक आरोग्य'],
  ],
  rows,
);
