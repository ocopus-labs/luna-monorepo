<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import ComparisonBars from './ComparisonBars.svelte';
  import TrendChart from './TrendChart.svelte';
  import Sparkline from './Sparkline.svelte';
  import DeltaText from './DeltaText.svelte';
  import FigureStrip from '../finance/FigureStrip.svelte';
  import LiveList from '../live-list/LiveList.svelte';
  import Heatmap from './Heatmap.svelte';

  const { Story } = defineMeta({ title: 'Analytics/Chart kit', tags: ['autodocs'] });

  const HOURS = [9, 10, 11, 12, 13, 14, 15];
  const TODAY = [3, 6, 9, 18, 22, 11, 0];
  const LAST = [4, 5, 11, 15, 25, 19, 9];

  // A whole trading day by hour, the owner dashboard's chart: lunch and
  // dinner peaks, today open until 14:00.
  const DAY = Array.from({ length: 24 }, (_, h) => h);
  const curve = (h: number) =>
    h < 8 ? 0 : Math.round((h >= 12 && h <= 14 ? 5200 : h >= 19 && h <= 22 ? 7400 : 1800) + h * 37);
  const DAY_LAST = DAY.map((h) => curve(h));
  const DAY_TODAY = DAY.map((h) => Math.round(curve(h) * (h % 3 === 0 ? 1.12 : 0.9)));

  // A lunch-and-dinner week: weekends busier, quiet afternoons.
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const HEAT_HOURS = Array.from({ length: 14 }, (_, i) => i + 9);
  const shape = (h: number) =>
    h >= 12 && h <= 14 ? 3 : h >= 19 && h <= 21 ? 4 : h === 9 || h === 22 ? 0.5 : 1;
  const heat = DAYS.map((_, d) =>
    HEAT_HOURS.map((h) => {
      const n = Math.round(shape(h) * (d >= 4 ? 2.2 : 1.3) * (1 + ((d * 7 + h) % 3) / 4));
      return { value: n, display: `${n} ${n === 1 ? 'order' : 'orders'}` };
    }),
  );
</script>

