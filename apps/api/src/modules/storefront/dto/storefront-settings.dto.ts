import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  ACCENT_WARNINGS,
  BUSINESS_PALETTES,
  GUEST_LANGUAGES,
  STOREFRONT_FONTS,
  STOREFRONT_HOME_ACTIONS,
  STOREFRONT_HOME_LANDINGS,
  STOREFRONT_LIMITS,
  STOREFRONT_LINK_KINDS,
  STOREFRONT_SURFACES,
  STOREFRONT_THEME_MODES,
  type AccentWarning,
  type BusinessPalette,
  type GuestLanguage,
  type StorefrontFont,
  type StorefrontHomeAction,
  type StorefrontHomeLanding,
  type StorefrontLinkKind,
  type StorefrontSurface,
  type StorefrontThemeMode,
} from '@ocopus/domain';

/*
 * Settings › Guest pages (`settings.storefront`, GC1). The DTOs check shape
 * and lengths; the service then runs the shared `@ocopus/domain` rules
 * (link normalisation and host allow-lists, our-cloud cover, accent hex,
 * text cleaning) and stores only the normalised values. Nested classes are
 * reused by the response so the contract has one shape.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Optional and nullable: skip the checks for null or a missing key. */
const nullable = (_: object, v: unknown) => v !== null && v !== undefined;
/** Required but nullable: only null skips the checks (a missing key fails). */
const notNull = (_: object, v: unknown) => v !== null;

export class StorefrontThemeDto {
  /** One of the curated palettes; null = the business palette (Settings › Appearance). */
  @ApiProperty({ enum: BUSINESS_PALETTES, nullable: true, type: String })
  @ValidateIf(notNull)
  @IsIn(BUSINESS_PALETTES)
  basePalette: BusinessPalette | null;

  /** `#rrggbb`; null = the base palette's own primary. Anything else is STOREFRONT_ACCENT_INVALID. */
  @ApiProperty({ type: String, nullable: true, example: '#ffd400' })
  @ValidateIf(notNull)
  @IsString()
  @MaxLength(16)
  accent: string | null;

  /** `auto` follows the guest's device; `light`/`dark` force it at every width. */
  @ApiProperty({ enum: STOREFRONT_THEME_MODES })
  @IsIn(STOREFRONT_THEME_MODES)
  mode: StorefrontThemeMode;

  /** Heading font for the name, section titles and the item sheet; body stays Inter. */
  @ApiProperty({ enum: STOREFRONT_FONTS })
  @IsIn(STOREFRONT_FONTS)
  font: StorefrontFont;
}

export class StorefrontCoverDto {
  /**
   * A `POST …/storefront/cover` result for THIS business (our cloud,
   * `storefront-covers/<businessId>/`); anything else is
   * STOREFRONT_IMAGE_NOT_OURS.
   * Null removes the cover (the old image is deleted after the save).
   */
  @ApiProperty({ type: String, nullable: true })
  @ValidateIf(notNull)
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.url)
  url: string | null;

  /** Alt text; empty = decorative. */
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.coverAlt)
  alt: string;
}

/**
 * i18n PR 4: owner text in Hindi / Marathi. English is the field itself;
 * a language left out shows the English. Cleaned like the field (bidi and
 * control characters stripped) before it is stored.
 */
export class StorefrontAnnouncementTranslationsDto {
  @IsOptional()
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.announcement)
  hi?: string;

  @IsOptional()
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.announcement)
  mr?: string;
}

export class StorefrontAboutTranslationsDto {
  @IsOptional()
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.about)
  hi?: string;

  @IsOptional()
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.about)
  mr?: string;
}

export class StorefrontFeaturedTitleTranslationsDto {
  @IsOptional()
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.featuredTitle)
  hi?: string;

  @IsOptional()
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.featuredTitle)
  mr?: string;
}

/**
 * i18n PR 4: the languages guests may pick on the guest pages, and the one
 * they get when their browser asks for none of them. `default` must be one of
 * `offered`.
 */
