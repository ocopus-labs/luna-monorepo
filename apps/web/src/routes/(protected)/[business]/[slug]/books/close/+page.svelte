<script lang="ts">
  import {
    booksKeys,
    closePeriod,
    fetchPeriodCloseChecklist,
    fetchPeriodCloses,
    formatDateKey,
    formatDateTime,
    recentMonths,
    reopenPeriod,
    toPresentedError,
    type PeriodClose,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Checkbox,
    ConfirmDialog,
    ErrorState,
    Field,
    Icon,
    Select,
    Skeleton,
    Table,
    Textarea,
    cn,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksShell from '$lib/finance/books/BooksShell.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import {
    closeCheckLabel,
    closeGstReturnLabel,
    closeMonthLabel,
    closeRebuildLines,
  } from '$lib/finance/books/labels';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';

  /**
   * RX-45 Close period: close a month with the month-end checklist (nothing
   * waiting to post, the ledger rebuild verified, GST returns generated).
   * A closed month is locked hard: back-office documents dated in it are
   * refused, while sales, payments and returns at the till post on the
   * first open day. Owners and the accountant close; only the owner
   * reopens, with a reason, and both are recorded.
   */
  let { data }: PageProps = $props();
  const books = useBooks(() => data);
  const p = $derived(books.p);
  const access = $derived(books.access);
  const queryClient = useQueryClient();
  const urlMonth = $derived(page.url.searchParams.get('month'));
  const months = $derived(books.today ? recentMonths(books.today, 18) : []);

  const checklist = createQuery(() => ({
    queryKey: booksKeys.periodClose(p?.businessId ?? '', urlMonth ?? ''),
    queryFn: () => fetchPeriodCloseChecklist(books.client, p!.businessId, urlMonth),
    enabled: !!p && !!access?.read,
  }));
  const closes = createQuery(() => ({
    queryKey: booksKeys.periodCloses(p?.businessId ?? ''),
    queryFn: () => fetchPeriodCloses(books.client, p!.businessId),
    enabled: !!p && !!access?.read,
  }));
  const c = $derived(checklist.data ?? null);
  const lockedThrough = $derived(closes.data?.lockedThrough ?? c?.lockedThrough ?? null);
  const monthLabel = closeMonthLabel;
  // The checklist's figures are in the business currency, never the URL's.
  const businessCurrency = $derived(books.overview.data?.currency ?? '');
  const monthOptions = $derived(months.map((v) => ({ value: v, label: monthLabel(v) })));
  const gstWarning = $derived(
    c?.checks.some((x) => x.key === 'gst_returns' && x.status === 'warning') ?? false,
  );
  let confirmGst = $state(false);
  let closeOpen = $state(false);
  let busy = $state(false);

  async function refresh() {
    if (p) await queryClient.invalidateQueries({ queryKey: booksKeys.all(p.businessId) });
  }

  async function close() {
    if (!p || !c || busy) return;
    busy = true;
    try {
      await closePeriod(books.client, p.businessId, {
        month: c.month,
        ...(gstWarning ? { confirmGstMissing: confirmGst } : {}),
      });
      toast.success(m.finance_books_close_done({ month: monthLabel(c.month) }));
      closeOpen = false;
      await refresh();
    } catch (e) {
      toast.error(m.finance_books_close_failed(), { description: toPresentedError(e).message });
    } finally {
      busy = false;
    }
  }

  let reopenFor = $state<PeriodClose | null>(null);
  let reason = $state('');
  const reasonError = $derived(
    reason.trim().length < 10 ? m.finance_books_reopen_reason_short() : null,
  );
  async function reopen() {
    if (!p || !reopenFor || busy || reasonError) return;
    busy = true;
    try {
      await reopenPeriod(books.client, p.businessId, {
        month: reopenFor.month,
        reason: reason.trim(),
      });
      toast.success(m.finance_books_reopen_done({ month: monthLabel(reopenFor.month) }));
      reopenFor = null;
      reason = '';
      await refresh();
    } catch (e) {
      toast.error(m.finance_books_reopen_failed(), { description: toPresentedError(e).message });
    } finally {
      busy = false;
    }
  }

  const statusText = (status: string) =>
    status === 'ok'
      ? m.finance_books_close_status_ok()
      : status === 'blocked'
        ? m.finance_books_close_status_blocked()
        : status === 'warning'
          ? m.finance_books_close_status_warning()
          : m.finance_books_close_status_na();
  const statusIcon = (status: string) =>
    status === 'ok'
      ? 'check-circle'
      : status === 'blocked'
        ? 'x-circle'
        : status === 'warning'
          ? 'warning'
          : 'info';
  const statusTone = (status: string) =>
    status === 'ok'
      ? 'text-success'
      : status === 'blocked'
        ? 'text-destructive'
        : 'text-muted-foreground';
