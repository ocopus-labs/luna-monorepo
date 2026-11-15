import { pack, type ItemRow } from '../build';

/**
 * Stationery for a general store near a school: GST 2.0 made exercise
 * books, pencils, crayons, erasers and sharpeners Nil.
 */
// prettier-ignore
const rows: readonly ItemRow[] = [
  ['notebook-long', 'school', 'Long notebook 172 pages', 'लॉन्ग नोटबुक 172 पेज', 'लाँग वही 172 पाने', '482020', 0, 'pc', 'stationery-nil'],
  ['notebook-small', 'school', 'Small notebook 100 pages', 'छोटी नोटबुक 100 पेज', 'लहान वही 100 पाने', '482020', 0, 'pc', 'stationery-nil'],
  ['pencils', 'school', 'Pencils (10)', 'पेंसिल (10)', 'पेन्सिली (10)', '960910', 0, 'pack', 'stationery-nil'],
  ['crayons', 'school', 'Wax crayons (12)', 'वैक्स क्रेयॉन (12)', 'मेणाचे खडू (12)', '960990', 0, 'pack', 'stationery-nil'],
  ['eraser', 'school', 'Eraser', 'रबर', 'खोडरबर', '401692', 0, 'pc', 'stationery-nil'],
  ['sharpener', 'school', 'Sharpener', 'शार्पनर', 'शार्पनर', '821410', 0, 'pc', 'stationery-nil'],
  ['geometry-box', 'school', 'Geometry box', 'ज्यामिति बॉक्स', 'कंपास पेटी', '732690', 5, 'pc', 'geometry-box'],
  ['ball-pens', 'writing', 'Ball pens (5)', 'बॉल पेन (5)', 'बॉल पेन (5)', '960810', 18, 'pack', 'stationery'],
  ['gel-pen', 'writing', 'Gel pen', 'जेल पेन', 'जेल पेन', '960810', 18, 'pc', 'stationery'],
  ['a4-ream', 'office', 'A4 copier paper (500 sheets)', 'ए4 कॉपियर पेपर (500 शीट)', 'ए4 कॉपियर कागद (500 शीट)', '480256', 18, 'pack', 'stationery'],
  ['glue-stick', 'office', 'Glue stick', 'ग्लू स्टिक', 'ग्लू स्टिक', '350610', 18, 'pc', 'stationery'],
  ['scissors', 'office', 'Scissors', 'कैंची', 'कात्री', '821300', 18, 'pc', 'stationery'],
  ['stapler', 'office', 'Stapler', 'स्टेपलर', 'स्टेपलर', '847290', 18, 'pc', 'stationery'],
  ['file-folder', 'office', 'Plastic file folder', 'प्लास्टिक फ़ाइल फ़ोल्डर', 'प्लास्टिक फाईल फोल्डर', '392610', 18, 'pc', 'stationery'],
];

export const STATIONERY_PACK = pack(
  'stationery',
  { name: 'Stationery', hi: 'स्टेशनरी', mr: 'स्टेशनरी' },
  [
    ['school', 'School', 'स्कूल', 'शाळा'],
    ['writing', 'Pens', 'पेन', 'पेन'],
    ['office', 'Office', 'ऑफ़िस', 'ऑफिस'],
  ],
  rows,
);
