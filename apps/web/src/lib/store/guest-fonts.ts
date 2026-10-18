import type { StorefrontFont } from '@ocopus/domain/browser';
import fraunces from '@fontsource-variable/fraunces/files/fraunces-latin-wght-normal.woff2?url';
import nunito from '@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2?url';
import outfit from '@fontsource-variable/outfit/files/outfit-latin-wght-normal.woff2?url';

/**
 * The guest heading fonts' files (GC2, plan §4.6): the same hashed assets
 * `guest-fonts.css` declares, so the preload is the request the face uses.
 */
const FONT_FILES = { serif: fraunces, rounded: nunito, geometric: outfit } as const;

/** The woff2 to preload for the chosen heading font, or null for the default. */
export function guestFontHref(font: StorefrontFont | undefined): string | null {
  return font && font !== 'default' ? FONT_FILES[font] : null;
}
