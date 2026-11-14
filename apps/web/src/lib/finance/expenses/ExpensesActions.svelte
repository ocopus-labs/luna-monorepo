<script lang="ts">
  import { downloadApiFileOrToast } from '$lib/files/save';
  import {
    expenseKeys,
    fetchExpenseCategories,
    type ExpenseRow,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, DropdownMenu, Icon, IconButton, toast } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import type { ExpensesAccess, FinancePage } from '../access';
  import CategoriesDialog from './CategoriesDialog.svelte';
  import ExpenseFormSheet from './ExpenseFormSheet.svelte';
  import ExpenseSheet from './ExpenseSheet.svelte';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The expenses screens' header actions and their sheets (finance-brief
   * §5.3; UI-4c: replaces `ExpensesShell`, each page now renders the shared
   * `PageHeader` itself). Export and Categories sit in the overflow menu,
   * "Add expense" is the one primary. The expense sheet follows
   * `?expense=`; the add/edit sheet and Categories open from here or from
   * the page (`categoriesOpen`, `formOpen` are bindable, so a first-run
   * "Add a category" opens the same dialog). `noCategories` tells the page
   * to show its first run instead of a list that can't fill.
   */
  interface Props {
    page: FinancePage;
    access: ExpensesAccess;
    client: PolicyClient;
    today: string;
    /** The day "Add expense" starts on. */
    defaultDate: string;
    /** The export link for this view, if any. */
    exportHref?: string | null;
    categoriesOpen?: boolean;
    formOpen?: boolean;
    /** Out: the business has no expense categories yet. */
    noCategories?: boolean;
  }
  let {
    page: p,
    access,
    client,
    today,
    defaultDate,
    exportHref = null,
    categoriesOpen = $bindable(false),
    formOpen = $bindable(false),
    noCategories = $bindable(false),
  }: Props = $props();

  const queryClient = useQueryClient();
  const openId = $derived(page.url.searchParams.get('expense'));
  const categories = createQuery(() => ({
    queryKey: expenseKeys.categories(p.businessId, false),
    queryFn: () => fetchExpenseCategories(client, p.businessId, false),
    enabled: !!access.read && !!access.create,
  }));
  $effect(() => {
    noCategories = categories.isSuccess && categories.data.length === 0;
  });

  let editing = $state<ExpenseRow | null>(null);
  const canAdd = $derived(!!access.create && !access.graceReadOnly);
  const canExport = $derived(!!exportHref && !!access.exportCsv);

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
    queryClient.setQueryData(expenseKeys.one(p.businessId, row.id), row);
    await queryClient.invalidateQueries({ queryKey: expenseKeys.all(p.businessId) });
    if (!editing) setExpense(row.id);
  }
</script>

{#if canExport || access.categories}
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
      {#if canExport}
        <DropdownMenu.Item onSelect={() => void downloadApiFileOrToast(exportHref!)}
          ><Icon name="download" size={16} />{m.finance_export_csv()}</DropdownMenu.Item
        >
      {/if}
      {#if access.categories}
        <DropdownMenu.Item disabled={access.graceReadOnly} onSelect={() => (categoriesOpen = true)}
          ><Icon name="tag" size={16} />{m.finance_categories()}</DropdownMenu.Item
        >
      {/if}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/if}
{#if canAdd && !noCategories}
  <Button onclick={openAdd} data-expense-add
    ><Icon name="plus" size={16} />{m.finance_form_add_title()}</Button
  >
{/if}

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
    canMarkPaid={!!access.markPaid}
    expense={editing}
    onSaved={saved}
    onConflict={() => {
      toast.warning(m.finance_expense_conflict());
      void queryClient.invalidateQueries({ queryKey: expenseKeys.all(p.businessId) });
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
