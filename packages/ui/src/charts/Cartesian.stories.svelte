<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import LineChart from './LineChart.svelte';
  import AreaChart from './AreaChart.svelte';
  import ComboChart from './ComboChart.svelte';
  import ScatterChart from './ScatterChart.svelte';
  import WaterfallChart from './WaterfallChart.svelte';
  import RangeChart from './RangeChart.svelte';
  import BarChart from './BarChart.svelte';
  import ComparisonBars from './ComparisonBars.svelte';
  import { cellMoneyText } from '../page/format';
  import type { ChartSeries, SeriesDatum } from './options/cartesian';
  import type { ScatterPoint } from './options/scatter';
  import type { RangeDatum } from './options/range';

  /**
   * VIZ-2: the cartesian catalog. Each story is a real restaurant question
   * (story data is literal, callers pass preformatted strings). All are in
   * the UI-3 visual baselines, light and dark.
   */
  const { Story } = defineMeta({ title: 'Charts/Cartesian', tags: ['autodocs'] });

  const INR = { kind: 'money', currency: 'INR' } as const;
  const AED = { kind: 'money', currency: 'AED' } as const;
  const COUNT = { kind: 'count' } as const;
  const rs = (v: number) => cellMoneyText(v, 'INR')?.short ?? '';
  const aed = (v: number) => cellMoneyText(v, 'AED')?.short ?? '';

  // Deterministic wobble (no Math.random: the baselines must not move).
  const wobble = (i: number, k = 1) => Math.sin(i * 1.7 + k) * 0.5 + Math.cos(i * 0.6 * k) * 0.5;
  const day = (i: number) => {
    const d = new Date(Date.UTC(2026, 9, 1 + i));
    return {
      label: d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
      long: d.toLocaleDateString('en-IN', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      }),
      weekend: [0, 6].includes(d.getUTCDay()),
    };
  };

  function salesDays(n: number, keys: { key: string; base: number }[], forecastFrom = n) {
    return Array.from({ length: n }, (_, i): SeriesDatum => {
      const d = day(i);
      const values: Record<string, number> = {};
      const display: Record<string, string> = {};
      keys.forEach(({ key, base }, k) => {
        const v = Math.round(base * (d.weekend ? 1.35 : 1) * (1 + 0.18 * wobble(i, k + 1)));
        values[key] = v;
        display[key] = rs(v);
      });
      return {
        id: `d${i}`,
        label: d.label,
        longLabel: d.long,
        values,
        display,
        forecast: i >= forecastFrom,
      };
    });
  }

  const OUTLETS: ChartSeries[] = [
    { key: 'andheri', label: 'Andheri', tone: 1 },
    { key: 'bandra', label: 'Bandra', tone: 2 },
    { key: 'powai', label: 'Powai', tone: 3 },
  ];
  const OUTLET_DAYS = salesDays(14, [
    { key: 'andheri', base: 48000 },
    { key: 'bandra', base: 36000 },
    { key: 'powai', base: 21000 },
  ]);

  const CHANNELS: ChartSeries[] = [
    { key: 'dine', label: 'Dine-in', tone: 1 },
    { key: 'take', label: 'Takeaway', tone: 5 },
    { key: 'online', label: 'Online', tone: 3 },
  ];
  const CHANNEL_DAYS = salesDays(
    14,
    [
      { key: 'dine', base: 42000 },
      { key: 'take', base: 9000 },
      { key: 'online', base: 17000 },
    ],
    11,
  );

  const MODES: ChartSeries[] = [
    { key: 'upi', label: 'UPI', tone: 1 },
    { key: 'card', label: 'Card', tone: 3 },
    { key: 'cash', label: 'Cash', tone: 5 },
  ];
  const MODE_WEEKS = ['W36', 'W37', 'W38', 'W39', 'W40', 'W41', 'W42', 'W43'].map(
    (w, i): SeriesDatum => {
      const upi = 5_20_000 + i * 24_000;
      const card = 2_60_000 - i * 6_000;
      const cash = 1_90_000 - i * 11_000;
      return {
        id: w,
        label: w,
        longLabel: `Week ${w.slice(1)}`,
        values: { upi, card, cash },
        display: { upi: rs(upi), card: rs(card), cash: rs(cash) },
      };
    },
  );

  // Covers per hour, today: the last three hours are the forecast.
  const COVERS: SeriesDatum[] = Array.from({ length: 13 }, (_, i) => {
    const h = i + 11;
    const v = h >= 12 && h <= 14 ? 38 + i * 2 : h >= 19 && h <= 22 ? 52 - (h - 19) * 4 : 14 + i;
    return {
      id: `h${h}`,
      label: `${h}:00`,
      longLabel: `${h}:00 to ${h + 1}:00`,
      values: { covers: v },
      display: { covers: `${v} covers` },
      forecast: h >= 21,
    };
  });

  const YEAR = salesDays(120, [{ key: 'net', base: 64000 }]);

  const NET_DAYS = salesDays(21, [{ key: 'net', base: 52000 }], 21).map((d, i, all) => {
    const window = all.slice(Math.max(0, i - 6), i + 1);
    const avg = Math.round(window.reduce((s, w) => s + (w.values.net ?? 0), 0) / window.length);
    return {
      ...d,
      values: { ...d.values, avg },
      display: { ...d.display, avg: rs(avg) },
    };
  });

  const DISHES: ScatterPoint[] = [
    ['Paneer tikka', 320, 41, 'grill'],
    ['Chicken 65', 290, 88, 'grill'],
    ['Tandoori roti', 40, 310, 'bread'],
    ['Butter naan', 60, 266, 'bread'],
    ['Dal makhani', 260, 112, 'curry'],
    ['Butter chicken', 380, 140, 'curry'],
    ['Malai kofta', 300, 36, 'curry'],
    ['Mutton seekh', 420, 22, 'grill'],
    ['Garlic naan', 80, 190, 'bread'],
    ['Palak paneer', 280, 64, 'curry'],
    ['Fish tikka', 460, 18, 'grill'],
    ['Laccha paratha', 70, 120, 'bread'],
  ].map(([label, price, sold, group], i) => {
    const p = Number(price);
    const s = Number(sold);
    return {
      id: `dish${i}`,
      label: String(label),
      x: p,
      y: s,
      size: p * s,
      group: String(group),
      display: { x: rs(p), y: `${s} sold`, size: rs(p * s) },
    };
  });
  const DISH_GROUPS = [
    { key: 'grill', label: 'Tandoor', tone: 1 as const },
    { key: 'curry', label: 'Curries', tone: 3 as const },
    { key: 'bread', label: 'Breads', tone: 5 as const },
  ];

  const BILLS = Array.from({ length: 2400 }, (_, i): ScatterPoint => {
    const minutes = 12 + ((i * 37) % 90);
    const bill = Math.round(180 + minutes * 22 * (0.6 + ((i * 53) % 100) / 120));
    return {
      id: `b${i}`,
      label: `Bill #${1000 + i}`,
      x: minutes,
      y: bill,
      display: { x: `${minutes} min`, y: rs(bill) },
    };
  });

  const BILL_RANGE: RangeDatum[] = Array.from({ length: 14 }, (_, i) => {
    const d = day(i);
    const low = Math.round(90 + 40 * wobble(i));
    const high = Math.round((d.weekend ? 4200 : 2600) * (1 + 0.15 * wobble(i, 2)));
    const mid = Math.round((d.weekend ? 640 : 480) * (1 + 0.1 * wobble(i, 3)));
    return {
      id: `r${i}`,
      label: d.label,
      longLabel: d.long,
      low,
      high,
      mid,
      display: { low: rs(low), high: rs(high), mid: rs(mid) },
    };
  });

  const STATIONS: RangeDatum[] = [
    ['Tandoor', 6, 21, 11],
    ['Curries', 4, 16, 8],
    ['Chinese', 5, 19, 9],
    ['Desserts', 2, 7, 3],
    ['Bar', 1, 9, 4],
  ].map(([label, low, high, mid]) => ({
    id: String(label),
    label: String(label),
    low: Number(low),
    high: Number(high),
    mid: Number(mid),
    display: { low: `${low} min`, high: `${high} min`, mid: `${mid} min` },
  }));

  const TOP: SeriesDatum[] = [
    ['Butter chicken', 53_200],
    ['Paneer tikka', 41_800],
    ['Dal makhani', 29_100],
    ['Chicken biryani', 26_400],
    ['Garlic naan', 15_200],
    ['Masala chai', 9_600],
  ].map(([label, v]) => ({
    id: String(label),
    label: String(label),
    values: { sales: Number(v) },
    display: { sales: rs(Number(v)) },
  }));

  const VARIANCE: SeriesDatum[] = [
    ['Basmati rice', 4.2],
    ['Paneer', -2.8],
    ['Chicken', -6.5],
    ['Onion', 1.4],
    ['Cream', -1.1],
    ['Ghee', 0.6],
  ].map(([label, v]) => ({
    id: String(label),
    label: String(label),
    values: { kg: Number(v) },
    display: { kg: `${Number(v) > 0 ? '+' : '−'}${Math.abs(Number(v))} kg` },
  }));

  const QUIET: {
    id: string;
    label: string;
    value: number;
    ghost: number;
    display: { value: string; ghost: string };
    pending?: boolean;
  }[] = [9, 10, 11, 12, 13, 14].map((h, i) => {
    const v = [1, 0, 1, 0, 0, 1][i] ?? 0;
    const g = [0, 1, 1, 0, 1, 0][i] ?? 0;
    return {
      id: `q${h}`,
      label: `${h}:00`,
      value: v,
      ghost: g,
      display: { value: `${v} orders`, ghost: `${g} orders` },
      pending: h === 14,
    };
  });

  const DAY_CLOSE = [
    ['open', 'Opening float', 5_000, true],
    ['cash', 'Cash sales', 38_400],
    ['upi', 'UPI sales', 1_12_600],
    ['card', 'Card sales', 54_200],
    ['tips', 'Tips', 3_100],
    ['refund', 'Refunds', -4_800],
    ['payout', 'Supplier payouts', -12_500],
    ['petty', 'Petty cash', -1_900],
    ['settle', 'UPI and card settled', -1_66_800],
    ['drop', 'Safe drop', -20_000],
    ['close', 'Closing float', 7_300, true],
  ].map(([id, label, value, total]) => {
    const v = Number(value);
    return {
      id: String(id),
      label: String(label),
      value: v,
      total: !!total,
      display: total ? rs(v) : `${v < 0 ? '−' : '+'}${rs(Math.abs(v))}`,
    };
  });

  const LONG_OUTLETS: SeriesDatum[] = [
    ['Andheri West (Lokhandwala)', 4_12_000],
    ['Bandra Linking Road', 3_68_000],
    ['Powai Hiranandani Gardens', 2_95_000],
    ['Thane Viviana Mall', 2_41_000],
    ['Navi Mumbai Vashi', 1_86_000],
    ['Lower Parel Kamala Mills', 3_02_000],
    ['Colaba Causeway', 1_54_000],
  ].map(([label, v]) => ({
    id: String(label),
    label: String(label),
    values: { sales: Number(v) },
    display: { sales: rs(Number(v)) },
  }));
