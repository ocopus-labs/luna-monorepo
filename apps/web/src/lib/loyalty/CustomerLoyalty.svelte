<script lang="ts">
  import {
    fetchLoyaltyLedger,
    fetchLoyaltyReferral,
    fetchLoyaltySummary,
    formatDateTime,
    formatPoints,
    generateLoyaltyReferral,
    loyaltyKeys,
    shortDay,
    toPresentedError,
    toSectionState,
    type LoyaltyLedger,
    type LoyaltyLedgerRow,
    type LoyaltySummary,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    CopyButton,
    Icon,
    LedgerTable,
    Skeleton,
    toast,
    type LedgerRow,
  } from '@ocopus/ui';
  import SectionView from '$lib/section/SectionView.svelte';
  import type { CustomerLoyaltyAccess } from './access';
  import AdjustPointsDialog from './AdjustPointsDialog.svelte';
  import { ledgerRowLabel } from './labels';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The profile's Loyalty section (customers-brief §5.2, cu09): the balance
   * at 28 px, the tier and how far the next one is, the soonest expiry, the
   * referral code, then the points history as a ledger (What · Points ± ·
   * Balance, the time under each line). Every number is the server's.
   */
  interface Props {
    businessId: string;
    customerId: string;
    customerName: string;
    timezone: string;
    erased: boolean;
    access: CustomerLoyaltyAccess;
    client: PolicyClient;
  }
  let { businessId, customerId, customerName, timezone, erased, access, client }: Props = $props();

  const PAGE = 10;
  const queryClient = useQueryClient();

  const summary = createQuery(() => ({
    queryKey: loyaltyKeys.summary(businessId, customerId),
    queryFn: () => fetchLoyaltySummary(client, businessId, customerId),
    enabled: access.read,
  }));
  const ledger = createQuery(() => ({
    queryKey: loyaltyKeys.ledger(businessId, customerId, 0),
    queryFn: () => fetchLoyaltyLedger(client, businessId, customerId, { limit: PAGE, offset: 0 }),
    enabled: access.read && summary.isSuccess,
  }));
  const referral = createQuery(() => ({
    queryKey: loyaltyKeys.referral(businessId, customerId),
    queryFn: () => fetchLoyaltyReferral(client, businessId, customerId),
    enabled: access.read && summary.isSuccess && !erased,
  }));

  const summarySection = $derived(toSectionState(summary, { isEmpty: () => false }));
  const ledgerSection = $derived(
    toSectionState(ledger, { isEmpty: (d: LoyaltyLedger) => d.transactions.length === 0 }),
  );

  // Older pages, fetched on "Show more" and dropped when the first page
  // changes (an adjustment invalidates it), so the history never goes stale.
  let older = $state<LoyaltyLedgerRow[]>([]);
  let loadingMore = $state(false);
  let olderFor = 0;
  $effect(() => {
    const at = ledger.dataUpdatedAt;
    if (at !== olderFor) {
      olderFor = at;
      older = [];
    }
  });
  const loaded = $derived((ledger.data?.transactions.length ?? 0) + older.length);
  const total = $derived(ledger.data?.total ?? 0);

  async function showMore() {
    loadingMore = true;
    try {
      const offset = loaded;
      const page = await queryClient.fetchQuery({
        queryKey: loyaltyKeys.ledger(businessId, customerId, offset),
        queryFn: () => fetchLoyaltyLedger(client, businessId, customerId, { limit: PAGE, offset }),
      });
      const seen = new Set([...(ledger.data?.transactions ?? []), ...older].map((r) => r.id));
      older = [...older, ...page.transactions.filter((r) => !seen.has(r.id))];
    } catch (e) {
      toast.error(toPresentedError(e).message);
    } finally {
      loadingMore = false;
    }
  }

  function toRow(r: LoyaltyLedgerRow): LedgerRow {
    const when = formatDateTime(r.createdAt, { timeZone: timezone });
    const why = r.type === 'adjust' && r.description ? ` · “${r.description}”` : '';
    return {
      id: r.id,
      label: ledgerRowLabel(r),
      hint: `${when}${why}`,
      amount: formatPoints(r.points, { signed: true }),
      balance: formatPoints(r.balance),
    };
  }

  /** " · 320 pts to Gold", " · top tier", or nothing (server pointsToGo). */
  function tierNext(s: LoyaltySummary): string {
    if (s.nextTier)
      return ` · ${m.loyalty_next_tier({ points: formatPoints(s.nextTier.pointsToGo), tier: s.nextTier.name })}`;
    return s.tier ? ` · ${m.loyalty_top_tier()}` : '';
  }

  let adjustOpen = $state(false);
  let generating = $state(false);
  async function generate() {
    generating = true;
    try {
      await generateLoyaltyReferral(client, businessId, customerId);
      await queryClient.invalidateQueries({
        queryKey: loyaltyKeys.referral(businessId, customerId),
      });
      toast.success(m.loyalty_referral_created());
    } catch (e) {
      toast.error(toPresentedError(e).message);
    } finally {
      generating = false;
    }
  }
</script>

