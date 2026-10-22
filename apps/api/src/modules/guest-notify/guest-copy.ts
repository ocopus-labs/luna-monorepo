import type { GuestEmailMessage, GuestPushEvent } from '@ocopus/domain';
import type { NoticeCopy } from 'src/lib/i18n/email-copy';
import {
  dateLocaleOf,
  pick,
  type ServerLocale,
} from 'src/lib/i18n/locale';

/**
 * What guests are told (consumer-pages-plan v2 §10, CX10), per language:
 * the order's language (`customerInfo.locale`), else the business's default
 * guest language, else English (`guestLocale`). Typed per locale, so a
 * missing Hindi or Marathi text is a compile error. First drafts for
 * native-speaker review (packages/i18n/README).
 *
 * Rules the copy keeps:
 * - Push bodies carry the call number and the business name only: a lock
 *   screen is public, so no amount, no items, no names, no address.
 * - Emails go to the account's verified address only, so the refund email
 *   may name the amount; nothing else personal is repeated back.
 * - The staff's own words (a cancel reason, a review reply) are quoted as
 *   typed and escaped by the template.
 */

export interface OrderEmailCtx {
  business: string;
  /** The call number the guest saw ("42"), else the order number's last part. */
  order: string;
  delivery: boolean;
  trackUrl: string;
  receiptUrl: string;
}

export interface BookingCtx {
  business: string;
  /** "Fri 24 Oct, 8:00 pm", already in the outlet's time zone and the guest's language. */
  when: string;
  partySize: number;
  bookingUrl: string;
}

export interface GuestEmailCopy {
  orderPlaced: (c: OrderEmailCtx) => NoticeCopy;
  orderCancelled: (c: OrderEmailCtx & { reason: string | null }) => NoticeCopy;
  refundStarted: (c: OrderEmailCtx & { amount: string }) => NoticeCopy;
  reviewReply: (c: {
    business: string;
    reply: string;
    reviewsUrl: string;
    manageUrl: string;
  }) => NoticeCopy;
  bookingRequested: (c: BookingCtx) => NoticeCopy;
  bookingConfirmed: (c: BookingCtx) => NoticeCopy;
  bookingCancelled: (c: BookingCtx & { reason: string | null }) => NoticeCopy;
  /** The line under every guest email: why they got it. */
  because: (business: string) => string;
}

export interface GuestPushCopy {
  orderAccepted: (order: string, delivery: boolean) => string;
  orderReady: (order: string) => string;
  outForDelivery: (order: string) => string;
  delivered: (order: string) => string;
  cancelled: (order: string) => string;
  refundStarted: (order: string) => string;
  reviewReply: (business: string) => string;
  bookingRequested: (when: string) => string;
  bookingConfirmed: (when: string) => string;
  bookingCancelled: (when: string) => string;
}

/** DLT-template texts (only sent when a flag and a registered id allow it). */
export interface GuestSmsCopy {
  riderLink: (business: string, url: string) => string;
  bookingRequested: (business: string, when: string, url: string) => string;
  bookingConfirmed: (business: string, when: string, url: string) => string;
  bookingCancelled: (business: string, when: string) => string;
}

const quote = (s: string) => `“${s}”`;

// ───────────────────────────── English ─────────────────────────────

