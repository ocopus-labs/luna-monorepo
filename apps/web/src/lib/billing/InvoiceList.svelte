<script lang="ts">
  import {
    billingKeys,
    downloadPlatformInvoicePdf,
    fetchBusinessInvoices,
    invoiceDocumentView,
    invoiceFilename,
    toPresentedError,
    type BillingInvoice,
    type PlatformInvoiceSummary,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { Badge, Button, EmptyState, ErrorState, Icon, Skeleton, toast } from '@ocopus/ui';
  import { billingDate, paise } from './copy';
  import { saveBlob } from './download';
  import { m } from '@ocopus/i18n/messages';

  /**
   * This business's subscription charges (Razorpay brief WEB-RZP-04), one
   * divided row per charge, newest first, 20 at a time. Each carries its
   * GST document: our tax invoice as a PDF (with any credit notes under it),
   * or, for charges from before the move, Dodo's own invoice ("Issued by
   * Dodo Payments", Dodo was the merchant of record). Amounts include GST.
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
  let downloading = $state<string | null>(null);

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

  async function download(doc: PlatformInvoiceSummary) {
    downloading = doc.id;
    try {
      const blob = await downloadPlatformInvoicePdf(client, businessId, doc.id);
      saveBlob(blob, invoiceFilename(doc.number));
    } catch (error) {
      toast.error(m.billing_inv_download_failed(), {
        description: toPresentedError(error).message,
      });
    } finally {
      downloading = null;
    }
  }

  const downloadLabel = (doc: PlatformInvoiceSummary) =>
    doc.kind === 'credit_note'
      ? m.billing_inv_download_cn({ number: doc.number })
      : m.billing_inv_download_invoice({ number: doc.number });
</script>

{#snippet pdfButton(doc: PlatformInvoiceSummary)}
  <Button
    variant="outline"
    size="sm"
    loading={downloading === doc.id}
    onclick={() => download(doc)}
    aria-label={downloadLabel(doc)}
  >
    <Icon name="download" size={16} /> PDF
  </Button>
{/snippet}

{#snippet row(inv: BillingInvoice)}
  {@const view = invoiceDocumentView(inv)}
  <li class="flex flex-col gap-3 py-4">
    <div
      class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 sm:grid-cols-[9rem_minmax(0,1fr)_auto]"
    >
      <span class="text-sm font-medium text-foreground tabular-nums"
        >{billingDate(
          view.kind === 'ocopus' ? view.document.issuedAt : (inv.paidAt ?? inv.createdAt),
        )}</span
      >
      <div
        class="col-start-1 row-start-2 flex min-w-0 flex-col gap-1 sm:col-start-2 sm:row-start-1"
      >
        <span class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          <span class="font-medium text-foreground tabular-nums"
            >{paise(inv.amountPaise, inv.currency)}</span
          >
          {#if inv.taxPaise > 0}<span class="tabular-nums"
              >{m.billing_inv_incl_gst({ amount: paise(inv.taxPaise, inv.currency) })}</span
            >{/if}
          {#if inv.status === 'failed'}<Badge tone="destructive">{m.billing_inv_failed()}</Badge
            >{/if}
          {#if inv.refundedPaise > 0}<Badge tone="info"
              >{m.billing_inv_refunded({ amount: paise(inv.refundedPaise, inv.currency) })}</Badge
            >{/if}
        </span>
        {#if view.kind === 'ocopus'}
          <span class="truncate text-sm text-muted-foreground">
            <span class="text-foreground tabular-nums">{view.document.number}</span>
            · {view.document.description}
          </span>
        {:else if view.kind === 'dodo'}
          <span class="text-sm text-muted-foreground">{m.billing_inv_dodo()}</span>
        {/if}
      </div>
      <span class="row-span-2 justify-self-end sm:row-span-1">
        {#if view.kind === 'ocopus'}
          {@render pdfButton(view.document)}
        {:else if view.kind === 'dodo'}
          <a
            href={view.url}
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            {m.billing_inv_invoice()}
            <Icon name="arrow-up-right" size={16} /><span class="sr-only">
              {m.billing_inv_dodo_sr({ date: billingDate(inv.paidAt ?? inv.createdAt) })}</span
            >
          </a>
        {:else if view.kind === 'pending'}
          <span class="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
            <Icon name="pending" size={16} />
            {m.billing_inv_preparing()}
          </span>
        {:else}
          <span class="text-sm text-muted-foreground">{m.billing_inv_none()}</span>
        {/if}
      </span>
    </div>
    {#if inv.creditNotes.length > 0}
      <ul
        class="flex flex-col gap-2 border-l-2 pl-4 sm:ml-36"
        aria-label={m.billing_inv_credit_notes()}
      >
        {#each inv.creditNotes as cn (cn.id)}
          <li class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1">
            <span class="flex min-w-0 flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
              <Icon name="refund" size={16} />
              <span class="text-foreground">{m.billing_inv_credit_note()}</span>
              <span class="tabular-nums">{cn.number}</span>
              <span class="tabular-nums">· {billingDate(cn.issuedAt)}</span>
              <span class="font-medium text-foreground tabular-nums"
                >−{paise(cn.totalPaise, cn.currency)}</span
              >
            </span>
            {@render pdfButton(cn)}
          </li>
        {/each}
      </ul>
    {/if}
  </li>
{/snippet}

{#if section.current.status === 'loading'}
  <ul class="flex flex-col divide-y border-y" aria-busy="true" aria-label={m.billing_inv_loading()}>
    {#each [0, 1, 2] as i (i)}
      <li
        class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 py-4 sm:grid-cols-[9rem_minmax(0,1fr)_auto]"
      >
        <Skeleton class="h-4 w-24" />
        <div class="col-start-1 row-start-2 flex flex-col gap-2 sm:col-start-2 sm:row-start-1">
          <Skeleton class="h-4 w-40" /><Skeleton class="h-3.5 w-64 max-w-full" />
        </div>
        <Skeleton class="row-span-2 h-9 w-20 justify-self-end rounded-lg sm:row-span-1" />
      </li>
    {/each}
  </ul>
{:else if section.current.status === 'error'}
  <ErrorState
    level={3}
    title={m.billing_inv_error()}
    message={section.current.error.message}
    onRetry={() => first.refetch()}
    retrying={first.isFetching}
    class="items-start text-left"
  />
{:else if section.current.status === 'empty'}
  <EmptyState
    align="start"
    level={3}
    icon="receipts"
    title={m.billing_inv_empty()}
    description={m.billing_inv_empty_desc()}
    class="border-y py-6"
  />
{:else if first.data}
  <ul class="flex flex-col divide-y border-y" aria-label={m.billing_inv_invoices()}>
    {#each first.data.invoices as inv (inv.id)}{@render row(inv)}{/each}
    {#each more as inv (inv.id)}{@render row(inv)}{/each}
  </ul>
  {#if moreError}
    <p class="text-sm text-destructive" role="alert">{moreError}</p>
  {/if}
  {#if next}
    <Button variant="outline" class="self-start" loading={loadingMore} onclick={loadMore}>
      {moreError ? m.common_try_again() : m.billing_inv_load_more()}
    </Button>
  {/if}
{/if}
