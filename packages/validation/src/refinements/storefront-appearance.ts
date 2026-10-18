import { z } from 'zod';
import {
  BUSINESS_PALETTES,
  SOCIAL_PLATFORMS,
  STOREFRONT_FONTS,
  STOREFRONT_LIMITS,
  STOREFRONT_LINK_KINDS,
  STOREFRONT_SURFACES,
  STOREFRONT_THEME_MODES,
  cleanGuestText,
  normaliseAccentHex,
  normaliseExternalUrl,
  normaliseSocialLink,
  storefrontDay,
  type SocialPlatform,
  type StorefrontLinkError,
} from '@ocopus/domain';

/**
 * Settings › Guest pages form (GC1): the same `@ocopus/domain` rules the API
 * runs, so a field error here is the error the server would send. Each
 * custom issue carries the API's code in `params.code` (an `ERROR_CODES`
 * key) for the screen to word through `err_<code>`; the English message is
 * the fallback. Outputs are the normalised values the API stores.
 */

const LINK_MESSAGES: Record<StorefrontLinkError, string> = {
  STOREFRONT_LINK_INVALID: 'Enter a full https link.',
  STOREFRONT_LINK_HOST_NOT_ALLOWED: "That site can't be linked from your guest pages.",
};

const issue = (ctx: z.RefinementCtx, code: string, message: string) =>
  ctx.addIssue({ code: 'custom', message, params: { code } });

/** One social platform's field: empty → null, else the canonical URL. */
export const storefrontSocialFieldSchema = (platform: SocialPlatform) =>
  z
    .string()
    .max(STOREFRONT_LIMITS.url)
    .nullish()
    .transform((v, ctx): string | null => {
      if (!v || !cleanGuestText(v)) return null;
      const r = normaliseSocialLink(platform, v);
      if (r.ok) return r.url;
      issue(ctx, r.code, LINK_MESSAGES[r.code]);
      return z.NEVER;
    });

/** A generic link (extra links, the announcement link). `blockedHosts` = the staff app's own. */
export const storefrontExternalUrlSchema = (blockedHosts: readonly string[] = []) =>
  z
    .string()
    .max(STOREFRONT_LIMITS.url)
    .transform((v, ctx): string => {
      const r = normaliseExternalUrl(v, { blockedHosts });
      if (r.ok) return r.url;
      issue(ctx, r.code, LINK_MESSAGES[r.code]);
      return z.NEVER;
    });

/** `#rrggbb` (any case, trimmed) → lowercase; empty → null. */
export const storefrontAccentSchema = z
  .string()
  .nullish()
  .transform((v, ctx): string | null => {
    if (!v || !v.trim()) return null;
    const hex = normaliseAccentHex(v);
    if (hex) return hex;
    issue(ctx, 'STOREFRONT_ACCENT_INVALID', 'Pick a colour as #RRGGBB.');
    return z.NEVER;
  });

const guestText = (max: number, opts: { multiline?: boolean } = {}) =>
  z
    .string()
    .max(max, `Keep it under ${max} characters`)
    .nullish()
    .transform((v) => {
      const s = cleanGuestText(v ?? '', opts).slice(0, max);
      return s || null;
    });

const day = z
  .string()
  .nullish()
  .transform((v, ctx): string | null => {
    if (!v) return null;
    const d = storefrontDay(v);
    if (d) return d;
    issue(ctx, 'BAD_REQUEST', 'Pick a date.');
    return z.NEVER;
  });

const toggles = z.object({ cover: z.boolean(), featured: z.boolean(), quickActions: z.boolean() });

/** The whole form → the `PUT …/storefront/settings` body (without `expectedVersion`). */
export const storefrontAppearanceSchema = (opts: { blockedHosts?: readonly string[] } = {}) => {
  const url = storefrontExternalUrlSchema(opts.blockedHosts);
  return z.object({
    theme: z.object({
      basePalette: z.enum(BUSINESS_PALETTES).nullable(),
      accent: storefrontAccentSchema,
      mode: z.enum(STOREFRONT_THEME_MODES),
      font: z.enum(STOREFRONT_FONTS),
    }),
    cover: z.object({
      url: z.string().max(STOREFRONT_LIMITS.url).nullable(),
      alt: guestText(STOREFRONT_LIMITS.coverAlt).transform((v) => v ?? ''),
    }),
    announcement: z
      .object({
        text: z.string().max(STOREFRONT_LIMITS.announcement, 'Keep it under 140 characters'),
        link: z
          .string()
          .nullish()
          .transform((v) => (v && v.trim() ? v : null))
          .pipe(url.nullable()),
        startsAt: day,
        endsAt: day,
        surfaces: z.array(z.enum(STOREFRONT_SURFACES)).max(STOREFRONT_SURFACES.length),
      })
      .nullable()
      .transform((a, ctx) => {
        if (!a) return null;
        const text = cleanGuestText(a.text).slice(0, STOREFRONT_LIMITS.announcement);
        if (!text) return null;
        if (a.startsAt && a.endsAt && a.endsAt < a.startsAt) {
          ctx.addIssue({ code: 'custom', message: 'The end date is before the start date.', path: ['endsAt'] });
          return z.NEVER;
        }
        return { ...a, text, surfaces: STOREFRONT_SURFACES.filter((s) => a.surfaces.includes(s)) };
      }),
    about: guestText(STOREFRONT_LIMITS.about, { multiline: true }),
    contactVisibility: z.object({
      phone: z.boolean(),
      email: z.boolean(),
      address: z.boolean(),
      map: z.boolean(),
      hours: z.boolean(),
    }),
    social: z
      .object(
        Object.fromEntries(SOCIAL_PLATFORMS.map((p) => [p, storefrontSocialFieldSchema(p)])) as Record<
          SocialPlatform,
          ReturnType<typeof storefrontSocialFieldSchema>
        >,
      )
      .partial()
      .transform((s) =>
        Object.fromEntries(Object.entries(s).filter(([, v]) => v)) as Partial<Record<SocialPlatform, string>>,
      ),
    links: z
      .array(
        z.object({
          label: z
            .string()
            .max(STOREFRONT_LIMITS.linkLabel, 'Keep the label under 40 characters')
            .transform((v) => cleanGuestText(v))
            .pipe(z.string().min(1, 'Add a label')),
          url,
          kind: z.enum(STOREFRONT_LINK_KINDS),
        }),
      )
      .max(STOREFRONT_LIMITS.links, `Up to ${STOREFRONT_LIMITS.links} links`),
    featured: z.object({
      title: guestText(STOREFRONT_LIMITS.featuredTitle),
      itemIds: z
        .array(z.string().min(1))
        .max(STOREFRONT_LIMITS.featured, `Up to ${STOREFRONT_LIMITS.featured} dishes`)
        .refine((ids) => new Set(ids).size === ids.length, 'A dish is picked twice'),
    }),
    surfaces: z.object({ online: toggles, table: toggles }),
  });
};
export type StorefrontAppearanceInput = z.input<ReturnType<typeof storefrontAppearanceSchema>>;
export type StorefrontAppearanceOutput = z.output<ReturnType<typeof storefrontAppearanceSchema>>;
