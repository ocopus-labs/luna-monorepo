import type { StorefrontSettingsPatch, StorefrontSettingsView } from '@ocopus/client-core';
import {
  BUSINESS_PALETTES,
  GUEST_LANGUAGES,
  SOCIAL_PLATFORMS,
  STOREFRONT_LIMITS,
  STOREFRONT_SURFACES,
  accentWarnings,
  deriveAccentTokens,
  normaliseAccentHex,
  normaliseExternalUrl,
  normaliseSocialLink,
  projectStorefront,
  resolveBusinessPalette,
  type AccentWarning,
  type BusinessPalette,
  type GuestLanguage,
  type PublicStorefront,
  type SocialPlatform,
  type StorefrontFont,
  type StorefrontHomeAction,
  type StorefrontHomeLanding,
  type StorefrontLinkKind,
  type StorefrontSurface,
  type StorefrontThemeMode,
} from '@ocopus/domain/browser';
import { storefrontAppearanceSchema } from '@ocopus/validation';

/**
 * Settings › Guest pages (GC3, guest-customization-plan §7.2): the form's
 * draft, how it becomes the `PUT …/storefront/settings` body, its field
 * errors, and the guest slice the live preview renders.
 *
 * Every rule is the shared one: the body goes through `@ocopus/validation`'s
 * `storefrontAppearanceSchema` (the API's own `@ocopus/domain` normalisers),
 * so an error shown here is the error the server would send, with the same
 * code; and the preview is `projectStorefront` over the draft, so it shows
 * exactly what guests would get after Save.
 */

/** `app` = "Same as the app" (stored as `basePalette: null`). */
export type BaseChoice = BusinessPalette | 'app';

export interface GuestLinkDraft {
  /** A stable key for the list (not sent). */
  key: string;
  label: string;
  url: string;
  kind: StorefrontLinkKind;
}

/** Owner text in Hindi and Marathi (i18n PR 4); blank = the English shows. */
export interface GuestTextTranslations {
  hi: string;
  mr: string;
}

const textTr = (t: { hi?: string; mr?: string } | null | undefined): GuestTextTranslations => ({
  hi: t?.hi ?? '',
  mr: t?.mr ?? '',
});

export interface GuestDraft {
  /** The section version this draft was loaded at (sent as `expectedVersion`, never edited). */
  version: number;
  base: BaseChoice;
  customAccent: boolean;
  /** `#rrggbb` as typed; sent only with `customAccent`. */
  accent: string;
  mode: StorefrontThemeMode;
  font: StorefrontFont;
  coverUrl: string | null;
  coverAlt: string;
  announcement: {
    text: string;
    link: string;
    startsAt: string;
    endsAt: string;
    surfaces: StorefrontSurface[];
    translations: GuestTextTranslations;
  };
  about: string;
  aboutTranslations: GuestTextTranslations;
  contact: { phone: boolean; email: boolean; address: boolean; map: boolean; hours: boolean };
  social: Record<SocialPlatform, string>;
  links: GuestLinkDraft[];
  featuredTitle: string;
  featuredTitleTranslations: GuestTextTranslations;
  featuredIds: string[];
  surfaces: Record<StorefrontSurface, { cover: boolean; featured: boolean; quickActions: boolean }>;
  /** i18n PR 4: the languages guests may pick, and their default. */
  languages: { offered: GuestLanguage[]; default: GuestLanguage };
  /** CX2: what `/<slug>` opens, and the home actions the owner hides. */
  home: { landing: StorefrontHomeLanding; hidden: StorefrontHomeAction[] };
  /** CX9: public visit reviews (off by default) and dish ratings on the menu. */
  reviews: { public: boolean; dishReviews: boolean };
}

/** A suggested starting colour when "Use my own colour" is first turned on. */
export const SUGGESTED_ACCENT = '#1d4ed8';

let keySeq = 0;
export const linkKey = (): string => `l${++keySeq}`;

export function toGuestDraft(view: StorefrontSettingsView): GuestDraft {
  const s = view.settings;
  const social = Object.fromEntries(SOCIAL_PLATFORMS.map((p) => [p, s.social?.[p] ?? ''])) as Record<
    SocialPlatform,
    string
  >;
  return {
    version: view.version,
    base: s.theme.basePalette ?? 'app',
    customAccent: !!s.theme.accent,
    accent: s.theme.accent ?? '',
    mode: s.theme.mode,
    font: s.theme.font,
    coverUrl: s.cover.url ?? null,
    coverAlt: s.cover.alt ?? '',
    announcement: {
      text: s.announcement?.text ?? '',
      link: s.announcement?.link ?? '',
      startsAt: s.announcement?.startsAt ?? '',
      endsAt: s.announcement?.endsAt ?? '',
      surfaces: s.announcement ? [...s.announcement.surfaces] : [...STOREFRONT_SURFACES],
      translations: textTr(s.announcement?.translations),
    },
    about: s.about ?? '',
    aboutTranslations: textTr(s.aboutTranslations),
    contact: { ...s.contactVisibility },
    social,
    links: s.links.map((l) => ({ key: linkKey(), label: l.label, url: l.url, kind: l.kind })),
    featuredTitle: s.featured.title ?? '',
    featuredTitleTranslations: textTr(s.featured.titleTranslations),
    featuredIds: [...s.featured.itemIds],
    surfaces: {
      online: { ...s.surfaces.online },
      table: { ...s.surfaces.table },
    },
    languages: {
      offered: GUEST_LANGUAGES.filter((l) => (s.languages?.offered ?? ['en']).includes(l)),
      default: s.languages?.default ?? 'en',
    },
    home: {
      landing: s.home?.landing ?? 'auto',
      hidden: [...(s.home?.hidden ?? [])],
    },
    reviews: {
      public: s.reviews?.public ?? false,
      dishReviews: s.reviews?.dishReviews ?? true,
    },
  };
}