</script>

<Story name="LineChart: sales by outlet, average line">
  {#snippet template()}
    <div class="max-w-3xl">
      <LineChart
        label="Net sales by outlet, last 14 days"
        data={OUTLET_DAYS}
        series={OUTLETS}
        scale={INR}
        marks={[{ id: 'avg', value: 48000, label: 'Andheri average ₹48,000' }]}
      />
    </div>
  {/snippet}
</Story>

<Story name="LineChart: covers per hour, step, forecast">
  {#snippet template()}
    <div class="max-w-3xl">
      <LineChart
        label="Covers per hour, today"
        data={COVERS}
        series={[{ key: 'covers', label: 'Covers', tone: 1 }]}
        curve="step"
        fill
        scale={COUNT}
        categoryLabel="Hour"
      />
    </div>
  {/snippet}
</Story>

<Story name="LineChart: 120 days with zoom">
  {#snippet template()}
    <div class="max-w-3xl">
      <LineChart
        label="Net sales by day, since 1 Oct"
        data={YEAR}
        series={[{ key: 'net', label: 'Net sales', tone: 1 }]}
        scale={INR}
        fill
        zoom
        height="h-64"
      />
    </div>
  {/snippet}
</Story>

<Story name="LineChart: one point">
  {#snippet template()}
    <div class="max-w-3xl">
      <LineChart
        label="Net sales, first day"
        data={OUTLET_DAYS.slice(0, 1)}
        series={OUTLETS.slice(0, 1)}
        scale={INR}
      />
    </div>
  {/snippet}
</Story>

<Story name="AreaChart: sales by channel, stacked, forecast">
  {#snippet template()}
    <div class="max-w-3xl">
      <AreaChart
        label="Net sales by channel, last 11 days and forecast"
        data={CHANNEL_DAYS}
        series={CHANNELS}
        scale={INR}
      />
    </div>
  {/snippet}
</Story>

<Story name="AreaChart: payment mix, 100 %">
  {#snippet template()}
    <div class="max-w-3xl">
      <AreaChart
        label="Payment mix by week"
        data={MODE_WEEKS}
        series={MODES}
        stack="percent"
        curve="linear"
        categoryLabel="Week"
      />
    </div>
  {/snippet}
</Story>

<Story name="ComboChart: net sales and the 7-day average, target">
  {#snippet template()}
    <div class="max-w-3xl">
      <ComboChart
        label="Net sales by day with the 7-day average, last 21 days"
        data={NET_DAYS}
        bars={[{ key: 'net', label: 'Net sales', tone: 1 }]}
        lines={[{ key: 'avg', label: '7-day average', tone: 3 }]}
        scale={INR}
        marks={[{ id: 'target', value: 60000, label: 'Target ₹60,000' }]}
      />
    </div>
  {/snippet}
</Story>

<Story name="ScatterChart: dishes, price against units sold (bubbles)">
  {#snippet template()}
    <div class="max-w-3xl">
      <ScatterChart
        label="Dishes by price and units sold, last 30 days"
        description="Each dot is a dish; its size is the revenue it brought in."
        points={DISHES}
        groups={DISH_GROUPS}
        xLabel="Price"
        yLabel="Sold"
        sizeLabel="Revenue"
        itemLabel="Dish"
        xScale={INR}
        yScale={COUNT}
        marks={[
          { id: 'ap', value: 250, label: 'Average price', axis: 'x' },
          { id: 'as', value: 117, label: 'Average sold' },
        ]}
      />
    </div>
  {/snippet}
</Story>

<Story name="ScatterChart: 2,400 bills (large)">
  {#snippet template()}
    <div class="max-w-3xl">
      <ScatterChart
        label="Bills by minutes at the table, this month"
        points={BILLS}
        groups={[{ key: 'all', label: 'Bills', tone: 3 }]}
        xLabel="Minutes"
        yLabel="Bill"
        itemLabel="Bill"
        xScale={{ kind: 'number', format: (v) => `${v} min` }}
        yScale={INR}
        zoom
      />
    </div>
  {/snippet}
</Story>

<Story name="WaterfallChart: gross to net sales">
  {#snippet template()}
    <div class="max-w-3xl">
      <WaterfallChart
        label="From gross to net sales, October"
        scale={INR}
        steps={[
          { id: 'gross', label: 'Gross', value: 18_42_000, total: true, display: rs(18_42_000) },
          {
            id: 'disc',
            label: 'Discounts',
            value: -1_12_400,
            display: `−${rs(1_12_400)}`,
            runningDisplay: rs(17_29_600),
          },
          {
            id: 'comp',
            label: 'Comps',
            value: -38_200,
            display: `−${rs(38_200)}`,
            runningDisplay: rs(16_91_400),
          },
          {
            id: 'refund',
            label: 'Refunds',
            value: -21_900,
            display: `−${rs(21_900)}`,
            runningDisplay: rs(16_69_500),
          },
          {
            id: 'svc',
            label: 'Service charge',
            value: 84_300,
            display: `+${rs(84_300)}`,
            runningDisplay: rs(17_53_800),
          },
          {
            id: 'tips',
            label: 'Tips',
            value: 26_100,
            pending: true,
            display: `+${rs(26_100)}`,
            runningDisplay: rs(17_79_900),
          },
          { id: 'net', label: 'Net', value: 17_79_900, total: true, display: rs(17_79_900) },
        ]}
      />
    </div>
  {/snippet}
</Story>

<Story name="WaterfallChart: cash drawer in AED, crosses zero">
  {#snippet template()}
    <div class="max-w-3xl">
      <WaterfallChart
        label="Cash drawer, Dubai Mall, today"
        scale={AED}
        steps={[
          { id: 'open', label: 'Opening', value: 500, total: true, display: aed(500) },
          {
            id: 'payout',
            label: 'Supplier payout',
            value: -1_800,
            display: `−${aed(1_800)}`,
            runningDisplay: `−${aed(1_300)}`,
          },
          {
            id: 'cash',
            label: 'Cash sales',
            value: 4_250,
            display: `+${aed(4_250)}`,
            runningDisplay: aed(2_950),
          },
          {
            id: 'drop',
            label: 'Safe drop',
            value: -2_000,
            display: `−${aed(2_000)}`,
            runningDisplay: aed(950),
          },
          { id: 'close', label: 'Expected', value: 950, total: true, display: aed(950) },
        ]}
      />
    </div>
  {/snippet}
</Story>

<Story name="WaterfallChart: day close, many steps (turns horizontal)">
  {#snippet template()}
    <div class="max-w-md">
      <WaterfallChart
        label="Day close, Andheri, yesterday"
        scale={INR}
        height="h-96"
        steps={DAY_CLOSE}
      />
    </div>
  {/snippet}
</Story>

<Story name="BarChart: sales by outlet, long names wrap">
  {#snippet template()}
    <div class="max-w-xl">
      <BarChart
        label="Net sales by outlet, this week"
        data={LONG_OUTLETS}
        series={[{ key: 'sales', label: 'Net sales', tone: 1 }]}
        scale={INR}
        categoryLabel="Outlet"
      />
    </div>
  {/snippet}
</Story>

<Story name="RangeChart: bill size by day, median">
  {#snippet template()}
    <div class="max-w-3xl">
      <RangeChart
        label="Bill size by day, smallest to largest, last 14 days"
        data={BILL_RANGE}
        lowLabel="Smallest"
        highLabel="Largest"
        midLabel="Median"
        scale={INR}
        tone={3}
      />
    </div>
  {/snippet}
</Story>

<Story name="RangeChart: ticket times by station (bars)">
  {#snippet template()}
    <div class="max-w-3xl">
      <RangeChart
        label="Ticket time by station, today"
        data={STATIONS}
        lowLabel="Fastest"
        highLabel="Slowest"
        midLabel="Median"
        variant="bars"
        scale={{ kind: 'number', format: (v) => `${v} min` }}
        marks={[{ id: 'sla', value: 15, label: 'Goal 15 min' }]}
        categoryLabel="Station"
      />
    </div>
  {/snippet}
</Story>

<Story name="BarChart: top dishes, horizontal, target">
  {#snippet template()}
    <div class="max-w-3xl">
      <BarChart
        label="Top dishes by sales, this week"
        data={TOP}
        series={[{ key: 'sales', label: 'Sales', tone: 1 }]}
        horizontal
        scale={INR}
        marks={[{ id: 't', value: 30000, label: 'Target ₹30,000' }]}
        categoryLabel="Dish"
        height="h-64"
      />
    </div>
  {/snippet}
</Story>

<Story name="BarChart: stock variance, diverging">
  {#snippet template()}
    <div class="max-w-3xl">
      <BarChart
        label="Stock count variance, kg, this week"
        data={VARIANCE}
        series={[{ key: 'kg', label: 'Variance', tone: 3 }]}
        diverging
        scale={{ kind: 'number', format: (v) => `${v < 0 ? '−' : ''}${Math.abs(v)} kg` }}
        categoryLabel="Ingredient"
      />
    </div>
  {/snippet}
</Story>

<Story name="BarChart: payment mix, 100 %">
  {#snippet template()}
    <div class="max-w-3xl">
      <BarChart
        label="Payment mix by week"
        data={MODE_WEEKS}
        series={MODES}
        percent
        categoryLabel="Week"
      />
    </div>
  {/snippet}
</Story>

<Story name="Count axis: a quiet morning has whole ticks">
  {#snippet template()}
    <div class="max-w-3xl">
      <ComparisonBars
        label="Orders by hour, today vs last Sat"
        data={QUIET}
        valueLabel="Today"
        ghostLabel="Last Sat"
        categoryLabel="Hour"
        scale={COUNT}
      />
    </div>
  {/snippet}
</Story>

<Story name="States: loading, empty, error">
  {#snippet template()}
    <div class="grid max-w-3xl gap-10">
      <LineChart label="Net sales by day" data={[]} series={OUTLETS} loading />
      <AreaChart
        label="Net sales by channel"
        data={[]}
        series={CHANNELS}
        emptyText="No sales yet this week. Sales show here after the first bill."
      />
      <ComboChart
        label="Net sales with the 7-day average"
        data={NET_DAYS}
        bars={[{ key: 'net', label: 'Net sales', tone: 1 }]}
        lines={[]}
        error={{
          message: 'The sales figures did not load. Billing is not affected.',
          onRetry: () => {},
        }}
      />
    </div>
  {/snippet}
</Story>
