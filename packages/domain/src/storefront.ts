/**
 * Guest page customization (guest-customization-plan §4–§6): the
 * `settings.storefront` section, its limits and defaults, the link and text
 * rules every layer shares (API DTO + service, the web form's zod schema),
 * and the public projection embedded in the guest payloads.
 *
 * Pure and browser-safe: no dependencies. The API stores only what these
 * functions return (normalised), never the raw input.
 */

import { USER_ROLES, type UserRole } from './roles';
import { BUSINESS_PALETTES, resolveBusinessPalette, type BusinessPalette } from './palettes';
import type { AccentTokens } from './storefront-theme';

// ── Product decisions (one constant each; the user may revise them) ───────

/**
 * Who edits Settings › Guest pages (decision 2026-10-18 Q2): owners and
 * managers, so managers can run day-to-day announcements. Drop `MANAGER` here
 * to make it owner-only; the API's `@BusinessRoles` and so the capability
 * manifest follow. A literal tuple: the capability generator reads the type.
 */
export const STOREFRONT_EDITOR_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const satisfies readonly UserRole[];

/**
 * Why a platform admin reset a business's guest page branding (GC4, the
 * takedown action in plan §8). The code goes on the platform audit row; `other`
 * needs a note.
 */
export const STOREFRONT_TAKEDOWN_REASONS = [
  'complaint',
  'phishing_or_malware',
  'impersonation',
  'offensive_content',
  'legal_order',
  'other',
] as const;
export type StorefrontTakedownReason = (typeof STOREFRONT_TAKEDOWN_REASONS)[number];

/**
 * Plan policy. Since pricing v3 (P4) the guest page beyond basic identity is
 * a plan feature: the theme (palette, accent, mode, font), the announcement
 * banner, the featured row and the extra links need `guest-page-themes`
 * (STARTER); removing "Powered by Luna" needs `white-label` (PRO) and the
 * owner's `poweredBy: false`. Basic identity (logo, cover, about, contact,
 * hours, social links) stays on every plan. Saved values are kept when the
 * plan lapses: the projection leaves them out ({@link StorefrontPlan}) and
 * they return on upgrade.
 */
export const STOREFRONT_PLAN_POLICY = {
  requiredFeature: null as string | null,
  themesFeature: 'guest-page-themes',
  poweredByRemovalFeature: 'white-label',
} as const;

/** The `settings.storefront` keys that need `guest-page-themes` to publish. */
export const STOREFRONT_THEMED_KEYS = ['theme', 'announcement', 'featured', 'links'] as const;
export type StorefrontThemedKey = (typeof STOREFRONT_THEMED_KEYS)[number];

/** What the business's plan lets its guest pages show (the API resolves it). */
export interface StorefrontPlan {
  /** `guest-page-themes` granted: theme, announcement, featured row, links. */
  readonly themes: boolean;
  /** `white-label` granted: the owner may hide "Powered by Luna". */
  readonly poweredByRemovable: boolean;
}

/**
 * The plan the staff preview assumes until the paywall UX (pricing v3 P5)
 * passes the real one: everything the owner set, with the mark. Guest
 * payloads never use it; the API always passes the business's plan.
 */
export const STOREFRONT_PREVIEW_PLAN: StorefrontPlan = Object.freeze({
  themes: true,
  poweredByRemovable: false,
});

/** Basic identity only, with the mark: a plan that grants neither feature. */
export const STOREFRONT_BASIC_PLAN: StorefrontPlan = Object.freeze({
  themes: false,
  poweredByRemovable: false,
});

/**
 * Hosts a guest page may never link to (decision 2026-10-18 Q3): food
 * aggregators, which would send guests from zero-commission direct orders to
 * a marketplace. None is on a social allow-list either. Subdomains match.
 */
export const STOREFRONT_BLOCKED_LINK_HOSTS: readonly string[] = [
  'zomato.com',
  'zoma.to',
  'swiggy.com',
  'swiggy.in',
];

// ── Vocabulary and limits ─────────────────────────────────────────────────

export const STOREFRONT_FONTS = ['default', 'serif', 'rounded', 'geometric'] as const;
export type StorefrontFont = (typeof STOREFRONT_FONTS)[number];

export const STOREFRONT_THEME_MODES = ['auto', 'light', 'dark'] as const;
export type StorefrontThemeMode = (typeof STOREFRONT_THEME_MODES)[number];

export const SOCIAL_PLATFORMS = [
  'instagram',
  'facebook',
  'whatsapp',
  'googleReviews',
  'x',
  'youtube',
] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export const STOREFRONT_LINK_KINDS = ['menu', 'booking', 'other'] as const;
export type StorefrontLinkKind = (typeof STOREFRONT_LINK_KINDS)[number];

/** The guest surfaces: online ordering (`/<slug>`) and the QR table page. */
export const STOREFRONT_SURFACES = ['online', 'table'] as const;
export type StorefrontSurface = (typeof STOREFRONT_SURFACES)[number];

export const STOREFRONT_LIMITS = {
  about: 600,
  announcement: 140,
  linkLabel: 40,
  /** Consumer-pages plan v2 §13 (v1 decision): the link page holds up to 8. */
  links: 8,
  featured: 8,
  featuredTitle: 40,
  coverAlt: 125,
  url: 500,
} as const;

/**
 * The languages a guest page can be offered in (i18n PR 4), the launch UI
 * languages (`LUNA_LOCALES` in `@ocopus/i18n`; a web test keeps them equal).
 * English is the stored menu and the fallback for anything untranslated.
 */
