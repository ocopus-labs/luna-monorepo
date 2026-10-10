<script lang="ts">
  import { FigureStrip, LiveList, type LiveListItem } from '../../src';
  import { ComparisonBars, DeltaText, Heatmap, Sparkline, TrendChart } from '../../src/charts';

  interface Props {
    loading?: boolean;
    onRetry?: () => void;
  }
  let { loading = false, onRetry = () => {} }: Props = $props();

  const live: LiveListItem[] = [
    {
      id: 'kitchen',
      icon: 'kitchen',
      label: 'In the kitchen',
      value: '7 · oldest 24 min',
      status: { word: 'Late', tone: 'warning' },
      href: '/kitchen-display',
    },
    { id: 'open', icon: 'open-orders', label: 'Open orders', value: '11', href: '/orders' },
    { id: 'tables', icon: 'tables', label: 'Tables', value: null, onRetry: () => onRetry() },
  ];

  const days = [
    { id: 'mon', label: 'Mon', longLabel: 'Monday' },
    { id: 'tue', label: 'Tue', longLabel: 'Tuesday' },
    { id: 'fri', label: 'Fri', longLabel: 'Friday' },
  ];
  const hours = [19, 20, 21].map((h) => ({ id: `h-${h}`, label: String(h), longLabel: `${h}:00` }));
  const counts = [
    [0, 4, 2],
    [1, 6, 3],
    [8, 34, 12],
  ];
  const heat = counts.map((row) =>
    row.map((n) => ({ value: n, display: `${n} ${n === 1 ? 'order' : 'orders'}` })),
  );
</script>

<main>
  <h1>Analytics</h1>
  <FigureStrip
    label="Sales, Today"
    lead={{ id: 'net', label: 'Net sales', value: '₹48,250.00' }}
    figures={[{ id: 'orders', label: 'Orders', value: '132', hint: '18 open' }]}
    {loading}
  >
    {#snippet delta()}
      <DeltaText direction="up" amount="12%" tone="success" context="vs last Sat by 14:05" />
    {/snippet}
    {#snippet spark()}
      <Sparkline values={[10, 12, 9, 14, 18]} />
    {/snippet}
  </FigureStrip>
  <DeltaText direction="new" amount="new" context="vs last Sat by 14:05" />
  <DeltaText direction="down" amount="4.5%" tone="destructive" />
  <ComparisonBars
    label="Orders by hour, today vs last Sat"
    categoryLabel="Hour"
    valueLabel="Today"
    ghostLabel="Last Sat"
    data={[
      {
        id: 'h-12',
        label: '12:00',
        value: 12,
        ghost: 9,
        display: { value: '12 orders', ghost: '9 orders' },
      },
      {
        id: 'h-13',
        label: '13:00',
        value: 4,
        ghost: 11,
        pending: true,
        display: { value: '4 orders', ghost: '11 orders' },
      },
    ]}
  />
  <TrendChart
    label="Net sales by day"
    categoryLabel="Day"
    valueLabel="Net sales"
    ghostLabel="Previous 7 days"
    pendingTail
    data={[
      {
        id: 'd1',
        label: '7 Oct',
        value: 1000,
        ghost: 900,
        display: { value: '₹1,000.00', ghost: '₹900.00' },
      },
      {
        id: 'd2',
        label: '8 Oct',
        value: -300,
        ghost: 1200,
        display: { value: '−₹300.00', ghost: '₹1,200.00' },
      },
      {
        id: 'd3',
        label: '9 Oct',
        value: 400,
        ghost: 800,
        display: { value: '₹400.00', ghost: '₹800.00' },
      },
    ]}
  />
  <Heatmap
    label="Orders by weekday and hour"
    rows={days}
    columns={hours}
    cells={heat}
    emptyLabel="No orders"
  />
  <LiveList label="Now" items={live} />
  <LiveList label="Loading now" items={[]} loading placeholderRows={3} />
</main>