const enEmail: GuestEmailCopy = {
  orderPlaced: (c) => ({
    subject: `Order #${c.order} sent to ${c.business}`,
    preheader: `We’ll tell you when ${c.business} accepts it.`,
    heading: 'Your order is in',
    paragraphs: [
      `${c.business} has your order #${c.order}. We’ll tell you as soon as they accept it.`,
      'Your receipt opens from the link below whenever you need it, and it updates once you’ve paid.',
    ],
    actions: [
      { label: 'Track your order', url: c.trackUrl },
      { label: 'View receipt', url: c.receiptUrl },
    ],
  }),
  orderCancelled: (c) => ({
    subject: `Order #${c.order} was cancelled`,
    preheader: `${c.business} cancelled your order.`,
    heading: 'Your order was cancelled',
    paragraphs: [
      `${c.business} cancelled your order #${c.order}.`,
      ...(c.reason ? [`Their note: ${quote(c.reason)}`] : []),
      `If you paid online, ${c.business} refunds you. We’ll email you when the refund starts.`,
    ],
    actions: [{ label: 'See your order', url: c.trackUrl }],
  }),
  refundStarted: (c) => ({
    subject: `Refund of ${c.amount} started for order #${c.order}`,
    preheader: `${c.business} started your refund.`,
    heading: 'Your refund has started',
    paragraphs: [
      `${c.business} started a refund of ${c.amount} for order #${c.order}.`,
      'Banks usually take 5 to 7 working days to show it in your account.',
    ],
    actions: [{ label: 'See your order', url: c.trackUrl }],
  }),
  reviewReply: (c) => ({
    subject: `${c.business} replied to your review`,
    preheader: c.reply.slice(0, 90),
    heading: `${c.business} replied`,
    paragraphs: [quote(c.reply)],
    actions: [
      { label: 'See your review', url: c.reviewsUrl },
      { label: 'Stop emails about replies', url: c.manageUrl },
    ],
  }),
  bookingRequested: (c) => ({
    subject: `Table request sent to ${c.business}`,
    preheader: `${c.when}, ${c.partySize} ${c.partySize === 1 ? 'guest' : 'guests'}`,
    heading: 'Your table request is in',
    paragraphs: [
      `${c.business} has your request for ${c.when}, ${c.partySize} ${c.partySize === 1 ? 'guest' : 'guests'}.`,
      'We’ll email you when they confirm it.',
    ],
    actions: [{ label: 'See your booking', url: c.bookingUrl }],
  }),
  bookingConfirmed: (c) => ({
    subject: `Your table at ${c.business} is confirmed`,
    preheader: `${c.when}, ${c.partySize} ${c.partySize === 1 ? 'guest' : 'guests'}`,
    heading: 'Your table is confirmed',
    paragraphs: [
      `See you at ${c.business} on ${c.when}, ${c.partySize} ${c.partySize === 1 ? 'guest' : 'guests'}.`,
    ],
    actions: [{ label: 'See your booking', url: c.bookingUrl }],
  }),
  bookingCancelled: (c) => ({
    subject: `Your booking at ${c.business} was cancelled`,
    preheader: c.when,
    heading: 'Your booking was cancelled',
    paragraphs: [
      `Your booking at ${c.business} for ${c.when} was cancelled.`,
      ...(c.reason ? [`Their note: ${quote(c.reason)}`] : []),
    ],
    actions: [{ label: 'See your booking', url: c.bookingUrl }],
  }),
  because: (business) =>
    `You’re getting this because you ordered from or booked with ${business}.`,
};

const enPush: GuestPushCopy = {
  orderAccepted: (o, d) =>
    d
      ? `Order #${o} accepted. We’ll tell you when it’s on its way.`
      : `Order #${o} accepted. We’ll tell you when it’s ready.`,
  orderReady: (o) => `Order #${o} is ready to collect.`,
  outForDelivery: (o) => `Order #${o} is on its way.`,
  delivered: (o) => `Order #${o} was delivered. Enjoy!`,
  cancelled: (o) => `Order #${o} was cancelled.`,
  refundStarted: (o) => `Your refund for order #${o} has started.`,
  reviewReply: (b) => `${b} replied to your review.`,
  bookingRequested: (w) => `Table request sent for ${w}.`,
  bookingConfirmed: (w) => `Your table for ${w} is confirmed.`,
  bookingCancelled: (w) => `Your booking for ${w} was cancelled.`,
};

