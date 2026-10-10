<script lang="ts">
  import {
    fetchLoyaltyLedger,
    fetchLoyaltyReferral,
    fetchLoyaltySummary,
    formatDateTime,
    formatPoints,
    generateLoyaltyReferral,
    loyaltyKeys,
    loyaltyRowLabel,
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
      label: loyaltyRowLabel(r),
      hint: `${when}${why}`,
      amount: formatPoints(r.points, { signed: true }),
      balance: formatPoints(r.balance),
    };
  }

  /** " · 320 pts to Gold", " · top tier", or nothing (server pointsToGo). */
  function tierNext(s: LoyaltySummary): string {
    if (s.nextTier) return ` · ${formatPoints(s.nextTier.pointsToGo)} to ${s.nextTier.name}`;
    return s.tier ? ' · top tier' : '';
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
      toast.success('Referral code created');
    } catch (e) {
      toast.error(toPresentedError(e).message);
    } finally {
      generating = false;
    }
  }
</script>

<section class="flex flex-col gap-3 px-6 py-5" aria-labelledby="cus-loyalty-h">
  <div class="flex min-h-9 items-center justify-between gap-3">
    <h3 id="cus-loyalty-h" class="text-sm font-semibold text-foreground">Loyalty</h3>
    {#if access.adjust && !erased && summary.isSuccess}
      <Button variant="outline" size="sm" onclick={() => (adjustOpen = true)}
        ><Icon name="tune" size={16} />Adjust</Button
      >
    {/if}
  </div>

  <SectionView
    state={summarySection}
    noun="loyalty points"
    level={3}
    featureLabel="Loyalty"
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
            <span class="font-medium text-foreground">{s.tier?.name ?? 'No tier yet'}</span
            >{tierNext(s)}
          </p>
          {#if s.expiring && s.expiring.points > 0}
            <p class="flex items-center gap-1.5 text-sm text-warning-soft-foreground tabular-nums">
              <Icon name="time" size={16} />{formatPoints(s.expiring.points)} expire on {shortDay(
                s.expiring.on,
              )}
            </p>
          {/if}
        </div>

        <dl class="divide-y border-y text-[0.9375rem]">
          <div class="flex min-h-11 items-center justify-between gap-4 py-1.5">
            <dt class="text-muted-foreground">Earned in total</dt>
            <dd class="text-foreground tabular-nums">{formatPoints(s.lifetimePoints)}</dd>
          </div>
          {#if !erased}
            <div class="flex min-h-11 items-center justify-between gap-4 py-1.5">
              <dt class="text-muted-foreground">Referral code</dt>
              <dd class="flex min-w-0 items-center gap-1 text-right text-foreground">
                {#if referral.isPending}
                  <Skeleton class="h-4 w-24" />
                {:else if referral.isError}
                  <span class="text-sm text-muted-foreground">Couldn’t load</span>
                  <Button variant="ghost" size="sm" onclick={() => referral.refetch()}>Retry</Button
                  >
                {:else if referral.data}
                  <span class="font-mono tracking-wide" data-testid="referral-code"
                    >{referral.data.referralCode}</span
                  >
                  <CopyButton
                    value={referral.data.referralCode}
                    aria-label="Copy referral code"
                    variant="ghost"
                    size="sm"
                    class="shrink-0 px-2"
                  />
                {:else if access.generateReferral}
                  <Button variant="outline" size="sm" disabled={generating} onclick={generate}
                    >{generating ? 'Creating…' : 'Generate'}</Button
                  >
                {:else}
                  <span class="text-muted-foreground">None yet</span>
                {/if}
              </dd>
            </div>
          {/if}
        </dl>

        <SectionView
          state={ledgerSection}
          noun="the points history"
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
              No points yet. They’re earned on completed orders.
            </p>
          {/snippet}
          {#snippet data(l)}
            <div class="flex flex-col gap-1">
              <LedgerTable
                caption="Points history"
                columns={{ label: 'What', amount: 'Points', balance: 'Balance' }}
                rows={[...l.transactions, ...older].map(toRow)}
                class="text-sm"
              />
              {#if loaded < total}
                <Button
                  variant="ghost"
                  size="sm"
                  class="self-start"
                  disabled={loadingMore}
                  onclick={showMore}>{loadingMore ? 'Loading…' : 'Show more'}</Button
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
