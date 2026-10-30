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
    Button,
    Checkbox,
    ConfirmDialog,
    DataTable,
    ErrorState,
    Field,
    Icon,
    ListSkeleton,
    PageHeader,
    Section,
    Select,
    TableSkeleton,
    Textarea,
    createDataTable,
    renderSnippet,
    textColumn,
    type ColumnDef,
    cn,
    toast,
  } from '@ocopus/ui';
  import { ProgressRing } from '@ocopus/ui/charts';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksBody from '$lib/finance/books/BooksBody.svelte';
  import BooksGate from '$lib/finance/books/BooksGate.svelte';
  import BooksTabs from '$lib/finance/books/BooksTabs.svelte';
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
   * UI-4c: the checklist's progress as a ring (checks done of those that
   * apply), each check with its status in words and its explanation (the
   * #389 wording, figures formatted), one Close button, and the history on
   * the shared table with Reopen in the row menu.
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

  // ── Checklist progress: checks that pass, of those that apply ─────────
  const applying = $derived((c?.checks ?? []).filter((x) => x.status !== 'not_applicable'));
  const done = $derived(applying.filter((x) => x.status === 'ok').length);

  // ── History ──────────────────────────────────────────────────────────
  const history = createDataTable<PeriodClose>({
    get data() {
      return closes.data?.closes ?? [];
    },
    columns: [
      textColumn<PeriodClose>({
        id: 'month',
        header: m.finance_books_close_month(),
        value: (r) => monthLabel(r.month),
        primary: true,
        def: { size: 180, enableSorting: false },
      }),
      {
        id: 'change',
        header: m.finance_books_col_change(),
        enableSorting: false,
        meta: { label: m.finance_books_col_change() },
        cell: ({ row }) => renderSnippet(changeCell, row.original),
      } satisfies ColumnDef<PeriodClose>,
      {
        id: '__actions',
        header: '',
        enableSorting: false,
        meta: { label: m.finance_books_reopen(), align: 'end', exportValue: false },
        cell: ({ row }) => renderSnippet(reopenCell, row.original),
      } satisfies ColumnDef<PeriodClose>,
    ],
    getRowId: (r) => r.id,
    state: {
      get columnVisibility() {
        return { __actions: anyReopen };
      },
    },
  });
  const anyReopen = $derived(
    !!access?.reopenPeriod && (closes.data?.closes ?? []).some((r) => r.status === 'closed'),
  );
</script>

{#snippet reopenCell(r: PeriodClose)}
  {#if r.status === 'closed' && access?.reopenPeriod}
    <Button
      variant="outline"
      onclick={() => (reopenFor = r)}
      aria-label={m.finance_ui_books_reopen_month_named({ month: monthLabel(r.month) })}
      >{m.finance_books_reopen()}</Button
    >
  {/if}
{/snippet}

{#snippet changeCell(r: PeriodClose)}
  <span class="flex flex-col gap-0.5 py-1 text-sm whitespace-normal">
    <span class="text-foreground"
      >{m.finance_books_close_closed_by({
        who: r.closedByName ?? m.finance_books_lock_by_unknown(),
        when: formatDateTime(r.closedAt, { timeZone: p?.timezone }),
      })}</span
    >
    {#if r.status === 'reopened'}
      <span class="text-xs text-warning-ink"
        >{m.finance_books_close_reopened_by({
          who: r.reopenedByName ?? m.finance_books_lock_by_unknown(),
          reason: r.reopenReason ?? '',
        })}</span
      >
    {/if}
  </span>
{/snippet}

<svelte:head
  ><title
    >{m.finance_books_tab_close()} · {m.finance_books_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if p && access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.finance_books_tab_close()} description={m.finance_books_close_lead()}>
      {#snippet tabs()}
        {#if access?.read}<BooksTabs page={p} {access} current="close" />{/if}
      {/snippet}
    </PageHeader>

    {#if !access.read}
      <BooksGate page={p} {access} />
    {:else}
      <BooksBody overview={books.overview} current="close" showWhenEmpty>
        <div class="flex max-w-[56rem] flex-col gap-10">
          <Section title={m.finance_books_lock_current_title()}>
            <div class="flex flex-col gap-2">
              <p class="text-[0.9375rem] text-foreground" data-locked-through>
                {lockedThrough
                  ? m.finance_books_lock_current({ date: formatDateKey(lockedThrough) })
                  : m.finance_books_lock_none()}
              </p>
              <p class="text-sm leading-6 text-muted-foreground">
                {m.finance_books_close_explain()}
              </p>
            </div>
          </Section>

          <Section title={m.finance_books_close_checklist()}>
            {#snippet actions()}
              <Select
                aria-label={`${m.finance_books_close_month()}: ${monthOptions.find((o) => o.value === (c?.month ?? urlMonth ?? ''))?.label ?? ''}`}
                value={c?.month ?? urlMonth ?? ''}
                options={monthOptions}
                onValueChange={(v) => setQuery(page.url, { month: v || null })}
                class="w-48"
              />
            {/snippet}
            {#if checklist.isError && !checklist.data}
              <ErrorState
                title={m.finance_books_error()}
                message={toPresentedError(checklist.error).message}
                onRetry={() => checklist.refetch()}
                class="items-start text-left"
              />
            {:else if checklist.isPending}
              <ListSkeleton rows={3} />
            {:else if c}
              <div class="flex flex-col gap-5">
                <div class="flex flex-wrap items-center gap-x-5 gap-y-2">
                  {#if applying.length}
                    <ProgressRing
                      size="kpi"
                      label={m.finance_ui_books_close_progress_label({
                        month: monthLabel(c.month),
                      })}
                      value={done}
                      max={applying.length}
                      display={String(done)}
                      maxDisplay={String(applying.length)}
                      tone={done === applying.length ? 'primary' : 'warning'}
                      caption={m.finance_ui_books_close_progress({
                        done,
                        count: applying.length,
                      })}
                    />
                  {/if}
                  <p class="text-sm text-muted-foreground">
                    {m.finance_books_close_covers({
                      from: formatDateKey(c.from),
                      through: formatDateKey(c.through),
                    })}
                  </p>
                </div>

                <ul class="divide-y border-y" data-close-checks>
                  {#each c.checks as x (x.key)}
                    <li
                      class="flex min-h-14 flex-col justify-center gap-1 py-3"
                      data-check={x.key}
                      data-status={x.status}
                    >
                      <div class="flex items-center justify-between gap-3">
                        <span class="text-[0.9375rem] text-foreground"
                          >{closeCheckLabel(x.key)}</span
                        >
                        <span
                          class={cn(
                            'inline-flex shrink-0 items-center gap-1.5 text-sm',
                            statusTone(x.status),
                          )}
                        >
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
                        <div
                          class="flex flex-col gap-1 text-sm text-muted-foreground"
                          data-rebuild-detail
                        >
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
                  <p class="text-sm text-muted-foreground">
                    {c.through >= books.today
                      ? m.finance_books_close_not_ended()
                      : m.finance_books_close_already()}
                  </p>
                {:else if access?.closePeriod}
                  {#if gstWarning}
                    <Field.Root orientation="horizontal" class="min-h-11 items-center">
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
              </div>
            {/if}
          </Section>

          <Section
            title={m.finance_books_close_history()}
            count={closes.data?.closes.length || undefined}
          >
            {#if closes.isError && !closes.data}
              <ErrorState
                title={m.finance_books_error()}
                message={toPresentedError(closes.error).message}
                onRetry={() => closes.refetch()}
                class="items-start text-left"
              />
            {:else if closes.isPending}
              <TableSkeleton
                columns={[
                  { label: m.finance_books_close_month() },
                  { label: m.finance_books_col_change() },
                ]}
                rows={2}
              />
            {:else if (closes.data?.closes ?? []).length === 0}
              <p class="border-y py-4 text-sm text-muted-foreground">
                {m.finance_books_close_history_none()}
              </p>
            {:else}
              <div data-close-history>
                <DataTable
                  model={history}
                  label={m.finance_books_close_history()}
                  stickyFirstColumn
                  exportFilename={null}
                />
              </div>
            {/if}
          </Section>
        </div>
      </BooksBody>
    {/if}
  </div>
{/if}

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
