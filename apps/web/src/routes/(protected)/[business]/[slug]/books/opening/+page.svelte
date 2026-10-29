<script lang="ts">
  import {
    ApiError,
    booksKeys,
    fetchCustomers,
    fetchLedgerOpening,
    formatDateKey,
    formatDateTime,
    postLedgerOpening,
    saveLedgerOpening,
    searchKey,
    toPresentedError,
    type LedgerOpening,
    type SaveLedgerOpening,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    Checkbox,
    Combobox,
    ConfirmDialog,
    DataTable,
    ErrorState,
    FactList,
    Field,
    FormFooter,
    FormSkeleton,
    Icon,
    IconButton,
    Input,
    MoneyInput,
    PageHeader,
    Select,
    SettingRow,
    SettingsGroup,
    createDataTable,
    moneyText,
    renderSnippet,
    type ColumnDef,
    type Fact,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import BooksBody from '$lib/finance/books/BooksBody.svelte';
  import BooksGate from '$lib/finance/books/BooksGate.svelte';
  import BooksTabs from '$lib/finance/books/BooksTabs.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import { booksMoneyColumn } from '$lib/finance/books/columns';
  import type { PageProps } from './$types';

  /**
   * RX-45 Opening balances: for a business moving to Luna from another
   * system, the opening trial balance as on its go-live date: cash, bank,
   * what each customer owes, the stock value check against stock on hand
   * at average cost, the suppliers' openings (kept on each supplier) and
   * capital, with retained earnings (or capital) as the balancing figure.
   * Posted as one journal entry by the owner; editable until a closed month
   * covers the go-live date. Every figure shown is the server's.
   * UI-4c Settings form: one group per part of the entry, the entry's
   * figures as facts with Post beside them, and the draft's Save in the
   * shared sticky footer with the unsaved count in words.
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
  const money = (n: number | null | undefined) =>
    n == null ? '—' : (moneyText(n, cur, { compactFrom: Infinity, minor: true })?.short ?? '—');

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

  // ── Unsaved changes (the draft's footer) ─────────────────────────────
  const savedDebtors = (x: LedgerOpening) =>
    JSON.stringify(x.debtors.map((d) => [d.customerId, Number(d.amount)]));
  const changes = $derived.by(() => {
    if (!o) return 0;
    const same = (a: string, b: number | null | undefined) =>
      (a.trim() === '' ? 0 : Number(a)) === Number(b ?? 0);
    return [
      goLiveDate !== (o.goLiveDate ?? o.today),
      !same(cash, o.cash),
      !same(bank, o.bank),
      (stockDeclared.trim() === '' ? null : Number(stockDeclared)) !==
        (o.stockDeclared == null ? null : Number(o.stockDeclared)),
      !same(capital, o.capital),
      balancingTo !== o.balancingTo,
      JSON.stringify(
        debtors.filter((d) => d.customerId).map((d) => [d.customerId, Number(d.amount || 0)]),
      ) !== savedDebtors(o),
    ].filter(Boolean).length;
  });
  function discard() {
    loadedFrom = null;
    const x = o;
    if (x) {
      loadedFrom = x;
      goLiveDate = x.goLiveDate ?? x.today;
      cash = x.cash ? String(x.cash) : '';
      bank = x.bank ? String(x.bank) : '';
      stockDeclared = x.stockDeclared == null ? '' : String(x.stockDeclared);
      capital = x.capital ? String(x.capital) : '';
      balancingTo = x.balancingTo;
      debtors = x.debtors.map((d) => ({
        key: seq++,
        customerId: d.customerId,
        name: d.name,
        amount: String(d.amount),
      }));
    }
  }

  // ── Suppliers' openings (kept on each supplier) ──────────────────────
  type Creditor = LedgerOpening['creditors'][number];
  const creditorColumns: ColumnDef<Creditor>[] = [
    {
      id: 'supplier',
      header: m.finance_books_opening_supplier(),
      enableSorting: false,
      meta: { primary: true, label: m.finance_books_opening_supplier() },
      cell: ({ row }) => renderSnippet(creditorCell, row.original),
    },
    booksMoneyColumn<Creditor>({
      id: 'owed',
      header: m.finance_books_opening_owed(),
      amount: (c) => c.amount,
      currency: () => cur,
      def: { size: 170 },
    }),
  ];
  const creditors = createDataTable<Creditor>({
    get data() {
      return o?.creditors ?? [];
    },
    columns: creditorColumns,
    getRowId: (c) => c.supplierId,
  });

  // ── The opening entry, as last saved ─────────────────────────────────
  const entryFacts = $derived<Fact[]>(
    o
      ? [
          {
            id: 'suspense',
            label: m.finance_books_opening_suspense(),
            value: money(o.stockSuspense),
          },
          {
            id: 'adjustment',
            label: m.finance_books_opening_adjustment(),
            value: money(o.openingAdjustment),
          },
          {
            id: 'balancing',
            label: m.finance_books_opening_balancing_amount(),
            value: money(o.balancingAmount),
          },
          {
            id: 'totals',
            label: m.finance_books_opening_totals(),
            value: `${money(o.totalDebit)} = ${money(o.totalCredit)}`,
            tone: o.totalDebit === o.totalCredit ? 'default' : 'destructive',
          },
        ]
      : [],
  );
</script>

{#snippet creditorCell(c: Creditor)}
  <div class="flex min-w-0 flex-col gap-0.5">
    <a
      href={`${p?.tenant}/inventory/payables/${c.supplierId}`}
      class="-my-2 inline-flex min-h-10 items-center py-2 text-sm font-medium whitespace-normal text-foreground underline-offset-4 hover:underline"
      >{c.name}</a
    >
    <span class="text-xs text-muted-foreground"
      >{c.openingOn
        ? m.finance_ui_books_opening_as_on({ date: formatDateKey(c.openingOn) })
        : m.finance_ui_books_opening_no_date()}{c.openingOn && c.openingOn !== goLiveDate
        ? ` · ${m.finance_books_opening_other_date()}`
        : ''}</span
    >
  </div>
{/snippet}

<svelte:head
  ><title
    >{m.finance_books_tab_opening()} · {m.finance_books_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if p && access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.finance_books_tab_opening()} description={m.finance_books_opening_lead()}>
      {#snippet tabs()}
        {#if access?.read}<BooksTabs page={p} {access} current="opening" />{/if}
      {/snippet}
    </PageHeader>

    {#if !access.read}
      <BooksGate page={p} {access} />
    {:else}
      <BooksBody overview={books.overview} current="opening" showWhenEmpty>
        {#if opening.isError && !opening.data}
          <ErrorState
            title={m.finance_books_error()}
            message={toPresentedError(opening.error).message}
            onRetry={() => opening.refetch()}
            class="items-start text-left"
          />
        {:else if opening.isPending}
          <FormSkeleton rows={6} />
        {:else if o}
          <div class="flex max-w-[56rem] flex-col gap-8">
            <div class="flex flex-col gap-1.5 text-sm" data-opening-status={o.status}>
              {#if posted}
                <p class="font-medium text-foreground">{m.finance_books_opening_posted_title()}</p>
                <p class="text-muted-foreground">
                  {editable
                    ? m.finance_books_opening_posted_body({
                        date: o.postedAt
                          ? formatDateTime(o.postedAt, { timeZone: p?.timezone })
                          : '',
                        who: o.postedByName ?? m.finance_books_lock_by_unknown(),
                      })
                    : m.finance_books_opening_locked_body({
                        date: formatDateKey(o.lockedThrough ?? ''),
                      })}
                </p>
              {:else if o.status === 'draft'}
                <p class="text-muted-foreground">{m.finance_books_opening_draft_body()}</p>
              {/if}
              {#if o.pending > 0}
                <p class="text-muted-foreground">
                  {m.finance_books_bs_pending({ count: o.pending })}
                </p>
              {/if}
              {#if o.entriesBeforeGoLive > 0}
                <p class="text-warning-ink">
                  {m.finance_books_opening_entries_before({ count: o.entriesBeforeGoLive })}
                </p>
              {/if}
            </div>

            <form
              class="flex flex-col gap-8"
              onsubmit={(e) => {
                e.preventDefault();
                void save();
              }}
              novalidate
            >
              <SettingsGroup
                title={m.finance_ui_books_opening_start_title()}
                description={m.finance_books_opening_go_live_hint()}
              >
                <SettingRow label={m.finance_books_opening_go_live()} error={dateError}>
                  {#snippet control()}
                    <Input
                      type="date"
                      bind:value={goLiveDate}
                      max={o.today}
                      disabled={!canEdit}
                      aria-label={m.finance_books_opening_go_live()}
                      class="h-11 w-48"
                    />
                  {/snippet}
                </SettingRow>
              </SettingsGroup>

              <SettingsGroup title={m.finance_ui_books_opening_money_title()}>
                <SettingRow label={m.finance_books_opening_cash()}>
                  {#snippet control()}
                    <MoneyInput
                      bind:value={cash}
                      currency={cur}
                      disabled={!canEdit}
                      aria-label={m.finance_books_opening_cash()}
                      class="w-48"
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  label={m.finance_books_opening_bank()}
                  description={m.finance_books_opening_bank_hint()}
                >
                  {#snippet control()}
                    <MoneyInput
                      bind:value={bank}
                      currency={cur}
                      allowNegative
                      disabled={!canEdit}
                      aria-label={m.finance_books_opening_bank()}
                      class="w-48"
                    />
                  {/snippet}
                </SettingRow>
              </SettingsGroup>

              <SettingsGroup title={m.finance_ui_books_opening_stock_title()}>
                <SettingRow
                  label={m.finance_books_opening_stock()}
                  description={o.stockOnHand == null
                    ? m.finance_ui_books_opening_stock_hint_none({
                        suspense: money(o.stockSuspense),
                      })
                    : m.finance_books_opening_stock_hint({
                        onHand: money(o.stockOnHand),
                        suspense: money(o.stockSuspense),
                      })}
                >
                  {#snippet control()}
                    <MoneyInput
                      bind:value={stockDeclared}
                      currency={cur}
                      disabled={!canEdit}
                      aria-label={m.finance_books_opening_stock()}
                      class="w-48"
                    />
                  {/snippet}
                </SettingRow>
                {#if stockMismatch}
                  <div class="flex flex-col gap-3 py-4" data-stock-mismatch>
                    <p class="text-sm text-warning-ink">
                      {m.finance_books_opening_stock_mismatch({
                        declared: money(stockMismatch.declared),
                        onHand: money(stockMismatch.onHand),
                        difference: money(stockMismatch.difference),
                      })}
                    </p>
                    <Field.Root orientation="horizontal" class="min-h-11 items-center">
                      <Checkbox bind:checked={acceptStock} />
                      <Field.Label>{m.finance_books_opening_stock_accept()}</Field.Label>
                    </Field.Root>
                  </div>
                {/if}
              </SettingsGroup>

              <SettingsGroup title={m.finance_books_opening_debtors()}>
                {#if debtors.length === 0}
                  <p class="py-4 text-sm text-muted-foreground">
                    {m.finance_books_opening_debtors_none()}
                  </p>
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
                            class="size-11"
                            onclick={() => (debtors = debtors.filter((d) => d.key !== row.key))}
                          />
                        {/if}
                      </li>
                    {/each}
                  </ul>
                {/if}
                {#if canEdit && access?.customers}
                  <div class="py-3">
                    <Button
                      variant="outline"
                      onclick={() =>
                        (debtors = [
                          ...debtors,
                          { key: seq++, customerId: '', name: '', amount: '' },
                        ])}
                      ><Icon name="plus" size={16} />{m.finance_books_opening_add_debtor()}</Button
                    >
                  </div>
                {/if}
              </SettingsGroup>

              <SettingsGroup
                title={m.finance_books_opening_creditors()}
                description={m.finance_books_opening_creditors_hint()}
              >
                {#if o.creditors.length}
                  <div data-opening-creditors class="py-2">
                    <DataTable
                      model={creditors}
                      label={m.finance_books_opening_creditors()}
                      stickyFirstColumn
                      exportFilename={null}
                    />
                  </div>
                {:else}
                  <p class="py-4 text-sm text-muted-foreground">
                    {m.finance_ui_books_opening_creditors_none()}
                  </p>
                {/if}
              </SettingsGroup>

              <SettingsGroup
                title={m.finance_books_opening_balancing()}
                description={m.finance_books_opening_balancing_hint()}
              >
                <SettingRow label={m.finance_books_opening_balancing()}>
                  {#snippet control()}
                    <Select
                      value={balancingTo}
                      options={balancingOptions}
                      disabled={!canEdit}
                      aria-label={m.finance_books_opening_balancing()}
                      onValueChange={(v) =>
                        (balancingTo = v === 'capital' ? 'capital' : 'retained_earnings')}
                      class="w-48"
                    />
                  {/snippet}
                </SettingRow>
                {#if balancingTo === 'retained_earnings'}
                  <SettingRow indent label={m.finance_books_opening_capital()}>
                    {#snippet control()}
                      <MoneyInput
                        bind:value={capital}
                        currency={cur}
                        disabled={!canEdit}
                        aria-label={m.finance_books_opening_capital()}
                        class="w-48"
                      />
                    {/snippet}
                  </SettingRow>
                {/if}
              </SettingsGroup>

              <SettingsGroup title={m.finance_books_opening_entry()}>
                <div class="py-4" data-opening-totals>
                  <FactList label={m.finance_books_opening_entry()} facts={entryFacts} />
                </div>
                {#snippet footnote()}
                  <p>{m.finance_books_opening_totals_note()}</p>
                  {#if canEdit}
                    {#if access?.openingPost}
                      <div class="pt-3">
                        <Button
                          disabled={saving || !!dateError || (!!stockMismatch && !acceptStock)}
                          onclick={() => (postOpen = true)}
                          >{posted
                            ? m.finance_books_opening_repost()
                            : m.finance_books_opening_post()}</Button
                        >
                      </div>
                    {:else}
                      <p>{m.finance_books_opening_owner_posts()}</p>
                    {/if}
                  {/if}
                {/snippet}
              </SettingsGroup>

              {#if canEdit && !posted && access?.openingSave}
                <FormFooter {changes} {saving} onSave={() => void save()} onDiscard={discard} />
              {/if}
            </form>
          </div>
        {/if}
      </BooksBody>
    {/if}
  </div>
{/if}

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
