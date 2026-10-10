<script lang="ts">
  import { browser } from '$app/environment';
  import {
    fetchOutletsToday,
    formatMoney,
    reportKeys,
    type OutletToday,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Icon } from '@ocopus/ui';
  import { tenantBase } from '$lib/tenant/paths';

  /**
   * "Your other outlets today" (analytics-brief an08, D13): one divided row
   * per other outlet the caller belongs to, each on its own business day and
   * in its own currency, with a link to switch. Net sales only where the
   * caller's role in that outlet can see money (the server leaves it null
   * otherwise: a STAFF member there sees the name, status and orders). A
   * total only when every figure shares one currency. One request (the
   * account rollup), never one per outlet. Absent with a single outlet.
   */
  interface Props {
    client: PolicyClient;
    currentBusinessId: string;
  }
  let { client, currentBusinessId }: Props = $props();

  const outlets = createQuery(() => ({
    queryKey: reportKeys.outletsToday(),
    queryFn: () => fetchOutletsToday(client),
    enabled: browser,
    refetchInterval: 120_000,
    refetchOnWindowFocus: true,
  }));
  const others = $derived(
    (outlets.data?.outlets ?? []).filter((o) => o.businessId !== currentBusinessId),
  );
  const shown = $derived((outlets.data?.outlets.length ?? 0) >= 2 && others.length > 0);
  const n = (v: number) => v.toLocaleString('en-IN');
  const ordersWords = (o: OutletToday) => `${n(o.orders)} ${o.orders === 1 ? 'order' : 'orders'}`;
</script>

{#if outlets.isPending}
  <!-- Nothing until we know there's more than one outlet: no flash for a single shop. -->
{:else if outlets.isError}
  <!-- The strip is a convenience; the switcher still lists every outlet. -->
{:else if shown}
  <section aria-labelledby="outlets-title" class="flex flex-col gap-3" data-section="outlets">
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="outlets-title" class="text-[0.9375rem] font-semibold text-foreground">
        Your other outlets today
      </h2>
      {#if outlets.data?.total}
        <p class="text-[0.8125rem] text-muted-foreground">
          All outlets <span class="font-medium text-foreground tabular-nums"
            >{formatMoney(outlets.data.total.netSales, outlets.data.total.currency)}</span
          > net sales
        </p>
      {/if}
    </div>
    <ul class="flex flex-col divide-y border-y">
      {#each others as o (o.businessId)}
        <li class="flex flex-wrap items-center gap-x-6 gap-y-1 py-2.5">
          <div class="flex min-w-0 flex-1 flex-col">
            <span class="truncate font-medium text-foreground">{o.name}</span>
            <span class="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span
                class="size-1.5 rounded-full {o.isOpenNow ? 'bg-success' : 'bg-muted-foreground'}"
                aria-hidden="true"
              ></span>
              {o.isOpenNow ? 'Open' : 'Closed'} · {ordersWords(o)}
            </span>
          </div>
          <span class="shrink-0 text-right tabular-nums">
            {#if o.netSales !== null}
              <span class="font-medium text-foreground">{formatMoney(o.netSales, o.currency)}</span>
              <span class="block text-xs text-muted-foreground">net sales</span>
            {:else}
              <span class="text-xs text-muted-foreground">Sales not shown for your role</span>
            {/if}
          </span>
          <Button href="{tenantBase(o.type, o.slug)}/dashboard" variant="ghost" size="sm">
            Open<Icon name="arrow-right" size={16} />
          </Button>
        </li>
      {/each}
    </ul>
  </section>
{/if}
