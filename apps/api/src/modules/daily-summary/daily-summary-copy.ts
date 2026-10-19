import type { ServerLocale } from 'src/lib/i18n/locale';
import type { DailySummaryLineKey } from './daily-summary.builder';

/**
 * The daily summary's words per recipient language (i18n PR 5): the line
 * labels and values, the email subject and the WhatsApp template body.
 *
 * Money and counts are always `en-IN` (₹48,250, Western digits) in every
 * language; dates use the language's month and day names with Western
 * digits. First drafts for native-speaker review.
 *
 * WhatsApp: each language is its own Meta template translation of
 * `daily_summary_v1` (same name, language code `hi` / `mr`), with exactly
 * the body below. Meta must approve each one before it is used: list the
 * approved languages in `WHATSAPP_TEMPLATE_LANGUAGES` (default `en`); until
 * then a Hindi or Marathi recipient gets the English template on WhatsApp
 * (and their own language by email).
 */
export interface DailySummaryCopy {
  labels: Record<DailySummaryLineKey, string>;
  methods: Record<string, string>;
  /** `daily_summary_v1` body in this language ({{1}}…{{9}}). */
  templateBody: string;
  templateFooter: string;
  templateButton: string;
  yourBusiness: string;
  noSales: string;
  sameAs: (weekday: string) => string;
  versus: (arrow: string, pct: number, weekday: string) => string;
  otherCurrencies: string;
  avg: (money: string) => string;
  cancelled: (n: string) => string;
  noPayments: string;
  apps: (money: string, orders: number, ordersText: string) => string;
  noDrawer: string;
  across: (n: number) => string;
  closedBy: (name: string, at: string | null) => string;
  balanced: string;
  short: string;
  over: string;
  allStocked: string;
  more: (n: number) => string;
  subjectQuiet: (business: string, day: string) => string;
  subjectSales: (business: string, day: string, sales: string) => string;
  subjectPlain: (business: string, day: string) => string;
}

const en: DailySummaryCopy = {
  labels: {
    sales: 'Net sales',
    orders: 'Orders',
    top_items: 'Top items',
    payments: 'Payments',
    apps: 'Via apps',
    cash: 'Cash drawer',
    low_stock: 'Low stock',
  },
  methods: {
    upi: 'UPI',
    cash: 'Cash',
    card: 'Card',
    net_banking: 'Bank transfer',
    wallet: 'Wallet',
    razorpay: 'Online',
    stripe: 'Online',
    other: 'Other',
  },
  templateBody: [
    'Daily summary for *{{1}}*, {{2}}',
    '',
    'Net sales: {{3}}',
    'Orders: {{4}}',
    'Top items: {{5}}',
    'Payments: {{6}}',
    'Via apps: {{7}}',
    'Cash drawer: {{8}}',
    'Low stock: {{9}}',
    '',
    'Figures are for the business day, net of refunds.',
  ].join('\n'),
  templateFooter: 'Reply STOP to stop these messages.',
  templateButton: 'Open dashboard',
  yourBusiness: 'Your business',
  noSales: 'No sales recorded',
  sameAs: (w) => ` (same as last ${w})`,
  versus: (arrow, pct, w) => ` (${arrow} ${pct}% vs last ${w})`,
  otherCurrencies: ' + other currencies in the app',
  avg: (m) => `Avg ${m}`,
  cancelled: (n) => `Cancelled ${n}`,
  noPayments: 'No payments recorded',
  apps: (m, n, orders) =>
    `${m} from ${orders} order${n === 1 ? '' : 's'} (in net sales)`,
  noDrawer: 'No drawer closed',
  across: (n) => ` across ${n} drawers`,
  closedBy: (name, at) => ` (closed by ${name}${at ? ` ${at}` : ''})`,
  balanced: 'Balanced',
  short: 'Short',
  over: 'Over',
  allStocked: 'All stocked',
  more: (n) => ` +${n} more`,
  subjectQuiet: (b, d) => `${b} · ${d}: no sales recorded`,
  subjectSales: (b, d, s) => `${b} · ${d}: net sales ${s}`,
  subjectPlain: (b, d) => `${b} · ${d}: daily summary`,
};