export class StorefrontLanguagesDto {
  @ApiProperty({ enum: GUEST_LANGUAGES, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(GUEST_LANGUAGES.length)
  @ArrayUnique()
  @IsIn(GUEST_LANGUAGES, { each: true })
  offered: GuestLanguage[];

  @ApiProperty({ enum: GUEST_LANGUAGES })
  @IsIn(GUEST_LANGUAGES)
  default: GuestLanguage;
}

export class StorefrontAnnouncementDto {
  /** Plain text, one line. */
  @IsString()
  @MinLength(1)
  @MaxLength(STOREFRONT_LIMITS.announcement)
  text: string;

  /** Optional "Details" link (https, public host, no aggregator). */
  @ApiProperty({ type: String, nullable: true })
  @ValidateIf(notNull)
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.url)
  link: string | null;

  /** First day shown, `YYYY-MM-DD` on the outlet's clock; null = from now. */
  @ApiProperty({ type: String, nullable: true, example: '2026-10-24' })
  @ValidateIf(notNull)
  @Matches(DAY, { message: 'startsAt must be YYYY-MM-DD' })
  startsAt: string | null;

  /** Last day shown (inclusive); null = until cleared. */
  @ApiProperty({ type: String, nullable: true, example: '2026-10-26' })
  @ValidateIf(notNull)
  @Matches(DAY, { message: 'endsAt must be YYYY-MM-DD' })
  endsAt: string | null;

  /** Where it shows. */
  @ApiProperty({ enum: STOREFRONT_SURFACES, isArray: true })
  @IsArray()
  @ArrayMaxSize(STOREFRONT_SURFACES.length)
  @IsIn(STOREFRONT_SURFACES, { each: true })
  surfaces: StorefrontSurface[];

  /** i18n PR 4: the text in Hindi / Marathi. */
  @IsOptional()
  @ValidateNested()
  @Type(() => StorefrontAnnouncementTranslationsDto)
  translations?: StorefrontAnnouncementTranslationsDto;
}

export class StorefrontContactVisibilityDto {
  /** The business phone (`contact.phone`), off by default. */
  @IsBoolean()
  phone: boolean;
  /** The business email (`contact.email`), off by default. */
  @IsBoolean()
  email: boolean;
  /** One address line. */
  @IsBoolean()
  address: boolean;
  /** The map pin (`address.lat/lng`), lazy-loaded in the info sheet. */
  @IsBoolean()
  map: boolean;
  /** Opening hours. */
  @IsBoolean()
  hours: boolean;
}

/** Handle or URL in; the canonical https URL is stored. Null or empty removes it. */
export class StorefrontSocialDto {
  @ApiProperty({ type: String, nullable: true, required: false })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.url)
  instagram?: string | null;

  @ApiProperty({ type: String, nullable: true, required: false })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.url)
  facebook?: string | null;

  @ApiProperty({ type: String, nullable: true, required: false })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.url)
  whatsapp?: string | null;

  @ApiProperty({ type: String, nullable: true, required: false })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.url)
  googleReviews?: string | null;

  @ApiProperty({ type: String, nullable: true, required: false })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.url)
  x?: string | null;

  @ApiProperty({ type: String, nullable: true, required: false })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.url)
  youtube?: string | null;
}

export class StorefrontLinkDto {
  @IsString()
  @MinLength(1)
  @MaxLength(STOREFRONT_LIMITS.linkLabel)
  label: string;

  /** https, any public host except aggregators and the staff app. */
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.url)
  url: string;

  @ApiProperty({ enum: STOREFRONT_LINK_KINDS })
  @IsIn(STOREFRONT_LINK_KINDS)
  kind: StorefrontLinkKind;
}

export class StorefrontFeaturedDto {
  /** Section title; null = "Chef's picks". */
  @ApiProperty({ type: String, nullable: true })
  @ValidateIf(notNull)
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.featuredTitle)
  title: string | null;

  /** Menu item ids of this business, in display order. */
  @IsArray()
  @ArrayMaxSize(STOREFRONT_LIMITS.featured)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  itemIds: string[];

  /** i18n PR 4: the title in Hindi / Marathi. */
  @IsOptional()
  @ValidateNested()
  @Type(() => StorefrontFeaturedTitleTranslationsDto)
  titleTranslations?: StorefrontFeaturedTitleTranslationsDto;
}

export class StorefrontSurfaceTogglesDto {
  /** Show the cover image. */
  @IsBoolean()
  cover: boolean;
  /** Show the featured row. */
  @IsBoolean()
  featured: boolean;
  /** Show "Surprise me" and the other quick actions. */
  @IsBoolean()
  quickActions: boolean;
}

export class StorefrontSurfacesDto {
  @ValidateNested()
  @Type(() => StorefrontSurfaceTogglesDto)
  online: StorefrontSurfaceTogglesDto;

  @ValidateNested()
  @Type(() => StorefrontSurfaceTogglesDto)
  table: StorefrontSurfaceTogglesDto;
}

/**
 * Settings › Guest pages › Home (consumer-pages-plan v2, CX1): what
 * `/<slug>` opens and which home actions the owner took off.
 */
export class StorefrontHomeDto {
  /** `auto` = the ordering page when online ordering is on, else the home. */
  @ApiProperty({ enum: STOREFRONT_HOME_LANDINGS })
  @IsIn(STOREFRONT_HOME_LANDINGS)
  landing: StorefrontHomeLanding;