const enSms: GuestSmsCopy = {
  riderLink: (b, u) => `${b}: your delivery link ${u}`,
  bookingRequested: (b, w, u) => `${b}: table request for ${w} received. ${u}`,
  bookingConfirmed: (b, w, u) => `${b}: your table for ${w} is confirmed. ${u}`,
  bookingCancelled: (b, w) => `${b}: your booking for ${w} was cancelled.`,
};

// ───────────────────────────── हिन्दी ─────────────────────────────

const hiEmail: GuestEmailCopy = {
  orderPlaced: (c) => ({
    subject: `ऑर्डर #${c.order} ${c.business} को भेजा गया`,
    preheader: `${c.business} के स्वीकार करते ही हम आपको बताएँगे।`,
    heading: 'आपका ऑर्डर मिल गया',
    paragraphs: [
      `${c.business} के पास आपका ऑर्डर #${c.order} है। स्वीकार होते ही हम आपको बताएँगे।`,
      'नीचे दिए लिंक से आपकी रसीद कभी भी खुल जाएगी, और भुगतान के बाद यह अपडेट हो जाती है।',
    ],
    actions: [
      { label: 'ऑर्डर ट्रैक करें', url: c.trackUrl },
      { label: 'रसीद देखें', url: c.receiptUrl },
    ],
  }),
  orderCancelled: (c) => ({
    subject: `ऑर्डर #${c.order} रद्द हो गया`,
    preheader: `${c.business} ने आपका ऑर्डर रद्द किया।`,
    heading: 'आपका ऑर्डर रद्द हो गया',
    paragraphs: [
      `${c.business} ने आपका ऑर्डर #${c.order} रद्द कर दिया।`,
      ...(c.reason ? [`उनका संदेश: ${quote(c.reason)}`] : []),
      `अगर आपने ऑनलाइन भुगतान किया था, तो ${c.business} आपको रिफ़ंड देगा। रिफ़ंड शुरू होने पर हम ईमेल करेंगे।`,
    ],
    actions: [{ label: 'अपना ऑर्डर देखें', url: c.trackUrl }],
  }),
  refundStarted: (c) => ({
    subject: `ऑर्डर #${c.order} के लिए ${c.amount} का रिफ़ंड शुरू`,
    preheader: `${c.business} ने आपका रिफ़ंड शुरू किया।`,
    heading: 'आपका रिफ़ंड शुरू हो गया',
    paragraphs: [
      `${c.business} ने ऑर्डर #${c.order} के लिए ${c.amount} का रिफ़ंड शुरू किया है।`,
      'बैंक आमतौर पर इसे खाते में दिखाने में 5 से 7 कामकाजी दिन लेते हैं।',
    ],
    actions: [{ label: 'अपना ऑर्डर देखें', url: c.trackUrl }],
  }),
  reviewReply: (c) => ({
    subject: `${c.business} ने आपके रिव्यू का जवाब दिया`,
    preheader: c.reply.slice(0, 90),
    heading: `${c.business} का जवाब`,
    paragraphs: [quote(c.reply)],
    actions: [
      { label: 'अपना रिव्यू देखें', url: c.reviewsUrl },
      { label: 'जवाबों के ईमेल बंद करें', url: c.manageUrl },
    ],
  }),
  bookingRequested: (c) => ({
    subject: `${c.business} को टेबल का अनुरोध भेजा गया`,
    preheader: `${c.when}, ${c.partySize} लोग`,
    heading: 'आपका टेबल अनुरोध मिल गया',
    paragraphs: [
      `${c.business} के पास ${c.when}, ${c.partySize} लोगों के लिए आपका अनुरोध है।`,
      'पुष्टि होने पर हम आपको ईमेल करेंगे।',
    ],
    actions: [{ label: 'अपनी बुकिंग देखें', url: c.bookingUrl }],
  }),
  bookingConfirmed: (c) => ({
    subject: `${c.business} में आपकी टेबल पक्की है`,
    preheader: `${c.when}, ${c.partySize} लोग`,
    heading: 'आपकी टेबल पक्की है',
    paragraphs: [
      `${c.when} को ${c.business} में मिलते हैं, ${c.partySize} लोग।`,
    ],
    actions: [{ label: 'अपनी बुकिंग देखें', url: c.bookingUrl }],
  }),
  bookingCancelled: (c) => ({
    subject: `${c.business} में आपकी बुकिंग रद्द हो गई`,
    preheader: c.when,
    heading: 'आपकी बुकिंग रद्द हो गई',
    paragraphs: [
      `${c.when} के लिए ${c.business} में आपकी बुकिंग रद्द हो गई।`,
      ...(c.reason ? [`उनका संदेश: ${quote(c.reason)}`] : []),
    ],
    actions: [{ label: 'अपनी बुकिंग देखें', url: c.bookingUrl }],
  }),
  because: (business) =>
    `आपको यह इसलिए मिला क्योंकि आपने ${business} से ऑर्डर या बुकिंग की थी।`,
};

