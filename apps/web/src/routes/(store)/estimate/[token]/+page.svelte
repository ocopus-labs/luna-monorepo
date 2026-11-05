<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { Button, EmptyState, ErrorState, Icon, Img, Skeleton, StatusBadge } from '@ocopus/ui';
  import {
    ApiError,
    fetchPublicEstimate,
    formatDateKey,
    formatMoney,
    type PublicEstimate,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { cloudImage } from '$lib/media/image';
  import { storeClient } from '$lib/store/customer.svelte';
  import HubLink from '$lib/store/HubLink.svelte';
  import EstimateTotals from '$lib/estimates/EstimateTotals.svelte';
  import { ESTIMATE_STATUS_TONE, estimateStatusLabel, rateLabel } from '$lib/estimates/format';
  import type { PageProps } from './$types';

  /**
   * An estimate behind its share link (RX-70, `/e/<token>`): the shop, who
   * it is for (a name only, never contact details), the date and validity,
   * the lines and the totals, with GST shown as estimated. It reads like the
   * paper estimate and prints as one (Print / Save as PDF). Every figure is
   * the server's; nothing is stored here. It is never a tax invoice.
   */
  let { data }: PageProps = $props();

  const token = page.params.token ?? '';
  // svelte-ignore state_referenced_locally
  let estimate = $state<PublicEstimate | null>(data.estimate);
  // svelte-ignore state_referenced_locally
  let missing = $state(data.missing);
  // svelte-ignore state_referenced_locally
  let retrying = $state(!data.estimate && !data.missing);

  async function refresh() {
    try {
      estimate = await fetchPublicEstimate(storeClient(), token);
      missing = false;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        estimate = null;
        missing = true;
      }
    }
  }
  onMount(() => {
    if (!estimate && !missing) void refresh().finally(() => (retrying = false));
  });

  const e = $derived(estimate);
  const money = (amount: string) => formatMoney(amount, e?.currency ?? 'INR');
  const lineTotal = (amount: string, off: string) =>
    money((Number(amount) - Number(off)).toFixed(2));
  const title = $derived(
    e
      ? m.store_estimate_title({ number: e.number, business: e.business.name })
      : m.store_estimate_title_plain(),
  );
</script>

<svelte:head>
  <title>{title}</title>
  <meta name="robots" content="noindex" />
  <meta name="referrer" content="no-referrer" />
</svelte:head>

