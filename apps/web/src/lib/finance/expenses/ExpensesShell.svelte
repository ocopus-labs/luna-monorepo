<script lang="ts">
  import { downloadApiFileOrToast } from '$lib/files/save';
  import {
    expenseKeys,
    fetchExpenseCategories,
    fetchPendingExpenses,
    type ExpenseRow,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, DropdownMenu, Icon, IconButton, PageTabs } from '@ocopus/ui';
  import type { Snippet } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import type { ExpensesAccess, FinancePage } from '../access';
  import CategoriesDialog from './CategoriesDialog.svelte';
  import ExpenseFormSheet from './ExpenseFormSheet.svelte';
  import ExpenseSheet from './ExpenseSheet.svelte';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The frame every expenses screen shares (finance-brief §5.3): the
   * "Expenses" header with the route tabs (Day · Month · Range for roles that
   * read totals · Approvals with the server's count, MGR+), the period control and actions on the
   * right, and the sheets and dialogs — the expense sheet (`?expense=`), the
   * add/edit sheet and categories. The screen renders its content as
   * children. The feature-off and forbidden states render here, once.
   */
  type Tab = 'day' | 'month' | 'range' | 'approvals';
  interface Props {
    page: FinancePage | null;
    access: ExpensesAccess | null;
    client: PolicyClient;
    current: Tab;
    today: string;
    /** The day "Add expense" starts on. */
    defaultDate: string;
    lead: string;
    /** Period controls (stepper, presets) beside the title. */
    controls?: Snippet;
    /** The export link for this view, if any. */
    exportHref?: string | null;
    children: Snippet;
  }
  let {
    page: p,
    access,
    client,
    current,
    today,
    defaultDate,
    lead,
    controls,
    exportHref = null,
    children,
  }: Props = $props();

  const queryClient = useQueryClient();
  const openId = $derived(page.url.searchParams.get('expense'));
  const readable = $derived(!!p && !!access?.read);

  const pendingCount = createQuery(() => ({
    queryKey: expenseKeys.pending(p?.businessId ?? '', 0),
    queryFn: () => fetchPendingExpenses(client, p!.businessId, 0, 50),
    enabled: readable && !!access?.queue,
  }));
  const categories = createQuery(() => ({
    queryKey: expenseKeys.categories(p?.businessId ?? '', false),
    queryFn: () => fetchExpenseCategories(client, p!.businessId, false),
    enabled: readable && !!access?.create,
  }));

  let formOpen = $state(false);
  let editing = $state<ExpenseRow | null>(null);
  let categoriesOpen = $state(false);
  let conflict = $state(false);

  const base = $derived(p ? `${p.tenant}/expenses` : '');
  // Month and Range are business totals: only for roles that read the summary.
  const tabs = $derived([
    { href: base, label: m.finance_tab_day(), current: current === 'day' },
    ...(access?.summary
      ? [
          { href: `${base}/month`, label: m.finance_tab_month(), current: current === 'month' },
          { href: `${base}/range`, label: m.finance_tab_range(), current: current === 'range' },
        ]
      : []),
    ...(access?.queue
      ? [
          {
            href: `${base}/approvals`,
            label: m.finance_tab_approvals(),
            count: pendingCount.data?.total ?? null,
            attention: (pendingCount.data?.total ?? 0) > 0,
            current: current === 'approvals',
          },
        ]
      : []),
  ]);

  function setExpense(id: string | null) {
    const url = new URL(page.url);
    if (id) url.searchParams.set('expense', id);
    else url.searchParams.delete('expense');
    void goto(`${url.pathname}${url.search}`, { keepFocus: true, noScroll: true });
  }

  function openAdd() {
    editing = null;
    formOpen = true;
  }

  async function saved(row: ExpenseRow) {
    queryClient.setQueryData(expenseKeys.one(p!.businessId, row.id), row);
    await queryClient.invalidateQueries({ queryKey: expenseKeys.all(p!.businessId) });
    if (!editing) setExpense(row.id);
  }

  const noCategories = $derived(categories.isSuccess && categories.data.length === 0);
  const canAdd = $derived(!!access?.create && !access.graceReadOnly);
</script>

<svelte:head
  ><title>{m.finance_expenses_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read && access.reason === 'feature_disabled'}
  <StateNotice
    icon="receipts"
    title={m.finance_expenses_off_title()}
    body={access.canEnableFeature
      ? m.finance_expenses_off_body_owner()
      : m.finance_expenses_off_body()}
    href={access.canEnableFeature ? `${p.tenant}/settings/features` : null}
    action={m.finance_open_features()}
  />
{:else if !access.read}
  <StateNotice
    icon="forbidden"
    title={m.finance_expenses_forbidden()}
    body={m.finance_ask_owner_access()}
  />
{:else if (current === 'month' || current === 'range') && !access.summary}
  <StateNotice
    icon="forbidden"
    title={m.finance_expenses_totals_forbidden()}
    body={m.finance_expenses_totals_forbidden_body()}
    href={p ? `${p.tenant}/expenses` : null}
    action={m.finance_open_your_expenses()}
  />
{:else}
  <div class="flex flex-col gap-6 pb-24 sm:pb-8">
    <header class="flex flex-col gap-4">
      <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div class="flex min-w-0 flex-col gap-1">
          <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
            {m.finance_expenses_title()}
          </h1>
          <p class="text-[0.875rem] leading-6 text-muted-foreground">{lead}</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          {@render controls?.()}
          {#if exportHref && access.exportCsv}
            <Button href={exportHref} download variant="outline" class="max-sm:hidden"
              ><Icon name="download" size={16} />{m.finance_export()}</Button
            >
          {/if}
          {#if access.categories || (exportHref && access.exportCsv)}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <IconButton
                    {...props}
                    icon="more"
                    label={m.finance_more_expense_actions()}
                    variant="outline"
                  />
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                {#if exportHref && access.exportCsv}
                  <DropdownMenu.Item
                    class="sm:hidden"
                    onSelect={() => void downloadApiFileOrToast(exportHref!)}
                    ><Icon name="download" size={16} />{m.finance_export_csv()}</DropdownMenu.Item
                  >
                {/if}
                {#if access.categories}
                  <DropdownMenu.Item
                    disabled={access.graceReadOnly}
                    onSelect={() => (categoriesOpen = true)}
                    ><Icon name="tag" size={16} />{m.finance_categories()}</DropdownMenu.Item
                  >
                {/if}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          {/if}
          {#if canAdd}
            <Button onclick={openAdd} disabled={noCategories} class="max-sm:hidden"
              ><Icon name="plus" size={16} />{m.finance_form_add_title()}</Button
            >
            <IconButton
              icon="plus"
              label={m.finance_form_add_title()}
              variant="primary"
              disabled={noCategories}
              onclick={openAdd}
              class="sm:hidden"
            />
          {/if}
        </div>
      </div>
      {#if tabs.length > 1}
        <div class="border-b"><PageTabs label={m.finance_expense_views()} {tabs} /></div>
      {/if}
    </header>

    {#if access.graceReadOnly}
      <Alert tone="warning">{m.finance_expenses_grace()}</Alert>
    {/if}
    {#if conflict}
      <Alert tone="warning">{m.finance_expense_conflict()}</Alert>
    {/if}
    {#if canAdd && noCategories}
      <!-- QA STF-1: only someone who can add categories is told to; staff are told who can. -->
      <Alert tone="info"
        >{access.categories
          ? m.finance_expense_no_categories()
          : m.finance_expense_no_categories_staff()}</Alert
      >
    {/if}

    {@render children()}
  </div>

  <ExpenseSheet
    page={p}
    {client}
    {access}
    expenseId={openId}
    {today}
    onClose={() => setExpense(null)}
    onEdit={(e) => {
      editing = e;
      formOpen = true;
    }}
  />
  {#if access.create || access.edit}
    <ExpenseFormSheet
      bind:open={formOpen}
      businessId={p.businessId}
      currency={p.currency}
      {client}
      categories={categories.data ?? []}
      {defaultDate}
      {today}
      role={p.role}
      expense={editing}
      onSaved={saved}
      onConflict={() => {
        conflict = true;
        void queryClient.invalidateQueries({ queryKey: expenseKeys.all(p!.businessId) });
      }}
    />
  {/if}
  {#if access.categories}
    <CategoriesDialog
      bind:open={categoriesOpen}
      businessId={p.businessId}
      {client}
      canDelete={access.deleteCategory}
    />
  {/if}
{/if}
