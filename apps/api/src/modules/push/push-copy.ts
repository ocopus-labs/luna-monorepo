import type { ServerLocale } from 'src/lib/i18n/locale';

/**
 * The words of every push, per recipient language (i18n PR 5). Copy only:
 * what a push may carry is decided in `push-payload.ts` (no amount, no
 * customer data), and these functions only receive those fields.
 *
 * Hindi and Marathi are first drafts for native-speaker review; they use the
 * words staff say (ऑर्डर, टेबल, स्टॉक, बिल) per packages/i18n/glossary.md.
 * Lock screens truncate, so keep them short.
 */
export interface PushCopy {
  /** `#42`-less fallback: "An order". */
  anOrder: string;
  /** "Table 4" (the fan-out's label for a table number). */
  table: (n: string) => string;
  /** `· 3 items` part of the QR body. */
  items: (n: number) => string;
  qrTitle: (table: string | null) => string;
  /** `#42 · 3 items. Waiting to accept.` (items part may be empty). */
  qrBody: (order: string, items: string, waiting: number) => string;
  approvalTitle: string;
  waitingMinutes: (n: number) => string;
  onlineOrder: string;
  readyTitle: (table: string | null) => string;
  readyBody: (order: string) => string;
  countTitle: (countNumber: number | undefined) => string;
  countBody: string;
  lowStockTitle: string;
  lowStockBody: (count: number, list: string) => string;
  lowStockNone: string;
  /** `, +3` after the first two names. */
  more: (n: number) => string;
  requestTitle: Record<'waiter' | 'bill' | 'water', string>;
  callBody: (table: string | null) => string;
  summaryTitle: string;
  approvalRequestTitle: string;
  approvalRequestBody: (business: string) => string;
  deviceTitle: string;
  aDevice: string;
  deviceBody: (
    device: string,
    issue:
      | 'outbox_needs_review'
      | 'printer_offline'
      | 'app_too_old'
      | 'offline_over_limit',
  ) => string;
  capBody: (app: string) => string;
  testTitle: string;
  testBody: (app: string) => string;
}

const en: PushCopy = {
  anOrder: 'An order',
  table: (n) => `Table ${n}`,
  items: (n) => `${n} ${n === 1 ? 'item' : 'items'}`,
  qrTitle: (t) => (t ? `QR order · ${t}` : 'QR order'),
  qrBody: (order, items, waiting) =>
    `${order}${items ? ` · ${items}` : ''}.${waiting > 1 ? ` ${waiting} orders waiting to accept.` : ' Waiting to accept.'}`,
  approvalTitle: 'Waiting for a manager',
  waitingMinutes: (n) => `waiting ${n} min`,
  onlineOrder: 'online order',
  readyTitle: (t) => (t ? `Ready to serve · ${t}` : 'Ready to serve'),
  readyBody: (order) => `${order} is ready at the pass.`,
  countTitle: (n) =>
    n !== undefined ? `Count C-${n} posted` : 'Stock count posted',
  countBody: 'Its variance is over your alert limit. Open the variance report.',
  lowStockTitle: 'Low stock',
  lowStockBody: (count, list) =>
    `${count} ${count === 1 ? 'item is' : 'items are'} low: ${list}.`,
  lowStockNone: 'Some items are running low.',
  more: (n) => `, +${n}`,
  requestTitle: {
    waiter: 'Table needs staff',
    bill: 'Bill requested',
    water: 'Water requested',
  },
  callBody: (t) =>
    t ? `${t} is asking for you.` : 'A table is asking for you.',
  summaryTitle: "Yesterday's summary is ready",
  approvalRequestTitle: 'Approval requested',
  approvalRequestBody: (b) => `A till at ${b} is waiting for your approval.`,
  deviceTitle: 'A device needs attention',
  aDevice: 'A device',
  deviceBody: (d, issue) =>
    `${d} ${
      {
        outbox_needs_review: 'has sales that need review before they sync.',
        printer_offline: 'lost its printer more than 5 minutes ago.',
        app_too_old: 'runs an app version that is too old to keep working.',
        offline_over_limit:
          'synced an offline discount or approval outside its limits. Check Offline review.',
      }[issue]
    }`,
  capBody: (app) => `More alerts are waiting. Open ${app} to see them.`,
  testTitle: 'Test alert',
  testBody: (app) => `Alerts are working on this device. (${app})`,
};