{#if missing}
  <main class="flex min-h-dvh items-center justify-center bg-background px-6">
    <div class="w-full max-w-sm" data-testid="estimate-missing">
      <EmptyState
        icon="not-found"
        title={m.store_estimate_missing_title()}
        description={m.err_estimate_link_not_found()}
        level={2}
      >
        {#snippet actions()}<HubLink />{/snippet}
      </EmptyState>
    </div>
  </main>
{:else if !e && retrying}
  <div class="min-h-dvh bg-background px-6 py-12" aria-busy="true">
    <div class="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <Skeleton class="h-10 w-1/2" /><Skeleton class="h-24 w-full" /><Skeleton
        class="h-48 w-full"
      />
    </div>
  </div>
{:else if !e}
  <main class="flex min-h-dvh items-center justify-center bg-background px-6">
    <div class="w-full max-w-sm">
      <ErrorState
        title={m.store_estimate_load_failed()}
        message={m.store_check_connection()}
        onRetry={refresh}
        level={2}
      />
    </div>
  </main>
{:else}
  <div class="min-h-dvh bg-muted/40 sm:py-10 print:bg-background print:py-0" data-testid="estimate">
    <main
      class="mx-auto flex w-full max-w-3xl flex-col gap-8 bg-background px-5 py-8 sm:rounded-2xl sm:border sm:px-10 sm:py-10 print:border-0 print:px-0"
    >
      <header class="flex flex-wrap items-start justify-between gap-6 border-b pb-6">
        <div class="flex min-w-0 items-start gap-3">
          {#if e.business.logo}
            <Img
              image={cloudImage(e.business.logo, 'logo')}
              loading="eager"
              class="size-12 shrink-0 rounded-xl object-cover"
            />
          {/if}
          <div class="min-w-0">
            <p class="text-lg font-semibold text-foreground">{e.business.name}</p>
            {#each e.business.addressLines as line, i (i)}
              <p class="text-sm text-muted-foreground">{line}</p>
            {/each}
            {#if e.business.gstin}
              <p class="text-sm text-muted-foreground tabular-nums">
                {m.store_estimate_gstin({ gstin: e.business.gstin })}
              </p>
            {/if}
          </div>
        </div>
        <div class="flex flex-col items-start gap-1 sm:items-end">
          <h1 class="text-xs font-semibold tracking-[0.12em] text-muted-foreground uppercase">
            {m.store_estimate_heading()}
          </h1>
          <p
            class="font-heading text-xl font-semibold text-foreground tabular-nums"
            data-testid="estimate-number"
          >
            {e.number}
          </p>
          <StatusBadge
            tone={ESTIMATE_STATUS_TONE[e.status]}
            label={estimateStatusLabel(e.status)}
          />
        </div>
      </header>

      <dl class="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
        <div>
          <dt class="text-muted-foreground">{m.store_estimate_for()}</dt>
          <dd class="font-medium text-foreground">{e.customerName ?? m.orders_est_walk_in()}</dd>
        </div>
        <div>
          <dt class="text-muted-foreground">{m.orders_est_date()}</dt>
          <dd class="font-medium text-foreground tabular-nums">{formatDateKey(e.issuedOn)}</dd>
        </div>
        <div>
          <dt class="text-muted-foreground">{m.orders_est_valid_until_label()}</dt>
          <dd class="font-medium text-foreground tabular-nums">{formatDateKey(e.validUntil)}</dd>
        </div>
      </dl>

      <section aria-labelledby="estimate-lines">
        <h2 id="estimate-lines" class="sr-only">{m.orders_est_section_lines()}</h2>
        <ul class="divide-y border-y" data-testid="estimate-lines">
          {#each e.lines as l, i (i)}
            <li class="flex items-start justify-between gap-4 py-3">
              <div class="min-w-0">
                <p class="font-medium text-foreground">{l.name}</p>
                <p class="text-sm text-muted-foreground tabular-nums">
                  {m.store_estimate_line({
                    qty: String(l.quantity),
                    price: money(l.unitPrice),
                    rate: rateLabel(l.taxRate),
                  })}
                </p>
                {#if Number(l.discountAmount) > 0}
                  <p class="text-sm text-muted-foreground tabular-nums">
                    {m.store_estimate_line_off({ amount: money(l.discountAmount) })}
                  </p>
                {/if}
              </div>
              <p class="shrink-0 font-medium text-foreground tabular-nums">
                {lineTotal(l.amount, l.discountAmount)}
              </p>
            </li>
          {/each}
        </ul>
      </section>

      <div class="grid gap-6 sm:grid-cols-[minmax(0,1fr)_18rem]">
        <div class="flex flex-col gap-2 text-sm">
          {#if e.notes}<p class="whitespace-pre-line text-foreground">{e.notes}</p>{/if}
          <p class="text-muted-foreground">{m.store_estimate_not_invoice()}</p>
        </div>
        <EstimateTotals totals={e.totals} currency={e.currency} />
      </div>

      <footer class="flex flex-wrap items-center justify-between gap-3 border-t pt-5 print:hidden">
        <p class="inline-flex items-start gap-2 text-sm text-muted-foreground">
          <Icon name="lock" size={16} class="mt-0.5 shrink-0" />{m.store_estimate_private()}
        </p>
        <Button variant="outline" onclick={() => window.print()} data-testid="estimate-print">
          <Icon name="download" size={16} />{m.store_estimate_print()}
        </Button>
      </footer>
    </main>
  </div>
{/if}