const hi: DailySummaryCopy = {
  labels: {
    sales: 'नेट बिक्री',
    orders: 'ऑर्डर',
    top_items: 'टॉप आइटम',
    payments: 'भुगतान',
    apps: 'ऐप्स से',
    cash: 'कैश ड्रॉअर',
    low_stock: 'कम स्टॉक',
  },
  methods: {
    upi: 'UPI',
    cash: 'कैश',
    card: 'कार्ड',
    net_banking: 'बैंक ट्रांसफ़र',
    wallet: 'वॉलेट',
    razorpay: 'ऑनलाइन',
    stripe: 'ऑनलाइन',
    other: 'अन्य',
  },
  templateBody: [
    '*{{1}}* का रोज़ का सारांश, {{2}}',
    '',
    'नेट बिक्री: {{3}}',
    'ऑर्डर: {{4}}',
    'टॉप आइटम: {{5}}',
    'भुगतान: {{6}}',
    'ऐप्स से: {{7}}',
    'कैश ड्रॉअर: {{8}}',
    'कम स्टॉक: {{9}}',
    '',
    'आँकड़े बिज़नेस डे के हैं, रिफंड घटाकर।',
  ].join('\n'),
  templateFooter: 'ये मैसेज बंद करने के लिए STOP लिखकर भेजें।',
  templateButton: 'डैशबोर्ड खोलें',
  yourBusiness: 'आपका बिज़नेस',
  noSales: 'कोई बिक्री दर्ज नहीं',
  sameAs: (w) => ` (पिछले ${w} जितनी)`,
  versus: (arrow, pct, w) => ` (पिछले ${w} से ${arrow} ${pct}%)`,
  otherCurrencies: ' + ऐप में दूसरी करेंसी',
  avg: (m) => `औसत ${m}`,
  cancelled: (n) => `रद्द ${n}`,
  noPayments: 'कोई भुगतान दर्ज नहीं',
  apps: (m, _n, orders) => `${orders} ऑर्डर से ${m} (नेट बिक्री में शामिल)`,
  noDrawer: 'कोई ड्रॉअर बंद नहीं हुआ',
  across: (n) => ` (${n} ड्रॉअर में)`,
  closedBy: (name, at) => ` (${name} ने बंद किया${at ? `, ${at}` : ''})`,
  balanced: 'बराबर',
  short: 'कम',
  over: 'ज़्यादा',
  allStocked: 'सारा स्टॉक ठीक है',
  more: (n) => ` +${n} और`,
  subjectQuiet: (b, d) => `${b} · ${d}: कोई बिक्री दर्ज नहीं`,
  subjectSales: (b, d, s) => `${b} · ${d}: नेट बिक्री ${s}`,
  subjectPlain: (b, d) => `${b} · ${d}: रोज़ का सारांश`,
};

const mr: DailySummaryCopy = {
  labels: {
    sales: 'नेट विक्री',
    orders: 'ऑर्डर',
    top_items: 'टॉप आयटम',
    payments: 'पेमेंट',
    apps: 'ॲप्समधून',
    cash: 'कॅश ड्रॉवर',
    low_stock: 'कमी स्टॉक',
  },
  methods: {
    upi: 'UPI',
    cash: 'रोख',
    card: 'कार्ड',
    net_banking: 'बँक ट्रान्सफर',
    wallet: 'वॉलेट',
    razorpay: 'ऑनलाइन',
    stripe: 'ऑनलाइन',
    other: 'इतर',
  },
  templateBody: [
    '*{{1}}* चा रोजचा सारांश, {{2}}',
    '',
    'नेट विक्री: {{3}}',
    'ऑर्डर: {{4}}',
    'टॉप आयटम: {{5}}',
    'पेमेंट: {{6}}',
    'ॲप्समधून: {{7}}',
    'कॅश ड्रॉवर: {{8}}',
    'कमी स्टॉक: {{9}}',
    '',
    'आकडे बिझनेस डेचे आहेत, रिफंड वजा करून.',
  ].join('\n'),
  templateFooter: 'हे मेसेज बंद करण्यासाठी STOP पाठवा.',
  templateButton: 'डॅशबोर्ड उघडा',
  yourBusiness: 'तुमचा बिझनेस',
  noSales: 'कोणतीही विक्री नोंदली नाही',
  sameAs: (w) => ` (मागील ${w} इतकीच)`,
  versus: (arrow, pct, w) => ` (मागील ${w} पेक्षा ${arrow} ${pct}%)`,
  otherCurrencies: ' + ॲपमध्ये इतर चलन',
  avg: (m) => `सरासरी ${m}`,
  cancelled: (n) => `रद्द ${n}`,
  noPayments: 'कोणतेही पेमेंट नोंदले नाही',
  apps: (m, _n, orders) => `${orders} ऑर्डरमधून ${m} (नेट विक्रीत समाविष्ट)`,
  noDrawer: 'कोणताही ड्रॉवर बंद झाला नाही',
  across: (n) => ` (${n} ड्रॉवरमध्ये)`,
  closedBy: (name, at) => ` (${name} यांनी बंद केला${at ? `, ${at}` : ''})`,
  balanced: 'बरोबर',
  short: 'कमी',
  over: 'जास्त',
  allStocked: 'सर्व स्टॉक ठीक आहे',
  more: (n) => ` +${n} आणखी`,
  subjectQuiet: (b, d) => `${b} · ${d}: कोणतीही विक्री नोंदली नाही`,
  subjectSales: (b, d, s) => `${b} · ${d}: नेट विक्री ${s}`,
  subjectPlain: (b, d) => `${b} · ${d}: रोजचा सारांश`,
};

export const DAILY_SUMMARY_COPY: Readonly<
  Record<ServerLocale, DailySummaryCopy>
> = {
  en,
  hi,
  mr,
};

/**
 * The languages whose `daily_summary_v1` translation Meta has approved
 * (`WHATSAPP_TEMPLATE_LANGUAGES`, comma-separated, e.g. `en,hi`). English
 * is always in it; anything unknown is ignored.
 */
export function whatsappTemplateLocales(
  env: NodeJS.ProcessEnv = process.env,
): Set<ServerLocale> {
  const out = new Set<ServerLocale>(['en']);
  for (const part of (env.WHATSAPP_TEMPLATE_LANGUAGES ?? '').split(',')) {
    const l = part.trim().toLowerCase();
    if (l === 'hi' || l === 'mr') out.add(l);
  }
  return out;
}