const hiPush: GuestPushCopy = {
  orderAccepted: (o, d) =>
    d
      ? `ऑर्डर #${o} स्वीकार हो गया। निकलते ही हम बताएँगे।`
      : `ऑर्डर #${o} स्वीकार हो गया। तैयार होते ही हम बताएँगे।`,
  orderReady: (o) => `ऑर्डर #${o} लेने के लिए तैयार है।`,
  outForDelivery: (o) => `ऑर्डर #${o} रास्ते में है।`,
  delivered: (o) => `ऑर्डर #${o} डिलीवर हो गया। आनंद लें!`,
  cancelled: (o) => `ऑर्डर #${o} रद्द हो गया।`,
  refundStarted: (o) => `ऑर्डर #${o} का रिफ़ंड शुरू हो गया है।`,
  reviewReply: (b) => `${b} ने आपके रिव्यू का जवाब दिया।`,
  bookingRequested: (w) => `${w} के लिए टेबल का अनुरोध भेजा गया।`,
  bookingConfirmed: (w) => `${w} के लिए आपकी टेबल पक्की है।`,
  bookingCancelled: (w) => `${w} की आपकी बुकिंग रद्द हो गई।`,
};

const hiSms: GuestSmsCopy = {
  riderLink: (b, u) => `${b}: आपका डिलीवरी लिंक ${u}`,
  bookingRequested: (b, w, u) => `${b}: ${w} के लिए टेबल अनुरोध मिला। ${u}`,
  bookingConfirmed: (b, w, u) => `${b}: ${w} के लिए टेबल पक्की। ${u}`,
  bookingCancelled: (b, w) => `${b}: ${w} की बुकिंग रद्द हुई।`,
};

// ───────────────────────────── मराठी ─────────────────────────────

