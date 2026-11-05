<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { Button, EmptyState, ErrorState, Icon, Img, QrCode, Skeleton } from '@ocopus/ui';
  import {
    ApiError,
    fetchPublicStatement,
    formatDate,
    formatDateKey,
    formatMoney,
    type PublicStatement,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { cloudImage } from '$lib/media/image';
  import { storeClient } from '$lib/store/customer.svelte';
  import HubLink from '$lib/store/HubLink.svelte';
  import type { PageProps } from './$types';

  /**
   * The customer's statement link (RX-69 dues reminders, `/s/<token>`): what
   * they owe the shop behind the link a bookkeeper sent. The balance due
   * leads, with the past-due part under it; then the open bills as plain
   * rows, and "Pay by UPI" when the shop takes UPI (the app opens on a
   * phone; on a computer the same link is a QR to scan). Every figure is the
   * server's; nothing here is stored. The shop records the payment when it
   * reaches them, so the page never claims it is paid.
   */
  let { data }: PageProps = $props();

  const token = page.params.token ?? '';
  // svelte-ignore state_referenced_locally
  let statement = $state<PublicStatement | null>(data.statement);
  // svelte-ignore state_referenced_locally
  let missing = $state(data.missing);
  // svelte-ignore state_referenced_locally
  let retrying = $state(!data.statement && !data.missing);

  async function refresh() {
    try {
      statement = await fetchPublicStatement(storeClient(), token);
      missing = false;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        statement = null;
        missing = true;
      }
    }
  }

  onMount(() => {
    if (!statement && !missing) void refresh().finally(() => (retrying = false));
  });

  const s = $derived(statement);
  const money = (amount: string) => formatMoney(amount, s?.currency ?? 'INR');
  /** Bill and due dates are business-date keys; anything else is an instant. */
  const day = (value: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) ? formatDateKey(value) : formatDate(value);

  const balance = $derived(s ? money(s.balance) : '');
  const owes = $derived(!!s && Number(s.balance) > 0);
  const pastDue = $derived(!!s && Number(s.overdue) > 0);
  const title = $derived(
    s ? m.store_statement_title({ business: s.business.name }) : m.store_statement_title_plain(),
  );
</script>

<svelte:head>
  <title>{title}</title>
  <meta name="robots" content="noindex" />
  <meta name="referrer" content="no-referrer" />
</svelte:head>

