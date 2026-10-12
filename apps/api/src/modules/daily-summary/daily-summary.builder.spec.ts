import {
  DAILY_SUMMARY_TEMPLATE_BODY,
  buildDailySummary,
  formatSummaryMoney,
  renderTemplate,
  summaryDayLabel,
  type DailySummaryFigures,
} from './daily-summary.builder';

/** The §1.6 example day: Apla Adda, Saturday 11 October 2026. */
function figures(over: Partial<DailySummaryFigures> = {}): DailySummaryFigures {
  return {
    businessName: 'Apla Adda',
    day: '2026-10-10',
    currency: 'INR',
    sections: ['sales', 'orders', 'top_items', 'payments', 'cash', 'low_stock'],
    closedDay: false,
    inventoryAvailable: true,
    sales: {
      netSales: 48250,
      bills: 132,
      refunds: 0,
      averageBill: 365.53,
      otherCurrencyRows: 0,
    },
    lastWeek: { netSales: 43080, bills: 120 },
    orders: { placed: 132, cancelled: 3 },
    apps: { netSales: 0, bills: 0 },
    topItems: [
      { name: 'Masala Chai', quantity: 61 },
      { name: 'Paneer Tikka', quantity: 38 },
      { name: 'Veg Biryani', quantity: 22 },
    ],
    payments: [
      { method: 'cash', net: 14100 },
      { method: 'upi', net: 29400 },
      { method: 'card', net: 4750 },
    ],
    cash: {
      closedSessions: 1,
      difference: -220,
      closedBy: 'Ravi Kumar',
      closedAt: '11:42 pm',
    },
    lowStock: { names: ['Paneer', 'Milk'], total: 4 },
    ...over,
  };
}

const build = (f: DailySummaryFigures) =>
  buildDailySummary(f, 'restaurant/apla-adda/dashboard');

