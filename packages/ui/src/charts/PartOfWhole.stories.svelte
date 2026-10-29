<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import DonutChart from './DonutChart.svelte';
  import PieChart from './PieChart.svelte';
  import WaffleChart from './WaffleChart.svelte';
  import MiniDonut from './MiniDonut.svelte';
  import ProgressRing from './ProgressRing.svelte';
  import FunnelChart from './FunnelChart.svelte';
  import TreemapChart from './TreemapChart.svelte';
  import SunburstChart from './SunburstChart.svelte';
  import RoseChart from './RoseChart.svelte';
  import Kpi from '../page/Kpi.svelte';
  import KpiGrid from '../page/KpiGrid.svelte';
  import { cellMoneyText } from '../page/format';
  import type { PartDatum } from './options/parts';
  import type { FunnelStep } from './options/funnel';
  import type { TreemapItem } from './options/treemap';
  import type { RoseDatum } from './options/rose';

  /**
   * VIZ-3: part of a whole. Each story is a real restaurant question with
   * literal data (callers pass preformatted strings), plus the edge cases
   * the review asks for: one slice, 20 slices, a zero total, figures below
   * zero or missing, long names, a non-INR currency, and the states. All are
   * in the UI-3 visual baselines, light and dark.
   */
  const { Story } = defineMeta({ title: 'Charts/Part of whole', tags: ['autodocs'] });

  const INR = { kind: 'money', currency: 'INR' } as const;
  const AED = { kind: 'money', currency: 'AED' } as const;
  const COUNT = { kind: 'count' } as const;
  const rs = (v: number) => cellMoneyText(v, 'INR')?.short ?? '';
  const aed = (v: number) => cellMoneyText(v, 'AED')?.short ?? '';
  const part = (id: string, label: string, value: number, fmt = rs): PartDatum => ({
    id,
    label,
    value,
    display: fmt(value),
  });

  const PAYMENTS: PartDatum[] = [
    { ...part('upi', 'UPI', 52_340), tone: 1 },
    { ...part('card', 'Card', 31_860), tone: 3 },
    { ...part('cash', 'Cash', 18_420), tone: 5 },
    { ...part('wallet', 'Wallets', 4_210), tone: 2 },
    { ...part('credit', 'On account', 1_960), tone: 7 },
  ];

  // Deterministic, falling figures (no Math.random: the baselines must not move).
  const CATEGORY_NAMES = [
    'Biryani',
    'Starters',
    'Tandoor',
    'Curries',
    'Breads',
    'Beverages',
    'Desserts',
    'Rice',
    'Soups',
    'Salads',
    'Chaat',
    'Rolls',
    'Thali',
    'Combos',
    'Add-ons',
    'Kids menu',
    'Sides',
    'Pickles',
    'Packaging',
    'Mocktails',
  ];
  const TWENTY: PartDatum[] = CATEGORY_NAMES.map((n, i) =>
    part(`c${i}`, n, Math.round(64_000 / (1 + i * 0.85))),
  );

  const LONG_AED: PartDatum[] = [
    part('dine', 'Dine-in at the Dubai Marina flagship (ground floor)', 48_200, aed),
    part('deliv', 'Delivery partners (Talabat, Deliveroo, Noon Food)', 31_400, aed),
    part('take', 'Takeaway counter', 9_800, aed),
    part('event', 'Private dining and outside catering events', 7_150, aed),
    part('refund', 'Refunds over sales (adjustment)', -2_300, aed),
    { id: 'gift', label: 'Gift cards (not synced yet)', value: Number.NaN, display: '' },
  ];

  const SOURCES: PartDatum[] = [
    { ...part('pos', 'Counter (POS)', 412, String), display: '412 orders', tone: 1 },
    { ...part('qr', 'Table QR', 268, String), display: '268 orders', tone: 3 },
    { ...part('web', 'Online ordering', 141, String), display: '141 orders', tone: 5 },
    { ...part('agg', 'Aggregators', 96, String), display: '96 orders', tone: 2 },
  ];

  const SETTLED: PartDatum[] = [
    { ...part('paid', 'Paid', 1_84_200), tone: 1 },
    { ...part('due', 'Due on account (pending)', 38_600), tone: 1, pending: true },
    { ...part('upi', 'UPI to verify (pending)', 9_400), tone: 2, pending: true },
  ];

  const FUNNEL: FunnelStep[] = [
    { id: 'view', label: 'Opened the menu', value: 4_820, display: '4,820 guests' },
    { id: 'item', label: 'Opened a dish', value: 2_930, display: '2,930 guests' },
    { id: 'cart', label: 'Added to cart', value: 1_412, display: '1,412 guests' },
    { id: 'check', label: 'Reached checkout', value: 806, display: '806 guests' },
    { id: 'paid', label: 'Paid', value: 611, display: '611 guests' },
  ];
  const FUNNEL_EDGE: FunnelStep[] = [
    { id: 'b', label: 'Bookings made through the website widget', value: 128, display: '128' },
    { id: 'c', label: 'Confirmed by phone or WhatsApp', value: 96, display: '96' },
    { id: 'x', label: 'Deposit taken (not tracked yet)', value: Number.NaN, display: '' },
    { id: 'a', label: 'Arrived', value: 0, display: '0' },
    { id: 'p', label: 'Billed', value: 0, display: '0' },
  ];

  const STOCK: TreemapItem[] = [
    {
      id: 'dairy',
      label: 'Dairy',
      tone: 1,
      children: [
        { id: 'paneer', label: 'Paneer', value: 84_200, display: rs(84_200) },
        { id: 'cream', label: 'Fresh cream', value: 41_300, display: rs(41_300) },
        { id: 'butter', label: 'Butter', value: 36_900, display: rs(36_900) },
        { id: 'ghee', label: 'Ghee', value: 29_400, display: rs(29_400) },
        { id: 'curd', label: 'Curd', value: 6_200, display: rs(6_200) },
        { id: 'cheese', label: 'Processed cheese', value: 3_100, display: rs(3_100) },
      ],
    },
    {
      id: 'meat',
      label: 'Meat and seafood',
      tone: 3,
      children: [
        { id: 'chicken', label: 'Chicken (curry cut)', value: 1_12_400, display: rs(1_12_400) },
        { id: 'mutton', label: 'Mutton', value: 96_800, display: rs(96_800) },
        { id: 'prawns', label: 'Prawns', value: 38_200, display: rs(38_200) },
        { id: 'fish', label: 'Surmai', value: 22_600, display: rs(22_600) },
        { id: 'eggs', label: 'Eggs', value: 4_400, display: rs(4_400) },
      ],
    },
    {
      id: 'dry',
      label: 'Dry store',
      tone: 5,
      children: [
        { id: 'rice', label: 'Basmati rice', value: 72_500, display: rs(72_500) },
        { id: 'oil', label: 'Cooking oil', value: 44_100, display: rs(44_100) },
        { id: 'atta', label: 'Atta', value: 18_300, display: rs(18_300) },
        { id: 'spice', label: 'Whole spices', value: 26_700, display: rs(26_700) },
        { id: 'dal', label: 'Dal', value: 12_900, display: rs(12_900) },
        { id: 'salt', label: 'Salt', value: 900, display: rs(900) },
        { id: 'sugar', label: 'Sugar', value: 2_400, display: rs(2_400) },
      ],
    },
    {
      id: 'veg',
      label: 'Vegetables',
      tone: 2,
      children: [
        { id: 'onion', label: 'Onion', value: 14_800, display: rs(14_800) },
        { id: 'tomato', label: 'Tomato', value: 9_600, display: rs(9_600) },
        { id: 'potato', label: 'Potato', value: 6_100, display: rs(6_100) },
        { id: 'greens', label: 'Coriander and mint', value: 1_200, display: rs(1_200) },
        { id: 'neg', label: 'Wastage adjustment', value: -3_000, display: rs(-3_000) },
      ],
    },
    {
      id: 'bev',
      label: 'Beverages',
      tone: 7,
      children: [
        { id: 'soda', label: 'Soft drinks', value: 21_400, display: rs(21_400) },
        { id: 'water', label: 'Packaged water', value: 7_800, display: rs(7_800) },
      ],
    },
    {
      id: 'pack',
      label: 'Packaging',
      tone: 8,
      children: [{ id: 'box', label: 'Takeaway boxes', value: 5_200, display: rs(5_200) }],
    },
  ];

  const DISH_NAMES = [
    'Chicken biryani',
    'Butter chicken',
    'Paneer tikka',
    'Dal makhani',
    'Garlic naan',
    'Mutton rogan josh',
    'Veg biryani',
    'Masala dosa',
    'Chole bhature',
    'Tandoori roti',
    'Gulab jamun',
    'Fresh lime soda',
    'Malai kofta',
    'Jeera rice',
    'Fish curry',
    'Raita',
    'Papad',
    'Kulfi',
    'Masala chai',
    'Mineral water',
    'Onion salad',
    'Lassi',
    'Pav bhaji',
    'Momos',
    'Spring roll',
    'Hakka noodles',
    'Manchurian',
    'Fried rice',
    'Soup of the day',
    'Brownie',
  ];
  const DISHES: TreemapItem[] = DISH_NAMES.map((n, i) => ({
    id: `d${i}`,
    label: n,
    value: Math.round(92_000 / (1 + i * 0.55)),
    display: rs(Math.round(92_000 / (1 + i * 0.55))),
  }));

  const SALES_TREE: TreemapItem[] = [
    {
      id: 'main',
      label: 'Mains',
      tone: 1,
      children: [
        { id: 'bc', label: 'Butter chicken', value: 62_400, display: rs(62_400) },
        { id: 'dm', label: 'Dal makhani', value: 38_100, display: rs(38_100) },
        { id: 'mk', label: 'Malai kofta', value: 22_300, display: rs(22_300) },
        { id: 'rj', label: 'Rogan josh', value: 19_800, display: rs(19_800) },
        { id: 'pa', label: 'Palak paneer', value: 2_100, display: rs(2_100) },
      ],
    },
    {
      id: 'bir',
      label: 'Biryani',
      tone: 3,
      children: [
        { id: 'cb', label: 'Chicken biryani', value: 71_200, display: rs(71_200) },
        { id: 'vb', label: 'Veg biryani', value: 24_600, display: rs(24_600) },
        { id: 'mb', label: 'Mutton biryani', value: 18_900, display: rs(18_900) },
      ],
    },
    {
      id: 'start',
      label: 'Starters',
      tone: 5,
      children: [
        { id: 'pt', label: 'Paneer tikka', value: 34_800, display: rs(34_800) },
        { id: 'ct', label: 'Chicken tikka', value: 29_100, display: rs(29_100) },
        { id: 'hb', label: 'Hara bhara kebab', value: 8_400, display: rs(8_400) },
      ],
    },
    {
      id: 'bread',
      label: 'Breads',
      tone: 2,
      children: [
        { id: 'gn', label: 'Garlic naan', value: 21_600, display: rs(21_600) },
        { id: 'tr', label: 'Tandoori roti', value: 9_200, display: rs(9_200) },
        { id: 'lp', label: 'Laccha paratha', value: 6_800, display: rs(6_800) },
      ],
    },
    {
      id: 'bev',
      label: 'Beverages',
      tone: 7,
      children: [
        { id: 'ls', label: 'Fresh lime soda', value: 12_400, display: rs(12_400) },
        { id: 'la', label: 'Sweet lassi', value: 7_900, display: rs(7_900) },
        { id: 'mc', label: 'Masala chai', value: 1_900, display: rs(1_900) },
      ],
    },
  ];

  const HOURS: RoseDatum[] = Array.from({ length: 24 }, (_, h) => {
    const lunch = Math.exp(-((h - 13) ** 2) / 3);
    const dinner = Math.exp(-((h - 20.5) ** 2) / 3.5);
    const v = Math.round(4 + 52 * lunch + 74 * dinner);
    return {
      id: `h${h}`,
      label: String(h),
      longLabel: `${h}:00 to ${h + 1}:00`,
      value: h >= 2 && h <= 6 ? 0 : v,
      display: `${h >= 2 && h <= 6 ? 0 : v} orders`,
    };
  });
  const WEEK: RoseDatum[] = [
    ['Mon', 182],
    ['Tue', 164],
    ['Wed', 171],
    ['Thu', 198],
    ['Fri', 264],
    ['Sat', 342],
    ['Sun', 318],
  ].map(([d, v]) => ({
    id: String(d),
    label: String(d),
    value: Number(v),
    display: `${v} covers`,
  }));