{#if missing}
  <main class="flex min-h-dvh items-center justify-center bg-background px-6">
    <div class="w-full max-w-sm" data-testid="statement-missing">
      <EmptyState
        icon="not-found"
        title={m.store_statement_missing_title()}
        description={m.store_statement_missing_body()}
        level={2}
      >
        {#snippet actions()}
          <HubLink />
        {/snippet}
      </EmptyState>
    </div>
  </main>
{:else if !s && retrying}
  <div class="min-h-dvh bg-background lg:py-12" aria-busy="true">
    <div class="mx-auto w-full max-w-[30rem]">
      <Skeleton class="h-64 w-full rounded-t-none rounded-b-[2rem] lg:rounded-[2rem]" />
      <div class="flex flex-col gap-3 px-6 py-6">
        <Skeleton class="h-12 w-full" /><Skeleton class="h-14 w-full" /><Skeleton
          class="h-14 w-full"
        />
      </div>
    </div>
  </div>
{:else if !s}
  <main class="flex min-h-dvh items-center justify-center bg-background px-6">
    <div class="w-full max-w-sm">
      <ErrorState
        title={m.store_statement_load_failed()}
        message={m.store_check_connection()}
        onRetry={refresh}
        level={2}
      />
    </div>
  </main>
{:else}
  <div class="min-h-dvh bg-background lg:py-12" data-testid="statement">
    <main class="mx-auto flex w-full max-w-[30rem] flex-col">
      <section
        class="rounded-b-[2rem] bg-foreground px-6 pt-[max(1.75rem,env(safe-area-inset-top))] pb-8 text-background lg:rounded-[2rem] lg:pt-7 dark:bg-muted dark:text-foreground"
        aria-labelledby="statement-title"
      >
        <div class="flex min-h-11 items-center justify-between gap-3">
          <p class="min-w-0 truncate text-sm text-background/70 dark:text-muted-foreground">
            {s.business.name}
          </p>
          {#if s.business.logo}
            <Img
              image={cloudImage(s.business.logo, 'logo')}
              loading="eager"
              class="size-9 shrink-0 rounded-xl object-cover"
            />
          {/if}
        </div>

        <h1
          id="statement-title"
          class="mt-5 font-heading text-lg leading-7 font-semibold text-pretty"
        >
          {m.store_statement_for({ name: s.customer.name })}
        </h1>

        <p class="mt-5 text-sm text-background/70 dark:text-muted-foreground">
          {owes ? m.store_statement_balance_due() : m.store_statement_balance()}
        </p>
        <p
          class="mt-1 font-heading text-[2.5rem] leading-[2.75rem] font-semibold tracking-[-0.02em] tabular-nums"
          data-testid="statement-balance"
        >
          {balance}
        </p>
        {#if pastDue}
          <p
            class="mt-2 inline-flex items-center gap-2 text-sm font-medium"
            data-testid="statement-overdue"
          >
            <span class="size-2 rounded-full bg-warning" aria-hidden="true"></span>
            {m.store_statement_past_due({ amount: money(s.overdue) })}
          </p>
        {/if}
        <p
          class="mt-5 border-t border-background/15 pt-4 text-xs text-background/60 tabular-nums dark:border-border dark:text-muted-foreground"
        >
          {m.store_statement_as_of({ date: day(s.asOf) })}
        </p>
      </section>

      <div class="flex flex-1 flex-col divide-y divide-border px-6 pb-16">
        {#if owes}
          <section class="py-6" aria-labelledby="statement-pay-title" data-testid="statement-pay">
            <h2 id="statement-pay-title" class="sr-only">{m.store_statement_pay_heading()}</h2>
            {#if s.upiPayUrl}
              <Button
                href={s.upiPayUrl}
                size="lg"
                class="min-h-12 w-full rounded-full"
                data-testid="statement-pay-upi"
              >
                <Icon name="payments" size={20} />
                {m.store_statement_pay_upi({ amount: balance })}
              </Button>
              <p class="mt-3 text-sm text-pretty text-muted-foreground">
                {m.store_statement_pay_note({ business: s.business.name })}
              </p>
              <div class="mt-5 hidden items-center gap-4 lg:flex" data-testid="statement-pay-qr">
                <div class="rounded-2xl border border-border bg-scan-paper p-3">
                  <QrCode
                    value={s.upiPayUrl}
                    label={m.store_statement_qr_label({
                      amount: balance,
                      business: s.business.name,
                    })}
                    size={144}
                  />
                </div>
                <p class="text-sm text-pretty text-muted-foreground">
                  {m.store_statement_scan_hint()}
                </p>
              </div>
            {:else}
              <p class="text-[0.9375rem] text-pretty" data-testid="statement-pay-shop">
                {m.store_statement_pay_at_shop()}
              </p>
            {/if}
          </section>
        {:else}
          <p class="py-6 text-[0.9375rem] text-pretty" data-testid="statement-clear">
            {m.store_statement_nothing_due()}
          </p>
        {/if}

        {#if s.openBills.length > 0}
          <section class="py-5" aria-labelledby="statement-bills-title">
            <h2 id="statement-bills-title" class="text-base font-semibold">
              {m.store_statement_open_bills()}
            </h2>
            <ul class="mt-2 divide-y divide-border" data-testid="statement-bills">
              {#each s.openBills as bill, i (i)}
                <li class="flex min-h-14 items-start justify-between gap-4 py-3">
                  <div class="min-w-0">
                    <p class="truncate text-[0.9375rem] font-medium">
                      {bill.kind === 'opening' ? m.store_statement_opening() : bill.label}
                    </p>
                    <p class="mt-0.5 text-sm text-muted-foreground tabular-nums">
                      {#if bill.kind === 'opening'}
                        {m.store_statement_due_on({ date: day(bill.dueDate) })}
                      {:else}
                        {m.store_statement_bill_dates({
                          billed: day(bill.docDate),
                          due: day(bill.dueDate),
                        })}
                      {/if}
                    </p>
                    {#if bill.daysPastDue > 0}
                      <p class="mt-0.5 text-sm font-medium text-warning-ink tabular-nums">
                        {m.store_statement_days_late({ count: bill.daysPastDue })}
                      </p>
                    {/if}
                  </div>
                  <p class="shrink-0 text-[0.9375rem] font-medium tabular-nums">
                    {money(bill.outstanding)}
                  </p>
                </li>
              {/each}
              {#if Number(s.credit) > 0}
                <li
                  class="flex min-h-14 items-center justify-between gap-4 py-3"
                  data-testid="statement-credit"
                >
                  <p class="text-[0.9375rem] font-medium">{m.store_statement_credit()}</p>
                  <p class="shrink-0 text-[0.9375rem] font-medium tabular-nums">
                    −{money(s.credit)}
                  </p>
                </li>
              {/if}
            </ul>
          </section>
        {/if}

        <footer class="flex flex-col gap-2 py-5 text-sm text-muted-foreground">
          <p class="tabular-nums">{m.store_statement_expires({ date: formatDate(s.expiresAt) })}</p>
          <p class="inline-flex items-start gap-2">
            <Icon name="lock" size={16} class="mt-0.5 shrink-0" />
            {m.store_statement_private()}
          </p>
        </footer>
      </div>
    </main>
  </div>
{/if}
