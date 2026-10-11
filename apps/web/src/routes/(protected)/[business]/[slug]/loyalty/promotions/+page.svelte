<script lang="ts">
  import {
    dateKey,
    fetchLoyaltyPromotions,
    formatMoney,
    formatPoints,
    loyaltyKeys,
    toPresentedError,
    toSectionState,
    updateLoyaltyPromotion,
    type LoyaltyPromotion,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, EmptyState, Icon, Skeleton, StatusBadge, toast } from '@ocopus/ui';
  import { loyaltyPage } from '$lib/loyalty/access';
  import {
    multiplierLabel,
    promotionStatus,
    promotionTypeLabel,
    promotionWindow,
  } from '$lib/loyalty/format';
  import LoyaltyHeader from '$lib/loyalty/LoyaltyHeader.svelte';
  import PromotionDialog from '$lib/loyalty/PromotionDialog.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Loyalty promotions (customers-brief §5.4, cu12): every promotion, newest
   * first, with its window in the business timezone, the server's status
   * (Scheduled / Active / Ended / Inactive) and the bonus points it has
   * given so far. Managers create them and switch them off and on.
   */
  let { data }: PageProps = $props();
  const p = $derived(loyaltyPage(data));
  const access = $derived(data.loyalty);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const promotions = createQuery(() => ({
    queryKey: loyaltyKeys.promotions(p?.businessId ?? ''),
    queryFn: () => fetchLoyaltyPromotions(client, p!.businessId),
    enabled: !!p && !!access?.promotions,
  }));
  const section = $derived(
    toSectionState(promotions, { isEmpty: (d: LoyaltyPromotion[]) => d.length === 0 }),
  );

  let creating = $state(false);
  let toggling = $state<string | null>(null);

  async function toggle(promo: LoyaltyPromotion) {
    toggling = promo.id;
    try {
      const saved = await updateLoyaltyPromotion(client, p!.businessId, promo.id, {
        active: !promo.active,
      });
      queryClient.setQueryData<LoyaltyPromotion[]>(loyaltyKeys.promotions(p!.businessId), (list) =>
        list?.map((x) => (x.id === saved.id ? saved : x)),
      );
      toast.success(saved.active ? `${saved.name} is on` : `${saved.name} is off`);
    } catch (e) {
      toast.error(toPresentedError(e).message);
    } finally {
      toggling = null;
    }
  }

  const reward = (x: LoyaltyPromotion) =>
    x.type === 'multiplier'
      ? multiplierLabel(x.multiplier)
      : x.bonusPoints
        ? formatPoints(x.bonusPoints, { signed: true })
        : '—';
  const condition = (x: LoyaltyPromotion) =>
    x.minOrderAmount ? `orders over ${formatMoney(x.minOrderAmount, p!.currency)}` : 'every order';
  const canToggle = (x: LoyaltyPromotion) => !!access?.managePromotions && x.status !== 'ended';
</script>

