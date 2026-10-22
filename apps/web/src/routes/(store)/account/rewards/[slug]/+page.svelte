<script lang="ts">
  import { page } from '$app/state';
  import { Alert, Button, Icon, Progress, Skeleton, cn } from '@ocopus/ui';
  import {
    ApiError,
    formatDate,
    formatDayKey,
    formatPoints,
    fetchLoyalty,
    type LoyaltyBalance,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import PlaceTile from '$lib/store/PlaceTile.svelte';
  import { customer, money, menuMoney, storeClient } from '$lib/store/customer.svelte';
  import { rewardKindLabel, rewardValue } from '$lib/store/rewards';

  /**
   * One business's rewards (CX13, consumer-pages-plan v2 §9): the balance
   * and what it is worth, the tier and how far to the next, points about to
   * expire, how to use and earn them (from the owner's loyalty settings) and
   * the last ten moves. Every figure is the server's; nothing is worked out
   * here. Only the guest's own account at this business is ever read (the
   * API scopes it by the session). Points are used when paying there.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
  const slug = $derived(page.params.slug ?? '');

  type Load =
    | { state: 'loading' }
    | { state: 'ready'; value: LoyaltyBalance | null }
    | { state: 'notice' }
    | { state: 'error' };
  let view = $state<Load>({ state: 'loading' });

  async function load(key: string) {
    view = { state: 'loading' };
    try {
      const list = await fetchLoyalty(storeClient(), { business: key });
      view = { state: 'ready', value: list.find((p) => p.slug === key) ?? null };
    } catch (err) {
      view =
        err instanceof ApiError && err.code === 'AGE_CONFIRMATION_REQUIRED'
          ? { state: 'notice' }
          : { state: 'error' };
    }
  }

  $effect(() => {
    void load(slug);
  });

  // Accepting the notice opens the points.
  $effect(() => {
    if (view.state === 'notice' && !customer.noticeRequired && !customer.noticeOpen)
      void load(slug);
  });

  const p = $derived(view.state === 'ready' ? view.value : null);
  const orderHref = $derived(storePath(`/order-online/${encodeURIComponent(slug)}`));

  /** "₹0.10" for a point: the rate as a price, paise kept. */
  const pointPrice = (x: LoyaltyBalance) => money(x.redeem.rate, x.currency);
  const timesText = (n: number) =>
    Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, '');
</script>

<svelte:head>
  <title
    >{m.store_acct_title({
      section: p ? `${p.name} · ${m.store_acct_rewards()}` : m.store_acct_rewards(),
      name: appName,
    })}</title
  >
</svelte:head>

<a
  href={storePath('/account/rewards')}
  class="mb-3 -ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
  data-testid="rewards-back"
>
  <Icon name="arrow-left" size={20} />
  {m.store_rewards_all()}
</a>