  /** Home actions to hide. */
  @ApiProperty({ enum: STOREFRONT_HOME_ACTIONS, isArray: true })
  @IsArray()
  @ArrayMaxSize(STOREFRONT_HOME_ACTIONS.length)
  @ArrayUnique()
  @IsIn(STOREFRONT_HOME_ACTIONS, { each: true })
  hidden: StorefrontHomeAction[];
}

/** Settings › Guest pages › Reviews (consumer-pages-plan v2, CX1). */
export class StorefrontReviewsDto {
  /** Show verified visit reviews publicly (off by default). */
  @IsBoolean()
  public: boolean;

  /** With `public`, show dish ratings on the menu too. */
  @IsBoolean()
  dishReviews: boolean;
}

/** The multipart form of `POST …/storefront/cover` (`file` is read by the interceptor). */
export class StorefrontCoverUploadDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description:
      'JPEG, PNG or WebP, at most 5 MB; 1200 × 600 or larger recommended.',
  })
  file?: unknown;
}

/**
 * `PUT …/storefront/settings`. Every top-level key is optional: a key left
 * out keeps its saved value, a key sent replaces it (`social` and `links`
 * as a whole).
 */
export class UpdateStorefrontSettingsDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => StorefrontThemeDto)
  theme?: StorefrontThemeDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => StorefrontCoverDto)
  cover?: StorefrontCoverDto;

  /** Null clears it. */
  @ApiProperty({
    type: StorefrontAnnouncementDto,
    nullable: true,
    required: false,
  })
  @IsOptional()
  @ValidateIf(nullable)
  @ValidateNested()
  @Type(() => StorefrontAnnouncementDto)
  announcement?: StorefrontAnnouncementDto | null;

  /** Plain text (paragraphs kept) shown instead of the business description; null = the description. */
  @ApiProperty({ type: String, nullable: true, required: false })
  @IsOptional()
  @ValidateIf(nullable)
  @IsString()
  @MaxLength(STOREFRONT_LIMITS.about)
  about?: string | null;

  /** i18n PR 4: `about` in Hindi / Marathi; null clears them. */
  @ApiProperty({
    type: StorefrontAboutTranslationsDto,
    nullable: true,
    required: false,
  })
  @IsOptional()
  @ValidateIf(nullable)
  @ValidateNested()
  @Type(() => StorefrontAboutTranslationsDto)
  aboutTranslations?: StorefrontAboutTranslationsDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => StorefrontContactVisibilityDto)
  contactVisibility?: StorefrontContactVisibilityDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => StorefrontSocialDto)
  social?: StorefrontSocialDto;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(STOREFRONT_LIMITS.links)
  @ValidateNested({ each: true })
  @Type(() => StorefrontLinkDto)
  links?: StorefrontLinkDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => StorefrontFeaturedDto)
  featured?: StorefrontFeaturedDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => StorefrontSurfacesDto)
  surfaces?: StorefrontSurfacesDto;

  /** i18n PR 4: the guest languages. */
  @IsOptional()
  @ValidateNested()
  @Type(() => StorefrontLanguagesDto)
  languages?: StorefrontLanguagesDto;

  /** CX1: the business home and what `/<slug>` opens. */
  @IsOptional()
  @ValidateNested()
  @Type(() => StorefrontHomeDto)
  home?: StorefrontHomeDto;

  /** CX1: public reviews. */
  @IsOptional()
  @ValidateNested()
  @Type(() => StorefrontReviewsDto)
  reviews?: StorefrontReviewsDto;

  /**
   * Pricing v3 §3.6: show "Powered by Luna" in the guest footer. Off is
   * honoured (and savable) only with `white-label` (PRO); else 403
   * `FEATURE_NOT_IN_PLAN` with `details.fields`.
   */
  @IsOptional()
  @IsBoolean()
  poweredBy?: boolean;

  /** The section version the form loaded (409 `SETTINGS_CONFLICT` if it moved). */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

// ── Response ──────────────────────────────────────────────────────────────

/** The saved section (normalised), every key present. */
export class StorefrontSettingsViewDto {
  theme: StorefrontThemeDto;
  cover: StorefrontCoverDto;
  @ApiProperty({ type: StorefrontAnnouncementDto, nullable: true })
  announcement: StorefrontAnnouncementDto | null;
  @ApiProperty({ type: String, nullable: true })
  about: string | null;
  /** i18n PR 4: absent when there are none. */
  aboutTranslations?: StorefrontAboutTranslationsDto;
  contactVisibility: StorefrontContactVisibilityDto;
  social: StorefrontSocialDto;
  links: StorefrontLinkDto[];
  featured: StorefrontFeaturedDto;
  surfaces: StorefrontSurfacesDto;
  languages: StorefrontLanguagesDto;
  home: StorefrontHomeDto;
  reviews: StorefrontReviewsDto;
  /** Pricing v3 §3.6: the owner's "Powered by Luna" switch (default on). */
  poweredBy: boolean;
}

