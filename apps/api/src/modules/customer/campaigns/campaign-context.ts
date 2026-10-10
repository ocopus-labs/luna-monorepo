import { Prisma } from '@prisma/client';
import { resolveBusinessPalette } from '@ocopus/domain';
import { brandFromBusiness } from 'src/lib/branding/brand';
import {
  frequencyWindowStart,
  readCampaignSettings,
  type CampaignSendSettings,
} from 'src/lib/customers';
import { primaryFrontendUrl } from 'src/lib/common/utils/frontend-url.util';

/** What a campaign send needs to know about the business. */
export interface CampaignBusinessContext {
  restaurantId: string;
  businessName: string;
  timezone: string;
  settings: CampaignSendSettings;
  campaignsOn: boolean;
  loyaltyOn: boolean;
  /** Settings value, else the business address (default — confirm). */
  postalAddress: string | null;
  fromName: string;
  accent: string | null;
  logoUrl: string | null;
  /** The business's web palette name (`settings.palette`). */
  palette: string;
}

type Db = Pick<Prisma.TransactionClient, 'restaurant'>;

export async function loadCampaignContext(
  db: Db,
  restaurantId: string,
): Promise<CampaignBusinessContext | null> {
  const biz = await db.restaurant.findUnique({
    where: { id: restaurantId },
    select: {
      name: true,
      timezone: true,
      settings: true,
      enabledFeatures: true,
      address: true,
      logo: true,
    },
  });
  if (!biz) return null;
  const settings = readCampaignSettings(biz.settings);
  const brand = brandFromBusiness(biz);
  const settingsObj = (biz.settings ?? {}) as Record<string, unknown>;
  const branding = (settingsObj.branding ?? {}) as Record<string, unknown>;
  const hasAccent =
    typeof branding.color === 'string' || typeof branding.accent === 'string';
  return {
    restaurantId,
    businessName: biz.name,
    timezone: biz.timezone || 'Asia/Kolkata',
    settings,
    campaignsOn: biz.enabledFeatures.includes('campaigns'),
    loyaltyOn: biz.enabledFeatures.includes('loyalty'),
    postalAddress: settings.postalAddress ?? brand.address ?? null,
    fromName: settings.fromName ?? biz.name,
    accent: hasAccent ? brand.accent : null,
    logoUrl: brand.logoUrl ?? null,
    palette: resolveBusinessPalette(settingsObj.palette),
  };
}

/** The web page a person opens from the footer link. */
export function unsubscribePageUrl(token: string): string {
  return `${primaryFrontendUrl().replace(/\/$/, '')}/unsubscribe/${token}`;
}

/**
 * The RFC 8058 one-click target (a POST, no interaction), on an origin that
 * routes `/api/**` to this API: `API_PUBLIC_URL` when set, else
 * `AUTH_BASE_URL` (required; Better Auth's `/api/auth` lives on the same
 * routing), else the web origin (dev, through the Vite proxy).
 */
export function unsubscribeOneClickUrl(token: string): string {
  const base = (
    process.env.API_PUBLIC_URL ||
    process.env.AUTH_BASE_URL ||
    primaryFrontendUrl()
  ).replace(/\/$/, '');
  return `${base}/api/v1/public/unsubscribe/${token}`;
}

/**
 * The audience breakdown SQL: one row per audience member with the first
 * exclusion reason that applies (NULL = will receive), in the order the brief
 * lists them: no email → unsubscribed → no consent → contacted recently.
 * `members` selects `customer_id`; only active customers ever qualify.
 */
export function audienceReasonsSql(
  restaurantId: string,
  members: Prisma.Sql,
  settings: CampaignSendSettings,
  now: Date,
  excludeCampaignId: string | null,
): Prisma.Sql {
  const since = frequencyWindowStart(now, settings.frequencyCap.days);
  const notThis = excludeCampaignId
    ? Prisma.sql`AND r.campaign_id <> ${excludeCampaignId}`
    : Prisma.empty;
  return Prisma.sql`
    SELECT m.customer_id,
      CASE
        WHEN c.email IS NULL OR c.email = '' THEN 'no_email'
        WHEN cc.state = 'unsubscribed' THEN 'unsubscribed'
        WHEN cc.state IS DISTINCT FROM 'granted' THEN 'no_consent'
        WHEN f.n >= ${settings.frequencyCap.count} THEN 'frequency_cap'
        ELSE NULL
      END AS reason
    FROM (${members}) m
    JOIN customers c ON c.id = m.customer_id AND c.restaurant_id = ${restaurantId}
    LEFT JOIN customer_consents cc
      ON cc.restaurant_id = ${restaurantId} AND cc.customer_id = m.customer_id
     AND cc.channel = 'email' AND cc.purpose = 'marketing'
    LEFT JOIN LATERAL (
      SELECT COUNT(*) AS n FROM campaign_recipients r
      WHERE r.restaurant_id = ${restaurantId} AND r.customer_id = m.customer_id
        AND r.channel = 'email' ${notThis}
        AND ((r.status = 'sent' AND r.sent_at >= ${since}) OR r.status = 'sending')
    ) f ON TRUE`;
}

export interface AudienceCounts {
  total: number;
  willReceive: number;
  excluded: {
    noEmail: number;
    unsubscribed: number;
    noConsent: number;
    frequencyCap: number;
  };
}

export function countsFromReasonRows(
  rows: Array<{ reason: string | null; n: bigint | number }>,
): AudienceCounts {
  const by = new Map(rows.map((r) => [r.reason, Number(r.n)]));
  const excluded = {
    noEmail: by.get('no_email') ?? 0,
    unsubscribed: by.get('unsubscribed') ?? 0,
    noConsent: by.get('no_consent') ?? 0,
    frequencyCap: by.get('frequency_cap') ?? 0,
  };
  const willReceive = by.get(null) ?? 0;
  return {
    total:
      willReceive +
      excluded.noEmail +
      excluded.unsubscribed +
      excluded.noConsent +
      excluded.frequencyCap,
    willReceive,
    excluded,
  };
}
