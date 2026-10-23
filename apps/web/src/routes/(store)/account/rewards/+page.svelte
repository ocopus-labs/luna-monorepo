<script lang="ts">
  import { onMount } from 'svelte';
  import { Button, Icon, Skeleton } from '@ocopus/ui';
  import {
    ApiError,
    fetchLoyaltyView,
    formatPoints,
    type LoyaltyBalance,
    type LoyaltyNotCollecting,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import PlaceTile from '$lib/store/PlaceTile.svelte';
  import { customer, storeClient } from '$lib/store/customer.svelte';
  import { rewardRowDetail } from '$lib/store/rewards';

  /**
   * Your points at each business (CX13, consumer-pages-plan v2 §9): one row
   * per business, largest balance first, with the tier and what the points
   * are worth there (the server's figures). A row opens that business's
   * detail: progress, how to use and earn, and recent activity. Points are
   * the business's own and are used when paying there. Needs the notice +
   * 18+ first (PR-5). QA-6: places where the guest ordered without a
   * verified phone collect nothing yet; they are listed under the points
   * with how to start (verify a phone at checkout there).
   */
  const appName = publicEnv().PUBLIC_APP_NAME;

  type Load =
    | { state: 'loading' }
    | { state: 'ready'; value: LoyaltyBalance[]; notCollecting: LoyaltyNotCollecting[] }
    | { state: 'notice' }
    | { state: 'error' };
  let points = $state<Load>({ state: 'loading' });

  async function load() {
    points = { state: 'loading' };
    try {
      const view = await fetchLoyaltyView(storeClient());
      points = { state: 'ready', value: view.balances, notCollecting: view.notCollecting };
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

<svelte:head
  ><title>{m.store_acct_title({ section: m.store_acct_rewards(), name: appName })}</title
  ></svelte:head
>

<h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">
  {m.store_acct_rewards()}
</h1>
<p class="mt-2 text-[0.9375rem] leading-6 text-muted-foreground">{m.store_acct_rewards_intro()}</p>

<div class="mt-6">
  {#if points.state === 'loading'}
    <ul class="divide-y divide-border border-y border-border" aria-hidden="true">
      {#each [0, 1] as i (i)}
        <li class="flex items-center gap-4 py-4">
          <Skeleton class="size-12 rounded-2xl" />
          <span class="flex flex-1 flex-col gap-2"
            ><Skeleton class="h-4 w-40" /><Skeleton class="h-3.5 w-28" /></span
          >
          <Skeleton class="h-5 w-20" />
        </li>
      {/each}
    </ul>
  {:else if points.state === 'notice'}
    <div class="border-t border-border py-6">
      <p class="text-[0.9375rem]">{m.store_acct_rewards_notice()}</p>
      <Button
        variant="outline"
        class="mt-4 rounded-full"
        onclick={() => (customer.noticeOpen = true)}
      >
        {m.store_acct_rewards_notice_action()}
      </Button>
    </div>
  {:else if points.state === 'error'}
    <div class="flex items-center justify-between gap-3 border-t border-border py-4 text-sm">
      <p class="text-muted-foreground">{m.store_account_failed()}</p>
      <Button variant="outline" size="sm" onclick={load}>{m.common_retry()}</Button>
    </div>
  {:else if points.value.length === 0 && points.notCollecting.length === 0}
    <div class="border-t border-border py-6">
      <p class="text-[0.9375rem]">{m.store_account_points_empty()}</p>
    </div>
  {:else if points.value.length > 0}
    <ul class="divide-y divide-border border-y border-border" data-testid="rewards-list">
      {#each points.value as p (p.slug)}
        <li data-testid="reward-row" data-slug={p.slug}>
          <a
            href={storePath(`/account/rewards/${encodeURIComponent(p.slug)}`)}
            class="flex min-h-[4.5rem] items-center gap-4 rounded-sm py-3.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <PlaceTile name={p.name} logo={p.logo} />
            <span class="min-w-0 flex-1">
              <span class="block truncate font-medium">{p.name}</span>
              <span class="mt-0.5 block text-sm leading-5 text-muted-foreground tabular-nums">
                {rewardRowDetail(p)}
              </span>
            </span>
            <span
              class="shrink-0 text-right font-semibold tabular-nums"
              data-testid="reward-points"
            >
              {formatPoints(p.points)}
            </span>
            <Icon name="chevron-right" size={20} class="shrink-0 text-muted-foreground" />
          </a>
        </li>
      {/each}
    </ul>
  {/if}
  {#if points.state === 'ready' && points.notCollecting.length > 0}
    <section class="mt-8" data-testid="rewards-not-collecting" aria-labelledby="rewards-not-collecting-title">
      <h2 id="rewards-not-collecting-title" class="text-base font-semibold">
        {m.store_acct_rewards_not_collecting_title()}
      </h2>
      <p class="mt-1 text-sm leading-5 text-muted-foreground">{m.store_acct_rewards_not_collecting_body()}</p>
      <ul class="mt-3 divide-y divide-border border-y border-border">
        {#each points.notCollecting as p (p.slug)}
          <li data-testid="reward-not-collecting-row" data-slug={p.slug}>
            <a
              href={storePath(`/order-online/${encodeURIComponent(p.slug)}`)}
              class="flex min-h-[4.5rem] items-center gap-4 rounded-sm py-3.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PlaceTile name={p.name} logo={p.logo} />
              <span class="min-w-0 flex-1 truncate font-medium">{p.name}</span>
              <Icon name="chevron-right" size={20} class="shrink-0 text-muted-foreground" />
            </a>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</div>
