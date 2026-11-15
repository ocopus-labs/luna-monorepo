import { pack, type ItemRow } from '../build';

/**
 * Mobile and electronics shop: phones and accessories at 18%, and the
 * consumer durables GST 2.0 moved from 28% to 18% (TVs, ACs).
 */
// prettier-ignore
const rows: readonly ItemRow[] = [
  // Mobiles and accessories.
  ['smartphone', 'mobiles', 'Smartphone', 'स्मार्टफ़ोन', 'स्मार्टफोन', '851713', 18, 'pc', 'electronics'],
  ['feature-phone', 'mobiles', 'Feature phone', 'फ़ीचर फ़ोन', 'फीचर फोन', '851713', 18, 'pc', 'electronics'],
  ['charger-20w', 'mobiles', 'Mobile charger 20 W', 'मोबाइल चार्जर 20 W', 'मोबाईल चार्जर 20 W', '850440', 18, 'pc', 'electronics'],
  ['usb-c-cable', 'mobiles', 'USB-C cable 1 m', 'यूएसबी-सी केबल 1 मीटर', 'यूएसबी-सी केबल 1 मीटर', '854442', 18, 'pc', 'electronics'],
  ['power-bank', 'mobiles', 'Power bank 10,000 mAh', 'पावर बैंक 10,000 mAh', 'पॉवर बँक 10,000 mAh', '850760', 18, 'pc', 'electronics'],
  ['memory-card', 'mobiles', 'Memory card 64 GB', 'मेमोरी कार्ड 64 GB', 'मेमरी कार्ड 64 GB', '852351', 18, 'pc', 'electronics'],
  ['pen-drive', 'mobiles', 'Pen drive 64 GB', 'पेन ड्राइव 64 GB', 'पेन ड्राइव्ह 64 GB', '852351', 18, 'pc', 'electronics'],

  // Audio.
  ['wired-earphones', 'audio', 'Wired earphones', 'वायर्ड ईयरफ़ोन', 'वायर्ड इयरफोन', '851830', 18, 'pc', 'electronics'],
  ['earbuds', 'audio', 'Bluetooth earbuds', 'ब्लूटूथ ईयरबड्स', 'ब्लूटूथ इयरबड्स', '851830', 18, 'pc', 'electronics'],
  ['bt-speaker', 'audio', 'Bluetooth speaker', 'ब्लूटूथ स्पीकर', 'ब्लूटूथ स्पीकर', '851822', 18, 'pc', 'electronics'],

  // Batteries and lighting.
  ['aa-batteries', 'power', 'AA batteries (4)', 'एए बैटरी (4)', 'एए बॅटरी (4)', '850610', 18, 'pack', 'electronics'],
  ['led-bulb-9w', 'power', 'LED bulb 9 W', 'एलईडी बल्ब 9 W', 'एलईडी बल्ब 9 W', '853952', 18, 'pc', 'lighting'],

  // Home appliances.
  ['led-tv-43', 'appliances', 'LED TV 43 inch', 'एलईडी टीवी 43 इंच', 'एलईडी टीव्ही 43 इंच', '852872', 18, 'pc', 'durables'],
  ['ac-1-5-ton', 'appliances', 'Split AC 1.5 ton', 'स्प्लिट एसी 1.5 टन', 'स्प्लिट एसी 1.5 टन', '841510', 18, 'pc', 'durables'],
  ['refrigerator', 'appliances', 'Refrigerator 250 L', 'फ़्रिज 250 लीटर', 'फ्रिज 250 लिटर', '841821', 18, 'pc', 'electronics'],
  ['washing-machine', 'appliances', 'Washing machine 7 kg', 'वॉशिंग मशीन 7 किलो', 'वॉशिंग मशीन 7 किलो', '845011', 18, 'pc', 'electronics'],
  ['ceiling-fan', 'appliances', 'Ceiling fan', 'छत का पंखा', 'छताचा पंखा', '841451', 18, 'pc', 'electronics'],
  ['mixer-grinder', 'appliances', 'Mixer grinder', 'मिक्सर ग्राइंडर', 'मिक्सर ग्राइंडर', '850940', 18, 'pc', 'electronics'],
  ['electric-iron', 'appliances', 'Electric iron', 'बिजली की इस्त्री', 'विजेची इस्त्री', '851640', 18, 'pc', 'electronics'],
  ['electric-kettle', 'appliances', 'Electric kettle', 'इलेक्ट्रिक केतली', 'इलेक्ट्रिक किटली', '851679', 18, 'pc', 'electronics'],
];

export const ELECTRONICS_PACK = pack(
  'electronics',
  { name: 'Mobiles and electronics', hi: 'मोबाइल और इलेक्ट्रॉनिक्स', mr: 'मोबाईल आणि इलेक्ट्रॉनिक्स' },
  [
    ['mobiles', 'Mobiles and accessories', 'मोबाइल और एक्सेसरीज़', 'मोबाईल आणि ॲक्सेसरीज'],
    ['audio', 'Audio', 'ऑडियो', 'ऑडिओ'],
    ['power', 'Batteries and lighting', 'बैटरी और लाइटिंग', 'बॅटरी आणि दिवे'],
    ['appliances', 'Home appliances', 'घरेलू उपकरण', 'घरगुती उपकरणे'],
  ],
  rows,
);
