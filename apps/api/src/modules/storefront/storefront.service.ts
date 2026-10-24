import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { storefrontPlanOf, type GuestFeatureState } from 'src/lib/billing';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  DEFAULT_STOREFRONT_SETTINGS,
  SOCIAL_PLATFORMS,
  STOREFRONT_LIMITS,
  STOREFRONT_PLAN_POLICY,
  STOREFRONT_SURFACES,
  STOREFRONT_THEMED_KEYS,
  getFeatureBySlug,
  accentWarnings,
  cleanGuestText,
  normaliseAccentHex,
  normaliseExternalUrl,
  normaliseSocialLink,
  resolveBusinessPalette,
  resolveStorefrontHome,
  resolveStorefrontLanguages,
  resolveStorefrontSettings,
  resolveTextTranslations,
  settingsVersionOf,
  storefrontAddressLine,
  storefrontMapPoint,
  storefrontCoverFolder,
  storefrontCoverPublicId,
  storefrontDay,
  type SocialPlatform,
  type StorefrontLinkError,
  type StorefrontPlan,
  type StorefrontSettings,
} from '@ocopus/domain';
import { CloudinaryService } from 'src/lib/common/upload';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { hasBusinessHours } from 'src/lib/common/utils/business-hours.util';
import { emitSettingsChanged } from 'src/lib/events/settings.events';
import {
  MediaService,
  STOREFRONT_COVER_MAX_DIMENSION,
  type UploadedImageFile,
} from 'src/modules/media';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { catalogReadSource, readCatalogItems } from 'src/modules/catalog';
import type {
  StorefrontSettingsResponseDto,
  UpdateStorefrontSettingsDto,
} from './dto/storefront-settings.dto';
import { memoAccentTokens } from 'src/lib/storefront';

