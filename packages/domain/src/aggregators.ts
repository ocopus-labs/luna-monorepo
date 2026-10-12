/**
 * Swiggy & Zomato orders on the POS, phase A (restroiq-gaps-brief §3, AG-01):
 * the cashier keys in an order the delivery app already took, names the app
 * and its order id, and the books treat it as an e-commerce-operator supply.
 *
 * Under section 9(5) of the CGST Act (restaurant services, from 1 Jan 2022)
 * the operator pays the 5% GST on food sold through it, so the restaurant
 * charges none, issues no tax invoice of its own for the sale, and reports
 * the value in GSTR-1 Table 14(b) against the operator's GSTIN. **Every tax
 * statement here is for the CA to confirm (D-AG-4).**
 *
 * Pure: the API derives the tax treatment and validates the settings with
 * these, and the web app labels and previews with them.
 */
import { GSTIN_PATTERN } from './onboarding';

/** `Order.channel`: which app an `aggregator` order came through. */
export const AGGREGATOR_CHANNELS = ['swiggy', 'zomato', 'other'] as const;
export type AggregatorChannel = (typeof AGGREGATOR_CHANNELS)[number];

export function isAggregatorChannel(value: unknown): value is AggregatorChannel {
  return typeof value === 'string' && (AGGREGATOR_CHANNELS as readonly string[]).includes(value);
}

export interface AggregatorChannelInfo {
  readonly label: string;
  /**
   * The operator pays GST on these supplies under s.9(5). True for every
   * channel today: Swiggy and Zomato are e-commerce operators, and "Other
   * app" stands for the rest (magicpin, ONDC buyer apps), which are too.
   * **CA to confirm** for any app that is not an e-commerce operator.
   */
  readonly operatorPaysGst: boolean;
  /**
   * The categorical chart accent (`chart-1..8`) for chips. Names only, never
   * the platforms' brand colours or logos (D-AG-7, trademark).
   */
  readonly accent: 'chart-1' | 'chart-3' | 'chart-4';
}

/**
 * Accents are picked away from the platforms' own orange and red, so a chip
 * never reads as their brand (D-AG-7).
 */
export const AGGREGATOR_CHANNEL_INFO: Readonly<Record<AggregatorChannel, AggregatorChannelInfo>> = {
  swiggy: { label: 'Swiggy', operatorPaysGst: true, accent: 'chart-1' },
  zomato: { label: 'Zomato', operatorPaysGst: true, accent: 'chart-4' },
  other: { label: 'Other app', operatorPaysGst: true, accent: 'chart-3' },
};

export function aggregatorChannelLabel(channel: string | null | undefined): string {
  return isAggregatorChannel(channel) ? AGGREGATOR_CHANNEL_INFO[channel].label : 'Online app';
}

/** Who the money and the GST go to, in a sentence: "Swiggy", or "the app" for Other. */
export function aggregatorPayee(channel: string | null | undefined): string {
  return isAggregatorChannel(channel) && channel !== 'other'
    ? AGGREGATOR_CHANNEL_INFO[channel].label
    : 'the app';
}

/**
 * `Order.taxRegime`, set by the server only. `regular`: the restaurant
 * charges and reports GST as usual. `ecom_9_5`: the operator pays it (s.9(5));
 * the order carries no output GST and is reported in Table 14(b).
 *
 * Named apart from `TAX_REGIMES` (`misc.ts`), which is the business's
 * country regime (`gst_india`, `vat_eu`, …), not a per-order treatment.
 */
export const ORDER_TAX_REGIMES = ['regular', 'ecom_9_5'] as const;
export type OrderTaxRegime = (typeof ORDER_TAX_REGIMES)[number];

/**
 * The tax treatment for an order, from what the server knows about it, never
 * from the client: an `aggregator` order through a channel whose operator
 * pays GST is `ecom_9_5`; everything else is `regular`.
 */
export function orderTaxRegimeFor(
  orderSource: string | null | undefined,
  channel: string | null | undefined,
): OrderTaxRegime {
  if (orderSource !== 'aggregator' || !isAggregatorChannel(channel)) return 'regular';
  return AGGREGATOR_CHANNEL_INFO[channel].operatorPaysGst ? 'ecom_9_5' : 'regular';
}

/**
 * The bill line printed instead of GST on a 9(5) order: "GST payable by
 * Swiggy (e-commerce operator) under section 9(5)". Placeholder wording from
 * the brief; **CA to confirm** (D-AG-4).
 */
export function section95BillLine(channel: string | null | undefined): string {
  return `GST payable by ${aggregatorPayee(channel)} (e-commerce operator) under section 9(5)`;
}