export const GUEST_LANGUAGES = ['en', 'hi', 'mr'] as const;
export type GuestLanguage = (typeof GUEST_LANGUAGES)[number];

/** Owner text in the other launch languages (`about`, the announcement, the featured title). */
export type StorefrontTextTranslations = Partial<Record<Exclude<GuestLanguage, 'en'>, string>>;

/** Error codes the storefront rules return (all in `ERROR_CODES`). */
export type StorefrontLinkError = 'STOREFRONT_LINK_INVALID' | 'STOREFRONT_LINK_HOST_NOT_ALLOWED';

// ── The stored section ────────────────────────────────────────────────────

export interface StorefrontTheme {
  /** One of the curated palettes; null = the business palette (`settings.palette`). */
  readonly basePalette: BusinessPalette | null;
  /** `#rrggbb`, or null for the base palette's own primary. */
  readonly accent: string | null;
  readonly mode: StorefrontThemeMode;
  readonly font: StorefrontFont;
}

export interface StorefrontCover {
  /** Our cloud, `storefront-covers/` only (see the API's cover check). */
  readonly url: string | null;
  /** Empty = decorative (`alt=""`). */
  readonly alt: string;
}

export interface StorefrontAnnouncement {
  readonly text: string;
  readonly link: string | null;
  /** First day shown, `YYYY-MM-DD` on the outlet's clock; null = from now. */
  readonly startsAt: string | null;
  /** Last day shown (inclusive), `YYYY-MM-DD`; null = until cleared. */
  readonly endsAt: string | null;
  readonly surfaces: readonly StorefrontSurface[];
  /** The text in Hindi / Marathi (i18n PR 4); English is `text`. */
  readonly translations?: StorefrontTextTranslations;
}

export interface StorefrontContactVisibility {
  readonly phone: boolean;
  readonly email: boolean;
  readonly address: boolean;
  readonly map: boolean;
  readonly hours: boolean;
}

export interface StorefrontLink {
  readonly label: string;
  readonly url: string;
  readonly kind: StorefrontLinkKind;
}

export interface StorefrontFeatured {
  /** Section title; null = the page's default ("Chef's picks"). */
  readonly title: string | null;
  /** Menu item ids, in the owner's order. */
  readonly itemIds: readonly string[];
  /** The title in Hindi / Marathi (i18n PR 4). */
  readonly titleTranslations?: StorefrontTextTranslations;
}

/**
 * Which languages guests get (i18n PR 4). A guest's browser language is used
 * only when it is `offered`; otherwise `default`. `default` is always one of
 * `offered`. A business that never chose gets English only, exactly as before.
 */
export interface StorefrontLanguages {
  readonly offered: readonly GuestLanguage[];
  readonly default: GuestLanguage;
}

/** Per-surface switches. The announcement has its own `surfaces` list. */
export interface StorefrontSurfaceToggles {
  readonly cover: boolean;
  readonly featured: boolean;
  /** "Surprise me" and the other quick actions above the menu. */
  readonly quickActions: boolean;
}

/**
 * What `/<slug>` opens (consumer-pages-plan v2 §4.3): `auto` = the ordering
 * page when online ordering is on, the business home otherwise; `home` and
 * `order` pin one. `order` with online ordering off still opens the home, so
 * a guest never lands on a dead end.
 */
export const STOREFRONT_HOME_LANDINGS = ['auto', 'home', 'order'] as const;
export type StorefrontHomeLanding = (typeof STOREFRONT_HOME_LANDINGS)[number];

/**
 * The business home's actions, in the order the page shows them. Each is
 * offered only when it can work (`resolveHomeActions`) and the owner can hide
 * any of them (`home.hidden`). `book` waits for online table bookings (CX11).
 */
export const STOREFRONT_HOME_ACTIONS = ['order', 'menu', 'book', 'reviews', 'call', 'directions'] as const;
export type StorefrontHomeAction = (typeof STOREFRONT_HOME_ACTIONS)[number];

/** Settings › Guest pages › Home. */
export interface StorefrontHome {
  readonly landing: StorefrontHomeLanding;
  /** Actions the owner took off the home page. */
  readonly hidden: readonly StorefrontHomeAction[];
}

/** Settings › Guest pages › Reviews (the public reviews page ships in CX8/CX9). */
export interface StorefrontReviews {
  /** Show verified visit reviews on the public pages. */
  readonly public: boolean;
  /** With `public`, show dish ratings ("92% liked") on the menu too. */
  readonly dishReviews: boolean;
}

/**
 * `settings.storefront` (version in `settings.versions.storefront`). i18n
 * PR 4 added `languages` and the per-language owner text
 * (`announcement.translations`, `aboutTranslations`,
 * `featured.titleTranslations`).
 */