<Story name="FigureStrip with delta and spark">
  {#snippet template()}
    <FigureStrip
      label="Sales, Today"
      caption="Today · as of 14:05"
      lead={{ id: 'net', label: 'Net sales', value: '₹48,250.00' }}
      figures={[
        { id: 'orders', label: 'Orders', value: '132', hint: '18 open' },
        { id: 'avg', label: 'Average bill', value: '₹365.53' },
        {
          id: 'taken',
          label: 'Money taken',
          value: '₹46,900.00',
          hint: '₹600 awaiting',
          pending: true,
        },
      ]}
    >
      {#snippet delta()}
        <DeltaText direction="up" amount="12%" tone="success" context="vs last Sat by 14:05" />
      {/snippet}
      {#snippet spark()}
        <Sparkline values={[31, 28, 40, 36, 44, 39, 52, 47, 41, 38, 45, 50, 43, 48]} />
      {/snippet}
    </FigureStrip>
  {/snippet}
</Story>

<Story name="DeltaText">
  {#snippet template()}
    <div class="flex flex-col gap-2">
      <DeltaText direction="up" amount="12%" tone="success" context="vs last Sat by 14:05" />
      <DeltaText direction="down" amount="4.5%" tone="destructive" context="vs previous 7 days" />
      <DeltaText direction="new" amount="new" context="vs last Sat by 14:05" />
      <DeltaText direction="flat" amount="no change" />
    </div>
  {/snippet}
</Story>

<Story name="ComparisonBars (hour chart)">
  {#snippet template()}
    <ComparisonBars
      label="Orders by hour, today vs last Sat"
      categoryLabel="Hour"
      valueLabel="Today"
      ghostLabel="Last Sat"
      data={HOURS.map((h, i) => ({
        id: `h-${h}`,
        label: `${String(h).padStart(2, '0')}:00`,
        value: TODAY[i] ?? 0,
        ghost: LAST[i] ?? 0,
        pending: h === 14,
        display: { value: `${TODAY[i]} orders`, ghost: `${LAST[i]} orders` },
      }))}
    />
  {/snippet}
</Story>

<Story name="ComparisonBars, a full day of sales">
  {#snippet template()}
    <ComparisonBars
      label="Net sales by hour, today vs last Sat"
      categoryLabel="Hour"
      valueLabel="Today"
      ghostLabel="Last Sat"
      formatTick={(v) => (v >= 1000 ? `₹${(v / 1000).toFixed(v % 1000 ? 1 : 0)}k` : `₹${v}`)}
      data={DAY.map((h) => ({
        id: `h-${h}`,
        label: `${String(h).padStart(2, '0')}:00`,
        longLabel: `${String(h).padStart(2, '0')}:00 to ${String(h + 1).padStart(2, '0')}:00`,
        value: h > 14 ? 0 : (DAY_TODAY[h] ?? 0),
        ghost: DAY_LAST[h] ?? 0,
        pending: h === 14,
        display: {
          value: `₹${(h > 14 ? 0 : (DAY_TODAY[h] ?? 0)).toLocaleString('en-IN')}.00`,
          ghost: `₹${(DAY_LAST[h] ?? 0).toLocaleString('en-IN')}.00`,
        },
      }))}
    />
  {/snippet}
</Story>

<Story name="TrendChart">
  {#snippet template()}
    <TrendChart
      label="Net sales by day"
      categoryLabel="Day"
      valueLabel="Net sales"
      ghostLabel="Previous 7 days"
      pendingTail
      formatTick={(v) => `₹${Math.round(v / 1000)}k`}
      data={[4, 5, 6, 7, 8, 9, 10].map((d, i) => ({
        id: `d${d}`,
        label: `${d} Oct`,
        value: [41000, 38000, 45000, 50000, 43000, 48000, 21000][i] ?? 0,
        ghost: [39000, 40000, 42000, 47000, 45000, 44000, 46000][i] ?? 0,
        display: { value: 'see table', ghost: 'see table' },
      }))}
    />
  {/snippet}
</Story>

<Story name="LiveList">
  {#snippet template()}
    <LiveList
      label="Now"
      items={[
        {
          id: 'k',
          icon: 'kitchen',
          label: 'In the kitchen',
          value: '7 · oldest 24 min',
          status: { word: 'Late', tone: 'warning' },
          href: '#',
        },
        { id: 'o', icon: 'open-orders', label: 'Open orders', value: '11', href: '#' },
        { id: 't', icon: 'tables', label: 'Tables', value: '9 of 14 occupied', href: '#' },
        {
          id: 'd',
          icon: 'cash',
          label: 'Drawer',
          value: 'Open since 09:02',
          hint: 'Expected ₹7,820.00',
          href: '#',
        },
        {
          id: 's',
          icon: 'inventory',
          label: 'Low stock',
          value: '8 items',
          hint: 'Paneer 0.4 kg, Milk 2 L, Cups 40',
          href: '#',
        },
      ]}
    />
  {/snippet}
</Story>

<Story name="LiveList loading">
  {#snippet template()}
    <LiveList label="Now" items={[]} loading />
  {/snippet}
</Story>

<Story name="Heatmap, weekday × hour" exportName="HeatmapWeekdayByHour">
  {#snippet template()}
    <Heatmap
      label="Orders by weekday and hour, last 30 days"
      rows={DAYS.map((d, i) => ({ id: d, label: d, longLabel: LONG[i] }))}
      columns={HEAT_HOURS.map((h) => ({
        id: `h-${h}`,
        label: String(h).padStart(2, '0'),
        longLabel: `${String(h).padStart(2, '0')}:00`,
      }))}
      cells={heat}
      emptyLabel="No orders"
    />
  {/snippet}
</Story>

<Story name="Heatmap, empty">
  {#snippet template()}
    <Heatmap
      label="Orders by weekday and hour"
      rows={DAYS.map((d, i) => ({ id: d, label: d, longLabel: LONG[i] }))}
      columns={HEAT_HOURS.map((h) => ({ id: `h-${h}`, label: String(h) }))}
      cells={DAYS.map(() => HEAT_HOURS.map(() => ({ value: 0, display: '0 orders' })))}
      emptyLabel="No orders"
    />
  {/snippet}
</Story>