/** The short form for the POS bill panel: "Tax paid by Swiggy (9(5))". */
export function section95ShortLine(channel: string | null | undefined): string {
  return `Tax paid by ${aggregatorPayee(channel)} (9(5))`;
}

// ── The app's order id ─────────────────────────────────────────────────

export const EXTERNAL_ORDER_ID_MAX_LENGTH = 40;
/** Letters, digits, `-`, `_` and `/`, starting with a letter or digit. */
export const EXTERNAL_ORDER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_/-]*$/;

/**
 * The app's order id as stored and compared: trimmed, a leading `#` (the
 * apps print "#4521") and inner spaces dropped, upper-cased so "ab12" and
 * "AB12" are one order. Null when nothing valid is left.
 */
export function normalizeExternalOrderId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().replace(/^#+/, '').replace(/\s+/g, '').toUpperCase();
  if (!value || value.length > EXTERNAL_ORDER_ID_MAX_LENGTH) return null;
  return EXTERNAL_ORDER_ID_PATTERN.test(value) ? value : null;
}

/** "Swiggy #4521", for chips, KOT headers and order rows. */
export function aggregatorOrderLabel(
  channel: string | null | undefined,
  externalOrderId: string | null | undefined,
): string {
  const label = aggregatorChannelLabel(channel);
  return externalOrderId ? `${label} #${externalOrderId}` : label;
}

// ── Settings › Online apps (`settings.aggregators`) ────────────────────

/** Commission estimates only: 0–60 % (no app charges more). */
export const AGGREGATOR_COMMISSION_MAX = 60;

export interface AggregatorChannelSettings {
  readonly channel: AggregatorChannel;
  /** Offered on the POS "Online app" sheet. */
  readonly enabled: boolean;
  /**
   * The operator's GSTIN for this state, as printed on its invoices to the
   * restaurant. Table 14(b) is reported against it; empty until the owner or
   * the CA fills it in.
   */
  readonly operatorGstin: string | null;
  /** For the estimated commission and net in reports only. Null = not set. */
  readonly commissionPct: number | null;
}

export interface AggregatorSettings {
  readonly channels: readonly AggregatorChannelSettings[];
}

/** Swiggy and Zomato are offered out of the box; "Other app" is opt-in. */
export const DEFAULT_AGGREGATOR_SETTINGS: AggregatorSettings = {
  channels: AGGREGATOR_CHANNELS.map((channel) => ({
    channel,
    enabled: channel !== 'other',
    operatorGstin: null,
    commissionPct: null,
  })),
};

function clampCommission(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(Math.min(AGGREGATOR_COMMISSION_MAX, n) * 100) / 100;
}

function cleanGstin(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toUpperCase();
  return GSTIN_PATTERN.test(v) ? v : null;
}

/**
 * `settings.aggregators` read leniently: every channel present once, in
 * `AGGREGATOR_CHANNELS` order, unknown keys dropped, a malformed GSTIN or
 * commission read as unset. A business that never saved gets the defaults.
 */
export function aggregatorSettingsOf(settings: unknown): AggregatorSettings {
  const raw = (settings as { aggregators?: { channels?: unknown } } | null | undefined)
    ?.aggregators?.channels;
  const saved = new Map<string, Record<string, unknown>>();
  if (Array.isArray(raw)) {
    for (const row of raw as Array<Record<string, unknown>>) {
      if (row && isAggregatorChannel(row.channel) && !saved.has(row.channel)) {
        saved.set(row.channel, row);
      }
    }
  }
  return {
    channels: DEFAULT_AGGREGATOR_SETTINGS.channels.map((d) => {
      const row = saved.get(d.channel);
      if (!row) return d;
      return {
        channel: d.channel,
        enabled: typeof row.enabled === 'boolean' ? row.enabled : d.enabled,
        operatorGstin: cleanGstin(row.operatorGstin),
        commissionPct: clampCommission(row.commissionPct),
      };
    }),
  };
}

export function aggregatorChannelSettings(
  settings: AggregatorSettings,
  channel: AggregatorChannel,
): AggregatorChannelSettings {
  return settings.channels.find((c) => c.channel === channel) ?? {
    channel,
    enabled: false,
    operatorGstin: null,
    commissionPct: null,
  };
}

/** Channels the POS sheet offers, in order. */
export function enabledAggregatorChannels(settings: AggregatorSettings): AggregatorChannel[] {
  return settings.channels.filter((c) => c.enabled).map((c) => c.channel);
}