const hi: PushCopy = {
  anOrder: 'एक ऑर्डर',
  table: (n) => `टेबल ${n}`,
  items: (n) => `${n} आइटम`,
  qrTitle: (t) => (t ? `QR ऑर्डर · ${t}` : 'QR ऑर्डर'),
  qrBody: (order, items, waiting) =>
    `${order}${items ? ` · ${items}` : ''}।${waiting > 1 ? ` ${waiting} ऑर्डर मंज़ूरी के इंतज़ार में।` : ' मंज़ूरी का इंतज़ार।'}`,
  approvalTitle: 'मैनेजर का इंतज़ार',
  waitingMinutes: (n) => `${n} मिनट से इंतज़ार`,
  onlineOrder: 'ऑनलाइन ऑर्डर',
  readyTitle: (t) => (t ? `सर्व करने को तैयार · ${t}` : 'सर्व करने को तैयार'),
  readyBody: (order) => `${order} पास पर तैयार है।`,
  countTitle: (n) =>
    n !== undefined ? `गिनती C-${n} पोस्ट हुई` : 'स्टॉक गिनती पोस्ट हुई',
  countBody: 'अंतर आपकी अलर्ट सीमा से ज़्यादा है। अंतर रिपोर्ट खोलें।',
  lowStockTitle: 'स्टॉक कम है',
  lowStockBody: (count, list) => `${count} आइटम कम हैं: ${list}।`,
  lowStockNone: 'कुछ आइटम कम हो रहे हैं।',
  more: (n) => `, +${n}`,
  requestTitle: {
    waiter: 'टेबल पर स्टाफ़ चाहिए',
    bill: 'बिल माँगा गया',
    water: 'पानी माँगा गया',
  },
  callBody: (t) => (t ? `${t} आपको बुला रहा है।` : 'एक टेबल आपको बुला रहा है।'),
  summaryTitle: 'कल का सारांश तैयार है',
  approvalRequestTitle: 'मंज़ूरी माँगी गई',
  approvalRequestBody: (b) =>
    `${b} का एक काउंटर आपकी मंज़ूरी का इंतज़ार कर रहा है।`,
  deviceTitle: 'एक डिवाइस पर ध्यान दें',
  aDevice: 'एक डिवाइस',
  deviceBody: (d, issue) =>
    `${d}: ${
      {
        outbox_needs_review: 'कुछ बिक्री सिंक से पहले जाँचनी है।',
        printer_offline: '5 मिनट से ज़्यादा समय से प्रिंटर से कनेक्ट नहीं है।',
        app_too_old: 'ऐप का वर्ज़न बहुत पुराना है, अपडेट करें।',
        offline_over_limit:
          'ऑफ़लाइन डिस्काउंट या मंज़ूरी सीमा से बाहर सिंक हुई। ऑफ़लाइन रिव्यू देखें।',
      }[issue]
    }`,
  capBody: (app) =>
    `और अलर्ट आपका इंतज़ार कर रहे हैं। देखने के लिए ${app} खोलें।`,
  testTitle: 'टेस्ट अलर्ट',
  testBody: (app) => `इस डिवाइस पर अलर्ट चल रहे हैं। (${app})`,
};

const mr: PushCopy = {
  anOrder: 'एक ऑर्डर',
  table: (n) => `टेबल ${n}`,
  items: (n) => `${n} आयटम`,
  qrTitle: (t) => (t ? `QR ऑर्डर · ${t}` : 'QR ऑर्डर'),
  qrBody: (order, items, waiting) =>
    `${order}${items ? ` · ${items}` : ''}.${waiting > 1 ? ` ${waiting} ऑर्डर मंजुरीच्या प्रतीक्षेत.` : ' मंजुरीची प्रतीक्षा.'}`,
  approvalTitle: 'मॅनेजरची प्रतीक्षा',
  waitingMinutes: (n) => `${n} मिनिटांपासून प्रतीक्षा`,
  onlineOrder: 'ऑनलाइन ऑर्डर',
  readyTitle: (t) => (t ? `सर्व्ह करण्यास तयार · ${t}` : 'सर्व्ह करण्यास तयार'),
  readyBody: (order) => `${order} पासवर तयार आहे.`,
  countTitle: (n) =>
    n !== undefined ? `मोजणी C-${n} पोस्ट झाली` : 'स्टॉक मोजणी पोस्ट झाली',
  countBody: 'फरक तुमच्या अलर्ट मर्यादेपेक्षा जास्त आहे. फरक रिपोर्ट उघडा.',
  lowStockTitle: 'स्टॉक कमी आहे',
  lowStockBody: (count, list) => `${count} आयटम कमी आहेत: ${list}.`,
  lowStockNone: 'काही आयटम कमी होत आहेत.',
  more: (n) => `, +${n}`,
  requestTitle: {
    waiter: 'टेबलला स्टाफ हवा आहे',
    bill: 'बिल मागितले',
    water: 'पाणी मागितले',
  },
  callBody: (t) =>
    t ? `${t} तुम्हाला बोलावत आहे.` : 'एक टेबल तुम्हाला बोलावत आहे.',
  summaryTitle: 'कालचा सारांश तयार आहे',
  approvalRequestTitle: 'मंजुरी मागितली',
  approvalRequestBody: (b) =>
    `${b} मधील एक काउंटर तुमच्या मंजुरीची वाट पाहत आहे.`,
  deviceTitle: 'एका डिव्हाइसकडे लक्ष द्या',
  aDevice: 'एक डिव्हाइस',
  deviceBody: (d, issue) =>
    `${d}: ${
      {
        outbox_needs_review: 'काही विक्री सिंकपूर्वी तपासायची आहे.',
        printer_offline: '5 मिनिटांपेक्षा जास्त वेळ प्रिंटरशी कनेक्ट नाही.',
        app_too_old: 'ॲपचे व्हर्जन खूप जुने आहे, अपडेट करा.',
        offline_over_limit:
          'ऑफलाइन डिस्काउंट किंवा मंजुरी मर्यादेबाहेर सिंक झाली. ऑफलाइन रिव्ह्यू पाहा.',
      }[issue]
    }`,
  capBody: (app) => `आणखी अलर्ट वाट पाहत आहेत. पाहण्यासाठी ${app} उघडा.`,
  testTitle: 'टेस्ट अलर्ट',
  testBody: (app) => `या डिव्हाइसवर अलर्ट चालू आहेत. (${app})`,
};

export const PUSH_COPY: Readonly<Record<ServerLocale, PushCopy>> = {
  en,
  hi,
  mr,
};
