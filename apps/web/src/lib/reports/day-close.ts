import { formatMoney, formatTime, signedMoney, type DayCloseData } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import type { Fact } from '@ocopus/ui';

/**
 * CQ-21 (R-19): the day close page's fact rows. Each value is one server
 * figure, formatted; nothing is added up here (the totals come from the
 * server too: `payments.netAmount`, `drawers.difference`).
 */

export interface DayCloseFormat {
  currency: string;
  timeZone: string;
}

type Drawers = NonNullable<DayCloseData['drawers']>;
type TaxRows = NonNullable<DayCloseData['taxByRate']>;

export function salesFacts(d: DayCloseData, f: DayCloseFormat): Fact[] {
  const s = d.summary;
  const fm = (v: number) => formatMoney(v, f.currency);
  return [
    {
      id: 'gross',
      label: m.dash_an_gross_sales(),
      value: fm(s.grossSales),
      sub: m.dash_rep_gross_sales_hint(),
    },
    { id: 'refunds', label: m.dash_an_refunds(), value: signedMoney(-s.refunds, f.currency) },
    { id: 'discounts', label: m.dash_rep_discounts(), value: fm(s.discounts) },
    ...(s.serviceCharge !== 0
      ? [{ id: 'service', label: m.dash_rep_service_charge(), value: fm(s.serviceCharge) }]
      : []),
    {
      id: 'taxable',
      label: m.dash_rep_taxable_value(),
      value: fm(s.taxableValue),
      sub: m.dash_rep_net_before_tax(),
    },
    { id: 'tax', label: m.dash_rep_of_which_tax(), value: fm(s.tax) },
  ];
}

/** Tenders that moved money that day, then the server's "money taken". */
export function tenderFacts(d: DayCloseData, f: DayCloseFormat): Fact[] {
  const fm = (v: number) => formatMoney(v, f.currency);
  const used = d.payments.methods.filter((x) => x.count > 0 || x.net !== 0 || x.refunds !== 0);
  return [
    ...used.map((x) => ({
      id: x.key,
      label: x.label,
      value: fm(x.net),
      sub:
        x.refunds > 0
          ? m.dash_dc_tender_sub_refunds({
              count: x.count,
              shown: x.count.toLocaleString('en-IN'),
              refunds: fm(x.refunds),
            })
          : m.dash_dc_tender_sub({ count: x.count, shown: x.count.toLocaleString('en-IN') }),
    })),
    { id: 'total', label: m.dash_dc_money_taken(), value: fm(d.payments.netAmount) },
  ];
}

/** One row per drawer closed that day (its stored figures), then the server's Σ. */
export function drawerFacts(d: Drawers, f: DayCloseFormat): Fact[] {
  const fm = (v: number | null) => (v === null ? '—' : formatMoney(v, f.currency));
  const short = (v: number) =>
    v === 0 ? m.dash_dc_balanced() : signedMoney(v, f.currency, 'always');
  return [
    ...d.sessions.map((x) => {
      const time = formatTime(x.closedAt, { timeZone: f.timeZone });
      return {
        id: x.id,
        label: x.closedBy
          ? m.dash_dc_drawer_closed_by({ time, name: x.closedBy })
          : m.dash_dc_drawer_closed({ time }),
        value: x.difference === null ? '—' : short(x.difference),
        tone: (x.difference ?? 0) < 0 ? ('destructive' as const) : ('default' as const),
        sub: m.dash_dc_drawer_sub({ expected: fm(x.expectedAmount), counted: fm(x.countedAmount) }),
      };
    }),
    {
      id: 'total',
      label: m.dash_dc_drawer_total(),
      value: short(d.difference),
      tone: d.difference < 0 ? ('destructive' as const) : ('default' as const),
    },
  ];
}

export function taxFacts(rows: TaxRows, f: DayCloseFormat): Fact[] {
  const fm = (v: number) => formatMoney(v, f.currency);
  return rows.map((r) => ({
    id: String(r.rate),
    label: m.dash_dc_tax_rate({ rate: r.rate.toLocaleString('en-IN') }),
    value: fm(r.totalTax),
    sub:
      r.igst > 0
        ? m.dash_dc_tax_sub_igst({ taxable: fm(r.taxableValue), igst: fm(r.igst) })
        : m.dash_dc_tax_sub({ taxable: fm(r.taxableValue), cgst: fm(r.cgst), sgst: fm(r.sgst) }),
  }));
}