describe('DailySummaryBuilder (restroiq-gaps-brief §1.6, WA-05)', () => {
  it('renders the §1.6 example line for line, in template order', () => {
    const m = build(figures());
    expect(m.kind).toBe('summary');
    expect(m.params).toEqual([
      'Apla Adda',
      'Sat 10 Oct',
      '₹48,250 (↑ 12% vs last Sat)',
      '132 · Avg ₹365.53 · Cancelled 3',
      'Masala Chai ×61, Paneer Tikka ×38, Veg Biryani ×22',
      'UPI ₹29,400 · Cash ₹14,100 · Card ₹4,750',
      '—',
      'Short ₹220 (closed by Ravi 11:42 pm)',
      'Paneer, Milk +2 more',
    ]);
    expect(m.text).toContain('Net sales: ₹48,250 (↑ 12% vs last Sat)');
    expect(m.text).toContain('Reply STOP to stop these messages.');
    expect(m.dashboardPath).toBe('restaurant/apla-adda/dashboard');
    expect(m.subject).toBe('Apla Adda · Sat 10 Oct: net sales ₹48,250');
  });

  it('fits Meta: 9 body variables, none empty, no newline/tab or 4 spaces', () => {
    const m = build(figures({ businessName: 'Line\nbreak' }));
    const vars = (DAILY_SUMMARY_TEMPLATE_BODY.match(/\{\{\d+\}\}/g) ?? [])
      .length;
    expect(m.params).toHaveLength(vars);
    expect(vars).toBe(9);
    for (const p of m.params) {
      expect(p.length).toBeGreaterThan(0);
      expect(p).not.toMatch(/[\n\t]| {4}/);
    }
    // The body neither starts nor ends with a variable (Meta rejects that).
    expect(DAILY_SUMMARY_TEMPLATE_BODY.startsWith('{{')).toBe(false);
    expect(DAILY_SUMMARY_TEMPLATE_BODY.trimEnd().endsWith('}}')).toBe(false);
  });

  describe('comparison with the same weekday last week', () => {
    it('shows a drop with ↓', () => {
      const m = build(figures({ lastWeek: { netSales: 52000, bills: 140 } }));
      expect(m.params[2]).toBe('₹48,250 (↓ 7% vs last Sat)');
    });
    it('says "same as" at 0%', () => {
      const m = build(figures({ lastWeek: { netSales: 48250, bills: 130 } }));
      expect(m.params[2]).toBe('₹48,250 (same as last Sat)');
    });
    it('is hidden when last week had no sales', () => {
      expect(build(figures({ lastWeek: null })).params[2]).toBe('₹48,250');
      expect(
        build(figures({ lastWeek: { netSales: 0, bills: 0 } })).params[2],
      ).toBe('₹48,250');
    });
  });

  it('never adds another currency: shows the primary one and points to the app', () => {
    const m = build(
      figures({ sales: { ...figures().sales, otherCurrencyRows: 2 } }),
    );
    expect(m.params[2]).toBe(
      '₹48,250 (↑ 12% vs last Sat) + other currencies in the app',
    );
  });

  it('formats paise exactly and never rounds silently', () => {
    expect(formatSummaryMoney(48249.6, 'INR')).toBe('₹48,249.60');
    expect(formatSummaryMoney(100000, 'INR')).toBe('₹1,00,000');
    expect(formatSummaryMoney(-500, 'INR')).toBe('-₹500');
    expect(formatSummaryMoney(12.5, 'USD')).toBe('$12.50');
  });

  describe('app orders (Swiggy, Zomato; order_source aggregator, PR #162)', () => {
    it('get a "Via apps" line and stay inside net sales', () => {
      const m = build(
        figures({
          apps: { netSales: 12300, bills: 18 },
          payments: [
            { method: 'upi', net: 29400 },
            { method: 'aggregator', net: 12300 },
          ],
        }),
      );
      expect(m.params[6]).toBe('₹12,300 from 18 orders (in net sales)');
      // The app's payment is a receivable, not money the business took.
      expect(m.params[5]).toBe('UPI ₹29,400');
      expect(m.lines.map((l) => l.key)).toContain('apps');
    });
    it('say "1 order" for one', () => {
      expect(
        build(figures({ apps: { netSales: 450, bills: 1 } })).params[6],
      ).toBe('₹450 from 1 order (in net sales)');
    });
  });

  describe('cash drawer', () => {
    it('is "Balanced" at zero', () => {
      const m = build(
        figures({
          cash: {
            closedSessions: 1,
            difference: 0,
            closedBy: 'Ravi',
            closedAt: '11:42 pm',
          },
        }),
      );
      expect(m.params[7]).toBe('Balanced (closed by Ravi 11:42 pm)');
    });
    it('sums several drawers and names nobody', () => {
      const m = build(
        figures({
          cash: {
            closedSessions: 2,
            difference: 50,
            closedBy: null,
            closedAt: null,
          },
        }),
      );
      expect(m.params[7]).toBe('Over ₹50 across 2 drawers');
    });
    it('says no drawer closed when the business uses drawers', () => {
      const m = build(
        figures({
          cash: {
            closedSessions: 0,
            difference: 0,
            closedBy: null,
            closedAt: null,
          },
        }),
      );
      expect(m.params[7]).toBe('No drawer closed');
    });
    it('is skipped for a business with no drawer sessions', () => {
      const m = build(figures({ cash: null }));
      expect(m.params[7]).toBe('—');
      expect(m.lines.map((l) => l.key)).not.toContain('cash');
    });
  });

  it('hides low stock without Inventory (Growth)', () => {
    const m = build(figures({ inventoryAvailable: false }));
    expect(m.params[8]).toBe('—');
  });

  it('renders a switched-off section as "—" and leaves it out of the email lines', () => {
    const m = build(figures({ sections: ['sales', 'orders'] }));
    expect(m.params.slice(4)).toEqual(['—', '—', '—', '—', '—']);
    expect(m.lines.map((l) => l.key)).toEqual(['sales', 'orders']);
  });

  it('a quiet day still sends "No sales recorded"', () => {
    const m = build(
      figures({
        sales: {
          netSales: 0,
          bills: 0,
          refunds: 0,
          averageBill: null,
          otherCurrencyRows: 0,
        },
        orders: { placed: 0, cancelled: 0 },
        topItems: [],
        payments: [],
        cash: {
          closedSessions: 0,
          difference: 0,
          closedBy: null,
          closedAt: null,
        },
        lowStock: { names: [], total: 0 },
      }),
    );
    expect(m.kind).toBe('quiet');
    expect(m.params[2]).toBe('No sales recorded');
    expect(m.params.slice(3)).toEqual(['—', '—', '—', '—', '—', '—']);
    expect(m.subject).toBe('Apla Adda · Sat 10 Oct: no sales recorded');
  });

  const quietDay = {
    sales: {
      netSales: 0,
      bills: 0,
      refunds: 0,
      averageBill: null,
      otherCurrencyRows: 0,
    },
    orders: { placed: 0, cancelled: 0 },
  };

  it('a quiet day the opening hours mark closed sends nothing', () => {
    expect(build(figures({ ...quietDay, closedDay: true }))).toBeNull();
  });

  it('a closed weekday the business opened anyway still sends its summary', () => {
    const m = build(figures({ closedDay: true }));
    expect(m?.kind).toBe('summary');
    expect(m?.params[2]).toContain('₹48,250');
  });

  it('hides the comparison when last week only had refunds', () => {
    const m = build(figures({ lastWeek: { netSales: -200, bills: 0 } }));
    expect(m?.params[2]).toBe('₹48,250');
  });

  it('a day with sales only in another currency is not quiet and points to the app', () => {
    const m = build(
      figures({
        ...quietDay,
        sales: { ...quietDay.sales, otherCurrencyRows: 3 },
      }),
    );
    expect(m?.kind).toBe('summary');
    expect(m?.params[2]).toContain('+ other currencies in the app');
  });

  it('a refund-only day is not quiet: net sales can be negative', () => {
    const m = build(
      figures({
        sales: {
          netSales: -500,
          bills: 0,
          refunds: 500,
          averageBill: null,
          otherCurrencyRows: 0,
        },
        orders: { placed: 0, cancelled: 0 },
        lastWeek: null,
      }),
    );
    expect(m.kind).toBe('summary');
    expect(m.params[2]).toBe('-₹500');
  });

  it('labels a calendar day without a zone shift', () => {
    expect(summaryDayLabel('2026-10-11')).toBe('Sun 11 Oct');
    expect(renderTemplate('a {{2}} b {{1}}', ['x', 'y'])).toBe('a y b x');
  });
});