export interface StorefrontActor {
  userId: string;
  ipAddress?: string;
  userAgent?: string;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type StorefrontPatch = Partial<Mutable<StorefrontSettings>>;

interface IdentityRow {
  settings: unknown;
  logo: string | null;
  description: string | null;
  address: unknown;
  contact: unknown;
}

const IDENTITY_SELECT = {
  settings: true,
  logo: true,
  description: true,
  address: true,
  contact: true,
} as const;

const TOP_LEVEL_KEYS = [
  'theme',
  'cover',
  'announcement',
  'about',
  'contactVisibility',
  'social',
  'links',
  'featured',
  'surfaces',
  'aboutTranslations',
  'languages',
  'home',
  'reviews',
  'poweredBy',
] as const satisfies readonly (keyof StorefrontSettings)[];

/**
 * Pricing v3 §3.5–3.6: what a save may not change on this plan. A themed
 * key (theme, announcement, featured row, links) may only change without
 * `guest-page-themes` when it goes back to its default (clearing is always
 * allowed); "Powered by Luna" may only be hidden with `white-label`.
 * Unchanged keys never count, so an owner whose plan lapsed can still save
 * the rest of the form with the old values in it.
 */
export function storefrontPlanBlockedFields(
  current: StorefrontSettings,
  next: StorefrontSettings,
  plan: StorefrontPlan,
): string[] {
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  const blocked: string[] = [];
  if (!plan.themes) {
    for (const k of STOREFRONT_THEMED_KEYS) {
      if (same(current[k], next[k])) continue;
      if (same(next[k], DEFAULT_STOREFRONT_SETTINGS[k])) continue;
      blocked.push(k);
    }
  }
  if (
    !plan.poweredByRemovable &&
    next.poweredBy === false &&
    current.poweredBy !== false
  ) {
    blocked.push('poweredBy');
  }
  return blocked;
}

function planRefusal(fields: string[]): ForbiddenException {
  // One feature per refusal: themes (STARTER) before the mark (PRO).
  const feature = fields.some((f) => f !== 'poweredBy')
    ? STOREFRONT_PLAN_POLICY.themesFeature
    : STOREFRONT_PLAN_POLICY.poweredByRemovalFeature;
  const requiredTier = getFeatureBySlug(feature)?.minimumTier ?? 'ENTERPRISE';
  return new ForbiddenException({
    code: 'FEATURE_NOT_IN_PLAN',
    feature,
    requiredTier,
    details: { feature, requiredTier, fields },
    message: `"${feature}" isn't on this business's plan. The owner can upgrade to turn it on.`,
  });
}

function linkError(
  code: StorefrontLinkError,
  field: string,
): BadRequestException {
  return new BadRequestException({
    code,
    message:
      code === 'STOREFRONT_LINK_HOST_NOT_ALLOWED'
        ? "That site can't be linked from your guest pages."
        : 'Enter a full https link.',
    details: { field },
  });
}

/** What a platform takedown clears (`resetBranding`); the featured title too. */
const BRANDING_RESET = {
  cover: { url: null, alt: '' },
  announcement: null,
  about: null,
  // i18n PR 4: the owner text in other languages goes with it.
  aboutTranslations: undefined,
  social: {},
  links: [],
} as const satisfies Partial<StorefrontSettings>;

const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null;

/**
 * Settings › Guest pages (`settings.storefront`, guest-customization-plan
 * §6.1): read and save the section. Saved under the business row lock with
 * the `storefront` section version (409 SETTINGS_CONFLICT), audited with the
 * changed top-level keys only (never values: an announcement or link is
 * owner text, not ours to copy into the audit trail).
 */
@Injectable()
export class StorefrontService {
  private readonly logger = new Logger(StorefrontService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinary: CloudinaryService,
    private readonly media: MediaService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  /**
   * `access`: the business's access state (`req.businessUser.business`),
   * for what its plan lets the guest pages show (pricing v3 §3.5–3.6).
   */
  async get(
    businessId: string,
    access: GuestFeatureState | null | undefined,
  ): Promise<StorefrontSettingsResponseDto> {
    const row = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: IDENTITY_SELECT,
    });
    if (!row) throw new NotFoundException('Business not found');
    return this.view(row, storefrontPlanOf(access));
  }

  async update(
    businessId: string,
    dto: UpdateStorefrontSettingsDto,
    actor: StorefrontActor,
    access: GuestFeatureState | null | undefined,
  ): Promise<StorefrontSettingsResponseDto> {
    const plan = storefrontPlanOf(access);
    const patch = this.normalise(businessId, dto);
    // Featured ids are checked against this business's own menu, before the
    // transaction (a read the row lock doesn't need).
    if (patch.featured?.itemIds.length) {
      await this.assertFeaturedOnMenu(businessId, patch.featured.itemIds);
    }

    const { row, previousCover, version } = await this.prisma.$transaction(
      async (tx) => {
        const settings = await readSettingsForUpdate(tx, businessId);
        assertSettingsVersion(settings, 'storefront', dto.expectedVersion);
        const current = resolveStorefrontSettings(settings.storefront);
        const merged: StorefrontSettings = { ...current, ...patch };
        // i18n PR 4: no about text (sent or saved) = nothing to translate.
        const next: StorefrontSettings = merged.about
          ? merged
          : { ...merged, aboutTranslations: undefined };
        // Pricing v3 §3.5–3.6: refuse what the plan doesn't include, with
        // the fields named; saved values are kept, never deleted.
        const blocked = storefrontPlanBlockedFields(current, next, plan);
        if (blocked.length) throw planRefusal(blocked);
        const changedKeys = TOP_LEVEL_KEYS.filter(
          (k) => JSON.stringify(current[k]) !== JSON.stringify(next[k]),
        );
        const saved = bumpSettingsVersions({ ...settings, storefront: next }, [
          'storefront',
        ]);
        const row = await tx.business.update({
          where: { id: businessId },
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input (CLAUDE.md: never strip these)
          data: { settings: saved as object },
          select: IDENTITY_SELECT,
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'storefront.updated',
            resource: 'storefront_settings',
            // Keys only, no values.
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
            details: { changedKeys } as object,
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
          },
        });
        return {
          row,
          previousCover:
            current.cover.url !== next.cover.url ? current.cover.url : null,
          version: settingsVersionOf(saved, 'storefront'),
        };
      },
    );

