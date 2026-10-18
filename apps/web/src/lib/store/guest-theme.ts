import type { PublicStorefrontTheme } from '@ocopus/client-core';
import type { AccentModeTokens, AccentTokens, Oklch } from '@ocopus/domain/browser';

/**
 * The guest page theme on <html> (guest-customization-plan §7.1, GC2): the
 * owner's accent as private custom properties (`styles.css` maps them onto
 * the tokens in light and dark), a forced light/dark mode and the heading
 * font. The server writes it into the first response (`hooks.server.ts`), so
 * nothing flashes; client navigations keep it in step (`syncGuestRoot`, which
 * the root layout imports lazily, only when a page has a theme to put on or
 * take off, so other pages never load this module).
 *
 * Every CSS value is formatted here from clamped numbers: no owner text ever
 * reaches a style attribute.
 */

/** What a guest page asks <html> to wear; null/undefined = nothing extra. */
export type GuestTheme = Pick<PublicStorefrontTheme, 'mode' | 'font' | 'accent'>;

const ROLES = [
  ['p', 'primary'],
  ['pf', 'primaryForeground'],
  ['pi', 'primaryInk'],
  ['r', 'ring'],
  ['a', 'accent'],
  ['af', 'accentForeground'],
] as const satisfies readonly (readonly [string, keyof AccentModeTokens])[];

const fixed = (n: number, lo: number, hi: number, digits: number): string => {
  const v = Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
  return String(Number(v.toFixed(digits)));
};

/** `oklch(L C H)` from numbers, clamped to the gamut the solver works in. */
export function oklchCss(c: Oklch): string {
  const h = Number.isFinite(c.h) ? ((c.h % 360) + 360) % 360 : 0;
  return `oklch(${fixed(c.l, 0, 1, 4)} ${fixed(c.c, 0, 0.4, 4)} ${fixed(h, 0, 360, 2)})`;
}

/** The style attribute value for the accent: `--ga-*` (light) and `--ga-d-*` (dark). */
export function accentStyle(tokens: AccentTokens): string {
  const out: string[] = [];
  for (const [key, role] of ROLES) out.push(`--ga-${key}:${oklchCss(tokens.light[role])}`);
  for (const [key, role] of ROLES) out.push(`--ga-d-${key}:${oklchCss(tokens.dark[role])}`);
  return out.join(';');
}

/** Only the parts that change the page: an all-default theme is no theme. */
export function effectiveGuestTheme(theme: GuestTheme | null | undefined): GuestTheme | null {
  if (!theme) return null;
  if (theme.mode === 'auto' && theme.font === 'default' && !theme.accent) return null;
  return { mode: theme.mode, font: theme.font, accent: theme.accent };
}

/** The `<html>` attributes for the first response (already escaped; numerals and enums only). */
export function guestRootAttributes(theme: GuestTheme | null | undefined): string {
  const t = effectiveGuestTheme(theme);
  if (!t) return '';
  const attrs: string[] = [];
  if (t.mode === 'light' || t.mode === 'dark') attrs.push(`data-guest-theme="${t.mode}"`);
  if (t.font === 'serif' || t.font === 'rounded' || t.font === 'geometric') {
    attrs.push(`data-guest-font="${t.font}"`);
  }
  if (t.accent) attrs.push(`data-guest-accent style="${accentStyle(t.accent)}"`);
  return attrs.join(' ');
}

const ACCENT_PROPS = ROLES.flatMap(([key]) => [`--ga-${key}`, `--ga-d-${key}`]);

/**
 * Client navigation: make <html> wear `theme` (or nothing). Leaving a forced
 * mode hands the page back to the device's own theme (`deviceDark`).
 */
export function syncGuestRoot(
  root: HTMLElement,
  theme: GuestTheme | null | undefined,
  deviceDark: () => boolean,
): void {
  const t = effectiveGuestTheme(theme);
  const forced = t && (t.mode === 'light' || t.mode === 'dark') ? t.mode : null;
  const wasForced = root.hasAttribute('data-guest-theme');
  if (forced) {
    root.setAttribute('data-guest-theme', forced);
    root.classList.toggle('dark', forced === 'dark');
  } else if (wasForced) {
    root.removeAttribute('data-guest-theme');
    root.classList.toggle('dark', deviceDark());
  }
  const font = t && t.font !== 'default' ? t.font : null;
  if (font) root.setAttribute('data-guest-font', font);
  else root.removeAttribute('data-guest-font');
  if (t?.accent) {
    root.setAttribute('data-guest-accent', '');
    for (const decl of accentStyle(t.accent).split(';')) {
      const at = decl.indexOf(':');
      const prop = decl.slice(0, at);
      const value = decl.slice(at + 1);
      if (root.style.getPropertyValue(prop) !== value) root.style.setProperty(prop, value);
    }
  } else if (root.hasAttribute('data-guest-accent')) {
    root.removeAttribute('data-guest-accent');
    for (const prop of ACCENT_PROPS) root.style.removeProperty(prop);
  }
}
