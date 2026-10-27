import type { NoticeCopy } from 'src/lib/i18n/email-copy';
import { pick, type ServerLocale } from 'src/lib/i18n/locale';

/**
 * RX-49: the "your alteration is ready" notice, per language (the one the
 * customer picked at the counter, else the business's default guest
 * language). Typed per locale, so a missing Hindi or Marathi text is a
 * compile error. First drafts for native-speaker review
 * (packages/i18n/README). Only the business name and the ticket number:
 * no amount, no garment, no measurements (a phone's lock screen is public).
 */
export interface AlterationNoticeCopy {
  /** The DLT SMS / WhatsApp body. */
  sms: (business: string, ticket: string) => string;
  email: (business: string, ticket: string) => NoticeCopy;
  /** The line under the email: why they got it. */
  because: (business: string) => string;
}

const en: AlterationNoticeCopy = {
  sms: (b, t) => `${b}: your alteration ${t} is ready to collect.`,
  email: (b, t) => ({
    subject: `Your alteration ${t} is ready`,
    preheader: `${b} has finished your alteration.`,
    heading: 'Your alteration is ready',
    paragraphs: [
      `${b} has finished your alteration ${t}. You can collect it whenever suits you.`,
      'Bring your ticket or tell the counter the ticket number.',
    ],
    actions: [],
  }),
  because: (b) =>
    `You’re getting this because you asked ${b} to tell you when your alteration is ready.`,
};

const hi: AlterationNoticeCopy = {
  sms: (b, t) => `${b}: आपका ऑल्टरेशन ${t} तैयार है, आकर ले जाएँ।`,
  email: (b, t) => ({
    subject: `आपका ऑल्टरेशन ${t} तैयार है`,
    preheader: `${b} ने आपका ऑल्टरेशन पूरा कर दिया है।`,
    heading: 'आपका ऑल्टरेशन तैयार है',
    paragraphs: [
      `${b} ने आपका ऑल्टरेशन ${t} पूरा कर दिया है। आप अपनी सुविधा से इसे ले जा सकते हैं।`,
      'अपनी टिकट साथ लाएँ या काउंटर पर टिकट नंबर बताएँ।',
    ],
    actions: [],
  }),
  because: (b) =>
    `आपको यह इसलिए मिला क्योंकि आपने ${b} से कहा था कि ऑल्टरेशन तैयार होने पर आपको बताया जाए।`,
};

const mr: AlterationNoticeCopy = {
  sms: (b, t) => `${b}: तुमचे ऑल्टरेशन ${t} तयार आहे, येऊन घेऊन जा.`,
  email: (b, t) => ({
    subject: `तुमचे ऑल्टरेशन ${t} तयार आहे`,
    preheader: `${b} ने तुमचे ऑल्टरेशन पूर्ण केले आहे.`,
    heading: 'तुमचे ऑल्टरेशन तयार आहे',
    paragraphs: [
      `${b} ने तुमचे ऑल्टरेशन ${t} पूर्ण केले आहे. तुमच्या सोयीने ते घेऊन जा.`,
      'तुमचे तिकीट सोबत आणा किंवा काउंटरवर तिकीट क्रमांक सांगा.',
    ],
    actions: [],
  }),
  because: (b) =>
    `तुम्हाला हे मिळाले कारण ऑल्टरेशन तयार झाल्यावर कळवावे असे तुम्ही ${b} ला सांगितले होते.`,
};

export const ALTERATION_NOTICE_COPY: Readonly<
  Record<ServerLocale, AlterationNoticeCopy>
> = { en, hi, mr };

export const alterationNoticeCopy = (l: ServerLocale) =>
  pick(ALTERATION_NOTICE_COPY, l);
