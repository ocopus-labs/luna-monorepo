import { dateLocaleOf, pick, type ServerLocale } from 'src/lib/i18n/locale';
import {
  DAILY_SUMMARY_COPY,
  type DailySummaryCopy,
} from './daily-summary-copy';
import { Prisma } from '@prisma/client';
import {
  DAILY_SUMMARY_EMPTY_LINE,
  WHATSAPP_TEMPLATES,
  type DailySummarySection,
} from '@ocopus/domain';
import { cleanTemplateParam } from 'src/lib/whatsapp/whatsapp-provider';

/**
 * `DailySummaryBuilder` (restroiq-gaps-brief §1.6, WA-05): the figures of one
 * business day → the `daily_summary_v1` template parameters, plus the same
 * lines for the email and the preview. Pure: no clock, no database. Every
 * money figure arrives already computed by the reporting library in the
 * business currency (other currencies excluded and counted, never added) and
 * is only formatted here.
 *
 * Rules (§1.6):
 * - a **closed** weekday (opening hours say so) with no sales sends
 *   nothing: `null` (a business that opened anyway gets its summary);
 * - a **quiet** day (no bills, no orders, no refunds) sends "No sales
 *   recorded" with the other lines "—";
 * - the comparison is the same weekday last week, hidden when that day had
 *   no sales;
 * - a switched-off or unavailable section renders "—" (Meta forbids an empty
 *   variable and a newline inside one, so each line is its own variable);
 * - app orders (Swiggy, Zomato, …; `order_source = 'aggregator'`) count in
 *   net sales, as on Analytics › Sales, and get their own "Via apps" line;
 *   their "paid to the app" payment is left out of the payments line, which
 *   is money the business took itself;
 * - cash variance is the sum over drawers closed that day: "Balanced" at 0,
 *   the closer named only when one drawer closed; the line is skipped when
 *   the business has never used a drawer.
 */

export interface DailySummaryFigures {
  businessName: string;
  /** `YYYY-MM-DD`, the business day on the business clock. */
  day: string;
  currency: string;
  /** The sections the business picked. */
  sections: readonly DailySummarySection[];
  /** The weekday is marked closed in opening hours. */
  closedDay: boolean;
  /** Inventory is on and granted (low stock needs it, Growth). */
  inventoryAvailable: boolean;
  sales: {
    netSales: number;
    bills: number;
    refunds: number;
    averageBill: number | null;
    /** Invoices or credit notes that day in another currency (not added). */
    otherCurrencyRows: number;
  };
  /** Same weekday last week; null when that day had no sales. */
  lastWeek: { netSales: number; bills: number } | null;
  orders: { placed: number; cancelled: number };
  /** Sales of app orders that day (already inside `sales`). */
  apps: { netSales: number; bills: number };
  /** Top items by quantity (non-cancelled lines of the day's invoices). */
  topItems: readonly { name: string; quantity: number }[];
  /** Net money taken per method that day (refunds out), app payments excluded. */
  payments: readonly { method: string; net: number }[];
  /**
   * Drawers: null when the business has never had one (line skipped).
   * Otherwise the sessions closed that day.
   */
  cash: {
    closedSessions: number;
    /** Σ difference (actual − expected) over those sessions. */
    difference: number;
    /** Only when exactly one session closed. */
    closedBy: string | null;
    /** `h:mm am` on the business clock, only with `closedBy`. */
    closedAt: string | null;
  } | null;
  /** Inventory items at or below par now (out first). */
  lowStock: { names: readonly string[]; total: number };
}

export type DailySummaryLineKey =
  'sales' | 'orders' | 'top_items' | 'payments' | 'apps' | 'cash' | 'low_stock';

export interface DailySummaryLine {
  key: DailySummaryLineKey;
  label: string;
  value: string;
}

export interface DailySummaryMessage {
  kind: 'summary' | 'quiet';
  day: string;
  /** `Sat 11 Oct`. */
  dayLabel: string;
  /** `daily_summary_v1` body parameters, in template order. */
  params: string[];
  /** The lines that carry something (email and preview list). */
  lines: DailySummaryLine[];
  /** The whole WhatsApp message as the recipient sees it. */
  text: string;
  /** Email subject. */
  subject: string;
  /** The template's "Open dashboard" button suffix. */
  dashboardPath: string;
  /** The language the words are in (i18n PR 5); absent = English (older jobs). */
  locale?: ServerLocale;
}

/** The registered `daily_summary_v1` body (WA-01 registers exactly this). */
export const DAILY_SUMMARY_TEMPLATE_BODY = DAILY_SUMMARY_COPY.en.templateBody;
export const DAILY_SUMMARY_TEMPLATE_FOOTER =
  DAILY_SUMMARY_COPY.en.templateFooter;
export const DAILY_SUMMARY_TEMPLATE_BUTTON =
  DAILY_SUMMARY_COPY.en.templateButton;

