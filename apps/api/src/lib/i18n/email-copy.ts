import type { ServerLocale } from './locale';

/**
 * Words of the emails Luna sends to staff and guests, per recipient
 * language (i18n PR 5). Typed per locale, so a missing Hindi or Marathi
 * text is a compile error. First drafts for native-speaker review.
 *
 * Not here on purpose (they stay English): the emailed receipt (a bill:
 * English, decision D1, like the printed one), platform billing notices and
 * invoices (Luna's tax documents to the owner; plan R6; the pricing v3
 * grant notices, `grantNotice`, are translated), privacy-request,
 * retention, breach and sub-processor notices (legal text that needs a
 * professional translator first), and campaign emails (the owner's own
 * words).
 */

/** Better Auth's email OTP kinds. */
export type OtpEmailType =
  'sign-in' | 'email-verification' | 'forget-password' | 'change-email';

/** A notice email: heading, paragraphs, one or more buttons. */
export interface NoticeCopy {
  subject: string;
  preheader: string;
  heading: string;
  paragraphs: string[];
  actions: { label: string; url: string }[];
}

export interface EmailCopy {
  /** The footer line: "Luna by Ocopus Labs · © 2026 Ocopus Labs. All rights reserved." */
  footer: (app: string, company: string, year: number) => string;
  otp: (type: OtpEmailType, otp: string, app: string) => NoticeCopy;
  welcome: (p: {
    app: string;
    name: string;
    dashboardUrl: string;
  }) => NoticeCopy;
  invite: (p: {
    business: string;
    inviter: string;
    role: string;
    days: number;
    note: string | null;
    url: string;
  }) => NoticeCopy;
  /**
   * TAX-3: B2B invoices without an IRN, near or past the IRP's 30-day
   * reporting limit. Counts and dates only: no buyer, GSTIN or amount.
   */
  einvoiceDeadline: (p: {
    business: string;
    warn: number;
    expired: number;
    /** The earliest last day of the `warn` ones, already formatted. */
    lastDay: string | null;
    deadlineDays: number;
    url: string;
  }) => NoticeCopy;
  exportReady: (p: {
    name: string | null;
    hours: number;
    until: string;
    url: string;
  }) => NoticeCopy;
  /** Role names in an invitation. */
  roles: Record<string, string>;
  /** Fallback names when a business or person has none. */
  aBusiness: string;
  aTeamAdmin: string;
  summary: {
    lede: (day: string, quiet: boolean) => string;
    figuresNote: string;
    figuresNoteText: string;
    open: string;
    stop: string;
    because: (business: string) => string;
    fallbackPlan: string;
    fallbackFailed: string;
  };
  /**
   * Pricing v3 P3: a grandfather or comp grant starting (`start`), ending
   * in 30 or 7 days, or ended (`t0`). `what` is the joined feature names or
   * the plan name (`tier`).
   */
  grantNotice: (p: {
    app: string;
    business: string;
    stage: GrantNoticeStage;
    what: string;
    tier: boolean;
    until: string;
    url: string;
  }) => NoticeCopy;
  /** The features a grandfather grant can name, in this language. */
  grantFeatures: Record<string, string>;
  /** "A, B and C". */
  list: (items: string[]) => string;
}

/** When a grant notice goes out (see `GrantNoticeService`). */
export type GrantNoticeStage = 'start' | 't30' | 't7' | 't0';

