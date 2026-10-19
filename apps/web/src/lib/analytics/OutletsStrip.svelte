<script lang="ts">
  import { browser } from '$app/environment';
  import {
    fetchOutletsToday,
    formatMoney,
    ownerKeys,
    type OutletToday,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { persisted } from '$lib/local/persisted';
  import { Button, Icon, Skeleton } from '@ocopus/ui';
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
    /** Outlets in the caller's switcher: with one, no request is made. */
    outletCount: number;
  }
  let { client, currentBusinessId, outletCount }: Props = $props();

  // OFF-04b: saved under the business on screen, on an owner's or manager's
  // device only (`persistFor: 'manager'`), so offline it shows the last copy.
  const queryClient = useQueryClient();
  const outlets = createQuery(() =>
    persisted(
      {
        queryKey: ownerKeys.outletsToday(currentBusinessId),
        queryFn: () => fetchOutletsToday(client),
        enabled: browser && outletCount >= 2,
        refetchInterval: 120_000,
        refetchOnWindowFocus: true,
      },
      queryClient,
    ),
  );
  const others = $derived(
    (outlets.data?.outlets ?? []).filter((o) => o.businessId !== currentBusinessId),
  );
  const shown = $derived((outlets.data?.outlets.length ?? 0) >= 2 && others.length > 0);
  const n = (v: number) => v.toLocaleString('en-IN');
  const ordersWords = (o: OutletToday) =>
    m.dash_outlets_orders({ count: o.orders, shown: n(o.orders) });
</script>

{#if outletCount < 2}
  <!-- A single outlet: no strip, no request. -->
{:else if outlets.isPending}
  <div class="flex flex-col gap-3" aria-busy="true">
    <span class="sr-only">{m.dash_outlets_loading()}</span>
    <Skeleton class="h-5 w-48" />
    <div class="flex flex-col divide-y border-y">
      {#each Array.from({ length: Math.min(outletCount - 1, 3) }, (_, i) => i) as i (i)}
        <div class="flex items-center justify-between gap-4 py-2.5">
          <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-20" />
        </div>
      {/each}
    </div>
  </div>
{:else if outlets.isError}
  <!-- The strip is a convenience; the switcher still lists every outlet. -->
{:else if shown}
  <section aria-labelledby="outlets-title" class="flex flex-col gap-3" data-section="outlets">
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="outlets-title" class="text-[0.9375rem] font-semibold text-foreground">
        {m.dash_outlets_title()}
      </h2>
      {#if outlets.data?.total}
        <p class="text-[0.8125rem] text-muted-foreground">
          <RichText text={m.dash_outlets_total({ amount: slot('amount') })}>
            {#snippet part()}<span class="font-medium text-foreground tabular-nums"
                >{formatMoney(outlets.data!.total!.netSales, outlets.data!.total!.currency)}</span
              >{/snippet}
          </RichText>
        </p>
      {/if}
    </div>
    <ul class="flex flex-col divide-y border-y">
      {#each others as o (o.businessId)}
        <li class="flex items-center gap-4 py-2.5">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="truncate font-medium text-foreground">{o.name}</span>
            <span
              class="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground tabular-nums"
            >
              <span
                class="size-1.5 rounded-full {o.isOpenNow ? 'bg-success' : 'bg-muted-foreground'}"
                aria-hidden="true"
              ></span>
              {o.isOpenNow ? m.dash_outlets_open() : m.dash_outlets_closed()} · {ordersWords(o)} ·
              {#if o.netSales !== null}
                <RichText text={m.dash_outlets_net_sales({ amount: slot('amount') })}>
                  {#snippet part()}<span class="font-medium text-foreground"
                      >{formatMoney(o.netSales!, o.currency)}</span
                    >{/snippet}
                </RichText>
              {:else}
                {m.dash_outlets_sales_hidden()}
              {/if}
            </span>
          </div>
          <Button
            href="{tenantBase(o.type, o.slug)}/dashboard"
            variant="ghost"
            size="sm"
            aria-label={m.dash_outlets_switch_to({ name: o.name })}
          >
            {m.dash_outlets_switch()}<Icon name="arrow-right" size={16} />
          </Button>
        </li>
      {/each}
    </ul>
  </section>
{/if}
