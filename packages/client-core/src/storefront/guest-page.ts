/**
 * The guest page slice (`storefront`) the public payloads carry (GC1,
 * guest-customization-plan §6.3), parsed defensively like the rest of
 * `model.ts`: the page never trusts a shape it didn't check. Links must be
 * https (the server already canonicalised them), accent numbers are clamped
 * and a malformed accent drops to null (the base palette's own primary).
 */

import {
  BUSINESS_PALETTES,
  SOCIAL_PLATFORMS,
  STOREFRONT_FONTS,
  STOREFRONT_LINK_KINDS,
  STOREFRONT_THEME_MODES,
  resolveBusinessPalette,
  type AccentModeTokens,
  type AccentTokens,
  type BusinessPalette,
  type Oklch,
  type PublicStorefront,
  type SocialPlatform,
  type StorefrontLinkKind,
} from '@ocopus/domain/browser';

export type { PublicStorefront } from '@ocopus/domain/browser';
export type PublicStorefrontTheme = PublicStorefront['theme'];

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T =>
  typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : d;
const https = (v: unknown): string | null => {
  const s = text(v);
  return s && /^https:\/\/[^\s]+$/i.test(s) ? s : null;
};

function oklch(v: unknown): Oklch | null {
  const o = obj(v);
  const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : null);
  const l = num(o.l);
  const c = num(o.c);
  const h = num(o.h);
  if (l === null || c === null || h === null) return null;
  return {
    l: Math.min(1, Math.max(0, l)),
    c: Math.min(0.5, Math.max(0, c)),
    h: h >= 0 && h < 360 ? h : ((h % 360) + 360) % 360,
  };
}

const MODE_KEYS = ['primary', 'primaryForeground', 'primaryInk', 'ring', 'accent', 'accentForeground'] as const;

function modeTokens(v: unknown): AccentModeTokens | null {
  const o = obj(v);
  const out: Partial<Record<(typeof MODE_KEYS)[number], Oklch>> = {};
  for (const k of MODE_KEYS) {
    const c = oklch(o[k]);
    if (!c) return null;
    out[k] = c;
  }
  return out as AccentModeTokens;
}

function accentTokens(v: unknown): AccentTokens | null {
  if (!v) return null;
  const o = obj(v);
  const light = modeTokens(o.light);
  const dark = modeTokens(o.dark);
  return light && dark ? { light, dark } : null;
}

/** The theme part (every payload with a `storefront` has it). */
export function parsePublicStorefrontTheme(raw: unknown, fallbackPalette: string): PublicStorefrontTheme {
  const t = obj(obj(raw).theme);
  const base: BusinessPalette = oneOf(t.basePalette, BUSINESS_PALETTES, resolveBusinessPalette(fallbackPalette));
  return {
    mode: oneOf(t.mode, STOREFRONT_THEME_MODES, 'auto'),
    font: oneOf(t.font, STOREFRONT_FONTS, 'default'),
    basePalette: base,
    accent: accentTokens(t.accent),
  };
}

export function parsePublicSocial(raw: unknown): PublicStorefront['social'] {
  const out: { platform: SocialPlatform; url: string }[] = [];
  for (const s of arr(obj(raw).social)) {
    const o = obj(s);
    const url = https(o.url);
    if (url && (SOCIAL_PLATFORMS as readonly string[]).includes(o.platform as string)) {
      out.push({ platform: o.platform as SocialPlatform, url });
    }
  }
  return out;
}

/**
 * The full slice of the online config or the QR table info (the server cut
 * it for that surface). An older API without `storefront` reads as the
 * defaults (no cover, no announcement, Inter, the business palette), so the
 * page renders exactly as before.
 */
export function parsePublicStorefront(raw: unknown, fallbackPalette: string): PublicStorefront {
  const r = obj(raw);
  const cover = obj(r.cover);
  const coverUrl = https(cover.url);
  const ann = r.announcement ? obj(r.announcement) : null;
  const annText = ann ? text(ann.text) : null;
  const c = obj(r.contact);
  const map = obj(c.map);
  const lat = typeof map.lat === 'number' && Number.isFinite(map.lat) ? map.lat : null;
  const lng = typeof map.lng === 'number' && Number.isFinite(map.lng) ? map.lng : null;
  const contact: {
    phone?: string;
    email?: string;
    website?: string;
    address?: string;
    map?: { lat: number; lng: number };
  } = {};
  if (text(c.phone)) contact.phone = c.phone as string;
  if (text(c.email)) contact.email = c.email as string;
  const website = https(c.website);
  if (website) contact.website = website;
  if (text(c.address)) contact.address = c.address as string;
  if (lat !== null && lng !== null) contact.map = { lat, lng };
  const featured = r.featured ? obj(r.featured) : null;
  const featuredIds = featured ? arr(featured.itemIds).filter((id): id is string => typeof id === 'string' && !!id) : [];

  const links: { label: string; url: string; kind: StorefrontLinkKind }[] = [];
  for (const l of arr(r.links)) {
    const o = obj(l);
    const url = https(o.url);
    const label = text(o.label);
    if (url && label) links.push({ label, url, kind: oneOf(o.kind, STOREFRONT_LINK_KINDS, 'other') });
  }

  return {
    theme: parsePublicStorefrontTheme(r, fallbackPalette),
    cover: coverUrl ? { url: coverUrl, alt: typeof cover.alt === 'string' ? cover.alt : '' } : null,
    announcement:
      ann && annText ? { id: typeof ann.id === 'string' ? ann.id : '', text: annText, link: https(ann.link) } : null,
    about: text(r.about),
    contact,
    showHours: r.showHours !== false,
    social: parsePublicSocial(r),
    links,
    featured: featuredIds.length ? { title: text(featured?.title), itemIds: featuredIds } : null,
    quickActions: r.quickActions !== false,
    poweredBy: r.poweredBy !== false,
  };
}