{#if view.state === 'loading'}
  <div aria-busy="true" aria-label={m.store_acct_rewards()}>
    <div class="flex items-center gap-4">
      <Skeleton class="size-14 rounded-2xl" />
      <span class="flex flex-col gap-2"
        ><Skeleton class="h-7 w-48" /><Skeleton class="h-4 w-28" /></span
      >
    </div>
    <Skeleton class="mt-8 h-12 w-44" />
    <Skeleton class="mt-2 h-4 w-28" />
    <Skeleton class="mt-8 h-1.5 w-full" />
    <div class="mt-10 flex flex-col gap-3">
      {#each [0, 1, 2] as i (i)}<Skeleton class="h-5 w-full max-w-md" />{/each}
    </div>
  </div>
{:else if view.state === 'notice'}
  <h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">
    {m.store_acct_rewards()}
  </h1>
  <div class="mt-6 border-t border-border py-6">
    <p class="text-[0.9375rem]">{m.store_acct_rewards_notice()}</p>
    <Button
      variant="outline"
      class="mt-4 rounded-full"
      onclick={() => (customer.noticeOpen = true)}
    >
      {m.store_acct_rewards_notice_action()}
    </Button>
  </div>
{:else if view.state === 'error'}
  <h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">
    {m.store_acct_rewards()}
  </h1>
  <div class="mt-6 flex items-center justify-between gap-3 border-t border-border py-4 text-sm">
    <p class="text-muted-foreground">{m.store_account_failed()}</p>
    <Button variant="outline" size="sm" onclick={() => load(slug)}>{m.common_retry()}</Button>
  </div>
{:else if !p}
  <section class="max-w-[32rem]" data-testid="rewards-missing">
    <h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">
      {m.store_rewards_missing_title()}
    </h1>
    <p class="mt-2 text-[0.9375rem] leading-6 text-muted-foreground">
      {m.store_rewards_missing_body()}
    </p>
    <Button variant="outline" class="mt-6 rounded-full" href={storePath('/account/rewards')}>
      {m.store_rewards_all()}
    </Button>
  </section>
{:else}
  <article data-testid="rewards-detail" data-slug={p.slug}>
    <header class="flex items-center gap-4">
      <PlaceTile name={p.name} logo={p.logo} class="size-14" />
      <div class="min-w-0">
        <h1
          class="truncate font-heading text-2xl leading-tight font-semibold tracking-[-0.02em] sm:text-3xl"
        >
          {p.name}
        </h1>
        {#if p.tier}
          <p class="mt-0.5 text-[0.9375rem] text-muted-foreground" data-testid="rewards-tier">
            {m.store_acct_rewards_tier({ tier: p.tier.name })}
          </p>
        {/if}
      </div>
    </header>

    <!-- The balance: the one number the page is about. -->
    <section class="mt-8" aria-labelledby="rewards-balance">
      <h2 id="rewards-balance" class="text-sm font-medium text-muted-foreground">
        {m.store_rewards_balance()}
      </h2>
      <p
        class="mt-1 font-heading text-5xl leading-none font-semibold tracking-[-0.03em] tabular-nums"
        data-testid="rewards-points"
      >
        {formatPoints(p.points)}
      </p>
      <p class="mt-2 text-[0.9375rem] text-foreground tabular-nums" data-testid="rewards-value">
        {m.store_rewards_worth({ amount: rewardValue(p) })}
      </p>
      {#if p.expiring && p.expiring.points > 0}
        <p
          class="mt-3 flex items-center gap-2 text-sm font-medium text-warning-soft-foreground"
          data-testid="rewards-expiring"
        >
          <Icon name="time" size={16} class="shrink-0" />
          {m.store_rewards_expiring({
            points: formatPoints(p.expiring.points),
            date: formatDayKey(p.expiring.on),
          })}
        </p>
      {/if}
    </section>

    {#if !p.active}
      <Alert tone="info" class="mt-6" role="status"
        >{m.store_rewards_paused_detail({ name: p.name })}</Alert
      >
    {/if}

    <!-- Tier progress (lifetime points). -->
    {#if p.nextTier && p.progress !== null}
      <section
        class="mt-8 max-w-[32rem]"
        aria-labelledby="rewards-progress"
        data-testid="rewards-progress"
      >
        <div class="flex items-baseline justify-between gap-4">
          <h2 id="rewards-progress" class="text-[0.9375rem] font-medium">
            {m.store_rewards_to_next({
              points: formatPoints(p.nextTier.pointsToGo),
              tier: p.nextTier.name,
            })}
          </h2>
        </div>
        <Progress
          class="mt-3"
          value={Math.round(p.progress * 100)}
          max={100}
          label={m.store_rewards_progress_label({ tier: p.nextTier.name })}
          valueText={m.store_rewards_progress_text({
            done: formatPoints(p.lifetimePoints),
            total: formatPoints(p.nextTier.minPoints),
          })}
        />
        <p class="mt-2 text-sm text-muted-foreground tabular-nums">
          {m.store_rewards_lifetime({ points: formatPoints(p.lifetimePoints) })}
        </p>
      </section>
    {:else if p.tier}
      <p class="mt-8 text-[0.9375rem] text-muted-foreground" data-testid="rewards-top-tier">
        {m.store_rewards_top_tier()} · {m.store_rewards_lifetime({
          points: formatPoints(p.lifetimePoints),
        })}
      </p>
    {/if}

    <!-- How to use, then how to earn: the owner's own rules, in words. -->
    <div class="mt-10 grid gap-10 lg:grid-cols-2 lg:gap-12">
      <section aria-labelledby="rewards-use" data-testid="rewards-use">
        <h2 id="rewards-use" class="font-heading text-lg font-semibold">
          {m.store_rewards_use_title()}
        </h2>
        {#if p.redeem.enabled}
          <ul class="mt-3 divide-y divide-border border-y border-border text-[0.9375rem] leading-6">
            <li class="flex gap-3 py-3">
              <Icon name="cash" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
              <span>{m.store_rewards_use_counter({ name: p.name })}</span>
            </li>
            <li class="flex gap-3 py-3">
              <Icon name="receipts" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
              <span>{m.store_rewards_use_cap({ pct: String(p.redeem.maxPctOfBill) })}</span>
            </li>
            <li class="flex gap-3 py-3">
              <Icon name="loyalty" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
              <span>
                {p.redeem.canRedeemNow
                  ? m.store_rewards_use_min({ points: formatPoints(p.redeem.minimumPoints) })
                  : m.store_rewards_use_need({ points: formatPoints(p.redeem.pointsToMinimum) })}
              </span>
            </li>
            <li class="flex gap-3 py-3">
              <Icon name="tag" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
              <span class="tabular-nums">
                {m.store_rewards_use_rate({ amount: pointPrice(p) })}{#if p.redeem.oncePerDay}
                  {m.store_rewards_use_once()}{/if}
              </span>
            </li>
          </ul>
        {:else if p.active}
          <p class="mt-3 text-[0.9375rem] leading-6 text-muted-foreground">
            {m.store_rewards_use_off({ name: p.name })}
          </p>
        {:else}
          <p class="mt-3 text-[0.9375rem] leading-6 text-muted-foreground">
            {m.store_rewards_paused_detail({ name: p.name })}
          </p>
        {/if}
      </section>

      <section aria-labelledby="rewards-earn" data-testid="rewards-earn">
        <h2 id="rewards-earn" class="font-heading text-lg font-semibold">
          {m.store_rewards_earn_title()}
        </h2>
        <ul class="mt-3 divide-y divide-border border-y border-border text-[0.9375rem] leading-6">
          {#if p.earn.pointsPerUnit > 0}
            <li class="flex gap-3 py-3">
              <Icon name="receipts" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
              <span class="tabular-nums">
                {p.earn.pointsPerUnit === 1
                  ? m.store_rewards_earn_rate_one({ amount: menuMoney(1, p.currency) })
                  : m.store_rewards_earn_rate({
                      points: formatPoints(p.earn.pointsPerUnit),
                      amount: menuMoney(1, p.currency),
                    })}
              </span>
            </li>
          {/if}
          {#if p.tier && p.earn.multiplier > 1}
            <li class="flex gap-3 py-3">
              <Icon name="loyalty" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
              <span
                >{m.store_rewards_earn_multiplier({
                  tier: p.tier.name,
                  times: timesText(p.earn.multiplier),
                })}</span
              >
            </li>
          {/if}
          <li class="flex gap-3 py-3">
            <Icon name="time" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
            <span>{m.store_rewards_earn_after()}</span>
          </li>
        </ul>
      </section>
    </div>

    <section class="mt-10" aria-labelledby="rewards-recent">
      <h2 id="rewards-recent" class="font-heading text-lg font-semibold">
        {m.store_rewards_recent_title()}
      </h2>
      {#if p.recent.length === 0}
        <p class="mt-3 border-t border-border py-4 text-[0.9375rem] text-muted-foreground">
          {m.store_rewards_recent_empty()}
        </p>
      {:else}
        <ul class="mt-3 divide-y divide-border border-y border-border" data-testid="rewards-recent">
          {#each p.recent as r (r.id)}
            <li class="flex items-center gap-4 py-3" data-kind={r.kind}>
              <span class="min-w-0 flex-1">
                <span class="block text-[0.9375rem] font-medium"
                  >{rewardKindLabel(r.kind, p.name)}</span
                >
                <span class="mt-0.5 block text-sm text-muted-foreground tabular-nums">
                  {formatDate(r.at)}{#if r.orderNumber}
                    · {m.store_rewards_order({ number: r.orderNumber })}{/if}
                </span>
              </span>
              <span
                class={cn(
                  'shrink-0 font-semibold tabular-nums',
                  r.points > 0 ? 'text-success-soft-foreground' : 'text-foreground',
                )}
              >
                {formatPoints(r.points, { signed: true })}
              </span>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <div class="mt-10">
      <Button
        href={orderHref}
        size="lg"
        class="w-full rounded-full sm:w-auto"
        data-testid="rewards-order"
      >
        {m.store_rewards_order_cta({ name: p.name })}
        <Icon name="arrow-right" size={20} />
      </Button>
    </div>
  </article>
{/if}
