<script lang="ts">
  import { onMount } from 'svelte';
  import { Button, Icon, Skeleton } from '@ocopus/ui';
  import { ApiError, fetchLoyalty, type LoyaltyBalance } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import PlaceTile from '$lib/store/PlaceTile.svelte';
  import { customer, storeClient } from '$lib/store/customer.svelte';

  /**
   * Your points at each business (CX3: one row per business; the detail
   * with history and "how to earn" is CX13). Points are the business's own
   * and are spent at its checkout. Needs the notice + 18+ first (PR-5).
   */
  const appName = publicEnv().PUBLIC_APP_NAME;

  type Load =
    | { state: 'loading' }
    | { state: 'ready'; value: LoyaltyBalance[] }
    | { state: 'notice' }
    | { state: 'error' };
  let points = $state<Load>({ state: 'loading' });

  async function load() {
    points = { state: 'loading' };
    try {
      points = { state: 'ready', value: await fetchLoyalty(storeClient()) };
    } catch (err) {
      points =
        err instanceof ApiError && err.code === 'AGE_CONFIRMATION_REQUIRED'
          ? { state: 'notice' }
          : { state: 'error' };
    }
  }
  onMount(() => void load());

  // Accepting the notice opens the points.
  $effect(() => {
    if (points.state === 'notice' && !customer.noticeRequired && !customer.noticeOpen) void load();
  });
</script>

<svelte:head><title>{m.store_acct_title({ section: m.store_acct_rewards(), name: appName })}</title></svelte:head>

<h1 class="font-heading text-[1.875rem] leading-tight font-semibold tracking-[-0.02em]">{m.store_acct_rewards()}</h1>
<p class="mt-2 text-[0.9375rem] leading-6 text-muted-foreground">{m.store_acct_rewards_intro()}</p>

<div class="mt-6">
  {#if points.state === 'loading'}
    <ul class="divide-y divide-border" aria-hidden="true">
      {#each [0, 1] as i (i)}
        <li class="flex items-center gap-4 py-3.5"><Skeleton class="size-12 rounded-2xl" /><Skeleton class="h-4 w-40 flex-1" /><Skeleton class="h-4 w-16" /></li>
      {/each}
    </ul>
  {:else if points.state === 'notice'}
    <div class="border-t border-border py-6">
      <p class="text-[0.9375rem]">{m.store_acct_rewards_notice()}</p>
      <Button variant="outline" class="mt-4 rounded-full" onclick={() => (customer.noticeOpen = true)}>
        {m.store_acct_rewards_notice_action()}
      </Button>
    </div>
  {:else if points.state === 'error'}
    <div class="flex items-center justify-between gap-3 border-t border-border py-4 text-sm">
      <p class="text-muted-foreground">{m.store_account_failed()}</p>
      <Button variant="outline" size="sm" onclick={load}>{m.common_retry()}</Button>
    </div>
  {:else if points.value.length === 0}
    <div class="border-t border-border py-6">
      <p class="text-[0.9375rem]">{m.store_account_points_empty()}</p>
    </div>
  {:else}
    <ul class="divide-y divide-border border-t border-border" data-testid="rewards-list">
      {#each points.value as p (p.restaurantSlug)}
        <li>
          <a
            href={storePath(`/order-online/${p.restaurantSlug}`)}
            class="-mx-2 flex min-h-[4.5rem] items-center gap-4 rounded-2xl px-2 py-3 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            <PlaceTile name={p.restaurantName} logo={null} />
            <span class="min-w-0 flex-1">
              <span class="block truncate font-medium">{p.restaurantName}</span>
              {#if p.tier}<span class="block text-sm text-muted-foreground">{m.store_acct_rewards_tier({ tier: p.tier })}</span>{/if}
            </span>
            <span class="shrink-0 font-semibold tabular-nums">{m.store_account_points_value({ points: p.points })}</span>
            <Icon name="chevron-right" size={20} class="shrink-0 text-muted-foreground" />
          </a>
        </li>
      {/each}
    </ul>
  {/if}
</div>
