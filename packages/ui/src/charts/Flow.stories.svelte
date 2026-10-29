<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import SankeyChart from './SankeyChart.svelte';
  import TreeChart from './TreeChart.svelte';
  import StreamChart from './StreamChart.svelte';
  import ChordChart from './ChordChart.svelte';
  import NetworkGraph from './NetworkGraph.svelte';
  import type { TreeDatum } from './options/tree';
  import type { ChartSeries, SeriesDatum } from './options/cartesian';
  import type { NetworkGroup, NetworkNode } from './options/network';
  import { cellMoneyText } from '../page/format';
  import type { FlowLink, FlowNode } from './options/flow';

  /**
   * VIZ-4: flows, relations and hierarchies. Each story is a real retail or
   * restaurant question with literal data (callers pass preformatted
   * strings), plus the edge cases the review asks for: a loop in the input,
   * one node, 200 links, long names, a non-INR currency, and the states.
   * All are in the UI-3 visual baselines, light and dark.
   */
  const { Story } = defineMeta({ title: 'Charts/Flow and hierarchy', tags: ['autodocs'] });

  const INR = { kind: 'money', currency: 'INR' } as const;
  const AED = { kind: 'money', currency: 'AED' } as const;
  const COUNT = { kind: 'count' } as const;
  const rs = (v: number) => cellMoneyText(v, 'INR')?.short ?? '';
  const aed = (v: number) => cellMoneyText(v, 'AED')?.short ?? '';
  const flow = (source: string, target: string, value: number, fmt = rs): FlowLink => ({
    source,
    target,
    value,
    display: fmt(value),
  });

  const CHANNELS: FlowNode[] = [
    { id: 'dine', label: 'Dine-in' },
    { id: 'take', label: 'Takeaway' },
    { id: 'qr', label: 'Table QR' },
    { id: 'online', label: 'Online ordering' },
    { id: 'agg', label: 'Aggregators' },
    { id: 'upi', label: 'UPI' },
    { id: 'card', label: 'Card' },
    { id: 'cash', label: 'Cash' },
    { id: 'wallet', label: 'Wallets' },
    { id: 'credit', label: 'On account' },
    { id: 'payout', label: 'Aggregator payout' },
  ];
  const CHANNEL_FLOWS: FlowLink[] = [
    flow('dine', 'upi', 1_42_300),
    flow('dine', 'card', 98_400),
    flow('dine', 'cash', 61_200),
    flow('dine', 'credit', 12_800),
    flow('take', 'upi', 38_600),
    flow('take', 'cash', 21_900),
    flow('take', 'card', 6_400),
    flow('qr', 'upi', 54_100),
    flow('qr', 'card', 17_300),
    flow('qr', 'wallet', 4_200),
    flow('online', 'upi', 29_800),
    flow('online', 'card', 11_600),
    flow('online', 'wallet', 6_900),
    flow('agg', 'payout', 88_700),
  ];

  // HQ distribution centre → stores, with stock in transit (pending, hatched).
  const STOCK_NODES: FlowNode[] = [
    { id: 'dc', label: 'HQ distribution centre, Bhiwandi' },
    { id: 'hub-n', label: 'North hub' },
    { id: 'hub-s', label: 'South hub' },
    { id: 's1', label: 'Andheri West', tone: 1 },
    { id: 's2', label: 'Bandra Linking Road', tone: 2 },
    { id: 's3', label: 'Thane Viviana Mall', tone: 3 },
    { id: 's4', label: 'Powai Hiranandani', tone: 4 },
    { id: 's5', label: 'Lower Parel', tone: 5 },
    { id: 's6', label: 'Navi Mumbai Vashi', tone: 6 },
  ];
  const STOCK_FLOWS: FlowLink[] = [
    flow('dc', 'hub-n', 9_40_000),
    flow('dc', 'hub-s', 6_10_000),
    flow('hub-n', 's1', 3_20_000),
    flow('hub-n', 's2', 2_80_000),
    { ...flow('hub-n', 's4', 1_90_000), pending: true },
    flow('hub-n', 's3', 1_50_000),
    flow('hub-s', 's5', 3_40_000),
    { ...flow('hub-s', 's6', 1_20_000), pending: true },
    flow('hub-s', 's6', 1_50_000),
    flow('dc', 's3', 60_000),
  ];

  // A loop in the input (a store returning stock to the hub that sent it) and bad rows.
  const LOOP_FLOWS: FlowLink[] = [
    ...STOCK_FLOWS.slice(0, 4),
    flow('s1', 'hub-n', 40_000),
    flow('s2', 's2', 5_000),
    flow('hub-n', 'warehouse-9', 12_000),
    { source: 's1', target: 's2', value: Number.NaN },
    flow('hub-s', 's5', -8_000),
    flow('dc', 'hub-s', 2_00_000),
  ];

  // 200 links: 20 SKUs → 10 stores, deterministic falling figures.
  const SKUS = Array.from({ length: 20 }, (_, i) => ({ id: `k${i}`, label: `SKU ${i + 1}` }));
  const STORES = Array.from({ length: 10 }, (_, i) => ({ id: `st${i}`, label: `Store ${i + 1}` }));
  const MANY: FlowLink[] = SKUS.flatMap((k, i) =>
    STORES.map((s, j) => ({
      source: k.id,
      target: s.id,
      value: Math.round(4_000 / (1 + i * 0.6) / (1 + j * 0.35)),
      display: `${Math.round(4_000 / (1 + i * 0.6) / (1 + j * 0.35))} pcs`,
    })),
  );

  const DUBAI_NODES: FlowNode[] = [
    { id: 'marina', label: 'Dine-in at the Dubai Marina flagship (ground floor)' },
    { id: 'deliv', label: 'Delivery partners (Talabat, Deliveroo, Noon Food)' },
    { id: 'events', label: 'Private dining and outside catering events' },
    { id: 'cardp', label: 'Card (Network International terminal)' },
    { id: 'cashp', label: 'Cash' },
    { id: 'partner', label: 'Partner settlement, paid fortnightly' },
  ];
  const DUBAI_FLOWS: FlowLink[] = [
    flow('marina', 'cardp', 48_200, aed),
    flow('marina', 'cashp', 9_100, aed),
    flow('deliv', 'partner', 31_400, aed),
    flow('events', 'cardp', 6_800, aed),
    flow('events', 'cashp', 350, aed),
  ];

  // The menu as a tree: sections → categories → dishes, with this month's sales.
  const dish = (id: string, label: string, value: number): TreeDatum => ({
    id,
    label,
    value,
    display: rs(value),
  });
  const MENU: TreeDatum = {
    id: 'menu',
    label: 'Dinner menu',
    children: [
      {
        id: 'mains',
        label: 'Mains',
        children: [
          {
            id: 'curries',
            label: 'Curries',
            children: [
              dish('bc', 'Butter chicken', 62_400),
              dish('dm', 'Dal makhani', 38_100),
              dish('mk', 'Malai kofta', 22_300),
              dish('rj', 'Rogan josh', 19_800),
            ],
          },
          {
            id: 'biryani',
            label: 'Biryani',
            children: [
              dish('cb', 'Chicken biryani', 71_200),
              dish('vb', 'Veg biryani', 24_600),
              dish('mb', 'Mutton biryani', 18_900),
            ],
          },
        ],
      },
      {
        id: 'starters',
        label: 'Starters',
        children: [
          dish('pt', 'Paneer tikka', 34_800),
          dish('ct', 'Chicken tikka', 29_100),
          dish('hb', 'Hara bhara kebab', 8_400),
        ],
      },
      {
        id: 'breads',
        label: 'Breads',
        children: [dish('gn', 'Garlic naan', 21_600), dish('tr', 'Tandoori roti', 9_200)],
      },
      {
        id: 'drinks',
        label: 'Drinks',
        children: [
          dish('lassi', 'Sweet lassi', 7_400),
          dish('soda', 'Fresh lime soda', 6_900),
          { id: 'chai', label: 'Masala chai (not on the POS yet)' },
        ],
      },
    ],
  };

  // Retail: one category with 40 styles (fold into "+N more"), long names, a bad figure.
  const KURTA_NAMES = [
    'Straight kurta, cotton, indigo block print with mirror work',
    'A-line kurta, rayon',
    'Anarkali kurta, georgette',
    'Short kurti, khadi',
  ];
  const RETAIL: TreeDatum = {
    id: 'store',
    label: 'Clothing, all branches',
    children: [
      {
        id: 'women',
        label: 'Women',
        children: [
          {
            id: 'kurtas',
            label: 'Kurtas and kurtis',
            children: Array.from({ length: 40 }, (_, i) =>
              dish(`k${i}`, `${KURTA_NAMES[i % 4]} ${i + 1}`, Math.round(48_000 / (1 + i * 0.4))),
            ),
          },
          {
            id: 'sarees',
            label: 'Sarees',
            children: [
              dish('silk', 'Banarasi silk', 2_12_000),
              dish('cot', 'Cotton handloom', 64_000),
              { id: 'ret', label: 'Returns adjustment', value: -12_000, display: rs(-12_000) },
            ],
          },
        ],
      },
      {
        id: 'men',
        label: 'Men',
        children: [dish('shirts', 'Shirts', 1_86_000), dish('jeans', 'Jeans', 1_42_000)],
      },
    ],
  };

  const city = (id: string, label: string, names: string[]): TreeDatum => ({
    id,
    label,
    children: names.map((name, i) => ({ id: `${id}${i}`, label: name })),
  });
  const BRANCHES: TreeDatum = {
    id: 'chain',
    label: 'Spice Route group',
    children: [
      city('mum', 'Mumbai', ['Andheri', 'Bandra', 'Powai', 'Lower Parel', 'Thane']),
      city('pune', 'Pune', ['Koregaon Park', 'Baner', 'Viman Nagar']),
      city('blr', 'Bengaluru', ['Indiranagar', 'Koramangala', 'HSR Layout', 'Whitefield']),
      city('dxb', 'Dubai', ['Marina']),
    ],
  };

  // Category sales over a season: 8 categories × 16 weeks, deterministic waves.
  const CATS = [
    'Biryani',
    'Curries',
    'Starters',
    'Breads',
    'Desserts',
    'Beverages',
    'Thali',
    'Chaat',
    'Soups',
    'Kids menu',
  ];
  const toneAt = (i: number) => ((i % 8) + 1) as ChartSeries['tone'];
  const SEASON_SERIES: ChartSeries[] = CATS.slice(0, 8).map((label, i) => ({
    key: `c${i}`,
    label,
    tone: toneAt(i),
  }));
  const wave = (i: number, w: number) =>
    Math.round(
      (22_000 / (1 + i * 0.45)) * (1 + 0.35 * Math.sin((w + i * 2) / 2.5)) +
        (w > 9 && i === 4 ? 9_000 : 0),
    );
  const SEASON: SeriesDatum[] = Array.from({ length: 16 }, (_, w) => {
    const values: Record<string, number> = {};
    const display: Record<string, string> = {};
    SEASON_SERIES.forEach((s, i) => {
      values[s.key] = wave(i, w);
      display[s.key] = rs(wave(i, w));
    });
    return {
      id: `w${w}`,
      label: `W${w + 1}`,
      longLabel: `Week ${w + 1} of the season`,
      values,
      display,
    };
  });
  // 10 series (the 2 smallest fold into Other), a missing month and a negative.
  const TEN_SERIES: ChartSeries[] = CATS.map((label, i) => ({
    key: `c${i}`,
    label,
    tone: toneAt(i),
  }));
  const TEN: SeriesDatum[] = Array.from({ length: 12 }, (_, w) => {
    const values: Record<string, number | null> = {};
    const display: Record<string, string> = {};
    TEN_SERIES.forEach((s, i) => {
      const v = i >= 8 ? Math.round(300 + 40 * w) : wave(i, w);
      values[s.key] = v;
      display[s.key] = aed(v);
    });
    if (w === 5) values.c2 = null;
    if (w === 7) values.c3 = -400;
    return { id: `m${w}`, label: `M${w + 1}`, longLabel: `Month ${w + 1}`, values, display };
  });

  // Stock transfers between outlets (both ways).
  const OUTLETS: FlowNode[] = [
    { id: 'and', label: 'Andheri' },
    { id: 'ban', label: 'Bandra' },
    { id: 'pow', label: 'Powai' },
    { id: 'tha', label: 'Thane' },
    { id: 'vas', label: 'Vashi' },
  ];
  const TRANSFERS: FlowLink[] = [
    flow('and', 'ban', 84_000),
    flow('ban', 'and', 22_000),
    flow('and', 'pow', 41_000),
    flow('pow', 'tha', 36_000),
    flow('tha', 'and', 18_500),
    flow('vas', 'tha', 52_000),
    flow('tha', 'vas', 9_800),
    flow('ban', 'pow', 12_400),
    flow('pow', 'vas', 6_300),
  ];
  const TOWNS = ['Mumbai', 'Pune', 'Nashik'];
  const ELEVEN_OUTLETS: FlowNode[] = Array.from({ length: 11 }, (_, i) => ({
    id: `o${i}`,
    label: `Outlet ${i + 1}, ${TOWNS[i % 3]}`,
  }));
  const ELEVEN_TRANSFERS: FlowLink[] = ELEVEN_OUTLETS.flatMap((a, i) =>
    ELEVEN_OUTLETS.filter((_, j) => j !== i && (i + j) % 3 === 0).map((b, j) =>
      flow(a.id, b.id, Math.round(30_000 / (1 + i * 0.5) / (1 + j * 0.3))),
    ),
  );

  // Basket affinity: dishes ordered in the same bill (a link = bills with both).
  const GROUPS: NetworkGroup[] = [
    { id: 'main', label: 'Mains', tone: 1 },
    { id: 'side', label: 'Sides and breads', tone: 3 },
    { id: 'drink', label: 'Drinks', tone: 5 },
    { id: 'sweet', label: 'Desserts', tone: 2 },
  ];
  const node = (id: string, label: string, value: number, group: string): NetworkNode => ({
    id,
    label,
    value,
    display: `${value} orders`,
    group,
  });
  const DISHES: NetworkNode[] = [
    node('cb', 'Chicken biryani', 412, 'main'),
    node('bc', 'Butter chicken', 386, 'main'),
    node('dm', 'Dal makhani', 244, 'main'),
    node('pt', 'Paneer tikka', 198, 'main'),
    node('gn', 'Garlic naan', 402, 'side'),
    node('raita', 'Raita', 226, 'side'),
    node('jr', 'Jeera rice', 140, 'side'),
    node('salad', 'Onion salad', 96, 'side'),
    node('lassi', 'Sweet lassi', 132, 'drink'),
    node('soda', 'Fresh lime soda', 118, 'drink'),
    node('coke', 'Coke', 154, 'drink'),
    node('gj', 'Gulab jamun', 88, 'sweet'),
    node('kulfi', 'Kulfi', 61, 'sweet'),
  ];
  const pair = (a: string, b: string, v: number): FlowLink => ({
    source: a,
    target: b,
    value: v,
    display: `${v} bills`,
  });
  const TOGETHER: FlowLink[] = [
    pair('cb', 'raita', 182),
    pair('bc', 'gn', 241),
    pair('dm', 'gn', 156),
    pair('dm', 'jr', 74),
    pair('bc', 'jr', 61),
    pair('cb', 'coke', 96),
    pair('cb', 'salad', 52),
    pair('pt', 'lassi', 48),
    pair('pt', 'soda', 41),
    pair('bc', 'lassi', 39),
    pair('gn', 'raita', 22),
    pair('cb', 'gj', 34),
    pair('bc', 'gj', 28),
    pair('dm', 'kulfi', 19),
    pair('pt', 'gn', 57),
    pair('soda', 'salad', 12),
  ];
  const MANY_DISHES: NetworkNode[] = Array.from({ length: 40 }, (_, i) =>
    node(`x${i}`, `Dish ${i + 1}`, Math.round(400 / (1 + i * 0.25)), GROUPS[i % 4]?.id ?? 'main'),
  );
  const MANY_PAIRS: FlowLink[] = MANY_DISHES.flatMap((a, i) =>
    MANY_DISHES.filter((_, j) => j > i && (i * 7 + j * 3) % 11 === 0).map((b) =>
      pair(a.id, b.id, Math.max(3, 120 - i * 3)),
    ),
  );