export interface StorefrontSettings {
  readonly theme: StorefrontTheme;
  readonly cover: StorefrontCover;
  readonly announcement: StorefrontAnnouncement | null;
  /** Overrides `Restaurant.description` on guest pages; plain text. */
  readonly about: string | null;
  /** `about` in Hindi / Marathi (i18n PR 4). */
  readonly aboutTranslations?: StorefrontTextTranslations;
  readonly contactVisibility: StorefrontContactVisibility;
  /** Canonical URLs only (`normaliseSocialLink`). */
  readonly social: Readonly<Partial<Record<SocialPlatform, string>>>;
  readonly links: readonly StorefrontLink[];
  readonly featured: StorefrontFeatured;
  readonly surfaces: Readonly<Record<StorefrontSurface, StorefrontSurfaceToggles>>;
  readonly languages: StorefrontLanguages;
  /** The business home and what `/<slug>` opens (consumer-pages-plan v2, CX1). */
  readonly home: StorefrontHome;
  /** Public reviews (consumer-pages-plan v2, CX1; off until the owner turns them on). */
  readonly reviews: StorefrontReviews;
  /**
   * Show "Powered by Luna" in the guest footer (pricing v3 §3.6). Only a
   * business with `white-label` (PRO) may turn it off; below that the mark
   * shows whatever this says.
   */
  readonly poweredBy: boolean;
}

/**
 * Nothing changes for a business that never saved the section: the business
 * palette, device theme, Inter, no cover, no announcement. Contact: address
 * and map shown (they are on every invoice already); phone and email are
 * opt-in. The QR page hides the cover (the diner is seated and wants the menu).
 */
export const DEFAULT_STOREFRONT_SETTINGS: StorefrontSettings = Object.freeze({
  theme: Object.freeze({ basePalette: null, accent: null, mode: 'auto', font: 'default' }),
  cover: Object.freeze({ url: null, alt: '' }),
  announcement: null,
  about: null,
  contactVisibility: Object.freeze({ phone: false, email: false, address: true, map: true, hours: true }),
  social: Object.freeze({}),
  links: Object.freeze([]),
  featured: Object.freeze({ title: null, itemIds: Object.freeze([]) }),
  surfaces: Object.freeze({
    online: Object.freeze({ cover: true, featured: true, quickActions: true }),
    table: Object.freeze({ cover: false, featured: true, quickActions: true }),
  }),
  languages: Object.freeze({ offered: Object.freeze(['en']), default: 'en' }),
  home: Object.freeze({ landing: 'auto', hidden: Object.freeze([]) }),
  reviews: Object.freeze({ public: false, dishReviews: true }),
  poweredBy: true,
}) as StorefrontSettings;

// ── Text ──────────────────────────────────────────────────────────────────

/*
 * C0/C1 controls (bar tab and newline, handled below), bidi embeddings,
 * overrides and isolates (U+202A–202E, U+2066–2069), the marks LRM/RLM/ALM,
 * and the invisible U+200B / U+2060 / U+FEFF. ZWJ and ZWNJ (U+200C/D) stay:
 * Devanagari and emoji need them.
 */
// eslint-disable-next-line no-control-regex
const STRIP = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F؜​‎‏‪-‮⁠⁦-⁩﻿]/g;

/**
 * Owner text for a guest page: control and bidi-override characters removed
 * (so "evil‮gnp.exe" can't pose as "evilexe.png"), trimmed. Single-line
 * by default (newlines and tabs become spaces); `multiline` keeps up to one
 * blank line between paragraphs.
 */