const joinList = (and: string) => (items: string[]) =>
  items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} ${and} ${items[items.length - 1]}`;

const en: EmailCopy = {
  footer: (app, company, year) =>
    `${app} by ${company} · © ${year} ${company}. All rights reserved.`,
  otp: (type, otp, app) => {
    const subject =
      type === 'sign-in'
        ? 'Your Sign-In OTP'
        : type === 'email-verification'
          ? 'Verify Your Email'
          : type === 'change-email'
            ? 'Confirm Your New Email'
            : 'Password Reset OTP';
    return {
      subject,
      preheader: `Your ${app} code is ${otp}`,
      heading: subject,
      paragraphs: [
        `Your OTP is: ${otp}`,
        'This OTP will expire in 5 minutes.',
        "If you didn't ask for it, you can ignore this email.",
      ],
      actions: [],
    };
  },
  welcome: ({ app, name, dashboardUrl }) => ({
    subject: `Welcome to ${app}`,
    preheader: `Welcome to ${app}, ${name}! Let's get started.`,
    heading: `Welcome to ${app}!`,
    paragraphs: [
      `Hi ${name}, your account is ready.`,
      'Next: create your business, add your menu and start taking orders.',
    ],
    actions: [{ label: 'Go to Dashboard', url: dashboardUrl }],
  }),
  invite: ({ business, inviter, role, days, note, url }) => ({
    subject: `Join ${business}`,
    preheader: `${inviter} invited you to join ${business}`,
    heading: `Join ${business}`,
    paragraphs: [
      `${inviter} invited you to join ${business} as ${role}. The link works for ${days} days.`,
      ...(note ? [`"${note}"`] : []),
    ],
    actions: [{ label: 'Accept invitation', url }],
  }),
  einvoiceDeadline: ({
    business,
    warn,
    expired,
    lastDay,
    deadlineDays,
    url,
  }) => ({
    subject: `${business}: B2B invoices need an IRN`,
    preheader:
      warn > 0 && lastDay
        ? `Report them on the e-invoice portal by ${lastDay}.`
        : 'Some are past the reporting limit.',
    heading: 'B2B invoices need an IRN',
    paragraphs: [
      ...(warn > 0
        ? [
            `${warn} B2B ${warn === 1 ? 'invoice of' : 'invoices of'} ${business} ${warn === 1 ? 'has' : 'have'} no IRN yet. The e-invoice portal refuses an invoice more than ${deadlineDays} days after its date${lastDay ? `; the first one can be reported until ${lastDay}` : ''}.`,
          ]
        : []),
      ...(expired > 0
        ? [
            `${expired} ${expired === 1 ? 'invoice is' : 'invoices are'} already past the ${deadlineDays}-day limit. Talk to your accountant about how to correct them.`,
          ]
        : []),
      'Once you have the IRN from the portal, record it on Finance › GST so this alert stops.',
    ],
    actions: [{ label: 'Open GST', url }],
  }),
  exportReady: ({ name, hours, until, url }) => ({
    subject: 'Your data export is ready',
    preheader: `The download link works for ${hours} hours.`,
    heading: 'Your data export is ready',
    paragraphs: [
      `Hi ${name || 'there'}, here is the copy of your account data you asked for: a ZIP with one JSON file and a spreadsheet (CSV) for each list.`,
      `The link works for ${hours} hours, until ${until}, and only when you are signed in to this account. After that the file is deleted and you can ask for a new one.`,
      "If you didn't ask for this, sign in and change your password, then tell us.",
    ],
    actions: [{ label: 'Download my data', url }],
  }),
  roles: {
    owner: 'Owner',
    manager: 'Manager',
    staff: 'Staff',
    accountant: 'Accountant',
  },
  aBusiness: 'a business',
  aTeamAdmin: 'A team admin',
  summary: {
    lede: (day, quiet) =>
      quiet ? `No sales recorded on ${day}.` : `How ${day} went.`,
    figuresNote:
      'Figures are for the business day, net of refunds, and match Analytics in the app.',
    figuresNoteText: 'Figures are for the business day, net of refunds.',
    open: 'Open dashboard',
    stop: 'Stop these emails',
    because: (b) =>
      `You get this because you receive the daily summary for ${b}.`,
    fallbackPlan:
      "WhatsApp summaries aren't on this business's plan, so this one came by email.",
    fallbackFailed:
      "We couldn't reach you on WhatsApp today, so this one came by email.",
  },
  grantNotice: ({ app, business, stage, what, tier, until, url }) => {
    const action = { label: 'Choose a plan', url };
    if (stage === 'start') {
      return tier
        ? {
            subject: `${business}: ${what} is free until ${until}`,
            preheader: `Every ${what} feature, on us, until ${until}.`,
            heading: `${what} is on us until ${until}`,
            paragraphs: [
              `Thanks for helping us build ${app}. ${business} has every ${what} feature free until ${until}.`,
              'Nothing to do now. We will remind you 30 days and 7 days before it ends.',
            ],
            actions: [{ label: 'See your plan', url }],
          }
        : {
            subject: `${business}: you keep ${what} until ${until}`,
            preheader: `Our plans changed. You keep what you use until ${until}.`,
            heading: `You keep ${what} until ${until}`,
            paragraphs: [
              `Our plans changed and ${what} is now part of a paid plan. ${business} already uses it, so it stays on free until ${until}.`,
              'Choose a plan any time to keep it after that. We will remind you 30 days and 7 days before.',
            ],
            actions: [action],
          };
    }
    if (stage === 't0') {
      return {
        subject: `${business}: ${what} has ended`,
        preheader: 'Choose a plan to turn it back on. Your data is kept.',
        heading: `${what} has ended`,
        paragraphs: [
          `The free period for ${what} at ${business} ended on ${until}.`,
          'Your data is kept and nothing is deleted. Choose a plan to turn it back on.',
        ],
        actions: [action],
      };
    }
    const days = stage === 't30' ? 30 : 7;
    return {
      subject: `${business}: ${what} ends on ${until}`,
      preheader: `${days} days left. Choose a plan to keep it.`,
      heading: `${what} ends on ${until}`,
      paragraphs: [
        `${business} has ${what} free until ${until}, ${days} days from now.`,
        'Choose a plan to keep it. If you do not, your data stays and nothing is deleted.',
      ],
      actions: [action],
    };
  },
  grantFeatures: {
    devices: 'all your paired devices',
    'online-ordering': 'online ordering',
    'online-bookings': 'online bookings',
    reviews: 'reviews',
    'guest-page-themes': 'guest page themes',
    attendance: 'attendance',
    'lan-hub': 'the outlet hub',
    'accounting-integrations': 'accounting integrations',
    'inventory-automation': 'inventory automation',
  },
  list: joinList('and'),
};