</script>

<Story name="SankeyChart: sales channel to payment mode">
  {#snippet template()}
    <div class="max-w-3xl">
      <SankeyChart
        label="Sales by channel and payment mode, this week"
        description="Where each channel's takings were paid, by mode."
        nodes={CHANNELS}
        links={CHANNEL_FLOWS}
        scale={INR}
        valueLabel="Collected"
      />
    </div>
  {/snippet}
</Story>

<Story name="SankeyChart: HQ stock to stores, in transit hatched">
  {#snippet template()}
    <div class="max-w-3xl">
      <SankeyChart
        label="Stock sent from HQ to stores, October"
        description="Stock value from the distribution centre through the hubs to each store."
        nodes={STOCK_NODES}
        links={STOCK_FLOWS}
        scale={INR}
        linkColour="target"
        valueLabel="Stock value"
        pendingLabel="In transit"
      />
    </div>
  {/snippet}
</Story>

<Story name="SankeyChart: a loop and bad rows in the input">
  {#snippet template()}
    <div class="max-w-3xl">
      <SankeyChart
        label="Stock moved between HQ, hubs and stores"
        nodes={STOCK_NODES}
        links={LOOP_FLOWS}
        scale={INR}
        valueLabel="Stock value"
      />
    </div>
  {/snippet}
</Story>

<Story name="SankeyChart: 200 links fold into Other">
  {#snippet template()}
    <div class="max-w-3xl">
      <SankeyChart
        label="Pieces sent per SKU and store"
        nodes={[...SKUS, ...STORES]}
        links={MANY}
        scale={COUNT}
        valueLabel="Pieces"
      />
    </div>
  {/snippet}
</Story>

<Story name="SankeyChart: long names, AED, narrow">
  {#snippet template()}
    <div class="max-w-md">
      <SankeyChart
        label="Sales by channel and settlement, October"
        nodes={DUBAI_NODES}
        links={DUBAI_FLOWS}
        scale={AED}
        valueLabel="Net sales"
      />
    </div>
  {/snippet}
</Story>

<Story name="TreeChart: menu sections, categories and dishes">
  {#snippet template()}
    <div class="max-w-3xl">
      <TreeChart
        label="Dinner menu by section, with this month's sales"
        description="Every dish under its category and section."
        root={MENU}
        valueLabel="Sales"
        itemLabel="Menu item"
        highlight={['cb', 'bc']}
        highlightLabel="Best sellers"
      />
    </div>
  {/snippet}
</Story>

<Story name="TreeChart: 40 styles fold, long names, a figure left out">
  {#snippet template()}
    <div class="max-w-2xl">
      <TreeChart
        label="Clothing by category, this season"
        root={RETAIL}
        valueLabel="Sales"
        itemLabel="Style"
      />
    </div>
  {/snippet}
</Story>

<Story name="TreeChart: radial, outlets by city">
  {#snippet template()}
    <div class="max-w-2xl">
      <TreeChart label="Outlets by city" root={BRANCHES} layout="radial" itemLabel="Outlet" />
    </div>
  {/snippet}
</Story>

<Story name="TreeChart: one node">
  {#snippet template()}
    <div class="max-w-md">
      <TreeChart label="Menu" root={{ id: 'menu', label: 'Breakfast menu' }} />
    </div>
  {/snippet}
</Story>

<Story name="StreamChart: category sales over the season">
  {#snippet template()}
    <div class="max-w-3xl">
      <StreamChart
        label="Sales by category, 16 weeks"
        description="How the category mix shifted week by week through the season."
        data={SEASON}
        series={SEASON_SERIES}
        scale={INR}
        categoryLabel="Week"
      />
    </div>
  {/snippet}
</Story>

<Story name="StreamChart: 10 series fold, AED, figures left out">
  {#snippet template()}
    <div class="max-w-xl">
      <StreamChart
        label="Sales by category, last 12 months"
        data={TEN}
        series={TEN_SERIES}
        scale={AED}
        categoryLabel="Month"
      />
    </div>
  {/snippet}
</Story>

<Story name="ChordChart: stock transfers between outlets">
  {#snippet template()}
    <div class="max-w-3xl">
      <ChordChart
        label="Stock transferred between outlets, October"
        description="What each outlet sent to and received from the others."
        nodes={OUTLETS}
        links={TRANSFERS}
        scale={INR}
        valueLabel="Stock value"
      />
    </div>
  {/snippet}
</Story>

<Story name="ChordChart: 11 outlets fold into Other, narrow">
  {#snippet template()}
    <div class="max-w-sm">
      <ChordChart
        label="Stock transferred between outlets"
        nodes={ELEVEN_OUTLETS}
        links={ELEVEN_TRANSFERS}
        scale={INR}
      />
    </div>
  {/snippet}
</Story>

<Story name="NetworkGraph: dishes ordered together">
  {#snippet template()}
    <div class="max-w-3xl">
      <NetworkGraph
        label="Dishes ordered in the same bill, this month"
        description="Each line joins two dishes ordered together; thicker means more bills."
        nodes={DISHES}
        links={TOGETHER}
        groups={GROUPS}
        valueLabel="Orders"
        itemLabel="Dish"
      />
    </div>
  {/snippet}
</Story>

<Story name="NetworkGraph: force layout">
  {#snippet template()}
    <div class="max-w-3xl">
      <NetworkGraph
        label="Dishes ordered in the same bill, this month"
        nodes={DISHES}
        links={TOGETHER}
        groups={GROUPS}
        layout="force"
        valueLabel="Orders"
        itemLabel="Dish"
      />
    </div>
  {/snippet}
</Story>

<Story name="NetworkGraph: 40 dishes fold, narrow">
  {#snippet template()}
    <div class="max-w-md">
      <NetworkGraph
        label="Dishes ordered together"
        nodes={MANY_DISHES}
        links={MANY_PAIRS}
        groups={GROUPS}
        height="h-80"
        valueLabel="Orders"
      />
    </div>
  {/snippet}
</Story>

<Story name="States: loading, empty, error">
  {#snippet template()}
    <div class="grid max-w-2xl gap-10">
      <SankeyChart label="Sales by channel and payment mode" nodes={[]} links={[]} loading />
      <SankeyChart
        label="Sales by channel and payment mode, today"
        nodes={CHANNELS}
        links={[]}
        emptyText="No sales yet today. The flow shows here after the first bill."
      />
      <StreamChart
        label="Sales by category"
        data={SEASON}
        series={SEASON_SERIES}
        error={{
          message: 'Sales figures did not load. Billing is not affected.',
          onRetry: () => {},
        }}
      />
      <NetworkGraph label="Dishes ordered together" nodes={[]} links={[]} />
    </div>
  {/snippet}
</Story>