/** Owner text translations are sent only for the languages offered (others are left as saved: none). */
function offeredText(d: GuestDraft, t: GuestTextTranslations) {
  return {
    ...(d.languages.offered.includes('hi') && { hi: t.hi }),
    ...(d.languages.offered.includes('mr') && { mr: t.mr }),
  };
}

/** The draft as the schema's input (raw text; the schema cleans and normalises). */
function rawSettings(d: GuestDraft) {
  return {
    theme: {
      basePalette: d.base === 'app' ? null : d.base,
      accent: d.customAccent ? d.accent : null,
      mode: d.mode,
      font: d.font,
    },
    cover: { url: d.coverUrl, alt: d.coverUrl ? d.coverAlt : '' },
    announcement: d.announcement.text.trim()
      ? {
          text: d.announcement.text,
          link: d.announcement.link,
          startsAt: d.announcement.startsAt || null,
          endsAt: d.announcement.endsAt || null,
          surfaces: d.announcement.surfaces,
          translations: offeredText(d, d.announcement.translations),
        }
      : null,
    about: d.about,
    aboutTranslations: offeredText(d, d.aboutTranslations),
    contactVisibility: { ...d.contact },
    social: { ...d.social },
    links: d.links.map((l) => ({ label: l.label, url: l.url, kind: l.kind })),
    featured: {
      title: d.featuredTitle,
      itemIds: [...d.featuredIds],
      titleTranslations: offeredText(d, d.featuredTitleTranslations),
    },
    surfaces: { online: { ...d.surfaces.online }, table: { ...d.surfaces.table } },
    languages: { offered: [...d.languages.offered], default: d.languages.default },
    home: { landing: d.home.landing, hidden: [...d.home.hidden] },
    reviews: { public: d.reviews.public, dishReviews: d.reviews.dishReviews },
  };
}

/** A field key in the form (`accent`, `social.instagram`, `links.1.url`, `announcement.endsAt`). */
export type GuestFieldErrors = Record<string, GuestFieldError>;

export interface GuestFieldError {
  /** An `ERROR_CODES` key when the shared rules gave one (worded through `err_<code>`). */
  readonly code: string | null;
  /** What went wrong when there is no code: `label` (empty link label), `dates`, `length`. */
  readonly kind: 'code' | 'label' | 'dates' | 'length' | 'other';
}

const FIELD_OF: Record<string, string> = {
  'theme.accent': 'accent',
  'announcement.link': 'announcement.link',
  'announcement.endsAt': 'announcement.endsAt',
  'announcement.startsAt': 'announcement.startsAt',
  'announcement.text': 'announcement.text',
  'cover.alt': 'coverAlt',
  'cover.url': 'cover',
  'featured.title': 'featuredTitle',
  'featured.itemIds': 'featured',
  about: 'about',
  'languages.offered': 'languages',
  'languages.default': 'languages',
};

/** A schema or API path → the form's field key. */
export function guestFieldOf(path: string): string {
  if (FIELD_OF[path]) return FIELD_OF[path];
  if (/^social\.[A-Za-z]+$/.test(path)) return path;
  if (/^links\.\d+\.(label|url)$/.test(path)) return path;
  return path.split('.')[0] ?? path;
}

export interface GuestParse {
  readonly body: StorefrontSettingsPatch | null;
  readonly errors: GuestFieldErrors;
}

/**
 * The draft → the PUT body (without `expectedVersion`), or the field errors.
 * `blockedHosts`: the staff app's own host, which the API also refuses.
 */
export function parseGuestDraft(d: GuestDraft, blockedHosts: readonly string[] = []): GuestParse {
  const result = storefrontAppearanceSchema({ blockedHosts }).safeParse(rawSettings(d));
  if (result.success) return { body: result.data as StorefrontSettingsPatch, errors: {} };
  const errors: Record<string, GuestFieldError> = {};
  for (const issue of result.error.issues) {
    const field = guestFieldOf(issue.path.join('.'));
    if (errors[field]) continue;
    const code = (issue as { params?: { code?: unknown } }).params?.code;
    if (typeof code === 'string' && code !== 'BAD_REQUEST') {
      errors[field] = { code, kind: 'code' };
    } else if (/^links\.\d+\.label$/.test(field)) {
      errors[field] = { code: null, kind: issue.code === 'too_big' ? 'length' : 'label' };
    } else if (field === 'announcement.endsAt') {
      errors[field] = { code: null, kind: 'dates' };
    } else {
      errors[field] = { code: null, kind: issue.code === 'too_big' ? 'length' : 'other' };
    }
  }
  return { body: null, errors };
}

