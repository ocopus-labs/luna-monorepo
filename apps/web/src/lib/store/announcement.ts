import type { StorefrontTextTranslations } from '@ocopus/domain/browser';
import type { LunaLocale } from '@ocopus/i18n';
/** The announcement's flash-free dismissal (GC2, plan §4.12): a cookie the server reads. */

/** The dismissed-announcement cookie, one per business (the id is a hash of its text). */
export function announcementCookieName(slug: string): string {
  return `sf_ann_${slug
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, 64)}`;
}

/** Whether the server should leave the announcement out (dismissed on this device). */
export function announcementDismissed(
  announcement: { id: string } | null | undefined,
  cookie: string | undefined,
): boolean {
  return !!announcement && !!announcement.id && cookie === announcement.id;
}

/**
 * Owner-written guest page text in the guest's language (i18n PR 4): the
 * owner's own translation when they wrote one, else the text as written.
 */
export function ownerText(
  text: string,
  translations: StorefrontTextTranslations | undefined,
  locale: LunaLocale,
): string {
  return (locale !== 'en' ? translations?.[locale] : undefined) || text;
}
