<script lang="ts">
  import {
    billingKeys,
    fetchBusinessInvoices,
    toPresentedError,
    type BillingInvoice,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { Badge, Button, ErrorState, Icon, Skeleton } from '@ocopus/ui';
  import { billingDate, paise } from './copy';

  /**
   * This business's subscription payments (platform-admin §3.7): one divided
   * row per charge, amount including GST, and Dodo's own invoice (Dodo issues
   * the GST invoice). Newest first, 20 at a time with a cursor.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
  }

  let { client, businessId }: Props = $props();

  const first = createQuery(() => ({
    queryKey: billingKeys.invoices(businessId),
    queryFn: () => fetchBusinessInvoices(client, businessId),
    staleTime: 0,
  }));
  const section = sectionState(
    () => first,
    () => ({ isEmpty: (page) => page.invoices.length === 0 }),
  );

  let more = $state<BillingInvoice[]>([]);
  let cursor = $state<string | null | undefined>(undefined);
  let loadingMore = $state(false);
  let moreError = $state<string | null>(null);

  // A refetch of the first page starts the list over.
  $effect(() => {
    void first.dataUpdatedAt;
    more = [];
    cursor = undefined;
    moreError = null;
  });

  const next = $derived(cursor === undefined ? (first.data?.nextCursor ?? null) : cursor);

  async function loadMore() {
    if (!next) return;
    loadingMore = true;
    moreError = null;
    try {
      const page = await fetchBusinessInvoices(client, businessId, next);
      more = [...more, ...page.invoices];
      cursor = page.nextCursor;
    } catch (error) {
      moreError = toPresentedError(error).message;
    } finally {
      loadingMore = false;
    }
  }
</script>

{#snippet row(inv: BillingInvoice)}
  <li
    class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-3.5 sm:grid-cols-[9rem_minmax(0,1fr)_auto]"
  >
    <span class="text-sm font-medium text-foreground tabular-nums"
      >{billingDate(inv.paidAt ?? inv.createdAt)}</span
    >
    <span
      class="col-start-1 row-start-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground sm:col-start-2 sm:row-start-1"
    >
      <span class="font-medium text-foreground tabular-nums"
        >{paise(inv.amountPaise, inv.currency)}</span
      >
      {#if inv.taxPaise > 0}<span class="tabular-nums"
          >incl. {paise(inv.taxPaise, inv.currency)} GST</span
        >{/if}
      {#if inv.status === 'failed'}<Badge tone="destructive">Failed</Badge>{/if}
      {#if inv.refundedPaise > 0}<Badge tone="info"
          >Refunded {paise(inv.refundedPaise, inv.currency)}</Badge
        >{/if}
    </span>
    <span class="row-span-2 justify-self-end sm:row-span-1">
      {#if inv.invoiceUrl}
        <a
          href={inv.invoiceUrl}
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          Invoice <Icon name="arrow-up-right" size={16} /><span class="sr-only">
            for {billingDate(inv.paidAt ?? inv.createdAt)}, opens in a new tab</span
          >
        </a>
      {:else}
        <span class="text-sm text-muted-foreground">No invoice</span>
      {/if}
    </span>
  </li>
{/snippet}

{#if section.current.status === 'loading'}
  <ul class="flex flex-col divide-y border-y" aria-busy="true" aria-label="Loading invoices">
    {#each [0, 1, 2] as i (i)}
      <li class="grid items-center gap-4 py-4 sm:grid-cols-[9rem_minmax(0,1fr)_auto]">
        <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-48" /><Skeleton class="h-4 w-16" />
      </li>
    {/each}
  </ul>
{:else if section.current.status === 'error'}
  <ErrorState
    level={3}
    title="Couldn’t load the invoices"
    message={section.current.error.message}
    onRetry={() => first.refetch()}
    retrying={first.isFetching}
    class="items-start text-left"
  />
{:else if section.current.status === 'empty'}
  <p class="border-y py-4 text-sm text-muted-foreground">
    No payments yet. Each charge for this business appears here with its invoice.
  </p>
{:else if first.data}
  <ul class="flex flex-col divide-y border-y" aria-label="Invoices">
    {#each first.data.invoices as inv (inv.id)}{@render row(inv)}{/each}
    {#each more as inv (inv.id)}{@render row(inv)}{/each}
  </ul>
  {#if moreError}
    <p class="text-sm text-destructive" role="alert">{moreError}</p>
  {/if}
  {#if next}
    <Button variant="outline" class="self-start" loading={loadingMore} onclick={loadMore}>
      {moreError ? 'Try again' : 'Load more'}
    </Button>
  {/if}
{/if}