const hi: EmailCopy = {
  footer: (app, company, year) =>
    `${app} by ${company} · © ${year} ${company}. सर्वाधिकार सुरक्षित।`,
  otp: (type, otp, app) => {
    const subject =
      type === 'sign-in'
        ? 'आपका साइन-इन OTP'
        : type === 'email-verification'
          ? 'अपना ईमेल वेरिफ़ाई करें'
          : type === 'change-email'
            ? 'अपना नया ईमेल कन्फ़र्म करें'
            : 'पासवर्ड रीसेट OTP';
    return {
      subject,
      preheader: `आपका ${app} कोड ${otp} है`,
      heading: subject,
      paragraphs: [
        `आपका OTP है: ${otp}`,
        'यह OTP 5 मिनट में खत्म हो जाएगा।',
        'अगर आपने यह नहीं माँगा था, तो इस ईमेल को अनदेखा करें।',
      ],
      actions: [],
    };
  },
  welcome: ({ app, name, dashboardUrl }) => ({
    subject: `${app} में आपका स्वागत है`,
    preheader: `${app} में आपका स्वागत है, ${name}! चलिए शुरू करें।`,
    heading: `${app} में आपका स्वागत है!`,
    paragraphs: [
      `नमस्ते ${name}, आपका अकाउंट तैयार है।`,
      'आगे: अपना बिज़नेस बनाएँ, मेन्यू जोड़ें और ऑर्डर लेना शुरू करें।',
    ],
    actions: [{ label: 'डैशबोर्ड खोलें', url: dashboardUrl }],
  }),
  invite: ({ business, inviter, role, days, note, url }) => ({
    subject: `${business} से जुड़ें`,
    preheader: `${inviter} ने आपको ${business} से जुड़ने का न्योता दिया है`,
    heading: `${business} से जुड़ें`,
    paragraphs: [
      `${inviter} ने आपको ${business} में ${role} के रूप में जुड़ने का न्योता दिया है। यह लिंक ${days} दिन तक चलेगा।`,
      ...(note ? [`"${note}"`] : []),
    ],
    actions: [{ label: 'न्योता स्वीकार करें', url }],
  }),
  einvoiceDeadline: ({
    business,
    warn,
    expired,
    lastDay,
    deadlineDays,
    url,
  }) => ({
    subject: `${business}: B2B बिलों के लिए IRN चाहिए`,
    preheader:
      warn > 0 && lastDay
        ? `इन्हें ${lastDay} तक ई-इनवॉइस पोर्टल पर दर्ज करें।`
        : 'कुछ बिल रिपोर्ट करने की सीमा पार कर चुके हैं।',
    heading: 'B2B बिलों के लिए IRN चाहिए',
    paragraphs: [
      ...(warn > 0
        ? [
            `${business} के ${warn} B2B बिलों का अभी तक IRN नहीं है। ई-इनवॉइस पोर्टल बिल की तारीख से ${deadlineDays} दिन बाद उसे नहीं लेता${lastDay ? `; पहला बिल ${lastDay} तक दर्ज हो सकता है` : ''}।`,
          ]
        : []),
      ...(expired > 0
        ? [
            `${expired} बिल ${deadlineDays} दिन की सीमा पार कर चुके हैं। इन्हें ठीक करने के लिए अपने अकाउंटेंट से बात करें।`,
          ]
        : []),
      'पोर्टल से IRN मिलने के बाद उसे Finance › GST पर दर्ज करें, फिर यह सूचना बंद हो जाएगी।',
    ],
    actions: [{ label: 'GST खोलें', url }],
  }),
  exportReady: ({ name, hours, until, url }) => ({
    subject: 'आपका डेटा एक्सपोर्ट तैयार है',
    preheader: `डाउनलोड लिंक ${hours} घंटे तक चलेगा।`,
    heading: 'आपका डेटा एक्सपोर्ट तैयार है',
    paragraphs: [
      `नमस्ते${name ? ` ${name}` : ''}, यह आपके माँगे गए अकाउंट डेटा की कॉपी है: एक ZIP, जिसमें एक JSON फ़ाइल और हर सूची के लिए एक स्प्रेडशीट (CSV) है।`,
      `लिंक ${hours} घंटे, ${until} तक, और सिर्फ़ इसी अकाउंट में साइन इन होने पर चलेगा। उसके बाद फ़ाइल हटा दी जाएगी और आप नई माँग सकते हैं।`,
      'अगर आपने यह नहीं माँगा था, तो साइन इन करके अपना पासवर्ड बदलें और हमें बताएँ।',
    ],
    actions: [{ label: 'मेरा डेटा डाउनलोड करें', url }],
  }),
  roles: {
    owner: 'मालिक',
    manager: 'मैनेजर',
    staff: 'स्टाफ़',
    accountant: 'अकाउंटेंट',
  },
  aBusiness: 'एक बिज़नेस',
  aTeamAdmin: 'टीम के एक एडमिन',
  summary: {
    lede: (day, quiet) =>
      quiet ? `${day} को कोई बिक्री दर्ज नहीं हुई।` : `${day} का हाल।`,
    figuresNote:
      'आँकड़े बिज़नेस डे के हैं, रिफंड घटाकर, और ऐप के एनालिटिक्स से मेल खाते हैं।',
    figuresNoteText: 'आँकड़े बिज़नेस डे के हैं, रिफंड घटाकर।',
    open: 'डैशबोर्ड खोलें',
    stop: 'ये ईमेल बंद करें',
    because: (b) =>
      `आपको यह इसलिए मिला क्योंकि आप ${b} का रोज़ का सारांश पाते हैं।`,
    fallbackPlan:
      'इस बिज़नेस के प्लान में WhatsApp सारांश नहीं है, इसलिए यह ईमेल से आया।',
    fallbackFailed:
      'आज हम आप तक WhatsApp पर नहीं पहुँच सके, इसलिए यह ईमेल से आया।',
  },
  grantNotice: ({ app, business, stage, what, tier, until, url }) => {
    const action = { label: 'प्लान चुनें', url };
    if (stage === 'start') {
      return tier
        ? {
            subject: `${business}: ${what} ${until} तक फ़्री है`,
            preheader: `${what} की हर सुविधा ${until} तक हमारी ओर से।`,
            heading: `${what} ${until} तक हमारी ओर से`,
            paragraphs: [
              `${app} बनाने में मदद के लिए धन्यवाद। ${business} को ${what} की हर सुविधा ${until} तक फ़्री मिलेगी।`,
              'अभी कुछ करने की ज़रूरत नहीं। खत्म होने से 30 दिन और 7 दिन पहले हम याद दिलाएँगे।',
            ],
            actions: [{ label: 'अपना प्लान देखें', url }],
          }
        : {
            subject: `${business}: ${what} ${until} तक आपके पास रहेगा`,
            preheader: `हमारे प्लान बदले हैं। जो आप इस्तेमाल करते हैं वह ${until} तक चालू रहेगा।`,
            heading: `${what} ${until} तक चालू रहेगा`,
            paragraphs: [
              `हमारे प्लान बदले हैं और ${what} अब एक पेड प्लान का हिस्सा है। ${business} इसे पहले से इस्तेमाल करता है, इसलिए यह ${until} तक फ़्री चालू रहेगा।`,
              'उसके बाद भी रखने के लिए कभी भी प्लान चुनें। हम 30 दिन और 7 दिन पहले याद दिलाएँगे।',
            ],
            actions: [action],
          };
    }
    if (stage === 't0') {
      return {
        subject: `${business}: ${what} खत्म हो गया`,
        preheader:
          'इसे फिर चालू करने के लिए प्लान चुनें। आपका डेटा सुरक्षित है।',
        heading: `${what} खत्म हो गया`,
        paragraphs: [
          `${business} में ${what} की फ़्री अवधि ${until} को खत्म हो गई।`,
          'आपका डेटा रखा गया है, कुछ भी हटाया नहीं गया। इसे फिर चालू करने के लिए प्लान चुनें।',
        ],
        actions: [action],
      };
    }
    const days = stage === 't30' ? 30 : 7;
    return {
      subject: `${business}: ${what} ${until} को खत्म होगा`,
      preheader: `${days} दिन बाकी। इसे रखने के लिए प्लान चुनें।`,
      heading: `${what} ${until} को खत्म होगा`,
      paragraphs: [
        `${business} के पास ${what} ${until} तक फ़्री है, यानी ${days} दिन और।`,
        'इसे रखने के लिए प्लान चुनें। न चुनें तो भी आपका डेटा रहेगा, कुछ भी हटाया नहीं जाएगा।',
      ],
      actions: [action],
    };
  },
  grantFeatures: {
    devices: 'आपके सभी जुड़े डिवाइस',
    'online-ordering': 'ऑनलाइन ऑर्डरिंग',
    'online-bookings': 'ऑनलाइन बुकिंग',
    reviews: 'रिव्यू',
    'guest-page-themes': 'गेस्ट पेज थीम',
    attendance: 'हाज़िरी',
    'lan-hub': 'आउटलेट हब',
    'accounting-integrations': 'अकाउंटिंग इंटीग्रेशन',
    'inventory-automation': 'इन्वेंटरी ऑटोमेशन',
  },
  list: joinList('और'),
};

