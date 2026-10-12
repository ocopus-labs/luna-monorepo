<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import DenominationCounter from './DenominationCounter.svelte';
  import FigureStrip from './FigureStrip.svelte';
  import LedgerTable from './LedgerTable.svelte';
  import PeriodStepper from './PeriodStepper.svelte';
  import StackedBar from '../charts/StackedBar.svelte';
  import BarChart from '../charts/BarChart.svelte';
  import BarList from '../charts/BarList.svelte';
  import StatusTimeline from './StatusTimeline.svelte';

  const { Story } = defineMeta({ title: 'Finance/Components', tags: ['autodocs'] });

  const VALUES: Record<string, number> = {
    note_500: 500,
    note_200: 200,
    note_100: 100,
    coin_10: 10,
    coin_5: 5,
  };
</script>

<script lang="ts">
  let counts = $state<Record<string, number>>({ note_500: 12, note_100: 14, coin_5: 4 });
</script>

<Story name="FigureStrip">
  {#snippet template()}
    <FigureStrip
      label="Payments, Today, 8 Oct"
      caption="Today, 8 Oct · as of 14:05"
      lead={{
        id: 'net',
        label: 'Net takings',
        value: '₹48,250.00',
        hint: '₹49,450.00 taken, −₹1,200.00 refunded',
      }}
      figures={[
        { id: 'refunded', label: 'Refunded', value: '−₹1,200.00', hint: '4 refunds' },
        {
          id: 'pending',
          label: 'Pending self-reports',
          value: '₹600.00',
          hint: 'awaiting confirmation',
          pending: true,
        },
        { id: 'count', label: 'Payments', value: '132', hint: '2 failed' },
      ]}
    />
  {/snippet}
</Story>

<Story name="FigureStrip loading">
  {#snippet template()}
    <FigureStrip
      label="Payments"
      loading
      lead={{ id: 'net', label: 'Net takings', value: null }}
      figures={[{ id: 'a', label: 'Refunded', value: null }]}
    />
  {/snippet}
</Story>

<Story name="PeriodStepper">
  {#snippet template()}
    <PeriodStepper
      label="Today, 8 Oct"
      from="2026-10-08"
      to="2026-10-08"
      max="2026-10-08"
      presets={[
        { id: 'today', label: 'Today' },
        { id: 'yesterday', label: 'Yesterday' },
        { id: 'this_week', label: 'This week' },
        { id: 'this_month', label: 'This month' },
        { id: 'last_month', label: 'Last month' },
      ]}
      activePreset="today"
      nextDisabled
      onPrev={() => {}}
      onNext={() => {}}
      onPreset={() => {}}
      onCustom={() => {}}
    />
  {/snippet}
</Story>

<Story name="StackedBar (method mix, pending hatched)">
  {#snippet template()}
    <div class="max-w-3xl">
      <StackedBar
        label="Payments by method"
        total={49450}
        segments={[
          { id: 'cash', label: 'Cash', value: 18420, display: '₹18,420.00', tone: 1 },
          { id: 'upi', label: 'UPI', value: 22100, display: '₹22,100.00', tone: 2 },
          { id: 'card', label: 'Card', value: 8330, display: '₹8,330.00', tone: 3 },
          {
            id: 'self',
            label: 'Self-reports',
            value: 600,
            display: '₹600.00',
            tone: 'warning',
            pending: true,
          },
        ]}
      />
    </div>
  {/snippet}
</Story>

<Story name="LedgerTable">
  {#snippet template()}
    <div class="max-w-xl">
      <LedgerTable
        caption="Reconciliation"
        rows={[
          { id: 'open', label: 'Opening float', amount: '₹2,000.00' },
          { id: 'sales', label: 'Cash sales', count: '38', amount: '+₹6,420.00' },
          { id: 'refunds', label: 'Cash refunds', count: '2', amount: '−₹600.00' },
        ]}
        total={{ label: 'Expected in drawer', amount: '₹7,820.00' }}
      />
    </div>
  {/snippet}
</Story>

<Story name="DenominationCounter">
  {#snippet template()}
    <div class="max-w-md">
      <DenominationCounter
        denominations={[
          { key: 'note_500', label: '₹500', kind: 'note' },
          { key: 'note_200', label: '₹200', kind: 'note' },
          { key: 'note_100', label: '₹100', kind: 'note' },
          { key: 'coin_10', label: '₹10', kind: 'coin' },
          { key: 'coin_5', label: '₹5', kind: 'coin' },
        ]}
        bind:counts
        lineTotal={(k, n) => `₹${((VALUES[k] ?? 0) * n).toLocaleString('en-IN')}.00`}
      />
    </div>
  {/snippet}
</Story>

<Story name="BarList with photos">
  {#snippet template()}
    <div class="max-w-2xl">
      <BarList
        label="Top items"
        total={42}
        items={[
          {
            id: 'dosa',
            label: 'Masala dosa',
            value: 24,
            display: '24 sold',
            tone: 1,
            image: 'https://images.unsplash.com/photo-1668236543090-82eba5ee5976?w=96',
          },
          {
            id: 'lassi',
            label: 'Mango lassi',
            value: 18,
            display: '18 sold',
            tone: 1,
            image: null,
          },
        ]}
      />
    </div>
  {/snippet}
</Story>

<Story name="BarList">
  {#snippet template()}
    <div class="max-w-2xl">
      <BarList
        label="Spend by category, October 2026"
        total={184000}
        items={[
          {
            id: 'rent',
            label: 'Rent',
            value: 90000,
            display: '₹90,000.00',
            tone: 1,
            hint: '2 expenses',
          },
          {
            id: 'veg',
            label: 'Groceries',
            value: 39180,
            display: '₹39,180.00',
            tone: 2,
            hint: '10 expenses',
          },
          {
            id: 'util',
            label: 'Utilities',
            value: 32690,
            display: '₹32,690.00',
            tone: 3,
            hint: '7 expenses',
          },
          {
            id: 'staff',
            label: 'Staff meals',
            value: 4360,
            display: '₹4,360.00',
            tone: 5,
            hint: '4 expenses',
          },
        ]}
      />
    </div>
  {/snippet}
</Story>

<Story name="BarChart (monthly trend, pending hatched)">
  {#snippet template()}
    <div class="max-w-2xl">
      <BarChart
        label="Spend by month, last 90 days"
        stacked
        series={[
          { key: 'paid', label: 'Paid', tone: 1 },
          { key: 'approved', label: 'Approved', tone: 3 },
          { key: 'pending', label: 'Pending', tone: 'warning', pending: true },
        ]}
        data={[
          {
            id: '2026-08',
            label: 'Aug',
            longLabel: 'August 2026',
            values: { paid: 31000, approved: 0, pending: 0 },
            display: { paid: '₹31,000.00', approved: '₹0.00', pending: '₹0.00' },
          },
          {
            id: '2026-09',
            label: 'Sep',
            longLabel: 'September 2026',
            values: { paid: 52000, approved: 9000, pending: 0 },
            display: { paid: '₹52,000.00', approved: '₹9,000.00', pending: '₹0.00' },
          },
          {
            id: '2026-10',
            label: 'Oct',
            longLabel: 'October 2026',
            values: { paid: 1850, approved: 13220, pending: 51460 },
            display: { paid: '₹1,850.00', approved: '₹13,220.00', pending: '₹51,460.00' },
          },
        ]}
      />
    </div>
  {/snippet}
</Story>

<Story name="StatusTimeline">
  {#snippet template()}
    <div class="flex max-w-md flex-col gap-8">
      <StatusTimeline
        steps={[
          { id: 'a', label: 'Added', detail: '3 Oct 2026, 10:12 by Priya Sharma', tone: 'done' },
          {
            id: 'p',
            label: 'Approved',
            detail: '3 Oct 2026, 18:40 by Ravi Menon',
            tone: 'success',
          },
          { id: 'u', label: 'Not paid yet', tone: 'waiting' },
        ]}
      />
      <StatusTimeline
        steps={[
          { id: 'a', label: 'Added', detail: '3 Oct 2026, 10:12 by Priya Sharma', tone: 'done' },
          {
            id: 'r',
            label: 'Rejected: already paid from petty cash',
            detail: '3 Oct 2026, 18:40 by Ravi Menon',
            tone: 'destructive',
          },
        ]}
      />
    </div>
  {/snippet}
</Story>
