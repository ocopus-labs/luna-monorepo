<script lang="ts">
  import {
    ApiError,
    booksKeys,
    fetchCustomers,
    fetchLedgerOpening,
    formatDateKey,
    formatDateTime,
    formatMoney,
    postLedgerOpening,
    saveLedgerOpening,
    searchKey,
    toPresentedError,
    type LedgerOpening,
    type SaveLedgerOpening,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Checkbox,
    Combobox,
    ConfirmDialog,
    ErrorState,
    Field,
    IconButton,
    Input,
    MoneyInput,
    Select,
    Skeleton,
    Table,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import BooksShell from '$lib/finance/books/BooksShell.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import type { PageProps } from './$types';

  /**
   * RX-45 Opening balances: for a business moving to Luna from another
   * system, the opening trial balance as on its go-live date: cash, bank,
   * what each customer owes, the stock value check against stock on hand
   * at average cost, the suppliers' openings (kept on each supplier) and
   * capital, with retained earnings (or capital) as the balancing figure.
   * Posted as one journal entry by the owner; editable until a closed month
   * covers the go-live date. Every figure shown is the server's.
   */
  let { data }: PageProps = $props();
  const books = useBooks(() => data);
  const p = $derived(books.p);
  const access = $derived(books.access);
  const queryClient = useQueryClient();

  const opening = createQuery(() => ({
    queryKey: booksKeys.opening(p?.businessId ?? ''),
    queryFn: () => fetchLedgerOpening(books.client, p!.businessId),
    enabled: !!p && !!access?.opening,
  }));
  const o = $derived(opening.data ?? null);
  const cur = $derived(o?.currency ?? p?.currency ?? 'INR');
  const money = (n: number | null | undefined) => (n == null ? '—' : formatMoney(n, cur));

  interface DebtorRow {
    key: number;
    customerId: string;
    name: string;
    amount: string;
  }
  let goLiveDate = $state('');
  let cash = $state('');
  let bank = $state('');
  let stockDeclared = $state('');
  let capital = $state('');
  let balancingTo = $state<'capital' | 'retained_earnings'>('retained_earnings');
  let debtors = $state<DebtorRow[]>([]);
  let seq = 0;
  let loadedFrom: LedgerOpening | null = null;
  $effect(() => {
    if (!o || o === loadedFrom) return;
    loadedFrom = o;
    goLiveDate = o.goLiveDate ?? o.today;
    cash = o.cash ? String(o.cash) : '';
    bank = o.bank ? String(o.bank) : '';
    stockDeclared = o.stockDeclared == null ? '' : String(o.stockDeclared);
    capital = o.capital ? String(o.capital) : '';
    balancingTo = o.balancingTo;
    debtors = o.debtors.map((d) => ({
      key: seq++,
      customerId: d.customerId,
      name: d.name,
      amount: String(d.amount),
    }));
  });

  const posted = $derived(o?.status === 'posted');
  const editable = $derived(!!o?.editable);
  const canEdit = $derived(
    editable && (posted ? !!access?.openingPost : !!access?.openingSave || !!access?.openingPost),
  );

  // Customer search for a debtor line.
  let term = $state('');
  const search = createQuery(() => ({
    queryKey: [
      'biz',
      p?.businessId ?? '',
      'finance',
      'books',
      'opening-customer',
      searchKey(term),
    ] as const,
    queryFn: () => fetchCustomers(books.client, p!.businessId, { limit: 20 }, term),
    enabled: !!p && !!access?.customers && term.trim().length >= 2,
  }));
  const optionsFor = (row: DebtorRow) => [
    ...(row.customerId ? [{ value: row.customerId, label: row.name }] : []),
    ...(search.data?.customers ?? [])
      .filter((c) => c.id !== row.customerId && !debtors.some((d) => d.customerId === c.id))
      .map((c) => ({ value: c.id, label: c.name })),
  ];

  const num = (v: string) => (v.trim() === '' ? 0 : Number(v));
  const body = (): SaveLedgerOpening => ({
    goLiveDate,
    cash: num(cash),
    bank: num(bank),
    stockDeclared: stockDeclared.trim() === '' ? null : Number(stockDeclared),
    capital: balancingTo === 'capital' ? 0 : num(capital),
    balancingTo,
    debtors: debtors
      .filter((d) => d.customerId && num(d.amount) > 0)
      .map((d) => ({ customerId: d.customerId, amount: num(d.amount) })),
  });
  const dateError = $derived(
    !goLiveDate
      ? m.finance_books_opening_date_pick()
      : o && goLiveDate > o.today
        ? m.finance_books_opening_date_future()
        : null,
  );

  let saving = $state(false);
  let postOpen = $state(false);
  let stockMismatch = $state<{ declared: number; onHand: number; difference: number } | null>(null);
  let acceptStock = $state(false);

  async function afterWrite(next: LedgerOpening) {
    queryClient.setQueryData(booksKeys.opening(p!.businessId), next);
    loadedFrom = null;
    await queryClient.invalidateQueries({ queryKey: booksKeys.all(p!.businessId) });
  }

  async function save() {
    if (!p || saving || dateError) return;
    saving = true;
    try {
      await afterWrite(await saveLedgerOpening(books.client, p.businessId, body()));
      toast.success(m.finance_books_opening_saved());
    } catch (e) {
      toast.error(m.finance_books_opening_save_failed(), {
        description: toPresentedError(e).message,
      });
    } finally {
      saving = false;
    }
  }

  async function post() {
    if (!p || saving || dateError) return;
    saving = true;
    try {
      await afterWrite(
        await postLedgerOpening(books.client, p.businessId, {
          ...body(),
          ...(stockMismatch && acceptStock ? { acceptStockDifference: true } : {}),
        }),
      );
      stockMismatch = null;
      acceptStock = false;
      postOpen = false;
      toast.success(m.finance_books_opening_posted());
    } catch (e) {
      postOpen = false;
      if (e instanceof ApiError && e.code === 'LEDGER_OPENING_STOCK_MISMATCH') {
        const d = (e.details ?? {}) as { declared?: number; onHand?: number; difference?: number };
        stockMismatch = {
          declared: d.declared ?? 0,
          onHand: d.onHand ?? 0,
          difference: d.difference ?? 0,
        };
      }
      toast.error(m.finance_books_opening_post_failed(), {
        description: toPresentedError(e).message,
      });
    } finally {
      saving = false;
    }
  }

  const balancingOptions = $derived([
    { value: 'retained_earnings', label: m.finance_books_opening_to_retained() },
    { value: 'capital', label: m.finance_books_opening_to_capital() },
  ]);
</script>

<BooksShell
  page={p}
  access={books.access}
  overview={books.overview}
  current="opening"
  title={m.finance_books_tab_opening()}
  lead={m.finance_books_opening_lead()}
  currency={books.currency}
  showWhenEmpty
>
  {#if opening.isError && !opening.data}
    <ErrorState
      title={m.finance_books_error()}
      message={toPresentedError(opening.error).message}
      onRetry={() => opening.refetch()}
      class="items-start text-left"
    />
  {:else if opening.isPending}
    <div aria-busy="true" class="flex max-w-3xl flex-col gap-4">
      <span class="sr-only">{m.finance_books_loading()}</span>
      {#each [0, 1, 2, 3, 4] as i (i)}
        <div class="flex gap-4"><Skeleton class="h-4 w-40" /><Skeleton class="h-10 w-56" /></div>
      {/each}
    </div>
  {:else if o}
    <div data-opening-status={o.status}>
      {#if posted}
        <Alert tone={editable ? 'success' : 'info'} title={m.finance_books_opening_posted_title()}>
          {editable
            ? m.finance_books_opening_posted_body({
                date: o.postedAt ? formatDateTime(o.postedAt, { timeZone: p?.timezone }) : '',
                who: o.postedByName ?? m.finance_books_lock_by_unknown(),
              })
            : m.finance_books_opening_locked_body({ date: formatDateKey(o.lockedThrough ?? '') })}
        </Alert>
      {:else if o.status === 'draft'}
        <Alert tone="info">{m.finance_books_opening_draft_body()}</Alert>
      {/if}
    </div>
    {#if o.pending > 0}
      <p class="text-sm text-muted-foreground">
        {m.finance_books_bs_pending({ count: o.pending })}
      </p>
    {/if}
    {#if o.entriesBeforeGoLive > 0}
      <Alert tone="warning"
        >{m.finance_books_opening_entries_before({ count: o.entriesBeforeGoLive })}</Alert
      >
    {/if}

    <form
      class="flex max-w-3xl flex-col divide-y border-y"
      onsubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      novalidate
    >
      <div class="grid gap-4 py-5 sm:grid-cols-2">
        <Field.Root invalid={!!dateError}>
          <Field.Label>{m.finance_books_opening_go_live()}</Field.Label>
          <Input
            type="date"
            bind:value={goLiveDate}
            max={o.today}
            disabled={!canEdit}
            class="h-11"
          />
          <Field.Description>{m.finance_books_opening_go_live_hint()}</Field.Description>
          <Field.Error message={dateError ?? undefined} />
        </Field.Root>
      </div>

      <div class="grid gap-4 py-5 sm:grid-cols-2">
        <Field.Root>
          <Field.Label>{m.finance_books_opening_cash()}</Field.Label>
          <MoneyInput bind:value={cash} currency={cur} disabled={!canEdit} />
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.finance_books_opening_bank()}</Field.Label>
          <MoneyInput bind:value={bank} currency={cur} allowNegative disabled={!canEdit} />
          <Field.Description>{m.finance_books_opening_bank_hint()}</Field.Description>
        </Field.Root>
      </div>

      <div class="grid gap-4 py-5 sm:grid-cols-2">
        <Field.Root>
          <Field.Label>{m.finance_books_opening_stock()}</Field.Label>
          <MoneyInput bind:value={stockDeclared} currency={cur} disabled={!canEdit} />
          <Field.Description
            >{m.finance_books_opening_stock_hint({
              onHand: money(o.stockOnHand),
              suspense: money(o.stockSuspense),
            })}</Field.Description
          >
        </Field.Root>
        {#if stockMismatch}
          <div class="flex flex-col gap-2" data-stock-mismatch>
            <Alert tone="warning">
              {m.finance_books_opening_stock_mismatch({
                declared: money(stockMismatch.declared),
                onHand: money(stockMismatch.onHand),
                difference: money(stockMismatch.difference),
              })}
            </Alert>
            <Field.Root orientation="horizontal">
              <Checkbox bind:checked={acceptStock} />
              <Field.Label>{m.finance_books_opening_stock_accept()}</Field.Label>
            </Field.Root>
          </div>
        {/if}
      </div>

      <section class="flex flex-col gap-3 py-5" aria-labelledby="opening-debtors">
        <div class="flex items-center justify-between gap-3">
          <h2 id="opening-debtors" class="text-base font-semibold text-foreground">
            {m.finance_books_opening_debtors()}
          </h2>
          {#if canEdit && access?.customers}
            <Button
              variant="outline"
              size="sm"
              onclick={() =>
                (debtors = [...debtors, { key: seq++, customerId: '', name: '', amount: '' }])}
              >{m.finance_books_opening_add_debtor()}</Button
            >
          {/if}
        </div>
        {#if debtors.length === 0}
          <p class="text-sm text-muted-foreground">{m.finance_books_opening_debtors_none()}</p>
        {:else}
          <ul class="divide-y" data-opening-debtors>
            {#each debtors as row (row.key)}
              <li class="flex flex-wrap items-end gap-3 py-3">
                {#if canEdit && access?.customers}
                  <Field.Root class="min-w-0 flex-1 sm:w-72">
                    <Field.Label>{m.finance_books_customer()}</Field.Label>
                    <Combobox
                      value={row.customerId}
                      options={optionsFor(row)}
                      placeholder={m.finance_books_customer_search()}
                      emptyText={term.trim().length < 2
                        ? m.finance_books_customer_type()
                        : m.finance_books_customer_none()}
                      onSearch={(q) => (term = q)}
                      onValueChange={(id) => {
                        row.customerId = id;
                        row.name = optionsFor(row).find((x) => x.value === id)?.label ?? '';
                      }}
                    />
                  </Field.Root>
                {:else}
                  <div class="flex min-w-0 flex-1 flex-col gap-1.5 sm:w-72">
                    <span class="text-sm font-medium text-foreground"
                      >{m.finance_books_customer()}</span
                    >
                    <span class="py-2 text-foreground">{row.name}</span>
                  </div>
                {/if}
                <Field.Root class="w-40">
                  <Field.Label>{m.finance_books_opening_owes()}</Field.Label>
                  <MoneyInput bind:value={row.amount} currency={cur} disabled={!canEdit} />
                </Field.Root>
                {#if canEdit}
                  <IconButton
                    icon="trash"
                    label={m.finance_books_opening_remove_debtor()}
                    variant="ghost"
                    onclick={() => (debtors = debtors.filter((d) => d.key !== row.key))}
                  />
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </section>

      <section class="flex flex-col gap-3 py-5" aria-labelledby="opening-creditors">
        <h2 id="opening-creditors" class="text-base font-semibold text-foreground">
          {m.finance_books_opening_creditors()}
        </h2>
        <p class="text-sm text-muted-foreground">{m.finance_books_opening_creditors_hint()}</p>
        {#if o.creditors.length}
          <Table.Root caption={m.finance_books_opening_creditors()} data-opening-creditors>
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.finance_books_opening_supplier()}</Table.Head>
                <Table.Head class="max-sm:hidden">{m.finance_books_opening_as_on()}</Table.Head>
                <Table.Head numeric>{m.finance_books_opening_owed()}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each o.creditors as s (s.supplierId)}
                <Table.Row>
                  <Table.Cell>
                    <Button
                      variant="link"
                      href={`${p?.tenant}/inventory/payables/${s.supplierId}`}
                      class="h-auto min-h-11 justify-start p-0 text-left whitespace-normal text-foreground"
                      >{s.name}</Button
                    >
                  </Table.Cell>
                  <Table.Cell class="text-muted-foreground max-sm:hidden"
                    >{s.openingOn
                      ? formatDateKey(s.openingOn)
                      : '—'}{#if s.openingOn && s.openingOn !== goLiveDate}
                      · {m.finance_books_opening_other_date()}{/if}</Table.Cell
                  >
                  <Table.Cell numeric>{money(s.amount)}</Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        {/if}
      </section>

      <div class="grid gap-4 py-5 sm:grid-cols-2">
        <Field.Root>
          <Field.Label>{m.finance_books_opening_balancing()}</Field.Label>
          <Select
            value={balancingTo}
            options={balancingOptions}
            disabled={!canEdit}
            onValueChange={(v) => (balancingTo = v === 'capital' ? 'capital' : 'retained_earnings')}
          />
          <Field.Description>{m.finance_books_opening_balancing_hint()}</Field.Description>
        </Field.Root>
        {#if balancingTo === 'retained_earnings'}
          <Field.Root>
            <Field.Label>{m.finance_books_opening_capital()}</Field.Label>
            <MoneyInput bind:value={capital} currency={cur} disabled={!canEdit} />
          </Field.Root>
        {/if}
      </div>

      <section
        class="flex flex-col gap-2 py-5"
        aria-labelledby="opening-totals"
        data-opening-totals
      >
        <h2 id="opening-totals" class="text-base font-semibold text-foreground">
          {m.finance_books_opening_entry()}
        </h2>
        <dl class="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1.5 text-sm">
          <dt class="text-muted-foreground">{m.finance_books_opening_suspense()}</dt>
          <dd class="text-right tabular-nums">{money(o.stockSuspense)}</dd>
          <dt class="text-muted-foreground">{m.finance_books_opening_adjustment()}</dt>
          <dd class="text-right tabular-nums">{money(o.openingAdjustment)}</dd>
          <dt class="text-muted-foreground">{m.finance_books_opening_balancing_amount()}</dt>
          <dd class="text-right tabular-nums" data-balancing>{money(o.balancingAmount)}</dd>
          <dt class="font-medium text-foreground">{m.finance_books_opening_totals()}</dt>
          <dd class="text-right font-medium tabular-nums" data-entry-totals>
            {money(o.totalDebit)} = {money(o.totalCredit)}
          </dd>
        </dl>
        <p class="text-xs text-muted-foreground">{m.finance_books_opening_totals_note()}</p>
      </section>

      {#if canEdit}
        <div class="flex flex-wrap gap-3 py-5">
          {#if !posted && access?.openingSave}
            <Button type="submit" variant="outline" disabled={saving || !!dateError}
              >{m.finance_books_opening_save()}</Button
            >
          {/if}
          {#if access?.openingPost}
            <Button
              disabled={saving || !!dateError || (!!stockMismatch && !acceptStock)}
              onclick={() => (postOpen = true)}
              >{posted ? m.finance_books_opening_repost() : m.finance_books_opening_post()}</Button
            >
          {:else}
            <p class="self-center text-sm text-muted-foreground">
              {m.finance_books_opening_owner_posts()}
            </p>
          {/if}
        </div>
      {/if}
    </form>
  {/if}
</BooksShell>

<ConfirmDialog
  bind:open={postOpen}
  title={m.finance_books_opening_post_confirm_title()}
  description={m.finance_books_opening_post_confirm_body({
    date: goLiveDate ? formatDateKey(goLiveDate) : '',
  })}
  confirmLabel={posted ? m.finance_books_opening_repost() : m.finance_books_opening_post()}
  busy={saving}
  onConfirm={post}
/>