<svelte:head><title>Promotions · Loyalty{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if access.planLocked}
  <div class="flex flex-col gap-8">
    <LoyaltyHeader page={p} {access} current="promotions" lead="Extra points for a while." />
    <PlanLockedNotice
      feature="loyalty"
      tenant={p.tenant}
      owner={access.canEnableFeature}
      body="Reward repeat customers with points, tiers and promotions."
    />
  </div>
{:else if !access.featureOn || !access.promotions}
  <div class="flex flex-col gap-8">
    <LoyaltyHeader page={p} {access} current="promotions" lead="Extra points for a while." />
    <StateNotice
      icon={!access.featureOn ? 'lock' : 'forbidden'}
      title={!access.featureOn ? 'Loyalty is turned off' : 'You can’t see promotions'}
      body={!access.featureOn
        ? 'Turn on Loyalty in Settings → Features to reward repeat customers with points.'
        : 'Your role in this business doesn’t include loyalty. Ask an owner if you need access.'}
      href={!access.featureOn && access.canEnableFeature ? `${p.tenant}/settings/features` : null}
      action="Open Features"
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <LoyaltyHeader
      page={p}
      {access}
      current="promotions"
      lead="Extra points on orders for a set window, like a double-points week."
    >
      {#snippet actions()}
        {#if access.managePromotions}
          <Button onclick={() => (creating = true)}
            ><Icon name="plus" size={16} />New promotion</Button
          >
        {/if}
      {/snippet}
    </LoyaltyHeader>

    <SectionView
      state={section}
      noun="promotions"
      featureLabel="Loyalty"
      onRetry={() => promotions.refetch()}
      retrying={promotions.isFetching}
    >
      {#snippet loading()}
        <div class="divide-y border-y">
          {#each [0, 1, 2] as i (i)}
            <div class="flex items-center justify-between gap-6 py-3.5">
              <div class="flex flex-col gap-1.5">
                <Skeleton class="h-4 w-40" /><Skeleton class="h-3 w-28" />
              </div>
              <Skeleton class="h-6 w-20" />
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}
        <EmptyState
          icon="loyalty"
          align="start"
          level={2}
          title="No promotions yet"
          description="A promotion multiplies the points, or adds a flat bonus, on orders in a date window. Use one to fill a slow week."
        >
          {#snippet actions()}
            {#if access.managePromotions}
              <Button onclick={() => (creating = true)}>New promotion</Button>
            {/if}
          {/snippet}
        </EmptyState>
      {/snippet}
      {#snippet data(list)}
        <div class="overflow-x-auto max-md:hidden">
          <table class="w-full border-collapse text-[0.875rem]">
            <caption class="sr-only">Loyalty promotions, newest first</caption>
            <thead>
              <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                <th scope="col" class="py-2 pr-3 font-medium">Name</th>
                <th scope="col" class="py-2 pr-3 font-medium">Type</th>
                <th scope="col" class="py-2 pr-3 font-medium">Window</th>
                <th scope="col" class="py-2 pr-3 font-medium">Status</th>
                <th scope="col" class="py-2 pr-3 text-right font-medium">Points awarded</th>
                {#if access.managePromotions}<th scope="col" class="py-2"
                    ><span class="sr-only">Actions</span></th
                  >{/if}
              </tr>
            </thead>
            <tbody class="divide-y">
              {#each list as x (x.id)}
                {@const st = promotionStatus(x.status)}
                <tr>
                  <td class="py-3 pr-3 font-medium text-foreground">{x.name}</td>
                  <td class="py-3 pr-3 text-foreground">
                    {promotionTypeLabel(x.type)}
                    <span class="block text-xs text-muted-foreground tabular-nums"
                      >{reward(x)} · {condition(x)}</span
                    >
                  </td>
                  <td class="py-3 pr-3 text-foreground tabular-nums"
                    >{promotionWindow(x, p.timezone, today)}</td
                  >
                  <td class="py-3 pr-3"><StatusBadge tone={st.tone} label={st.label} /></td>
                  <td class="py-3 pr-3 text-right text-foreground tabular-nums"
                    >{formatPoints(x.pointsAwarded)}</td
                  >
                  {#if access.managePromotions}
                    <td class="py-1.5 text-right">
                      {#if canToggle(x)}
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={toggling === x.id}
                          onclick={() => toggle(x)}
                          aria-label="{x.active ? 'Turn off' : 'Turn on'} {x.name}"
                          >{x.active ? 'Turn off' : 'Turn on'}</Button
                        >
                      {/if}
                    </td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>

        <ul class="divide-y border-y md:hidden" aria-label="Loyalty promotions">
          {#each list as x (x.id)}
            {@const st = promotionStatus(x.status)}
            <li class="flex flex-col gap-2 py-3">
              <div class="flex items-start justify-between gap-3">
                <span class="flex min-w-0 flex-col gap-0.5">
                  <span class="text-[0.9375rem] font-medium text-foreground">{x.name}</span>
                  <span class="text-xs text-muted-foreground tabular-nums"
                    >{promotionTypeLabel(x.type)} {reward(x)} · {condition(x)}</span
                  >
                  <span class="text-xs text-muted-foreground tabular-nums"
                    >{promotionWindow(x, p.timezone, today)} · {formatPoints(x.pointsAwarded)} awarded</span
                  >
                </span>
                <StatusBadge tone={st.tone} label={st.label} class="shrink-0" />
              </div>
              {#if canToggle(x)}
                <Button
                  variant="outline"
                  size="sm"
                  class="self-start"
                  disabled={toggling === x.id}
                  onclick={() => toggle(x)}
                  aria-label="{x.active ? 'Turn off' : 'Turn on'} {x.name}"
                  >{x.active ? 'Turn off' : 'Turn on'}</Button
                >
              {/if}
            </li>
          {/each}
        </ul>
      {/snippet}
    </SectionView>
  </div>

  {#if access.managePromotions}
    <PromotionDialog
      bind:open={creating}
      businessId={p.businessId}
      currency={p.currency}
      {today}
      {client}
    />
  {/if}
{/if}