/** What a link field resolves to as the owner types: the canonical URL, an error code, or nothing yet. */
export type LinkPreview =
  | { readonly state: 'empty' }
  | { readonly state: 'ok'; readonly url: string }
  | { readonly state: 'error'; readonly code: string };

export function socialPreview(platform: SocialPlatform, input: string): LinkPreview {
  if (!input.trim()) return { state: 'empty' };
  const r = normaliseSocialLink(platform, input);
  return r.ok ? { state: 'ok', url: r.url } : { state: 'error', code: r.code };
}

export function externalPreview(input: string, blockedHosts: readonly string[] = []): LinkPreview {
  if (!input.trim()) return { state: 'empty' };
  const r = normaliseExternalUrl(input, { blockedHosts });
  return r.ok ? { state: 'ok', url: r.url } : { state: 'error', code: r.code };
}

/** The staff app's own host, refused as a guest link (as the API does with its origins). */
export function staffHosts(hostname: string | null | undefined): string[] {
  const h = (hostname ?? '').toLowerCase();
  return h.includes('.') && !/^\d+(\.\d+){3}$/.test(h) ? [h] : [];
}

// ── Accent readout ─────────────────────────────────────────────────────────

export interface AccentReadout {
  /** The typed colour isn't `#RRGGBB` yet. */
  readonly invalid: boolean;
  /** No compliant token set: guests see the base palette's own colour. */
  readonly fallback: boolean;
  /** The text/link shade had to move away from the fill to stay readable. */
  readonly inkAdjusted: boolean;
  readonly warnings: readonly AccentWarning[];
}

const close = (a: { l: number; c: number; h: number }, b: { l: number; c: number; h: number }) =>
  Math.abs(a.l - b.l) < 0.01;

export function accentReadout(hex: string, base: BusinessPalette): AccentReadout {
  const normal = normaliseAccentHex(hex);
  if (!normal) return { invalid: true, fallback: false, inkAdjusted: false, warnings: [] };
  const tokens = deriveAccentTokens(normal, base);
  return {
    invalid: false,
    fallback: !tokens,
    inkAdjusted: !!tokens && (!close(tokens.light.primaryInk, tokens.light.primary) || !close(tokens.dark.primaryInk, tokens.dark.primary)),
    warnings: accentWarnings(normal, base),
  };
}

/** The palette guests see for this draft. */
export function guestBase(d: GuestDraft, businessPalette: string | null | undefined): BusinessPalette {
  return d.base === 'app' ? resolveBusinessPalette(businessPalette) : d.base;
}

export const isBusinessPalette = (v: unknown): v is BusinessPalette =>
  typeof v === 'string' && (BUSINESS_PALETTES as readonly string[]).includes(v);

// ── Preview ────────────────────────────────────────────────────────────────

/** The identity data the guest pages reuse (the settings GET's `sources`). */
export interface GuestSources {
  readonly description: string | null;
  readonly address: string | null;
  readonly hasMapPin: boolean;
  readonly contact: { readonly phone: string | null; readonly email: string | null; readonly website: string | null };
}

/**
 * The guest slice the preview renders for one surface: `projectStorefront`
 * (the API's own projection) over the draft as it stands, links and text
 * normalised by the same rules, invalid entries dropped as the server would.
 * The announcement's day window is not applied (the form says when it
 * shows), so a scheduled one can be previewed.
 */
export function previewStorefront(
  d: GuestDraft,
  surface: StorefrontSurface,
  sources: GuestSources,
  businessPalette: string | null | undefined,
): PublicStorefront {
  const raw = rawSettings(d);
  const storefront = {
    ...raw,
    announcement: raw.announcement ? { ...raw.announcement, startsAt: null, endsAt: null } : null,
  };
  return projectStorefront(
    {
      description: sources.description,
      // One line is all the guest pages show; the pin only decides whether
      // the About sheet has a map (the preview never opens it).
      address: { street: sources.address ?? '', ...(sources.hasMapPin ? { lat: 0, lng: 0 } : {}) },
      contact: sources.contact,
      timezone: 'UTC',
      settings: { palette: businessPalette, storefront },
    },
    surface,
    new Date(),
    deriveAccentTokens,
  );
}

/** When the announcement shows, from its dates and today's (`YYYY-MM-DD`). */
export type AnnouncementWindow = 'none' | 'now' | 'scheduled' | 'ended';

export function announcementWindow(
  a: Pick<GuestDraft['announcement'], 'text' | 'startsAt' | 'endsAt'>,
  today: string,
): AnnouncementWindow {
  if (!a.text.trim()) return 'none';
  if (a.endsAt && a.endsAt < today) return 'ended';
  if (a.startsAt && a.startsAt > today) return 'scheduled';
  return 'now';
}

export const LIMITS = STOREFRONT_LIMITS;