</script>

<BooksShell
  page={p}
  access={books.access}
  overview={books.overview}
  current="close"
  title={m.finance_books_tab_close()}
  lead={m.finance_books_close_lead()}
  currency={books.currency}
  showWhenEmpty
>
  <section class="flex max-w-3xl flex-col gap-2" aria-labelledby="close-now">
    <h2 id="close-now" class="text-base font-semibold text-foreground">
      {m.finance_books_lock_current_title()}
    </h2>
    <p class="text-[0.9375rem] text-foreground" data-locked-through>
      {lockedThrough
        ? m.finance_books_lock_current({ date: formatDateKey(lockedThrough) })
        : m.finance_books_lock_none()}
    </p>
    <p class="text-sm leading-6 text-muted-foreground">{m.finance_books_close_explain()}</p>
  </section>

  <section class="flex max-w-3xl flex-col gap-4 border-t pt-6" aria-labelledby="close-month">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <h2 id="close-month" class="text-base font-semibold text-foreground">
        {m.finance_books_close_checklist()}
      </h2>
      <Field.Root class="w-full sm:w-56">
        <Field.Label>{m.finance_books_close_month()}</Field.Label>
        <Select
          value={c?.month ?? urlMonth ?? ''}
          options={monthOptions}
          onValueChange={(v) => setQuery(page.url, { month: v || null })}
        />
      </Field.Root>
    </div>

    {#if checklist.isError && !checklist.data}
      <ErrorState
        title={m.finance_books_error()}
        message={toPresentedError(checklist.error).message}
        onRetry={() => checklist.refetch()}
        class="items-start text-left"
      />
    {:else if checklist.isPending}
      <div aria-busy="true" class="divide-y border-y">
        <span class="sr-only">{m.finance_books_loading()}</span>
        {#each [0, 1, 2] as i (i)}
          <div class="flex gap-4 py-3.5">
            <Skeleton class="h-4 w-56" /><Skeleton class="ml-auto h-4 w-24" />
          </div>
        {/each}
      </div>
    {:else if c}
      <p class="text-sm text-muted-foreground">
        {m.finance_books_close_covers({
          from: formatDateKey(c.from),
          through: formatDateKey(c.through),
        })}
      </p>
      <ul class="divide-y border-y" data-close-checks>
        {#each c.checks as x (x.key)}
          <li class="flex flex-col gap-1 py-3.5" data-check={x.key} data-status={x.status}>
            <div class="flex items-center justify-between gap-3">
              <span class="text-[0.9375rem] text-foreground">{closeCheckLabel(x.key)}</span>
              <span class={cn('inline-flex items-center gap-1.5 text-sm', statusTone(x.status))}>
                <Icon name={statusIcon(x.status)} size={16} />{statusText(x.status)}
              </span>
            </div>
            {#if x.key === 'outbox' && x.count > 0}
              <span class="text-sm text-muted-foreground"
                >{m.finance_books_close_outbox_detail({ count: x.count })}</span
              >
            {:else if x.key === 'rebuild' && x.status === 'blocked'}
              {@const why = closeRebuildLines(x, {
                currency: businessCurrency,
                through: c.through,
                month: c.month,
              })}
              <div class="flex flex-col gap-1 text-sm text-muted-foreground" data-rebuild-detail>
                {#each why as line, i (i)}
                  <p>{line}</p>
                {/each}
              </div>
            {:else if x.key === 'gst_returns' && x.missing?.length}
              <span class="text-sm text-muted-foreground">
                {m.finance_books_close_gst_detail({
                  missing: x.missing.map(closeGstReturnLabel).join(', '),
                })}
              </span>
            {/if}
          </li>
        {/each}
      </ul>

      {#if !c.closable}
        <Alert tone="info">
          {c.through >= books.today
            ? m.finance_books_close_not_ended()
            : m.finance_books_close_already()}
        </Alert>
      {:else if access?.closePeriod}
        {#if gstWarning}
          <Field.Root orientation="horizontal">
            <Checkbox bind:checked={confirmGst} />
            <Field.Label>{m.finance_books_close_confirm_gst()}</Field.Label>
          </Field.Root>
        {/if}
        <div>
          <Button
            disabled={!c.canClose || (gstWarning && !confirmGst) || busy}
            onclick={() => (closeOpen = true)}
            >{m.finance_books_close_button({ month: monthLabel(c.month) })}</Button
          >
        </div>
      {:else}
        <p class="text-sm text-muted-foreground">{m.finance_books_lock_who()}</p>
      {/if}
    {/if}
  </section>

  <section class="flex max-w-3xl flex-col gap-3" aria-labelledby="close-history">
    <h2 id="close-history" class="text-base font-semibold text-foreground">
      {m.finance_books_close_history()}
    </h2>
    {#if closes.isError && !closes.data}
      <ErrorState
        title={m.finance_books_error()}
        message={toPresentedError(closes.error).message}
        onRetry={() => closes.refetch()}
        class="items-start text-left"
      />
    {:else if closes.isPending}
      <div aria-busy="true" class="divide-y border-y">
        <span class="sr-only">{m.finance_books_loading()}</span>
        {#each [0, 1] as i (i)}
          <div class="flex gap-4 py-3.5">
            <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-48" />
          </div>
        {/each}
      </div>
    {:else if (closes.data?.closes ?? []).length === 0}
      <p class="border-y py-6 text-sm text-muted-foreground">
        {m.finance_books_close_history_none()}
      </p>
    {:else}
      <Table.Root caption={m.finance_books_close_history()} data-close-history>
        <Table.Header>
          <Table.Row>
            <Table.Head>{m.finance_books_close_month()}</Table.Head>
            <Table.Head>{m.finance_books_col_change()}</Table.Head>
            <Table.Head class="w-0"
              ><span class="sr-only">{m.finance_books_reopen()}</span></Table.Head
            >
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each closes.data?.closes ?? [] as r (r.id)}
            <Table.Row>
              <Table.Cell class="text-foreground">{monthLabel(r.month)}</Table.Cell>
              <Table.Cell>
                <span class="flex flex-col text-sm">
                  <span class="text-foreground"
                    >{m.finance_books_close_closed_by({
                      who: r.closedByName ?? m.finance_books_lock_by_unknown(),
                      when: formatDateTime(r.closedAt, { timeZone: p?.timezone }),
                    })}</span
                  >
                  {#if r.status === 'reopened'}
                    <span class="text-warning-soft-foreground"
                      >{m.finance_books_close_reopened_by({
                        who: r.reopenedByName ?? m.finance_books_lock_by_unknown(),
                        reason: r.reopenReason ?? '',
                      })}</span
                    >
                  {/if}
                </span>
              </Table.Cell>
              <Table.Cell>
                {#if r.status === 'closed' && access?.reopenPeriod}
                  <Button variant="outline" size="sm" onclick={() => (reopenFor = r)}
                    >{m.finance_books_reopen()}</Button
                  >
                {/if}
              </Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    {/if}
  </section>
</BooksShell>

<ConfirmDialog
  bind:open={closeOpen}
  title={m.finance_books_close_confirm_title({ month: c ? monthLabel(c.month) : '' })}
  description={m.finance_books_close_confirm_body({ date: c ? formatDateKey(c.through) : '' })}
  confirmLabel={m.finance_books_close_button({ month: c ? monthLabel(c.month) : '' })}
  {busy}
  onConfirm={close}
/>

<ConfirmDialog
  open={!!reopenFor}
  title={m.finance_books_reopen_title({ month: reopenFor ? monthLabel(reopenFor.month) : '' })}
  description={m.finance_books_reopen_body()}
  confirmLabel={m.finance_books_reopen()}
  tone="destructive"
  {busy}
  confirmDisabled={!!reasonError}
  onConfirm={reopen}
  onCancel={() => {
    reopenFor = null;
    reason = '';
  }}
>
  <Field.Root invalid={!!reason && !!reasonError}>
    <Field.Label>{m.finance_books_reopen_reason()}</Field.Label>
    <Textarea bind:value={reason} rows={3} maxlength={500} />
    <Field.Error message={reason && reasonError ? reasonError : undefined} />
  </Field.Root>
</ConfirmDialog>