/** An OKLCH colour as numbers (L 0–1, C, H degrees). */
export class StorefrontOklchDto {
  l: number;
  c: number;
  h: number;
}

/** One mode's derived guest tokens. */
export class StorefrontAccentModeTokensDto {
  primary: StorefrontOklchDto;
  primaryForeground: StorefrontOklchDto;
  primaryInk: StorefrontOklchDto;
  ring: StorefrontOklchDto;
  accent: StorefrontOklchDto;
  accentForeground: StorefrontOklchDto;
}

export class StorefrontAccentTokensDto {
  light: StorefrontAccentModeTokensDto;
  dark: StorefrontAccentModeTokensDto;
}

export class StorefrontDerivedDto {
  /** The palette guests see: the storefront base, else the business palette. */
  @ApiProperty({ enum: BUSINESS_PALETTES })
  basePalette: BusinessPalette;
  /** The AA-checked tokens for the accent; null without an accent or on fallback. */
  @ApiProperty({ type: StorefrontAccentTokensDto, nullable: true })
  accent: StorefrontAccentTokensDto | null;
  /** An accent is saved but no compliant token set exists: guests see the base primary. */
  accentFallback: boolean;
  /** Advice, never a block (`accent_near_status`: reads like an error or success colour). */
  @ApiProperty({ enum: ACCENT_WARNINGS, isArray: true })
  warnings: AccentWarning[];
}

export class StorefrontContactSourceDto {
  @ApiProperty({ type: String, nullable: true })
  phone: string | null;
  @ApiProperty({ type: String, nullable: true })
  email: string | null;
  @ApiProperty({ type: String, nullable: true })
  website: string | null;
}

/** Identity data the guest pages reuse, edited in Business details and Hours. */
export class StorefrontSourcesDto {
  @ApiProperty({ type: String, nullable: true })
  logo: string | null;
  @ApiProperty({ type: String, nullable: true })
  description: string | null;
  /** One address line, as guests would see it. */
  @ApiProperty({ type: String, nullable: true })
  address: string | null;
  /** The address has a map pin (needed for the map). */
  hasMapPin: boolean;
  contact: StorefrontContactSourceDto;
  hoursConfigured: boolean;
}

export class StorefrontPolicyDto {
  /** "Powered by Luna" shows in the guest footer. */
  poweredBy: boolean;
  /** Whether this business may turn it off (`white-label`, PRO). */
  poweredByRemovable: boolean;
  /**
   * Pricing v3 §3.5: the plan publishes the theme, announcement, featured
   * row and links (`guest-page-themes`, STARTER). False: they are kept but
   * guests see basic identity only, and changing them is 403.
   */
  themes: boolean;
}

/** `GET|PUT …/storefront/settings`. */
export class StorefrontSettingsResponseDto {
  settings: StorefrontSettingsViewDto;
  /** Send back as `expectedVersion`; a stale one is 409 SETTINGS_CONFLICT. */
  version: number;
  derived: StorefrontDerivedDto;
  sources: StorefrontSourcesDto;
  policy: StorefrontPolicyDto;
}

// ── Public (guest) theme ──────────────────────────────────────────────────

/**
 * The guest page theme a public payload carries (`storefront.theme`): the
 * typed part of the public slice. The other public payloads aren't typed in
 * the contract; client-core parses them (`parsePublicStorefront`).
 */
export class PublicStorefrontThemeDto {
  @ApiProperty({ enum: STOREFRONT_THEME_MODES })
  mode: StorefrontThemeMode;
  @ApiProperty({ enum: STOREFRONT_FONTS })
  font: StorefrontFont;
  /** The storefront base, else the business palette. */
  @ApiProperty({ enum: BUSINESS_PALETTES })
  basePalette: BusinessPalette;
  /** AA-checked tokens; null = the base palette's own primary. */
  @ApiProperty({ type: StorefrontAccentTokensDto, nullable: true })
  accent: StorefrontAccentTokensDto | null;
}

/** `storefront` on the guest privacy notice: the theme and the guest languages (i18n PR 4). */
export class PublicStorefrontThemeOnlyDto {
  theme: PublicStorefrontThemeDto;
  languages: StorefrontLanguagesDto;
}