    // After commit: drop a replaced or removed cover at the image host (best
    // effort, never fails the save), then let other devices reload.
    if (previousCover) this.deleteCover(businessId, previousCover);
    emitSettingsChanged(
      this.eventEmitter,
      businessId,
      { versions: { storefront: version } },
      ['storefront'],
    );
    return this.view(row, plan);
  }

  /**
   * Platform takedown (GC4, plan §8): clear what an owner can publish on the
   * guest pages as free text, links or images: the cover, the announcement,
   * the about text, the social and extra links, and the featured row title.
   * The theme, the visibility toggles and the featured dish ids stay (they
   * only pick from our own menu and token set). Same row lock and section
   * version bump as a save, so an owner's open form gets 409 and reloads.
   *
   * Tenant safety: only `businessId`'s row is read and written, and the old
   * cover is deleted only from that business's own folder. `audit` runs
   * inside the transaction with the cleared keys, so the platform audit row
   * commits with the reset or not at all. The tenant audit row (the owner
   * sees it in their activity) names the keys, never the removed values.
   */
  async resetBranding(
    businessId: string,
    actorUserId: string,
    audit: (
      tx: Prisma.TransactionClient,
      clearedKeys: readonly string[],
    ) => Promise<void>,
  ): Promise<{ clearedKeys: string[]; version: number }> {
    const { previousCover, clearedKeys, version } =
      await this.prisma.$transaction(async (tx) => {
        const settings = await readSettingsForUpdate(tx, businessId);
        const current = resolveStorefrontSettings(settings.storefront);
        const next: StorefrontSettings = {
          ...current,
          ...BRANDING_RESET,
          // The title and its translations (i18n PR 4) go; the dish ids stay.
          featured: { title: null, itemIds: current.featured.itemIds },
        };
        const clearedKeys = TOP_LEVEL_KEYS.filter(
          (k) => JSON.stringify(current[k]) !== JSON.stringify(next[k]),
        );
        await audit(tx, clearedKeys);
        if (clearedKeys.length === 0) {
          // Nothing to clear: no write, no version bump (the audit row still
          // records that the takedown was run).
          return {
            previousCover: null,
            clearedKeys,
            version: settingsVersionOf(settings, 'storefront'),
          };
        }
        const saved = bumpSettingsVersions({ ...settings, storefront: next }, [
          'storefront',
        ]);
        await tx.business.update({
          where: { id: businessId },
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input (CLAUDE.md: never strip these)
          data: { settings: saved as object },
          select: { id: true },
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actorUserId,
            action: 'storefront.reset_by_platform',
            resource: 'storefront_settings',
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
            details: { changedKeys: clearedKeys } as object,
          },
        });
        return {
          previousCover: current.cover.url,
          clearedKeys,
          version: settingsVersionOf(saved, 'storefront'),
        };
      });

    if (previousCover) this.deleteCover(businessId, previousCover);
    if (clearedKeys.length > 0) {
      emitSettingsChanged(
        this.eventEmitter,
        businessId,
        { versions: { storefront: version } },
        ['storefront'],
      );
    }
    return { clearedKeys: [...clearedKeys], version };
  }

  /**
   * Store a cover image for this business (`storefront-covers/<businessId>`),
   * with the shared upload checks (5 MB, JPEG/PNG/WebP by content). The URL is
   * then saved with `PUT …/storefront/settings`; nothing is saved here.
   */
  uploadCover(businessId: string, file: UploadedImageFile | undefined) {
    return this.media.uploadImageTo(file, {
      folder: storefrontCoverFolder(businessId),
      maxDimension: STOREFRONT_COVER_MAX_DIMENSION,
    });
  }

  // ── Normalisation ──────────────────────────────────────────────────────

  /** Staff app hosts (`FRONTEND_URL`): a guest page never links into them. */
  private staffHosts(): string[] {
    const raw =
      this.config?.get<string>('FRONTEND_URL') ??
      process.env.FRONTEND_URL ??
      '';
    const hosts: string[] = [];
    for (const origin of raw.split(',')) {
      try {
        const h = new URL(origin.trim()).hostname.toLowerCase();
        // A dev origin (localhost) is refused by the URL rules anyway.
        if (h && h.includes('.')) hosts.push(h);
      } catch {
        // not an origin
      }
    }
    return hosts;
  }

  /** The DTO → normalised section values (only the keys sent). Throws 400 with a code. */
  normalise(
    businessId: string,
    dto: UpdateStorefrontSettingsDto,
  ): StorefrontPatch {
    const patch: StorefrontPatch = {};
    const blockedHosts = this.staffHosts();
    const external = (input: unknown, field: string): string => {
      const r = normaliseExternalUrl(input, { blockedHosts });
      if (r.ok === false) throw linkError(r.code, field);
      return r.url;
    };

    if (dto.theme) {
      let accent: string | null = null;
      if (
        dto.theme.accent !== null &&
        dto.theme.accent !== undefined &&
        dto.theme.accent !== ''
      ) {
        accent = normaliseAccentHex(dto.theme.accent);
        if (!accent) {
          throw new BadRequestException({
            code: 'STOREFRONT_ACCENT_INVALID',
            message: 'Pick a colour as #RRGGBB.',
            details: { field: 'theme.accent' },
          });
        }
      }
      patch.theme = {
        basePalette: dto.theme.basePalette ?? null,
        accent,
        mode: dto.theme.mode,
        font: dto.theme.font,
      };
    }

    if (dto.cover) {
      const url = dto.cover.url ? dto.cover.url.trim() : null;
      const cloud = this.cloudinary.cloudName();
      if (url && (!cloud || !storefrontCoverPublicId(url, cloud, businessId))) {
        throw new BadRequestException({
          code: 'STOREFRONT_IMAGE_NOT_OURS',
          message:
            'Upload the cover here; links to other images are not accepted.',
          details: { field: 'cover.url' },
        });
      }
      patch.cover = {
        url,
        alt: url
          ? cleanGuestText(dto.cover.alt).slice(0, STOREFRONT_LIMITS.coverAlt)
          : '',
      };
    }

    if (dto.announcement !== undefined) {
      const a = dto.announcement;
      const text = a
        ? cleanGuestText(a.text).slice(0, STOREFRONT_LIMITS.announcement)
        : '';
      if (!a || !text) {
        patch.announcement = null;
      } else {
        const startsAt = a.startsAt ? storefrontDay(a.startsAt) : null;
        const endsAt = a.endsAt ? storefrontDay(a.endsAt) : null;
        if ((a.startsAt && !startsAt) || (a.endsAt && !endsAt)) {
          throw new BadRequestException(
            'Announcement dates must be real calendar days (YYYY-MM-DD).',
          );
        }
        if (startsAt && endsAt && endsAt < startsAt) {
          throw new BadRequestException(
            'The announcement ends before it starts.',
          );
        }
        // i18n PR 4: the text in Hindi / Marathi, cleaned the same way.
        const translations = resolveTextTranslations(
          a.translations,
          STOREFRONT_LIMITS.announcement,
        );
        patch.announcement = {
          text,
          link: a.link ? external(a.link, 'announcement.link') : null,
          startsAt,
          endsAt,
          surfaces: STOREFRONT_SURFACES.filter((s) => a.surfaces.includes(s)),
          ...(translations && { translations }),
        };
      }
    }

    if (dto.about !== undefined) {
      const about = cleanGuestText(dto.about, { multiline: true }).slice(
        0,
        STOREFRONT_LIMITS.about,
      );
      patch.about = about || null;
      // No about = nothing to translate.
      if (!patch.about) patch.aboutTranslations = undefined;
    }

    if (dto.aboutTranslations !== undefined && patch.about !== null) {
      patch.aboutTranslations = resolveTextTranslations(
        dto.aboutTranslations,
        STOREFRONT_LIMITS.about,
        true,
      );
    }

    if (dto.contactVisibility) {
      const v = dto.contactVisibility;
      patch.contactVisibility = {
        phone: v.phone,
        email: v.email,
        address: v.address,
        map: v.map,
        hours: v.hours,
      };
    }

    if (dto.social) {
      const social: Partial<Record<SocialPlatform, string>> = {};
      for (const p of SOCIAL_PLATFORMS) {
        const raw = dto.social[p];
        if (raw === null || raw === undefined || !cleanGuestText(raw)) continue;
        const r = normaliseSocialLink(p, raw);
        if (r.ok === false) throw linkError(r.code, `social.${p}`);
        social[p] = r.url;
      }
      patch.social = social;
    }

    if (dto.links) {
      patch.links = dto.links
        .slice(0, STOREFRONT_LIMITS.links)
        .flatMap((l, i) => {
          const label = cleanGuestText(l.label).slice(
            0,
            STOREFRONT_LIMITS.linkLabel,
          );
          if (!label) return [];
          return [
            { label, url: external(l.url, `links.${i}.url`), kind: l.kind },
          ];
        });
    }

    if (dto.featured) {
      const title = cleanGuestText(dto.featured.title).slice(
        0,
        STOREFRONT_LIMITS.featuredTitle,
      );
      const titleTranslations = title
        ? resolveTextTranslations(
            dto.featured.titleTranslations,
            STOREFRONT_LIMITS.featuredTitle,
          )
        : undefined;
      patch.featured = {
        title: title || null,
        itemIds: [...new Set(dto.featured.itemIds)].slice(
          0,
          STOREFRONT_LIMITS.featured,
        ),
        ...(titleTranslations && { titleTranslations }),
      };
    }

    const surfaces = dto.surfaces;
    if (surfaces) {
      const t = (k: 'online' | 'table') => ({
        cover: surfaces[k].cover,
        featured: surfaces[k].featured,
        quickActions: surfaces[k].quickActions,
      });
      patch.surfaces = { online: t('online'), table: t('table') };
    }

    if (dto.languages) {
      // i18n PR 4: a default the owner didn't offer is a 400, not a guess.
      if (!dto.languages.offered.includes(dto.languages.default)) {
        throw new BadRequestException(
          'Pick the default language from the languages you offer.',
        );
      }
      patch.languages = resolveStorefrontLanguages(dto.languages);
    }

    if (dto.home) {
      // The DTO checked the vocabulary; this keeps page order and drops repeats.
      patch.home = resolveStorefrontHome(dto.home);
    }

    if (dto.reviews) {
      patch.reviews = {
        public: dto.reviews.public,
        dishReviews: dto.reviews.dishReviews,
      };
    }

    // Pricing v3 §3.6: the owner's "Powered by Luna" switch (only honoured,
    // and only savable as off, with `white-label`).
    if (typeof dto.poweredBy === 'boolean') patch.poweredBy = dto.poweredBy;

    return patch;
  }

  /** Every id must be an item on THIS business's menu (tenant isolation). */
  private async assertFeaturedOnMenu(
    businessId: string,
    itemIds: readonly string[],
  ): Promise<void> {
    // CAT-5: the named live items of this business's catalog (one
    // statement; the compat copy with CATALOG_READS=json).
    const menu = await readCatalogItems(this.prisma, businessId, {
      ids: itemIds,
      source: catalogReadSource(),
    });
    const known = new Set(
      (Array.isArray(menu.items) ? menu.items : [])
        .map((i) =>
          i && typeof i === 'object' ? (i as { id?: unknown }).id : null,
        )
        .filter((id): id is string => typeof id === 'string'),
    );
    const unknown = itemIds.filter((id) => !known.has(id));
    if (unknown.length) {
      throw new BadRequestException({
        code: 'STOREFRONT_FEATURED_UNKNOWN_ITEM',
        message:
          "Some featured dishes aren't on your menu any more. Pick them again.",
        details: { itemIds: unknown },
      });
    }
  }

  /** Only ever this business's own cover folder (never another tenant's asset). */
  private deleteCover(businessId: string, url: string): void {
    const publicId = storefrontCoverPublicId(
      url,
      this.cloudinary.cloudName(),
      businessId,
    );
    if (!publicId) return;
    // `deleteImage` swallows its own errors; this keeps a rejected promise
    // from ever escaping the request.
    void this.cloudinary.deleteImage(publicId).catch(() => {
      this.logger.warn('Old storefront cover could not be deleted');
    });
  }

  // ── View ───────────────────────────────────────────────────────────────

  private view(
    row: IdentityRow,
    plan: StorefrontPlan,
  ): StorefrontSettingsResponseDto {
    const settings = (row.settings ?? {}) as Record<string, unknown>;
    const s = resolveStorefrontSettings(settings.storefront);
    const basePalette =
      s.theme.basePalette ?? resolveBusinessPalette(settings.palette);
    const accent = s.theme.accent
      ? memoAccentTokens(s.theme.accent, basePalette)
      : null;
    const contact = (row.contact ?? {}) as Record<string, unknown>;
    const address = (row.address ?? {}) as Record<string, unknown>;
    return {
      settings: {
        theme: { ...s.theme },
        cover: { ...s.cover },
        announcement: s.announcement
          ? { ...s.announcement, surfaces: [...s.announcement.surfaces] }
          : null,
        about: s.about,
        ...(s.aboutTranslations && {
          aboutTranslations: { ...s.aboutTranslations },
        }),
        contactVisibility: { ...s.contactVisibility },
        social: { ...s.social },
        links: s.links.map((l) => ({ ...l })),
        featured: {
          title: s.featured.title,
          itemIds: [...s.featured.itemIds],
          ...(s.featured.titleTranslations && {
            titleTranslations: { ...s.featured.titleTranslations },
          }),
        },
        surfaces: {
          online: { ...s.surfaces.online },
          table: { ...s.surfaces.table },
        },
        languages: {
          offered: [...s.languages.offered],
          default: s.languages.default,
        },
        home: { landing: s.home.landing, hidden: [...s.home.hidden] },
        reviews: { ...s.reviews },
        poweredBy: s.poweredBy,
      },
      version: settingsVersionOf(settings, 'storefront'),
      derived: {
        basePalette,
        accent,
        accentFallback: !!s.theme.accent && !accent,
        warnings: s.theme.accent
          ? accentWarnings(s.theme.accent, basePalette)
          : [],
      },
      sources: {
        logo: row.logo ?? null,
        description: str(row.description),
        address: storefrontAddressLine(address),
        hasMapPin: storefrontMapPoint(address) !== null,
        contact: {
          phone: str(contact.phone),
          email: str(contact.email),
          website: str(contact.website),
        },
        hoursConfigured: hasBusinessHours(settings.businessHours as never),
      },
      policy: {
        // What guests see now: the mark unless the plan lets the owner's
        // switch hide it.
        poweredBy: !(plan.poweredByRemovable && s.poweredBy === false),
        poweredByRemovable: plan.poweredByRemovable,
        // Pricing v3 §3.5: theme, announcement, featured row and links
        // publish (else saved but not shown).
        themes: plan.themes,
      },
    };
  }
}
