<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import BucketBar from './BucketBar.svelte';
  import Kpi from './Kpi.svelte';
  import KpiGrid from './KpiGrid.svelte';
  import MiniBar from './MiniBar.svelte';
  import { deltaText } from './format';

  /**
   * The page summary: `KpiGrid` + `Kpi` + `BucketBar`/`MiniBar`
   * (archetypes.md §3). Every state, light and dark. Resize the canvas to see
   * the layout rules: lead beside only with a breakdown and an even tile
   * count, otherwise a band; tiles never under 240 px.
   */
  const { Story } = defineMeta({
    title: 'Page/KpiGrid and Kpi',
    tags: ['autodocs'],
    parameters: { layout: 'padded' },
  });

  const owed = [
    {
      id: 'n',
      label: 'Not due yet',
      value: 1210000,
      display: '₹12.1L',
      tone: 1 as const,
      hatched: true,
    },
    { id: 'a', label: '1–30 days late', value: 512000, display: '₹5.1L', tone: 'warning' as const },
    { id: 'b', label: '31–60 days', value: 240000, display: '₹2.4L', tone: 'warning' as const },
    {
      id: 'c',
      label: 'Over 60 days',
      value: 150506,
      display: '₹1.5L',
      tone: 'destructive' as const,
    },
  ];
  const calm = [
    {
      id: 'n',
      label: 'Not due yet',
      value: 1210000,
      display: '₹12.1L',
      tone: 1 as const,
      hatched: true,
    },
    { id: 'a', label: '1–30 days late', value: 0, display: '₹0', tone: 'warning' as const },
  ];
  const receipts = [
    {
      id: 'w',
      label: 'This week',
      value: 410000,
      display: '₹4.1L',
      tone: 1 as const,
      hatched: true,
    },
    { id: 'm', label: '1–4 weeks', value: 380000, display: '₹3.8L', tone: 1 as const },
    { id: 'o', label: 'Older', value: 200000, display: '₹2L', tone: 'warning' as const },
  ];
  const orders = [
    { id: 's', label: 'Sent', value: 3, display: '3 POs', tone: 2 as const, hatched: true },
    { id: 'p', label: 'Partly received', value: 2, display: '2', tone: 2 as const },
    { id: 'l', label: 'Late', value: 1, display: '1', tone: 'warning' as const },
  ];
  const bills = deltaText(46, 42, { vs: 'vs last Wed' });
</script>

{#snippet summary(state: 'loaded' | 'calm' | 'loading' | 'partial' | 'counts' | 'usd')}
  {@const loading = state === 'loading'}
  <KpiGrid label="Purchasing summary" {loading}>
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label="Owed to suppliers"
        amount={state === 'usd' ? '2112506.50' : '2112506.50'}
        currency={state === 'usd' ? 'USD' : 'INR'}
        sub={state === 'calm' ? 'Nothing past due' : '9 suppliers · 3 past due'}
        restricted={state === 'counts' ? 'Shown to owners and accountants' : null}
        {loading}
      >
        <BucketBar
          label="What is owed, by days past due"
          total={2112506.5}
          buckets={state === 'calm' ? calm : owed}
        />
      </Kpi>
    {/snippet}
    <Kpi
      label="Received, not billed"
      amount="990000"
      currency={state === 'usd' ? 'USD' : 'INR'}
      sub="14 receipts · oldest 19 Sept, 39 days"
      subTone="warning"
      action={{ href: '#bill', label: 'Bill receipts' }}
      restricted={state === 'counts' ? 'Shown to owners' : null}
      {loading}
    >
      <MiniBar label="Receipts by age" segments={receipts} />
    </Kpi>
    <Kpi
      label="On order"
      amount={state === 'partial' ? undefined : '480000'}
      value={state === 'partial' ? null : undefined}
      currency={state === 'usd' ? 'USD' : 'INR'}
      sub="6 POs · 1 late"
      onRetry={() => {}}
      action={{ href: '#po', label: 'Open purchase orders' }}
      {loading}
    >
      <MiniBar label="Purchase orders by state" segments={orders} />
    </Kpi>
    <Kpi label="Bills today" value="46" delta={bills} sub="₹48,395 net" {loading} />
    <Kpi
      label="Waiting for your approval"
      value={state === 'calm' ? '0' : '2'}
      tone="warning"
      quietLine={state === 'calm' ? 'Nothing to approve' : null}
      action={state === 'calm' ? null : { href: '#approve', label: 'Review' }}
      {loading}
    />
  </KpiGrid>
{/snippet}

<Story name="Loaded">
  {#snippet template()}{@render summary('loaded')}{/snippet}
</Story>
<Story name="Loaded, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}{@render summary('loaded')}{/snippet}
</Story>
<Story name="Calm (nothing past due, zero approvals)">
  {#snippet template()}{@render summary('calm')}{/snippet}
</Story>
<Story name="Calm, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}{@render summary('calm')}{/snippet}
</Story>
<Story name="Loading">
  {#snippet template()}{@render summary('loading')}{/snippet}
</Story>
<Story name="Partial error (one figure failed)">
  {#snippet template()}{@render summary('partial')}{/snippet}
</Story>
<Story name="Counts only (role without money)">
  {#snippet template()}{@render summary('counts')}{/snippet}
</Story>
<Story name="Another currency (USD outlet)">
  {#snippet template()}{@render summary('usd')}{/snippet}
</Story>

<Story name="Whole summary failed">
  {#snippet template()}
    <KpiGrid
      label="Purchasing summary"
      error={{
        message: 'The server didn’t answer. Your purchase orders are safe.',
        onRetry: () => {},
      }}
    />
  {/snippet}
</Story>
<Story name="Whole summary failed, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}
    <KpiGrid
      label="Purchasing summary"
      error={{
        message: 'The server didn’t answer. Your purchase orders are safe.',
        onRetry: () => {},
      }}
    />
  {/snippet}
</Story>

<Story name="Three tiles, no lead (band)">
  {#snippet template()}
    <KpiGrid label="Store today">
      <Kpi label="Net sales" amount="48395" currency="INR" delta={bills} />
      <Kpi label="Average bill" amount="2104.13" currency="INR" sub="46 bills" />
      <Kpi label="Pieces sold" value="128" sub="4 returned" />
    </KpiGrid>
  {/snippet}
</Story>

<Story name="Stacked in a narrow column">
  {#snippet template()}
    <div class="max-w-xl">
      <KpiGrid label="Today" stack>
        {#snippet lead()}
          <Kpi emphasis="lead" label="Net sales" amount="148395" currency="INR" delta={bills} />
        {/snippet}
        <Kpi label="Bills" value="46" sub="+4 vs last Wed" />
        <Kpi label="Average bill" amount="2104" currency="INR" sub="vs ₹2,159" />
      </KpiGrid>
    </div>
  {/snippet}
</Story>