const mrEmail: GuestEmailCopy = {
  orderPlaced: (c) => ({
    subject: `ऑर्डर #${c.order} ${c.business} ला पाठवली`,
    preheader: `${c.business} ने स्वीकारताच आम्ही तुम्हाला कळवू.`,
    heading: 'तुमची ऑर्डर मिळाली',
    paragraphs: [
      `${c.business} कडे तुमची ऑर्डर #${c.order} आहे. स्वीकारताच आम्ही तुम्हाला कळवू.`,
      'खालील लिंकवरून तुमची पावती कधीही उघडता येईल, आणि पैसे भरल्यावर ती अपडेट होते.',
    ],
    actions: [
      { label: 'ऑर्डर ट्रॅक करा', url: c.trackUrl },
      { label: 'पावती पहा', url: c.receiptUrl },
    ],
  }),
  orderCancelled: (c) => ({
    subject: `ऑर्डर #${c.order} रद्द झाली`,
    preheader: `${c.business} ने तुमची ऑर्डर रद्द केली.`,
    heading: 'तुमची ऑर्डर रद्द झाली',
    paragraphs: [
      `${c.business} ने तुमची ऑर्डर #${c.order} रद्द केली.`,
      ...(c.reason ? [`त्यांचा संदेश: ${quote(c.reason)}`] : []),
      `तुम्ही ऑनलाइन पैसे भरले असल्यास ${c.business} परतावा देईल. परतावा सुरू झाल्यावर आम्ही ईमेल करू.`,
    ],
    actions: [{ label: 'तुमची ऑर्डर पहा', url: c.trackUrl }],
  }),
  refundStarted: (c) => ({
    subject: `ऑर्डर #${c.order} साठी ${c.amount} चा परतावा सुरू`,
    preheader: `${c.business} ने तुमचा परतावा सुरू केला.`,
    heading: 'तुमचा परतावा सुरू झाला',
    paragraphs: [
      `${c.business} ने ऑर्डर #${c.order} साठी ${c.amount} चा परतावा सुरू केला आहे.`,
      'बँक साधारणपणे तो खात्यात दाखवायला 5 ते 7 कामकाजाचे दिवस घेते.',
    ],
    actions: [{ label: 'तुमची ऑर्डर पहा', url: c.trackUrl }],
  }),
  reviewReply: (c) => ({
    subject: `${c.business} ने तुमच्या रिव्ह्यूला उत्तर दिले`,
    preheader: c.reply.slice(0, 90),
    heading: `${c.business} चे उत्तर`,
    paragraphs: [quote(c.reply)],
    actions: [
      { label: 'तुमचा रिव्ह्यू पहा', url: c.reviewsUrl },
      { label: 'उत्तरांचे ईमेल बंद करा', url: c.manageUrl },
    ],
  }),
  bookingRequested: (c) => ({
    subject: `${c.business} ला टेबलची विनंती पाठवली`,
    preheader: `${c.when}, ${c.partySize} जण`,
    heading: 'तुमची टेबल विनंती मिळाली',
    paragraphs: [
      `${c.business} कडे ${c.when}, ${c.partySize} जणांसाठी तुमची विनंती आहे.`,
      'पुष्टी झाल्यावर आम्ही तुम्हाला ईमेल करू.',
    ],
    actions: [{ label: 'तुमचे बुकिंग पहा', url: c.bookingUrl }],
  }),
  bookingConfirmed: (c) => ({
    subject: `${c.business} मधील तुमचे टेबल निश्चित`,
    preheader: `${c.when}, ${c.partySize} जण`,
    heading: 'तुमचे टेबल निश्चित झाले',
    paragraphs: [`${c.when} ला ${c.business} मध्ये भेटू, ${c.partySize} जण.`],
    actions: [{ label: 'तुमचे बुकिंग पहा', url: c.bookingUrl }],
  }),
  bookingCancelled: (c) => ({
    subject: `${c.business} मधील तुमचे बुकिंग रद्द झाले`,
    preheader: c.when,
    heading: 'तुमचे बुकिंग रद्द झाले',
    paragraphs: [
      `${c.when} चे ${c.business} मधील तुमचे बुकिंग रद्द झाले.`,
      ...(c.reason ? [`त्यांचा संदेश: ${quote(c.reason)}`] : []),
    ],
    actions: [{ label: 'तुमचे बुकिंग पहा', url: c.bookingUrl }],
  }),
  because: (business) =>
    `तुम्ही ${business} कडे ऑर्डर किंवा बुकिंग केल्यामुळे तुम्हाला हे मिळाले.`,
};

const mrPush: GuestPushCopy = {
  orderAccepted: (o, d) =>
    d
      ? `ऑर्डर #${o} स्वीकारली. निघताच आम्ही कळवू.`
      : `ऑर्डर #${o} स्वीकारली. तयार होताच आम्ही कळवू.`,
  orderReady: (o) => `ऑर्डर #${o} घेण्यासाठी तयार आहे.`,
  outForDelivery: (o) => `ऑर्डर #${o} वाटेत आहे.`,
  delivered: (o) => `ऑर्डर #${o} पोहोचली. आनंद घ्या!`,
  cancelled: (o) => `ऑर्डर #${o} रद्द झाली.`,
  refundStarted: (o) => `ऑर्डर #${o} चा परतावा सुरू झाला आहे.`,
  reviewReply: (b) => `${b} ने तुमच्या रिव्ह्यूला उत्तर दिले.`,
  bookingRequested: (w) => `${w} साठी टेबलची विनंती पाठवली.`,
  bookingConfirmed: (w) => `${w} साठी तुमचे टेबल निश्चित आहे.`,
  bookingCancelled: (w) => `${w} चे तुमचे बुकिंग रद्द झाले.`,
};

