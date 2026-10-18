import type { SocialPlatform } from '@ocopus/domain/browser';
import type { BrandIconName } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';

/** The mark drawn for each social platform (monochrome, `currentColor`). */
export const SOCIAL_ICON: Readonly<Record<SocialPlatform, BrandIconName>> = {
  instagram: 'instagram',
  facebook: 'facebook',
  whatsapp: 'whatsapp',
  googleReviews: 'google',
  x: 'x',
  youtube: 'youtube',
};

/** The platform's name as guests read it (brand names stay as they are). */
export function socialName(platform: SocialPlatform): string {
  switch (platform) {
    case 'instagram':
      return 'Instagram';
    case 'facebook':
      return 'Facebook';
    case 'whatsapp':
      return 'WhatsApp';
    case 'googleReviews':
      return m.store_social_google_reviews();
    case 'x':
      return 'X';
    case 'youtube':
      return 'YouTube';
  }
}

/** Every link off a guest page: new tab, no referrer, no endorsement (plan §7.1, §8). */
export const EXTERNAL_REL = 'noopener noreferrer nofollow ugc';