const mr: EmailCopy = {
  footer: (app, company, year) =>
    `${app} by ${company} · © ${year} ${company}. सर्व हक्क राखीव.`,
  otp: (type, otp, app) => {
    const subject =
      type === 'sign-in'
        ? 'तुमचा साइन-इन OTP'
        : type === 'email-verification'
          ? 'तुमचा ईमेल व्हेरिफाय करा'
          : type === 'change-email'
            ? 'तुमचा नवीन ईमेल कन्फर्म करा'
            : 'पासवर्ड रीसेट OTP';
    return {
      subject,
      preheader: `तुमचा ${app} कोड ${otp} आहे`,
      heading: subject,
      paragraphs: [
        `तुमचा OTP आहे: ${otp}`,
        'हा OTP 5 मिनिटांत संपेल.',
        'तुम्ही हा मागितला नसेल तर या ईमेलकडे दुर्लक्ष करा.',
      ],
      actions: [],
    };
  },
  welcome: ({ app, name, dashboardUrl }) => ({
    subject: `${app} मध्ये तुमचे स्वागत आहे`,
    preheader: `${app} मध्ये तुमचे स्वागत आहे, ${name}! चला सुरू करूया.`,
    heading: `${app} मध्ये तुमचे स्वागत आहे!`,
    paragraphs: [
      `नमस्कार ${name}, तुमचे अकाउंट तयार आहे.`,
      'पुढे: तुमचा बिझनेस तयार करा, मेनू जोडा आणि ऑर्डर घ्यायला सुरुवात करा.',
    ],
    actions: [{ label: 'डॅशबोर्ड उघडा', url: dashboardUrl }],
  }),
  invite: ({ business, inviter, role, days, note, url }) => ({
    subject: `${business} मध्ये सामील व्हा`,
    preheader: `${inviter} यांनी तुम्हाला ${business} मध्ये सामील होण्याचे आमंत्रण दिले आहे`,
    heading: `${business} मध्ये सामील व्हा`,
    paragraphs: [
      `${inviter} यांनी तुम्हाला ${business} मध्ये ${role} म्हणून सामील होण्याचे आमंत्रण दिले आहे. ही लिंक ${days} दिवस चालेल.`,
      ...(note ? [`"${note}"`] : []),
    ],
    actions: [{ label: 'आमंत्रण स्वीकारा', url }],
  }),
  einvoiceDeadline: ({
    business,
    warn,
    expired,
    lastDay,
    deadlineDays,
    url,
  }) => ({
    subject: `${business}: B2B बिलांसाठी IRN हवा`,
    preheader:
      warn > 0 && lastDay
        ? `ही बिले ${lastDay} पर्यंत ई-इनव्हॉइस पोर्टलवर नोंदवा.`
        : 'काही बिलांनी नोंदणीची मुदत ओलांडली आहे.',
    heading: 'B2B बिलांसाठी IRN हवा',
    paragraphs: [
      ...(warn > 0
        ? [
            `${business} च्या ${warn} B2B बिलांना अजून IRN नाही. ई-इनव्हॉइस पोर्टल बिलाच्या तारखेपासून ${deadlineDays} दिवसांनंतर ते स्वीकारत नाही${lastDay ? `; पहिले बिल ${lastDay} पर्यंत नोंदवता येईल` : ''}.`,
          ]
        : []),
      ...(expired > 0
        ? [
            `${expired} बिलांनी ${deadlineDays} दिवसांची मुदत ओलांडली आहे. ती दुरुस्त करण्यासाठी तुमच्या अकाउंटंटशी बोला.`,
          ]
        : []),
      'पोर्टलवरून IRN मिळाल्यावर तो Finance › GST वर नोंदवा, मग ही सूचना थांबेल.',
    ],
    actions: [{ label: 'GST उघडा', url }],
  }),
  exportReady: ({ name, hours, until, url }) => ({
    subject: 'तुमचा डेटा एक्सपोर्ट तयार आहे',
    preheader: `डाउनलोड लिंक ${hours} तास चालेल.`,
    heading: 'तुमचा डेटा एक्सपोर्ट तयार आहे',
    paragraphs: [
      `नमस्कार${name ? ` ${name}` : ''}, तुम्ही मागितलेल्या अकाउंट डेटाची ही प्रत आहे: एक ZIP, ज्यात एक JSON फाइल आणि प्रत्येक यादीसाठी एक स्प्रेडशीट (CSV) आहे.`,
      `लिंक ${hours} तास, ${until} पर्यंत, आणि फक्त याच अकाउंटमध्ये साइन इन असताना चालेल. त्यानंतर फाइल हटवली जाईल आणि तुम्ही नवीन मागू शकता.`,
      'तुम्ही हे मागितले नसेल तर साइन इन करून पासवर्ड बदला आणि आम्हाला कळवा.',
    ],
    actions: [{ label: 'माझा डेटा डाउनलोड करा', url }],
  }),
  roles: {
    owner: 'मालक',
    manager: 'मॅनेजर',
    staff: 'स्टाफ',
    accountant: 'अकाउंटंट',
  },
  aBusiness: 'एक बिझनेस',
  aTeamAdmin: 'टीमचे एक ॲडमिन',
  summary: {
    lede: (day, quiet) =>
      quiet ? `${day} रोजी कोणतीही विक्री नोंदली नाही.` : `${day} कसा गेला.`,
    figuresNote:
      'आकडे बिझनेस डेचे आहेत, रिफंड वजा करून, आणि ॲपमधील ॲनालिटिक्सशी जुळतात.',
    figuresNoteText: 'आकडे बिझनेस डेचे आहेत, रिफंड वजा करून.',
    open: 'डॅशबोर्ड उघडा',
    stop: 'हे ईमेल बंद करा',
    because: (b) => `तुम्हाला हे मिळाले कारण तुम्ही ${b} चा रोजचा सारांश घेता.`,
    fallbackPlan:
      'या बिझनेसच्या प्लॅनमध्ये WhatsApp सारांश नाही, म्हणून हा ईमेलने आला.',
    fallbackFailed:
      'आज आम्ही तुमच्यापर्यंत WhatsApp वर पोहोचू शकलो नाही, म्हणून हा ईमेलने आला.',
  },
  grantNotice: ({ app, business, stage, what, tier, until, url }) => {
    const action = { label: 'प्लॅन निवडा', url };
    if (stage === 'start') {
      return tier
        ? {
            subject: `${business}: ${what} ${until} पर्यंत मोफत`,
            preheader: `${what} ची प्रत्येक सुविधा ${until} पर्यंत आमच्याकडून.`,
            heading: `${what} ${until} पर्यंत आमच्याकडून`,
            paragraphs: [
              `${app} घडवण्यात मदत केल्याबद्दल धन्यवाद. ${business} ला ${what} ची प्रत्येक सुविधा ${until} पर्यंत मोफत मिळेल.`,
              'आता काहीही करायची गरज नाही. संपण्याच्या 30 दिवस आणि 7 दिवस आधी आम्ही आठवण करून देऊ.',
            ],
            actions: [{ label: 'तुमचा प्लॅन पाहा', url }],
          }
        : {
            subject: `${business}: ${what} ${until} पर्यंत तुमच्याकडे राहील`,
            preheader: `आमचे प्लॅन बदलले आहेत. तुम्ही वापरता ते ${until} पर्यंत चालू राहील.`,
            heading: `${what} ${until} पर्यंत चालू राहील`,
            paragraphs: [
              `आमचे प्लॅन बदलले आहेत आणि ${what} आता पेड प्लॅनचा भाग आहे. ${business} हे आधीपासून वापरतो, म्हणून ते ${until} पर्यंत मोफत चालू राहील.`,
              'त्यानंतरही ठेवण्यासाठी कधीही प्लॅन निवडा. आम्ही 30 दिवस आणि 7 दिवस आधी आठवण करून देऊ.',
            ],
            actions: [action],
          };
    }
    if (stage === 't0') {
      return {
        subject: `${business}: ${what} संपले`,
        preheader:
          'पुन्हा चालू करण्यासाठी प्लॅन निवडा. तुमचा डेटा सुरक्षित आहे.',
        heading: `${what} संपले`,
        paragraphs: [
          `${business} मधील ${what} चा मोफत कालावधी ${until} रोजी संपला.`,
          'तुमचा डेटा ठेवला आहे, काहीही हटवले नाही. पुन्हा चालू करण्यासाठी प्लॅन निवडा.',
        ],
        actions: [action],
      };
    }
    const days = stage === 't30' ? 30 : 7;
    return {
      subject: `${business}: ${what} ${until} रोजी संपेल`,
      preheader: `${days} दिवस बाकी. ठेवण्यासाठी प्लॅन निवडा.`,
      heading: `${what} ${until} रोजी संपेल`,
      paragraphs: [
        `${business} कडे ${what} ${until} पर्यंत मोफत आहे, म्हणजे आणखी ${days} दिवस.`,
        'ठेवण्यासाठी प्लॅन निवडा. नाही निवडले तरी तुमचा डेटा राहील, काहीही हटवले जाणार नाही.',
      ],
      actions: [action],
    };
  },
  grantFeatures: {
    devices: 'तुमची सर्व जोडलेली डिव्हाइस',
    'online-ordering': 'ऑनलाइन ऑर्डरिंग',
    'online-bookings': 'ऑनलाइन बुकिंग',
    reviews: 'रिव्ह्यू',
    'guest-page-themes': 'गेस्ट पेज थीम',
    attendance: 'हजेरी',
    'lan-hub': 'आउटलेट हब',
    'accounting-integrations': 'अकाउंटिंग इंटिग्रेशन',
    'inventory-automation': 'इन्व्हेंटरी ऑटोमेशन',
  },
  list: joinList('आणि'),
};

export const EMAIL_COPY: Readonly<Record<ServerLocale, EmailCopy>> = {
  en,
  hi,
  mr,
};
