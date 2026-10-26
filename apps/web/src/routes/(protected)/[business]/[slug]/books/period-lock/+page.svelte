<script lang="ts">
  import {
    addDays,
    booksKeys,
    fetchPeriodLockHistory,
    formatDateKey,
    formatDateTime,
    isMonthEnd,
    monthStart,
    setPeriodLock,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    ConfirmDialog,
    ErrorState,
    Field,
    Input,
    Skeleton,
    Table,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import BooksShell from '$lib/finance/books/BooksShell.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import type { PageProps } from './$types';

  /**
   * RX-30 Period lock: the books are closed through a day. Nothing new is
   * posted on or before it: a change to an older document is posted on the
   * first open day, keeping its own date. Owners and the accountant set it
   * (yesterday at the latest; moving it back reopens those days); every
   * change is audited, and the history below is that audit trail.
   */
  let { data }: PageProps = $props();
  const books = useBooks(() => data);
  const p = $derived(books.p);
  const queryClient = useQueryClient();
  const lockedThrough = $derived(books.overview.data?.lockedThrough ?? null);
  const yesterday = $derived(books.today ? addDays(books.today, -1) : '');
  const lastMonthEnd = $derived(books.today ? addDays(monthStart(books.today), -1) : '');

  const history = createQuery(() => ({
    queryKey: booksKeys.periodLockHistory(p?.businessId ?? ''),
    queryFn: () => fetchPeriodLockHistory(books.client, p!.businessId),
    enabled: !!p && !!books.access?.lockHistory,
  }));

  let date = $state('');
  $effect(() => {
    if (!date && lastMonthEnd) date = lastMonthEnd;
  });
  const error = $derived(
    !date ? m.finance_books_lock_pick() : date > yesterday ? m.finance_books_lock_future() : null,
  );
  const backwards = $derived(!!lockedThrough && !!date && date < lockedThrough);
  let confirmOpen = $state(false);
  let saving = $state(false);

  async function save() {
    if (!p || error || saving) return;
    saving = true;
    try {
      await setPeriodLock(books.client, p.businessId, date);
      toast.success(m.finance_books_lock_saved({ date: formatDateKey(date) }));
      await queryClient.invalidateQueries({ queryKey: booksKeys.all(p.businessId) });
      confirmOpen = false;
    } catch (e) {
      toast.error(m.finance_books_lock_failed(), { description: toPresentedError(e).message });
    } finally {
      saving = false;
    }
  }
</script>

<BooksShell
  page={p}
  access={books.access}
  overview={books.overview}
  current="period-lock"
  title={m.finance_books_tab_period_lock()}
  lead={m.finance_books_lock_lead()}
  currency={books.currency}
  showWhenEmpty
>
  <section class="flex max-w-3xl flex-col gap-6" aria-labelledby="lock-now">
    <div class="flex flex-col gap-1">
      <h2 id="lock-now" class="text-base font-semibold text-foreground">
        {m.finance_books_lock_current_title()}
      </h2>
      <p class="text-[0.9375rem] text-foreground" data-locked-through>
        {lockedThrough
          ? m.finance_books_lock_current({ date: formatDateKey(lockedThrough) })
          : m.finance_books_lock_none()}
      </p>
      <p class="text-sm leading-6 text-muted-foreground">{m.finance_books_lock_explain()}</p>
    </div>

    {#if books.access?.setLock}
      <form
        class="flex flex-wrap items-end gap-3 border-t pt-6"
        onsubmit={(e) => {
          e.preventDefault();
          if (!error) confirmOpen = true;
        }}
        novalidate
      >
        <Field.Root invalid={!!error} class="w-full sm:w-56">
          <Field.Label>{m.finance_books_lock_through()}</Field.Label>
          <Input type="date" bind:value={date} max={yesterday} class="h-11" />
          <Field.Description>
            {isMonthEnd(date) || !date
              ? m.finance_books_lock_hint()
              : m.finance_books_lock_not_month_end()}
          </Field.Description>
          <Field.Error message={error ?? undefined} />
        </Field.Root>
        <Button type="submit" disabled={!!error || saving || date === lockedThrough}
          >{m.finance_books_lock_save()}</Button
        >
      </form>
    {:else}
      <p class="border-t pt-6 text-sm text-muted-foreground">{m.finance_books_lock_who()}</p>
    {/if}
  </section>

  {#if books.access?.lockHistory}
    <section class="flex max-w-3xl flex-col gap-3" aria-labelledby="lock-history">
      <h2 id="lock-history" class="text-base font-semibold text-foreground">
        {m.finance_books_lock_history()}
      </h2>
      {#if history.isError && !history.data}
        <ErrorState
          title={m.finance_books_error()}
          message={toPresentedError(history.error).message}
          onRetry={() => history.refetch()}
          class="items-start text-left"
        />
      {:else if history.isPending}
        <div aria-busy="true">
          <span class="sr-only">{m.finance_books_loading()}</span>
          <div class="divide-y border-y">
            {#each [0, 1, 2] as i (i)}
              <div class="flex gap-4 py-3.5">
                <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-48" />
              </div>
            {/each}
          </div>
        </div>
      {:else if (history.data ?? []).length === 0}
        <p class="border-y py-6 text-sm text-muted-foreground">
          {m.finance_books_lock_history_none()}
        </p>
      {:else}
        <Table.Root caption={m.finance_books_lock_history()} data-lock-history>
          <Table.Header>
            <Table.Row>
              <Table.Head>{m.finance_books_col_when()}</Table.Head>
              <Table.Head>{m.finance_books_col_change()}</Table.Head>
              <Table.Head class="max-sm:hidden">{m.finance_books_col_by()}</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each history.data ?? [] as c (c.id)}
              <Table.Row>
                <Table.Cell class="text-muted-foreground tabular-nums"
                  >{formatDateTime(c.at, { timeZone: p?.timezone })}</Table.Cell
                >
                <Table.Cell>
                  <span class="flex flex-col">
                    <span class="text-foreground">
                      {c.previous
                        ? m.finance_books_lock_moved({
                            from: formatDateKey(c.previous),
                            to: c.lockedThrough ? formatDateKey(c.lockedThrough) : '—',
                          })
                        : m.finance_books_lock_first({
                            to: c.lockedThrough ? formatDateKey(c.lockedThrough) : '—',
                          })}
                    </span>
                    {#if c.previous && c.lockedThrough && c.lockedThrough < c.previous}
                      <span class="text-xs text-warning">{m.finance_books_lock_reopened()}</span>
                    {/if}
                    <span class="text-xs text-muted-foreground sm:hidden"
                      >{c.byName ?? m.finance_books_lock_by_unknown()}</span
                    >
                  </span>
                </Table.Cell>
                <Table.Cell class="max-sm:hidden"
                  >{c.byName ?? m.finance_books_lock_by_unknown()}</Table.Cell
                >
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      {/if}
    </section>
  {/if}
</BooksShell>

<ConfirmDialog
  bind:open={confirmOpen}
  title={backwards
    ? m.finance_books_lock_confirm_back_title()
    : m.finance_books_lock_confirm_title()}
  description={backwards
    ? m.finance_books_lock_confirm_back({
        from: formatDateKey(lockedThrough ?? date),
        to: formatDateKey(date),
      })
    : m.finance_books_lock_confirm({ date: formatDateKey(date) })}
  confirmLabel={m.finance_books_lock_save()}
  tone={backwards ? 'destructive' : 'primary'}
  busy={saving}
  onConfirm={save}
/>