const mrSms: GuestSmsCopy = {
  riderLink: (b, u) => `${b}: तुमची डिलिव्हरी लिंक ${u}`,
  bookingRequested: (b, w, u) => `${b}: ${w} साठी टेबल विनंती मिळाली. ${u}`,
  bookingConfirmed: (b, w, u) => `${b}: ${w} साठी टेबल निश्चित. ${u}`,
  bookingCancelled: (b, w) => `${b}: ${w} चे बुकिंग रद्द झाले.`,
};

export const GUEST_EMAIL_COPY: Readonly<Record<ServerLocale, GuestEmailCopy>> =
  {
    en: enEmail,
    hi: hiEmail,
    mr: mrEmail,
  };
export const GUEST_PUSH_COPY: Readonly<Record<ServerLocale, GuestPushCopy>> = {
  en: enPush,
  hi: hiPush,
  mr: mrPush,
};
export const GUEST_SMS_COPY: Readonly<Record<ServerLocale, GuestSmsCopy>> = {
  en: enSms,
  hi: hiSms,
  mr: mrSms,
};

export const guestEmailCopy = (l: ServerLocale) => pick(GUEST_EMAIL_COPY, l);
export const guestPushCopy = (l: ServerLocale) => pick(GUEST_PUSH_COPY, l);
export const guestSmsCopy = (l: ServerLocale) => pick(GUEST_SMS_COPY, l);

/** The push body for an event (booking events take `when`). */
export function guestPushBody(
  event: GuestPushEvent,
  locale: ServerLocale,
  c: { order?: string; delivery?: boolean; business: string; when?: string },
): string {
  const t = guestPushCopy(locale);
  const o = c.order ?? '';
  switch (event) {
    case 'order_accepted':
      return t.orderAccepted(o, !!c.delivery);
    case 'order_ready':
      return t.orderReady(o);
    case 'order_out_for_delivery':
      return t.outForDelivery(o);
    case 'order_delivered':
      return t.delivered(o);
    case 'order_cancelled':
      return t.cancelled(o);
    case 'refund_started':
      return t.refundStarted(o);
    case 'review_reply':
      return t.reviewReply(c.business);
    case 'booking_requested':
      return t.bookingRequested(c.when ?? '');
    case 'booking_confirmed':
      return t.bookingConfirmed(c.when ?? '');
    case 'booking_cancelled':
      return t.bookingCancelled(c.when ?? '');
  }
}

/** Every email message has copy in every language (the spec walks this). */
export const GUEST_EMAIL_KEYS: Readonly<
  Record<GuestEmailMessage, keyof GuestEmailCopy>
> = {
  order_placed: 'orderPlaced',
  order_cancelled: 'orderCancelled',
  refund_started: 'refundStarted',
  review_reply: 'reviewReply',
  booking_requested: 'bookingRequested',
  booking_confirmed: 'bookingConfirmed',
  booking_cancelled: 'bookingCancelled',
};

/**
 * A booking's slot as guests read it ("Fri, 24 Oct, 8:00 pm"): the outlet's
 * time zone, the guest's language, Western digits (CX11).
 */
export function bookingWhen(
  startsAt: Date,
  timeZone: string,
  locale: ServerLocale,
): string {
  try {
    return new Intl.DateTimeFormat(dateLocaleOf(locale), {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZone,
    }).format(startsAt);
  } catch {
    return startsAt.toISOString();
  }
}