export function cleanGuestText(input: unknown, opts: { multiline?: boolean } = {}): string {
  if (typeof input !== 'string') return '';
  let s = input.normalize('NFC').replace(/\r\n?/g, '\n').replace(STRIP, '');
  if (opts.multiline) {
    s = s
      .replace(/\t/g, ' ')
      .split('\n')
      .map((line) => line.replace(/ {2,}/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');
  } else {
    s = s.replace(/[\n\t]+/g, ' ').replace(/ {2,}/g, ' ');
  }
  return s.trim();
}

// ── Links ─────────────────────────────────────────────────────────────────

type LinkResult = { ok: true; url: string } | { ok: false; code: StorefrontLinkError };
const bad = (code: StorefrontLinkError = 'STOREFRONT_LINK_INVALID'): LinkResult => ({ ok: false, code });

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/*
 * The WHATWG URL parser (Node and every browser have it). The domain package
 * compiles without DOM or Node typings, so the part used here is typed here.
 */
interface WhatwgUrl {
  protocol: string;
  username: string;
  password: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  hash: string;
  readonly searchParams: { get(name: string): string | null };
  toString(): string;
}
const ParseUrl = (globalThis as unknown as { URL: new (input: string) => WhatwgUrl }).URL;

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Parse an owner-typed URL: scheme optional (https assumed), https only
 * unless `allowHttp`, no userinfo, no port but 443, a public DNS name (no IP
 * literal, `localhost`, single label or `.local`/`.internal`). IDN hosts come
 * back as punycode (the WHATWG parser), so look-alikes are visible.
 */
function parsePublicUrl(raw: unknown, allowHttp: boolean): WhatwgUrl | null {
  const input = cleanGuestText(raw);
  if (!input || input.length > STOREFRONT_LIMITS.url || /\s/.test(input)) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(input);
  if (hasScheme && !/^https?:\/\//i.test(input)) return null;
  let url: WhatwgUrl;
  try {
    url = new ParseUrl(hasScheme ? input : `https://${input.replace(/^\/+/, '')}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== '443') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host.startsWith('[') || IPV4.test(host)) return null;
  const labels = host.split('.');
  if (labels.length < 2 || labels.some((l) => !l || !/^[a-z0-9-]+$/.test(l))) return null;
  const tld = labels[labels.length - 1];
  if (!/^([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(tld)) return null;
  if (['localhost', 'local', 'internal', 'lan', 'home', 'test', 'invalid', 'example'].includes(tld)) return null;
  url.hostname = host;
  url.protocol = 'https:';
  url.hash = '';
  return url;
}

function finish(url: string): LinkResult {
  return url.length <= STOREFRONT_LIMITS.url ? { ok: true, url } : bad();
}

/**
 * A generic link (extra links, the announcement link): https only, any public
 * host except aggregators ({@link STOREFRONT_BLOCKED_LINK_HOSTS}) and the
 * caller's `blockedHosts` (the API passes the staff app's own hosts, so a
 * guest page can't phish staff). Stored as the parser serialises it.
 */
export function normaliseExternalUrl(
  input: unknown,
  opts: { blockedHosts?: readonly string[] } = {},
): LinkResult {
  const url = parsePublicUrl(input, false);
  if (!url) return bad();
  const host = url.hostname;
  const blocked = [...STOREFRONT_BLOCKED_LINK_HOSTS, ...(opts.blockedHosts ?? [])].map((h) =>
    h.toLowerCase(),
  );
  if (blocked.some((d) => hostMatches(host, d))) return bad('STOREFRONT_LINK_HOST_NOT_ALLOWED');
  return finish(url.toString());
}

const IG_HANDLE = /^[A-Za-z0-9._]{1,30}$/;
const X_HANDLE = /^[A-Za-z0-9_]{1,15}$/;
const FB_PAGE = /^[A-Za-z0-9.\-]{2,100}$/;
const YT_NAME = /^[A-Za-z0-9._\-]{1,100}$/;
const IG_RESERVED = new Set(['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'direct', 'tv']);
const X_RESERVED = new Set(['home', 'i', 'intent', 'share', 'search', 'explore', 'settings', 'hashtag']);
const FB_RESERVED = new Set(['sharer', 'share', 'login', 'dialog', 'plugins', 'groups', 'events', 'watch']);

/** Hosts that mean "this is a URL", never a handle. */
const PLATFORM_HOST_HINTS = [
  'instagram.com',
  'facebook.com',
  'fb.com',
  'wa.me',
  'whatsapp.com',
  'twitter.com',
  'x.com',
  'youtube.com',
  'google.com',
  'goo.gl',
  'g.page',
];

/** `@handle` or a bare `handle` (no slash, colon or platform host). */
function bareHandle(input: string, pattern: RegExp): string | null {
  if (input.includes('/') || input.includes(':')) return null;
  const h = input.replace(/^@/, '');
  const lower = h.toLowerCase();
  if (PLATFORM_HOST_HINTS.some((d) => lower === d || lower.endsWith(`.${d}`))) return null;
  return pattern.test(h) ? h : null;
}

function pathSegments(url: WhatwgUrl): string[] {
  return url.pathname.split('/').filter(Boolean);
}

/** Indian 10-digit mobile → 91…; otherwise E.164 digits (8–15). */
function whatsappDigits(raw: string): string | null {
  const plus = raw.trim().startsWith('+');
  const digits = raw.replace(/[\s\-().]/g, '').replace(/^\+/, '');
  if (!/^\d+$/.test(digits)) return null;
  if (!plus && /^[6-9]\d{9}$/.test(digits)) return `91${digits}`;
  if (!plus && /^0[6-9]\d{9}$/.test(digits)) return `91${digits.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return digits;
  if (plus && /^[1-9]\d{7,14}$/.test(digits)) return digits;
  return null;
}

/**
 * A social link for one platform, canonicalised (guest-customization-plan
 * §4.10): handle or URL in, the platform's canonical https URL out. The host
 * must be the platform's own (no look-alikes, no aggregators); http input is
 * upgraded, since the stored URL is rebuilt from the parsed handle.
 */
export function normaliseSocialLink(platform: SocialPlatform, input: unknown): LinkResult {
  const raw = cleanGuestText(input);
  if (!raw || raw.length > STOREFRONT_LIMITS.url) return bad();
  switch (platform) {
    case 'instagram': {
      const handle = bareHandle(raw, IG_HANDLE);
      if (handle) return finish(`https://www.instagram.com/${handle}/`);
      const url = parsePublicUrl(raw, true);
      if (!url) return bad();
      if (!['instagram.com', 'www.instagram.com', 'm.instagram.com'].includes(url.hostname)) {
        return bad('STOREFRONT_LINK_HOST_NOT_ALLOWED');
      }
      const seg = pathSegments(url);
      if (seg.length !== 1 || !IG_HANDLE.test(seg[0]) || IG_RESERVED.has(seg[0].toLowerCase())) return bad();
      return finish(`https://www.instagram.com/${seg[0]}/`);
    }
    case 'x': {
      const handle = bareHandle(raw, X_HANDLE);
      if (handle) return finish(`https://x.com/${handle}`);
      const url = parsePublicUrl(raw, true);
      if (!url) return bad();
      const hosts = ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'mobile.x.com'];
      if (!hosts.includes(url.hostname)) return bad('STOREFRONT_LINK_HOST_NOT_ALLOWED');
      const seg = pathSegments(url);
      if (seg.length !== 1 || !X_HANDLE.test(seg[0]) || X_RESERVED.has(seg[0].toLowerCase())) return bad();
      return finish(`https://x.com/${seg[0]}`);
    }
    case 'facebook': {
      const page = bareHandle(raw, FB_PAGE);
      if (page && !FB_RESERVED.has(page.toLowerCase())) return finish(`https://www.facebook.com/${page}`);
      const url = parsePublicUrl(raw, true);
      if (!url) return bad();
      const hosts = ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.com', 'www.fb.com'];
      if (!hosts.includes(url.hostname)) return bad('STOREFRONT_LINK_HOST_NOT_ALLOWED');
      const seg = pathSegments(url);
      if (seg.length === 1 && seg[0] === 'profile.php') {
        const id = url.searchParams.get('id');
        return id && /^\d{5,20}$/.test(id) ? finish(`https://www.facebook.com/profile.php?id=${id}`) : bad();
      }
      if (seg.length !== 1 || !FB_PAGE.test(seg[0]) || FB_RESERVED.has(seg[0].toLowerCase())) return bad();
      return finish(`https://www.facebook.com/${seg[0]}`);
    }
    case 'whatsapp': {
      const direct = whatsappDigits(raw);
      if (direct) return finish(`https://wa.me/${direct}`);
      const url = parsePublicUrl(raw, true);
      if (!url) return bad();
      let digits: string | null = null;
      if (url.hostname === 'wa.me') {
        const seg = pathSegments(url);
        digits = seg.length === 1 ? whatsappDigits(`+${seg[0]}`) : null;
      } else if (url.hostname === 'api.whatsapp.com' || url.hostname === 'whatsapp.com' || url.hostname === 'www.whatsapp.com') {
        const phone = url.searchParams.get('phone');
        digits = pathSegments(url).join('/') === 'send' && phone ? whatsappDigits(`+${phone}`) : null;
      } else {
        return bad('STOREFRONT_LINK_HOST_NOT_ALLOWED');
      }
      return digits ? finish(`https://wa.me/${digits}`) : bad();
    }
    case 'googleReviews': {
      const url = parsePublicUrl(raw, true);
      if (!url) return bad();
      const host = url.hostname;
      const seg = pathSegments(url);
      const keepQuery = (u: WhatwgUrl) => `https://${u.hostname}${u.pathname}${u.search}`;
      if (host === 'g.page' || host === 'maps.app.goo.gl') {
        return seg.length >= 1 ? finish(`https://${host}${url.pathname}`) : bad();
      }
      if (host === 'www.google.com' || host === 'google.com' || host === 'maps.google.com') {
        if (host !== 'maps.google.com' && seg[0] !== 'maps') return bad('STOREFRONT_LINK_HOST_NOT_ALLOWED');
        url.hostname = host === 'maps.google.com' ? host : 'www.google.com';
        return finish(keepQuery(url));
      }
      if (host === 'search.google.com') {
        if (seg[0] !== 'local' || !url.searchParams.get('placeid')) return bad();
        return finish(keepQuery(url));
      }
      return bad('STOREFRONT_LINK_HOST_NOT_ALLOWED');
    }
    case 'youtube': {
      if (/^@[A-Za-z0-9._\-]{3,100}$/.test(raw)) return finish(`https://www.youtube.com/${raw}`);
      const url = parsePublicUrl(raw, true);
      if (!url) return bad();
      if (!['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) {
        return bad('STOREFRONT_LINK_HOST_NOT_ALLOWED');
      }
      const seg = pathSegments(url);
      if (seg.length === 1 && /^@[A-Za-z0-9._\-]{3,100}$/.test(seg[0])) {
        return finish(`https://www.youtube.com/${seg[0]}`);
      }
      if (seg.length === 2 && ['c', 'channel', 'user'].includes(seg[0]) && YT_NAME.test(seg[1])) {
        return finish(`https://www.youtube.com/${seg[0]}/${seg[1]}`);
      }
      return bad();
    }
    default:
      return bad();
  }
}

// ── Tolerant read ─────────────────────────────────────────────────────────

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const boolOr = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T =>
  typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : d;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** `YYYY-MM-DD` that is a real calendar day, else null. */
export function storefrontDay(v: unknown): string | null {
  if (typeof v !== 'string' || !DAY.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}
const textOrNull = (v: unknown, max: number, multiline = false): string | null => {
  const s = cleanGuestText(v, { multiline });
  return s ? s.slice(0, max) : null;
};

/**
 * Owner text translations read leniently: each of hi/mr kept when it is
 * clean, non-empty text within `max`. `undefined` when none is left.
 */
export function resolveTextTranslations(
  raw: unknown,
  max: number,
  multiline = false,
): StorefrontTextTranslations | undefined {
  const r = obj(raw);
  const out: { -readonly [K in keyof StorefrontTextTranslations]: string } = {};
  for (const lang of GUEST_LANGUAGES) {
    if (lang === 'en') continue;
    const t = textOrNull(r[lang], max, multiline);
    if (t) out[lang] = t;
  }
  return Object.keys(out).length ? out : undefined;
}

/** `languages` read leniently: known languages only, deduplicated, at least one; `default` among them. */
export function resolveStorefrontLanguages(raw: unknown): StorefrontLanguages {
  const r = obj(raw);
  const offered = GUEST_LANGUAGES.filter((l) => Array.isArray(r.offered) && (r.offered as unknown[]).includes(l));
  if (!offered.length) return DEFAULT_STOREFRONT_SETTINGS.languages;
  const def = oneOf(r.default, offered, offered[0]);
  return { offered, default: def };
}

/** Cloudinary folder of guest page covers; each business uploads under its own sub-folder. */
export const STOREFRONT_COVER_FOLDER = 'storefront-covers';

/** `storefront-covers/<businessId>`: where `POST …/storefront/cover` stores a business's cover. */
export function storefrontCoverFolder(businessId: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(businessId)) throw new Error('Invalid business id for a cover folder');
  return `${STOREFRONT_COVER_FOLDER}/${businessId}`;
}

/**
 * The cover's public id on our cloud, or null: `https://res.cloudinary.com/
 * <cloud>/image/upload/v<n>/storefront-covers/<businessId>/<id>.<jpg|jpeg|
 * png|webp>`, nothing else (no transformations, other folders or hosts).
 * With `cloudName` the cloud must match; with `businessId` the sub-folder
 * must be that business's, so one business can never save (or, on replace,
 * delete) another's cover.
 */
export function storefrontCoverPublicId(
  url: unknown,
  cloudName?: string | null,
  businessId?: string | null,
): string | null {
  if (typeof url !== 'string' || url.length > STOREFRONT_LIMITS.url) return null;
  const m = /^https:\/\/res\.cloudinary\.com\/([a-z0-9_-]+)\/image\/upload\/v\d{1,12}\/storefront-covers\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,120})\.(jpe?g|png|webp)$/i.exec(
    url,
  );
  if (!m) return null;
  if (cloudName && m[1] !== cloudName) return null;
  if (businessId && m[2] !== businessId) return null;
  return `${STOREFRONT_COVER_FOLDER}/${m[2]}/${m[3]}`;
}

/**
 * `settings.storefront` read leniently: never throws; anything missing or
 * malformed falls back to its default, field by field. Links are re-checked
 * with the same normalisers the write path uses.
 */
export function resolveStorefrontSettings(raw: unknown): StorefrontSettings {
  const d = DEFAULT_STOREFRONT_SETTINGS;
  const r = obj(raw);
  const theme = obj(r.theme);
  const accent = typeof theme.accent === 'string' && /^#[0-9a-f]{6}$/i.test(theme.accent) ? theme.accent.toLowerCase() : null;
  const cover = obj(r.cover);
  const coverUrl = storefrontCoverPublicId(cover.url) ? (cover.url as string) : null;

  const a = obj(r.announcement);
  const annText = textOrNull(a.text, STOREFRONT_LIMITS.announcement);
  const annLink = a.link ? normaliseExternalUrl(a.link) : null;
  const annSurfaces = Array.isArray(a.surfaces)
    ? STOREFRONT_SURFACES.filter((s) => (a.surfaces as unknown[]).includes(s))
    : [...STOREFRONT_SURFACES];
  const annTranslations = resolveTextTranslations(a.translations, STOREFRONT_LIMITS.announcement);
  const announcement: StorefrontAnnouncement | null = annText
    ? {
        text: annText,
        link: annLink?.ok ? annLink.url : null,
        startsAt: storefrontDay(a.startsAt),
        endsAt: storefrontDay(a.endsAt),
        surfaces: annSurfaces,
        ...(annTranslations && { translations: annTranslations }),
      }
    : null;

  const cv = obj(r.contactVisibility);
  const social: Partial<Record<SocialPlatform, string>> = {};
  const rs = obj(r.social);
  for (const p of SOCIAL_PLATFORMS) {
    if (typeof rs[p] !== 'string') continue;
    const n = normaliseSocialLink(p, rs[p]);
    if (n.ok) social[p] = n.url;
  }
  const links: StorefrontLink[] = [];
  for (const l of Array.isArray(r.links) ? r.links : []) {
    const lo = obj(l);
    const label = textOrNull(lo.label, STOREFRONT_LIMITS.linkLabel);
    const url = normaliseExternalUrl(lo.url);
    if (!label || !url.ok) continue;
    links.push({ label, url: url.url, kind: oneOf(lo.kind, STOREFRONT_LINK_KINDS, 'other') });
    if (links.length === STOREFRONT_LIMITS.links) break;
  }
  const f = obj(r.featured);
  const itemIds = [
    ...new Set(
      (Array.isArray(f.itemIds) ? f.itemIds : []).filter(
        (id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 64,
      ),
    ),
  ].slice(0, STOREFRONT_LIMITS.featured);
  const featuredTitle = textOrNull(f.title, STOREFRONT_LIMITS.featuredTitle);
  const titleTranslations = resolveTextTranslations(f.titleTranslations, STOREFRONT_LIMITS.featuredTitle);
  const about = textOrNull(r.about, STOREFRONT_LIMITS.about, true);
  const aboutTranslations = about
    ? resolveTextTranslations(r.aboutTranslations, STOREFRONT_LIMITS.about, true)
    : undefined;
  const sf = obj(r.surfaces);
  const toggles = (s: StorefrontSurface): StorefrontSurfaceToggles => {
    const t = obj(sf[s]);
    const def = d.surfaces[s];
    return {
      cover: boolOr(t.cover, def.cover),
      featured: boolOr(t.featured, def.featured),
      quickActions: boolOr(t.quickActions, def.quickActions),
    };
  };

  return {
    theme: {
      basePalette:
        typeof theme.basePalette === 'string' && (BUSINESS_PALETTES as readonly string[]).includes(theme.basePalette)
          ? (theme.basePalette as BusinessPalette)
          : null,
      accent,
      mode: oneOf(theme.mode, STOREFRONT_THEME_MODES, d.theme.mode),
      font: oneOf(theme.font, STOREFRONT_FONTS, d.theme.font),
    },
    cover: {
      url: coverUrl,
      alt: coverUrl ? (textOrNull(cover.alt, STOREFRONT_LIMITS.coverAlt) ?? '') : '',
    },
    announcement,
    about,
    ...(aboutTranslations && { aboutTranslations }),
    contactVisibility: {
      phone: boolOr(cv.phone, d.contactVisibility.phone),
      email: boolOr(cv.email, d.contactVisibility.email),
      address: boolOr(cv.address, d.contactVisibility.address),
      map: boolOr(cv.map, d.contactVisibility.map),
      hours: boolOr(cv.hours, d.contactVisibility.hours),
    },
    social,
    links,
    featured: {
      title: featuredTitle,
      itemIds,
      ...(featuredTitle && titleTranslations && { titleTranslations }),
    },
    surfaces: { online: toggles('online'), table: toggles('table') },
    languages: resolveStorefrontLanguages(r.languages),
    home: resolveStorefrontHome(r.home),
    reviews: resolveStorefrontReviews(r.reviews),
    poweredBy: boolOr(r.poweredBy, d.poweredBy),
  };
}

/** `home` read leniently: a known landing, known actions only, no repeats. */
export function resolveStorefrontHome(raw: unknown): StorefrontHome {
  const h = obj(raw);
  const hidden = Array.isArray(h.hidden)
    ? STOREFRONT_HOME_ACTIONS.filter((a) => (h.hidden as unknown[]).includes(a))
    : [];
  return {
    landing: oneOf(h.landing, STOREFRONT_HOME_LANDINGS, DEFAULT_STOREFRONT_SETTINGS.home.landing),
    hidden,
  };
}

/** `reviews` read leniently: each switch falls back to its default. */
export function resolveStorefrontReviews(raw: unknown): StorefrontReviews {
  const r = obj(raw);
  const d = DEFAULT_STOREFRONT_SETTINGS.reviews;
  return { public: boolOr(r.public, d.public), dishReviews: boolOr(r.dishReviews, d.dishReviews) };
}

// ── Public projection ─────────────────────────────────────────────────────

/** What guest pages get (`storefront` inside the existing public payloads). */
export interface PublicStorefront {
  readonly theme: {
    readonly mode: StorefrontThemeMode;
    readonly font: StorefrontFont;
    /** Resolved: the storefront base, else the business palette. */
    readonly basePalette: BusinessPalette;
    /** Null = paint the base palette's own primary. */
    readonly accent: AccentTokens | null;
  };
  /** Null when unset or hidden on this surface. */
  readonly cover: { readonly url: string; readonly alt: string } | null;
  /** Null when unset, hidden here or outside its day window. */
  readonly announcement: {
    readonly id: string;
    readonly text: string;
    readonly link: string | null;
    /** The text in Hindi / Marathi; the page picks the guest's language, else `text`. */
    readonly translations?: StorefrontTextTranslations;
  } | null;
  /** `about`, else the business description. */
  readonly about: string | null;
  /** The owner's `about` in Hindi / Marathi (never the business description's). */
  readonly aboutTranslations?: StorefrontTextTranslations;
  /** Only the fields the owner shows (the business's own, never guest data). */
  readonly contact: {
    readonly phone?: string;
    readonly email?: string;
    readonly website?: string;
    readonly address?: string;
    readonly map?: { readonly lat: number; readonly lng: number };
  };
  /**
   * Show the opening hours block. The online config sends `businessHours`
   * only when this is on (or Guest pages was never set up); the QR payload
   * only when it is on. Open/closed is computed by the API either way.
   */
  readonly showHours: boolean;
  readonly social: readonly { readonly platform: SocialPlatform; readonly url: string }[];
  readonly links: readonly StorefrontLink[];
  /**
   * The owner's picks, or null (then the page falls back to its own
   * suggestions: dishes tagged best/popular/chef, then the top rated, then
   * those with a photo, up to six). The
   * page shows only ids present in the menu it loaded, which is itself
   * filtered to what is on sale, so a deleted or hidden dish drops out.
   */
  readonly featured: {
    readonly title: string | null;
    readonly itemIds: readonly string[];
    readonly titleTranslations?: StorefrontTextTranslations;
  } | null;
  /**
   * Show a recommended row at all on this surface (`surfaces.*.featured`):
   * the owner's picks when set, else the page's suggestions. False hides the
   * row.
   */
  readonly recommended: boolean;
  readonly quickActions: boolean;
  /** "Powered by Luna" in the footer ({@link STOREFRONT_PLAN_POLICY}). */
  readonly poweredBy: boolean;
  /**
   * The owner has saved Guest pages at least once. Until then the page shows
   * none of the identity data (about, address, contact, hours) it would
   * publish by default, so an untouched business looks exactly as before.
   */
  readonly configured: boolean;
  /** The languages guests may pick, and the one they get by default (i18n PR 4). */
  readonly languages: StorefrontLanguages;
}

/** The business columns the projection reads (all already in the public selects). */
export interface StorefrontBusinessSource {
  readonly description?: string | null;
  readonly address?: unknown;
  readonly contact?: unknown;
  readonly timezone?: string | null;
  /** `Restaurant.settings` (for `palette` and `storefront`). */
  readonly settings?: unknown;
}

const DAY_FORMATS = new Map<string, Intl.DateTimeFormat>();

/** `YYYY-MM-DD` of `now` on the outlet's clock (UTC when the zone is bad). */
export function storefrontToday(now: Date, timeZone: string | null | undefined): string {
  const zone = timeZone || 'UTC';
  try {
    let format = DAY_FORMATS.get(zone);
    if (!format) {
      // Building a formatter is the expensive part; zones are few.
      format = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
      if (DAY_FORMATS.size < 500) DAY_FORMATS.set(zone, format);
    }
    return format.format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** FNV-1a, base36: a short stable id for the announcement dismiss cookie. */
export function announcementId(text: string, link: string | null): string {
  let h = 0x811c9dc5;
  const s = `${text}\u0000${link ?? ''}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** One address line from `Restaurant.address` (street, city, state postcode). */
export function storefrontAddressLine(address: unknown): string | null {
  const a = obj(address);
  const tail = [str(a.state), str(a.postalCode)].filter(Boolean).join(' ');
  const line = [str(a.street), str(a.city), tail || null].filter(Boolean).join(', ');
  return line || null;
}

/**
 * The map pin of `Restaurant.address`, or null. The business service stores
 * it as `coordinates: { lat, lng }`; older rows and fixtures carry `lat` /
 * `lng` at the top level, so both are read.
 */
export function storefrontMapPoint(address: unknown): { lat: number; lng: number } | null {
  const outer = obj(address);
  const a = outer.coordinates && typeof outer.coordinates === 'object' ? obj(outer.coordinates) : outer;
  const lat = typeof a.lat === 'number' ? a.lat : Number(a.lat);
  const lng = typeof a.lng === 'number' ? a.lng : Number(a.lng);
  if (a.lat == null || a.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/**
 * The public slice of `settings.storefront` for one guest surface. Pure: the
 * caller passes the accent tokens (the API memoises the solve per saved
 * version) and the clock.
 */
export function projectStorefront(
  business: StorefrontBusinessSource,
  surface: StorefrontSurface,
  now: Date,
  accentFor: (hex: string, base: BusinessPalette) => AccentTokens | null,
  plan: StorefrontPlan = STOREFRONT_PREVIEW_PLAN,
): PublicStorefront {
  const settings = obj(business.settings);
  const saved = resolveStorefrontSettings(settings.storefront);
  // Pricing v3: without `guest-page-themes` the themed keys publish as their
  // defaults (basic identity); the saved values stay for an upgrade.
  const s: StorefrontSettings = plan.themes
    ? saved
    : {
        ...saved,
        theme: DEFAULT_STOREFRONT_SETTINGS.theme,
        announcement: null,
        featured: DEFAULT_STOREFRONT_SETTINGS.featured,
        links: [],
      };
  const basePalette = s.theme.basePalette ?? resolveBusinessPalette(settings.palette);
  const toggles = s.surfaces[surface];

  let announcement: PublicStorefront['announcement'] = null;
  const a = s.announcement;
  if (a && a.surfaces.includes(surface)) {
    const today = storefrontToday(now, business.timezone);
    const started = !a.startsAt || a.startsAt <= today;
    const notEnded = !a.endsAt || a.endsAt >= today;
    if (started && notEnded) {
      announcement = {
        id: announcementId(a.text, a.link),
        text: a.text,
        link: a.link,
        ...(a.translations && { translations: a.translations }),
      };
    }
  }

  const c = obj(business.contact);
  const v = s.contactVisibility;
  const contact: {
    phone?: string;
    email?: string;
    website?: string;
    address?: string;
    map?: { lat: number; lng: number };
  } = {};
  const phone = str(c.phone);
  const email = str(c.email);
  const site = c.website ? normaliseExternalUrl(c.website) : null;
  const addressLine = storefrontAddressLine(business.address);
  const point = storefrontMapPoint(business.address);
  if (v.phone && phone) contact.phone = phone;
  if (v.email && email) contact.email = email;
  if (site?.ok) contact.website = site.url;
  if (v.address && addressLine) contact.address = addressLine;
  if (v.map && point) contact.map = point;

  return {
    theme: {
      mode: s.theme.mode,
      font: s.theme.font,
      basePalette,
      accent: s.theme.accent ? accentFor(s.theme.accent, basePalette) : null,
    },
    cover: toggles.cover && s.cover.url ? { url: s.cover.url, alt: s.cover.alt } : null,
    announcement,
    about: s.about ?? (cleanGuestText(business.description, { multiline: true }) || null),
    ...(s.about && s.aboutTranslations && { aboutTranslations: s.aboutTranslations }),
    contact,
    showHours: v.hours,
    social: SOCIAL_PLATFORMS.filter((p) => s.social[p]).map((p) => ({ platform: p, url: s.social[p] as string })),
    links: s.links,
    featured:
      toggles.featured && s.featured.itemIds.length
        ? {
            title: s.featured.title,
            itemIds: s.featured.itemIds,
            ...(s.featured.titleTranslations && { titleTranslations: s.featured.titleTranslations }),
          }
        : null,
    recommended: toggles.featured,
    quickActions: toggles.quickActions,
    poweredBy: !(plan.poweredByRemovable && s.poweredBy === false),
    configured: !!settings.storefront && typeof settings.storefront === 'object' && !Array.isArray(settings.storefront),
    languages: s.languages,
  };
}

/** The theme-only slice (the guest privacy page), plus the guest languages (i18n PR 4). */
export function projectStorefrontTheme(
  business: StorefrontBusinessSource,
  accentFor: (hex: string, base: BusinessPalette) => AccentTokens | null,
  plan: StorefrontPlan = STOREFRONT_PREVIEW_PLAN,
): Pick<PublicStorefront, 'theme' | 'languages'> {
  const p = projectStorefront(business, 'online', new Date(0), accentFor, plan);
  return { theme: p.theme, languages: p.languages };
}
