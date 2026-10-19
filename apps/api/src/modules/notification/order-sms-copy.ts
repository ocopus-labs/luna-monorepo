import type { ServerLocale } from 'src/lib/i18n/locale';

/**
 * The order-status SMS a guest gets, in the language they ordered in
 * (i18n PR 5). Hindi and Marathi are UCS-2 (70 characters per SMS, 67 per
 * part), so the copy is short: with a tracking link most messages are 2
 * parts (see `order-sms-copy.spec.ts` for the counts). First drafts for
 * native-speaker review.
 */
export interface OrderSmsCopy {
  track: (url: string) => string;
  confirmed: (n: string, track: string) => string;
  readyDelivery: (n: string, track: string) => string;
  readyPickup: (n: string, track: string) => string;
  outForDelivery: (n: string, track: string) => string;
  completed: (n: string) => string;
  cancelledReason: (n: string, reason: string) => string;
  cancelled: (n: string) => string;
}

const en: OrderSmsCopy = {
  track: (url) => ` Track: ${url}`,
  confirmed: (n, t) => `Order #${n} confirmed — we've started on it!${t}`,
  readyDelivery: (n, t) => `Order #${n} is packed and ready to go.${t}`,
  readyPickup: (n, t) => `Order #${n} is ready for pickup!${t}`,
  outForDelivery: (n, t) => `Order #${n} is out for delivery 🛵${t}`,
  completed: (n) => `Order #${n} is complete. Thanks for ordering! 🙏`,
  cancelledReason: (n, r) => `Order #${n} was cancelled: ${r}`,
  cancelled: (n) =>
    `Order #${n} was cancelled. Please contact us if this was a mistake.`,
};

const hi: OrderSmsCopy = {
  track: (url) => ` ट्रैक करें: ${url}`,
  confirmed: (n, t) => `ऑर्डर #${n} कन्फ़र्म, बनना शुरू!${t}`,
  readyDelivery: (n, t) => `ऑर्डर #${n} पैक होकर तैयार है।${t}`,
  readyPickup: (n, t) => `ऑर्डर #${n} पिकअप के लिए तैयार है!${t}`,
  outForDelivery: (n, t) => `ऑर्डर #${n} डिलीवरी के लिए निकल गया है।${t}`,
  completed: (n) => `ऑर्डर #${n} पूरा हुआ। धन्यवाद!`,
  cancelledReason: (n, r) => `ऑर्डर #${n} रद्द हुआ: ${r}`,
  cancelled: (n) => `ऑर्डर #${n} रद्द हुआ। गलती हो तो हमसे संपर्क करें।`,
};

const mr: OrderSmsCopy = {
  track: (url) => ` ट्रॅक करा: ${url}`,
  confirmed: (n, t) => `ऑर्डर #${n} कन्फर्म, बनवायला सुरुवात!${t}`,
  readyDelivery: (n, t) => `ऑर्डर #${n} पॅक होऊन तयार आहे.${t}`,
  readyPickup: (n, t) => `ऑर्डर #${n} पिकअपसाठी तयार आहे!${t}`,
  outForDelivery: (n, t) => `ऑर्डर #${n} डिलिव्हरीसाठी निघाली आहे.${t}`,
  completed: (n) => `ऑर्डर #${n} पूर्ण झाली. धन्यवाद!`,
  cancelledReason: (n, r) => `ऑर्डर #${n} रद्द झाली: ${r}`,
  cancelled: (n) => `ऑर्डर #${n} रद्द झाली. चूक असल्यास आमच्याशी संपर्क करा.`,
};

export const ORDER_SMS_COPY: Readonly<Record<ServerLocale, OrderSmsCopy>> = {
  en,
  hi,
  mr,
};