</script>

<Story name="DonutChart: payment mix today">
  {#snippet template()}
    <div class="max-w-2xl">
      <DonutChart
        label="Payment mix, today"
        description="How today's takings were paid, by mode."
        data={PAYMENTS}
        scale={INR}
        centerLabel="Collected"
        itemLabel="Payment mode"
        valueLabel="Collected"
      />
    </div>
  {/snippet}
</Story>

<Story name="DonutChart: 20 categories fold into Other">
  {#snippet template()}
    <div class="max-w-2xl">
      <DonutChart
        label="Sales by category, this week"
        data={TWENTY}
        scale={INR}
        centerLabel="Net sales"
        itemLabel="Category"
      />
    </div>
  {/snippet}
</Story>

<Story name="DonutChart: long names, AED, figures left out">
  {#snippet template()}
    <div class="max-w-xl">
      <DonutChart
        label="Sales by channel, October"
        data={LONG_AED}
        scale={AED}
        centerLabel="Net sales"
        itemLabel="Channel"
      />
    </div>
  {/snippet}
</Story>

<Story name="DonutChart: one slice, narrow">
  {#snippet template()}
    <div class="max-w-xs">
      <DonutChart
        label="Payment mix, first hour"
        data={[{ ...PAYMENTS[2]!, value: 1_240, display: rs(1_240) }]}
        scale={INR}
        centerLabel="Collected"
      />
    </div>
  {/snippet}
</Story>

<Story name="PieChart: orders by source">
  {#snippet template()}
    <div class="max-w-2xl">
      <PieChart label="Orders by source, today" data={SOURCES} scale={COUNT} itemLabel="Source" />
    </div>
  {/snippet}
</Story>

<Story name="WaffleChart: takings settled and pending">
  {#snippet template()}
    <div class="max-w-2xl">
      <WaffleChart
        label="Takings by state, today"
        description="How much of today's takings is paid, and how much is still pending."
        data={SETTLED}
        scale={INR}
        minShare={0}
      />
    </div>
  {/snippet}
</Story>

<Story name="Kpi slot: mini donut and progress ring at 240 px">
  {#snippet template()}
    <div class="max-w-3xl">
      <KpiGrid label="Today">
        <Kpi label="Collected" amount="108790" currency="INR" sub="46 bills">
          <MiniDonut label="Payment mix" data={PAYMENTS} scale={INR} />
        </Kpi>
        <Kpi label="Sales to target" amount="36400" currency="INR">
          <ProgressRing
            label="Sales to target"
            size="kpi"
            value={36_400}
            max={50_000}
            display="₹36,400"
            maxDisplay="₹50,000"
            caption="of ₹50,000 target"
          />
        </Kpi>
        <Kpi label="Orders" value="917" sub="since 11:00">
          <MiniDonut label="Orders by source" data={SOURCES} scale={COUNT} />
        </Kpi>
      </KpiGrid>
      <div class="mt-6 grid w-60 gap-4 border p-4">
        <Kpi label="Collected, 240 px" amount="108790" currency="INR">
          <MiniDonut label="Payment mix" data={LONG_AED} scale={AED} />
        </Kpi>
      </div>
    </div>
  {/snippet}
</Story>

<Story name="FunnelChart: online ordering">
  {#snippet template()}
    <div class="max-w-2xl">
      <FunnelChart label="Online ordering funnel, last 7 days" steps={FUNNEL} valueLabel="Guests" />
    </div>
  {/snippet}
</Story>

<Story name="FunnelChart: zero steps, long names, a missing figure">
  {#snippet template()}
    <div class="max-w-md">
      <FunnelChart
        label="Table bookings, today"
        steps={FUNNEL_EDGE}
        valueLabel="Bookings"
        tone={3}
      />
    </div>
  {/snippet}
</Story>

<Story name="TreemapChart: stock value by category">
  {#snippet template()}
    <div class="max-w-3xl">
      <TreemapChart
        label="Stock value by category"
        items={STOCK}
        scale={INR}
        valueLabel="Stock value"
        rootLabel="All stock"
      />
    </div>
  {/snippet}
</Story>

<Story name="TreemapChart: 30 dishes, flat">
  {#snippet template()}
    <div class="max-w-3xl">
      <TreemapChart
        label="Sales by dish, this week"
        items={DISHES}
        scale={INR}
        itemLabel="Dish"
        height="h-72"
      />
    </div>
  {/snippet}
</Story>

<Story name="SunburstChart: sales by category and dish">
  {#snippet template()}
    <div class="max-w-3xl">
      <SunburstChart
        label="Sales by category and dish, today"
        items={SALES_TREE}
        scale={INR}
        itemLabel="Dish"
      />
    </div>
  {/snippet}
</Story>

<Story name="RoseChart: orders by hour, peak">
  {#snippet template()}
    <div class="grid max-w-3xl gap-8 md:grid-cols-2">
      <RoseChart
        label="Orders by hour, last 4 weeks"
        data={HOURS}
        highlight={['h20']}
        highlightLabel="Busiest hour"
        valueLabel="Orders"
        categoryLabel="Hour"
      />
      <RoseChart
        label="Covers by weekday"
        data={WEEK}
        tone={5}
        valueLabel="Covers"
        categoryLabel="Day"
      />
    </div>
  {/snippet}
</Story>

<Story name="States: loading, zero total, error">
  {#snippet template()}
    <div class="grid max-w-2xl gap-10">
      <DonutChart label="Payment mix" data={[]} loading />
      <DonutChart
        label="Payment mix, today"
        data={[part('upi', 'UPI', 0), part('cash', 'Cash', 0)]}
        emptyText="No payments yet today. The mix shows here after the first bill."
      />
      <TreemapChart
        label="Stock value by category"
        items={STOCK}
        error={{
          message: 'Stock figures did not load. Counting is not affected.',
          onRetry: () => {},
        }}
      />
      <FunnelChart label="Online ordering funnel" steps={[]} />
    </div>
  {/snippet}
</Story>