/** Template order of the lines (params 3–9). */
const LINE_ORDER: readonly DailySummaryLineKey[] = [
  'sales',
  'orders',
  'top_items',
  'payments',
  'apps',
  'cash',
  'low_stock',
];

/** `₹48,250`, or `₹48,249.60` when there are paise: never a silent rounding. */
export function formatSummaryMoney(amount: number, currency: string): string {
  const value = new Prisma.Decimal(amount).toDecimalPlaces(2).toNumber();
  const whole = Number.isInteger(value);
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: whole ? 0 : 2,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(whole ? 0 : 2)}`;
  }
}

const count = (n: number) => new Intl.NumberFormat('en-IN').format(n);

/** The date locale: English keeps `Sat 11 Oct`; hi/mr local names, 0–9. */
const dayLocale = (locale: ServerLocale) =>
  locale === 'en' ? 'en-GB' : dateLocaleOf(locale);

/** `2026-10-11` → `Sat 11 Oct` (a calendar day: no zone). */
export function summaryDayLabel(
  day: string,
  locale: ServerLocale = 'en',
): string {
  const d = new Date(`${day}T00:00:00Z`);
  const weekday = d.toLocaleDateString(dayLocale(locale), {
    weekday: 'short',
    timeZone: 'UTC',
  });
  const date = d.toLocaleDateString(dayLocale(locale), {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
  return `${weekday} ${date}`;
}

const weekdayOf = (day: string, locale: ServerLocale) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(dayLocale(locale), {
    weekday: locale === 'en' ? 'short' : 'long',
    timeZone: 'UTC',
  });

function comparison(
  f: DailySummaryFigures,
  t: DailySummaryCopy,
  locale: ServerLocale,
): string {
  // No bills that day (a refund-only day included): no comparison.
  if (!f.lastWeek || f.lastWeek.bills === 0) return '';
  const prev = new Prisma.Decimal(f.lastWeek.netSales);
  if (prev.isZero()) return '';
  const pct = new Prisma.Decimal(f.sales.netSales)
    .minus(prev)
    .dividedBy(prev.abs())
    .times(100)
    .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();
  const when = weekdayOf(f.day, locale);
  if (pct === 0) return t.sameAs(when);
  return t.versus(pct > 0 ? '↑' : '↓', Math.abs(pct), when);
}

function salesLine(
  f: DailySummaryFigures,
  t: DailySummaryCopy,
  locale: ServerLocale,
): string {
  const money = formatSummaryMoney(f.sales.netSales, f.currency);
  const other = f.sales.otherCurrencyRows > 0 ? t.otherCurrencies : '';
  return `${money}${comparison(f, t, locale)}${other}`;
}

function ordersLine(f: DailySummaryFigures, t: DailySummaryCopy): string {
  const parts = [count(f.orders.placed)];
  if (f.sales.averageBill !== null && f.sales.bills > 0) {
    parts.push(t.avg(formatSummaryMoney(f.sales.averageBill, f.currency)));
  }
  if (f.orders.cancelled > 0)
    parts.push(t.cancelled(count(f.orders.cancelled)));
  return parts.join(' · ');
}

function topItemsLine(f: DailySummaryFigures): string | null {
  const items = f.topItems.filter((i) => i.quantity > 0).slice(0, 3);
  if (items.length === 0) return null;
  return items
    .map(
      (i) =>
        `${i.name.trim().slice(0, 40)} ×${count(Number(new Prisma.Decimal(i.quantity).toDecimalPlaces(3)))}`,
    )
    .join(', ');
}

function paymentsLine(f: DailySummaryFigures, t: DailySummaryCopy): string {
  const byLabel = new Map<string, Prisma.Decimal>();
  for (const p of f.payments) {
    if (p.method === 'aggregator') continue;
    const label = t.methods[p.method] ?? t.methods.other;
    byLabel.set(
      label,
      (byLabel.get(label) ?? new Prisma.Decimal(0)).plus(p.net),
    );
  }
  const rows = [...byLabel.entries()]
    .filter(([, v]) => !v.isZero())
    .sort((a, b) => b[1].comparedTo(a[1]));
  if (rows.length === 0) return t.noPayments;
  return rows
    .map(
      ([label, v]) =>
        `${label} ${formatSummaryMoney(v.toNumber(), f.currency)}`,
    )
    .join(' · ');
}

function appsLine(f: DailySummaryFigures, t: DailySummaryCopy): string | null {
  if (f.apps.bills === 0 && f.apps.netSales === 0) return null;
  return t.apps(
    formatSummaryMoney(f.apps.netSales, f.currency),
    f.apps.bills,
    count(f.apps.bills),
  );
}

function cashLine(f: DailySummaryFigures, t: DailySummaryCopy): string | null {
  const c = f.cash;
  if (!c) return null;
  if (c.closedSessions === 0) return t.noDrawer;
  const diff = new Prisma.Decimal(c.difference);
  const drawers = c.closedSessions > 1 ? t.across(c.closedSessions) : '';
  const who =
    c.closedSessions === 1 && c.closedBy
      ? t.closedBy(c.closedBy.trim().split(/\s+/)[0], c.closedAt ?? null)
      : '';
  if (diff.isZero()) return `${t.balanced}${drawers}${who}`;
  const word = diff.isNegative() ? t.short : t.over;
  return `${word} ${formatSummaryMoney(diff.abs().toNumber(), f.currency)}${drawers}${who}`;
}

function lowStockLine(
  f: DailySummaryFigures,
  t: DailySummaryCopy,
): string | null {
  if (f.lowStock.total === 0) return t.allStocked;
  const shown = f.lowStock.names.slice(0, 2).map((n) => n.trim().slice(0, 30));
  const more = f.lowStock.total - shown.length;
  return `${shown.join(', ')}${more > 0 ? t.more(more) : ''}`;
}

export function buildDailySummary(
  f: DailySummaryFigures,
  dashboardPath: string,
  locale: ServerLocale = 'en',
): DailySummaryMessage | null {
  const t = pick(DAILY_SUMMARY_COPY, locale);
  const dayLabel = summaryDayLabel(f.day, locale);
  const on = new Set(f.sections);
  const quiet =
    f.sales.bills === 0 &&
    f.sales.refunds === 0 &&
    f.sales.netSales === 0 &&
    f.orders.placed === 0 &&
    f.orders.cancelled === 0 &&
    f.sales.otherCurrencyRows === 0;
  // A closed weekday sends nothing, unless the business opened after all.
  if (f.closedDay && quiet) return null;

  const values: Record<DailySummaryLineKey, string | null> = {
    sales: null,
    orders: null,
    top_items: null,
    payments: null,
    apps: null,
    cash: null,
    low_stock: null,
  };
  if (quiet) {
    values.sales = t.noSales;
    // A quiet day can still close a drawer short, or run low on stock.
    if (on.has('cash'))
      values.cash = f.cash && f.cash.closedSessions > 0 ? cashLine(f, t) : null;
    if (on.has('low_stock') && f.inventoryAvailable && f.lowStock.total > 0) {
      values.low_stock = lowStockLine(f, t);
    }
  } else {
    if (on.has('sales')) {
      values.sales = salesLine(f, t, locale);
      values.apps = appsLine(f, t);
    }
    if (on.has('orders')) values.orders = ordersLine(f, t);
    if (on.has('top_items')) values.top_items = topItemsLine(f);
    if (on.has('payments')) values.payments = paymentsLine(f, t);
    if (on.has('cash')) values.cash = cashLine(f, t);
    if (on.has('low_stock') && f.inventoryAvailable)
      values.low_stock = lowStockLine(f, t);
  }

  const business = cleanTemplateParam(f.businessName.slice(0, 60)).replace(
    /^—$/,
    t.yourBusiness,
  );
  const params = [
    business,
    dayLabel,
    ...LINE_ORDER.map((k) => values[k] ?? DAILY_SUMMARY_EMPTY_LINE),
  ].map(cleanTemplateParam);
  const lines = LINE_ORDER.filter((k) => values[k] !== null).map((k) => ({
    key: k,
    label: t.labels[k],
    value: values[k],
  }));
  const text = `${renderTemplate(t.templateBody, params)}\n\n${t.templateFooter}`;
  return {
    kind: quiet ? 'quiet' : 'summary',
    day: f.day,
    dayLabel,
    params,
    lines,
    text,
    subject: quiet
      ? t.subjectQuiet(business, dayLabel)
      : values.sales
        ? t.subjectSales(
            business,
            dayLabel,
            formatSummaryMoney(f.sales.netSales, f.currency),
          )
        : t.subjectPlain(business, dayLabel),
    dashboardPath,
    locale,
  };
}

/** `{{n}}` → the n-th parameter (1-based), as WhatsApp renders it. */
export function renderTemplate(
  body: string,
  params: readonly string[],
): string {
  return body.replace(
    /\{\{(\d+)\}\}/g,
    (_, n: string) => params[Number(n) - 1] ?? '',
  );
}

/** `summary_paused_v1` (sent once when the plan drops below Starter). */
export const SUMMARY_PAUSED_TEMPLATE_BODY =
  'Daily summaries for *{{1}}* on WhatsApp are paused because the business plan changed. An owner can see the details in Settings.';

/** `recipient_verify_v1`: Meta's fixed authentication template text. */
export const RECIPIENT_VERIFY_TEMPLATE_BODY =
  '*{{1}}* is your verification code. For your security, do not share this code.';
export const RECIPIENT_VERIFY_TEMPLATE_FOOTER =
  'This code expires in 10 minutes.';

export const TEMPLATE_NAMES = {
  dailySummary: WHATSAPP_TEMPLATES.dailySummary.name,
  verify: WHATSAPP_TEMPLATES.verify.name,
  paused: WHATSAPP_TEMPLATES.paused.name,
} as const;