<section class="flex flex-col gap-3 px-6 py-5" aria-labelledby="cus-loyalty-h">
  <div class="flex min-h-9 items-center justify-between gap-3">
    <h3 id="cus-loyalty-h" class="text-sm font-semibold text-foreground">{m.loyalty_title()}</h3>
    {#if access.adjust && !erased && summary.isSuccess}
      <Button variant="outline" size="sm" onclick={() => (adjustOpen = true)}
        ><Icon name="tune" size={16} />{m.loyalty_adjust()}</Button
      >
    {/if}
  </div>

  <SectionView
    state={summarySection}
    noun={m.loyalty_noun_points()}
    level={3}
    featureLabel={m.loyalty_title()}
    onRetry={() => summary.refetch()}
    retrying={summary.isFetching}
  >
    {#snippet loading()}
      <Skeleton class="h-9 w-32" />
      <Skeleton class="mt-2 h-4 w-48" />
      <div class="mt-4 divide-y border-y">
        {#each [0, 1, 2] as i (i)}<div class="flex justify-between py-2.5">
            <Skeleton class="h-4 w-36" /><Skeleton class="h-4 w-20" />
          </div>{/each}
      </div>
    {/snippet}
    {#snippet empty()}{/snippet}
    {#snippet data(s)}
      <div class="flex flex-col gap-4">
        <div class="flex flex-col gap-1">
          <p
            class="text-[1.75rem] leading-9 font-semibold tracking-[-0.02em] text-foreground tabular-nums"
            data-testid="loyalty-balance"
          >
            {formatPoints(s.balance)}
          </p>
          <p class="text-sm text-muted-foreground tabular-nums">
            <span class="font-medium text-foreground">{s.tier?.name ?? m.loyalty_no_tier()}</span
            >{tierNext(s)}
          </p>
          {#if s.expiring && s.expiring.points > 0}
            <p class="flex items-center gap-1.5 text-sm text-warning-soft-foreground tabular-nums">
              <Icon name="time" size={16} />{m.loyalty_expire_on({
                points: formatPoints(s.expiring.points),
                day: shortDay(s.expiring.on),
              })}
            </p>
          {/if}
        </div>

        <dl class="divide-y border-y text-[0.9375rem]">
          <div class="flex min-h-11 items-center justify-between gap-4 py-1.5">
            <dt class="text-muted-foreground">{m.loyalty_earned_total()}</dt>
            <dd class="text-foreground tabular-nums">{formatPoints(s.lifetimePoints)}</dd>
          </div>
          {#if !erased}
            <div class="flex min-h-11 items-center justify-between gap-4 py-1.5">
              <dt class="text-muted-foreground">{m.loyalty_referral_code()}</dt>
              <dd class="flex min-w-0 items-center gap-1 text-right text-foreground">
                {#if referral.isPending}
                  <Skeleton class="h-4 w-24" />
                {:else if referral.isError}
                  <span class="text-sm text-muted-foreground">{m.loyalty_couldnt_load()}</span>
                  <Button variant="ghost" size="sm" onclick={() => referral.refetch()}
                    >{m.common_retry()}</Button
                  >
                {:else if referral.data}
                  <span class="font-mono tracking-wide" data-testid="referral-code"
                    >{referral.data.referralCode}</span
                  >
                  <CopyButton
                    value={referral.data.referralCode}
                    aria-label={m.loyalty_copy_referral()}
                    variant="ghost"
                    size="sm"
                    class="shrink-0 px-2"
                  />
                {:else if access.generateReferral}
                  <Button variant="outline" size="sm" disabled={generating} onclick={generate}
                    >{generating ? m.loyalty_creating() : m.loyalty_generate()}</Button
                  >
                {:else}
                  <span class="text-muted-foreground">{m.loyalty_none_yet()}</span>
                {/if}
              </dd>
            </div>
          {/if}
        </dl>

        <SectionView
          state={ledgerSection}
          noun={m.loyalty_noun_history()}
          level={3}
          onRetry={() => ledger.refetch()}
          retrying={ledger.isFetching}
        >
          {#snippet loading()}
            {#each [0, 1, 2] as i (i)}<div class="flex justify-between py-2.5">
                <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-24" />
              </div>{/each}
          {/snippet}
          {#snippet empty()}
            <p class="text-sm text-muted-foreground">
              {m.loyalty_history_empty()}
            </p>
          {/snippet}
          {#snippet data(l)}
            <div class="flex flex-col gap-1">
              <LedgerTable
                caption={m.loyalty_history_caption()}
                columns={{
                  label: m.loyalty_col_what(),
                  amount: m.loyalty_points(),
                  balance: m.loyalty_col_balance(),
                }}
                rows={[...l.transactions, ...older].map(toRow)}
                class="text-sm"
              />
              {#if loaded < total}
                <Button
                  variant="ghost"
                  size="sm"
                  class="self-start"
                  disabled={loadingMore}
                  onclick={showMore}
                  >{loadingMore ? m.loyalty_loading_more() : m.loyalty_show_more()}</Button
                >
              {/if}
            </div>
          {/snippet}
        </SectionView>
      </div>
    {/snippet}
  </SectionView>
</section>

{#if access.adjust && !erased && summary.data}
  <AdjustPointsDialog
    bind:open={adjustOpen}
    {businessId}
    {customerId}
    {customerName}
    balance={summary.data.balance}
    {client}
  />
{/if}
