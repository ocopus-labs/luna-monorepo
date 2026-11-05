import type { NoticeCopy } from 'src/lib/i18n/email-copy';
import { pick, type ServerLocale } from 'src/lib/i18n/locale';

/**
 * RX-69: the dues reminder, per language (the business's default guest
 * language). Typed per locale, so a missing Hindi or Marathi text is a
 * compile error. First drafts for native-speaker review (packages/i18n
 * README). Only the business name, what is owed and the statement link:
 * never the bills, items or the customer's contact details. The owed amount
 * comes formatted (`₹1,250.00`, en-IN digits in every language).
 */
export interface DuesReminderParams {
  business: string;
  /** What the customer owes, formatted. */
  amount: string;
  /** What of it is past due, formatted. */
  overdue: string;
  /** The statement link, or a placeholder in a preview. */
  url: string;
  /** The day the link stops opening (`5 Dec 2026`). */
  expires: string;
}

export interface DuesReminderCopy {
  /** The DLT SMS / WhatsApp body. */
  sms: (p: DuesReminderParams) => string;
  email: (p: DuesReminderParams) => NoticeCopy;
  /** The line under the email: why they got it. */
  because: (business: string) => string;
}

const en: DuesReminderCopy = {
  sms: (p) =>
    `${p.business}: ${p.amount} is due on your account. See your bills and pay: ${p.url}`,
  email: (p) => ({
    subject: `${p.business}: ${p.amount} due on your account`,
    preheader: `${p.overdue} of it is past due.`,
    heading: 'A reminder about your account',
    paragraphs: [
      `You owe ${p.business} ${p.amount} on account, and ${p.overdue} of it is past its due date.`,
      `Your statement lists the open bills. The link works until ${p.expires}.`,
      'If you have paid already, thank you: please ignore this message.',
    ],
    actions: [{ label: 'See your statement', url: p.url }],
  }),
  because: (b) => `You’re getting this because you buy on account from ${b}.`,
};

const hi: DuesReminderCopy = {
  sms: (p) =>
    `${p.business}: आपके खाते पर ${p.amount} बकाया है। बिल देखें और भुगतान करें: ${p.url}`,
  email: (p) => ({
    subject: `${p.business}: आपके खाते पर ${p.amount} बकाया`,
    preheader: `इसमें से ${p.overdue} की तारीख निकल चुकी है।`,
    heading: 'आपके खाते की याद दिलाना',
    paragraphs: [
      `आपके खाते पर ${p.business} का ${p.amount} बकाया है, और इसमें से ${p.overdue} की देय तारीख निकल चुकी है।`,
      `आपके स्टेटमेंट में खुले बिल हैं। यह लिंक ${p.expires} तक चलेगा।`,
      'अगर आप भुगतान कर चुके हैं तो धन्यवाद, इस संदेश को अनदेखा करें।',
    ],
    actions: [{ label: 'अपना स्टेटमेंट देखें', url: p.url }],
  }),
  because: (b) =>
    `आपको यह इसलिए मिला क्योंकि आप ${b} से उधार (खाते पर) खरीदते हैं।`,
};

const mr: DuesReminderCopy = {
  sms: (p) =>
    `${p.business}: तुमच्या खात्यावर ${p.amount} बाकी आहे. बिले पाहा आणि पैसे भरा: ${p.url}`,
  email: (p) => ({
    subject: `${p.business}: तुमच्या खात्यावर ${p.amount} बाकी`,
    preheader: `यापैकी ${p.overdue} ची मुदत संपली आहे.`,
    heading: 'तुमच्या खात्याची आठवण',
    paragraphs: [
      `तुमच्या खात्यावर ${p.business} चे ${p.amount} बाकी आहेत, आणि यापैकी ${p.overdue} ची देय तारीख उलटली आहे.`,
      `तुमच्या स्टेटमेंटमध्ये उघडी बिले आहेत. ही लिंक ${p.expires} पर्यंत चालेल.`,
      'तुम्ही आधीच पैसे भरले असतील तर धन्यवाद, हा संदेश दुर्लक्षित करा.',
    ],
    actions: [{ label: 'तुमचे स्टेटमेंट पाहा', url: p.url }],
  }),
  because: (b) =>
    `तुम्हाला हे मिळाले कारण तुम्ही ${b} कडून उधारीवर (खात्यावर) खरेदी करता.`,
};

export const DUES_REMINDER_COPY: Readonly<
  Record<ServerLocale, DuesReminderCopy>
> = { en, hi, mr };

export const duesReminderCopy = (l: ServerLocale) =>
  pick(DUES_REMINDER_COPY, l);

/** `₹1,250.00` (en-IN digits in every language). */
export function formatDuesAmount(amount: string, currency: string): string {
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
    }).format(Number(amount));
  } catch {
    return `${currency} ${Number(amount).toFixed(2)}`;
  }
}

/** `5 Dec 2026` on the business clock. */
export function formatDuesDate(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone,
  }).format(d);
}
