import type { ServerLocale } from './locale';

/**
 * SMS length (i18n PR 5). Providers bill per segment: GSM-7 text fits 160
 * characters in one SMS (153 per part when split); anything outside GSM-7
 * (Devanagari, an emoji, curly quotes) is sent as UCS-2: 70 in one, 67 per
 * part. Hindi and Marathi are always UCS-2, so keep their copy short.
 */

// GSM 03.38 basic set plus the extension table (each extension char costs 2).
const GSM_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€\f';

export interface SmsLength {
  encoding: 'gsm7' | 'ucs2';
  /** Code units as the network counts them (septets or UTF-16 units). */
  units: number;
  segments: number;
}

export function smsLength(text: string): SmsLength {
  let septets = 0;
  let gsm = true;
  for (const ch of text) {
    if (GSM_BASIC.includes(ch)) septets += 1;
    else if (GSM_EXT.includes(ch)) septets += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) {
    return {
      encoding: 'gsm7',
      units: septets,
      segments: septets <= 160 ? 1 : Math.ceil(septets / 153),
    };
  }
  const units = text.length; // UTF-16 code units (an emoji counts 2)
  return {
    encoding: 'ucs2',
    units,
    segments: units <= 70 ? 1 : Math.ceil(units / 67),
  };
}

/** The guest OTP SMS (customer sign-in), short enough for one UCS-2 SMS. */
export const OTP_SMS_COPY: Readonly<
  Record<ServerLocale, (code: string) => string>
> = {
  en: (code) => `Your verification code is ${code}`,
  hi: (code) => `आपका वेरिफ़िकेशन कोड ${code} है`,
  mr: (code) => `तुमचा व्हेरिफिकेशन कोड ${code} आहे`,
};
