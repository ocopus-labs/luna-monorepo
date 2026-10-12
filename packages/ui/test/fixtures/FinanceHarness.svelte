<script lang="ts">
  import {
    DenominationCounter,
    FigureStrip,
    LedgerTable,
    PeriodStepper,
    StatusTimeline,
  } from '../../src';
  import { BarChart, BarList, StackedBar } from '../../src/charts';

  interface Props {
    onPrev?: () => void;
    onNext?: () => void;
    onPreset?: (id: string) => void;
    onCustom?: (from: string, to: string) => void;
    loading?: boolean;
  }
  let {
    onPrev = () => {},
    onNext = () => {},
    onPreset = () => {},
    onCustom = () => {},
    loading = false,
  }: Props = $props();

  let counts = $state<Record<string, number>>({ note_500: 2 });
  const VALUES: Record<string, number> = { note_500: 500, note_100: 100, coin_5: 5 };
</script>

<main>
  <h1>Finance</h1>
  <PeriodStepper
    label="Today, 8 Oct"
    from="2026-10-08"
    to="2026-10-08"
    max="2026-10-08"
    presets={[
      { id: 'today', label: 'Today' },
      { id: 'yesterday', label: 'Yesterday' },
    ]}
    activePreset="today"
    nextDisabled
    {onPrev}
    {onNext}
    {onPreset}
    {onCustom}
  />
  <FigureStrip
    label="Payments, Today, 8 Oct"
    caption="Today, 8 Oct"
    {loading}
    lead={{
      id: 'net',
      label: 'Net takings',
      value: '₹48,250.00',
      hint: 'Completed payments minus refunds',
    }}
    figures={[
      { id: 'refunded', label: 'Refunded', value: '−₹1,200.00' },
      {
        id: 'pending',
        label: 'Pending self-reports',
        value: '₹600.00',
        hint: 'awaiting confirmation',
        pending: true,
      },
      { id: 'failed', label: 'Payments', value: null },
    ]}
  />
  <StackedBar
    label="Payments by method"
    total={100}
    segments={[
      { id: 'cash', label: 'Cash', value: 60, display: '₹60.00', tone: 1 },
      { id: 'upi', label: 'UPI', value: 35, display: '₹35.00', tone: 2 },
      {
        id: 'self',
        label: 'Self-reports',
        value: 5,
        display: '₹5.00',
        tone: 'warning',
        pending: true,
      },
    ]}
  />
  <LedgerTable
    caption="Reconciliation"
    rows={[
      { id: 'open', label: 'Opening float', amount: '₹2,000.00' },
      { id: 'sales', label: 'Cash sales', count: '38', amount: '+₹6,420.00' },
      { id: 'refunds', label: 'Cash refunds', count: '2', amount: '−₹600.00' },
    ]}
    total={{ label: 'Expected in drawer', amount: '₹7,820.00' }}
  />
  <LedgerTable
    caption="Points history"
    columns={{ label: 'What', amount: 'Points', balance: 'Balance' }}
    rows={[
      {
        id: 'e1',
        label: 'Earned · Order 1042',
        hint: '8 Oct, 14:05',
        amount: '+320 pts',
        balance: '1,250 pts',
      },
      {
        id: 'r1',
        label: 'Redeemed · Order 1050',
        hint: '9 Oct, 12:10',
        amount: '−200 pts',
        balance: '1,050 pts',
      },
    ]}
  />
  <DenominationCounter
    denominations={[
      { key: 'note_500', label: '₹500', kind: 'note' },
      { key: 'note_100', label: '₹100', kind: 'note' },
      { key: 'coin_5', label: '₹5', kind: 'coin' },
    ]}
    bind:counts
    lineTotal={(k, n) => `₹${(VALUES[k] ?? 0) * n}`}
  />
  <BarList
    label="Spend by category"
    total={1000}
    items={[
      { id: 'rent', label: 'Rent', value: 700, display: '₹700.00', tone: 1, hint: '1 expense' },
      { id: 'veg', label: 'Groceries', value: 300, display: '₹300.00', tone: 2 },
    ]}
  />
  <BarList
    label="Top items"
    total={10}
    items={[
      { id: 'dosa', label: 'Dosa', value: 6, display: '6', tone: 1, image: '/dosa.jpg' },
      { id: 'lassi', label: 'Lassi', value: 4, display: '4', tone: 1, image: null },
    ]}
  />
  <BarChart
    label="Spend by month"
    stacked
    series={[
      { key: 'paid', label: 'Paid', tone: 1 },
      { key: 'pending', label: 'Pending', tone: 'warning', pending: true },
    ]}
    data={[
      {
        id: '2026-09',
        label: 'Sep',
        longLabel: 'September 2026',
        values: { paid: 900, pending: 100 },
        display: { paid: '₹900.00', pending: '₹100.00' },
      },
    ]}
  />
  <StatusTimeline
    steps={[
      {
        id: 'a',
        label: 'Added',
        detail: '3 Oct, 10:12 by Asha',
        at: '2026-10-03T04:42:00Z',
        tone: 'done',
      },
      {
        id: 'r',
        label: 'Rejected: duplicate bill',
        detail: '3 Oct, 18:40 by Ravi',
        tone: 'destructive',
      },
    ]}
  />
  <output data-testid="counts">{JSON.stringify(counts)}</output>
</main>
