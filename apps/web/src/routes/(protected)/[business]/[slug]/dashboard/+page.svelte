<script lang="ts">
  import ChartLine from '@lucide/svelte/icons/chart-line';
  import { formatDate } from '@ocopus/client-core';
  import { Card, EmptyState } from '@ocopus/ui';
  import type { PageProps } from './$types';

  // Placeholder dashboard for the foundations pass: proves the shell, the
  // context and the business-zone formatting end to end. Widgets are PRD 14.
  let { data }: PageProps = $props();
  const business = $derived(data.outcome === 'ok' ? data.context.business : null);
  const today = $derived(business ? formatDate(new Date(), { timeZone: business.timezone }) : '');
</script>

<svelte:head><title>Dashboard · {business?.name ?? ''}</title></svelte:head>

{#if business}
  <div class="flex flex-col gap-6">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight text-foreground">Dashboard</h1>
      <p class="text-muted-foreground">{business.name} · {today}</p>
    </div>

    <div class="grid gap-4 sm:grid-cols-3">
      {#each ['Sales today', 'Orders today', 'Average bill'] as label (label)}
        <Card.Root>
          <Card.Header>
            <Card.Title level={2} class="text-sm font-medium text-muted-foreground"
              >{label}</Card.Title
            >
          </Card.Header>
          <Card.Content><p class="text-2xl font-semibold text-muted-foreground">—</p></Card.Content>
        </Card.Root>
      {/each}
    </div>

    <EmptyState
      level={2}
      icon={ChartLine}
      title="No data here yet"
      description="Sales, orders and alerts for {business.name} will show here once you start taking orders."
    />
  </div>
{/if}
