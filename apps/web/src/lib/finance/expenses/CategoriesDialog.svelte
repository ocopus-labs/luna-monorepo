<script lang="ts">
  import {
    createExpenseCategory,
    deleteExpenseCategory,
    expenseKeys,
    fetchExpenseCategories,
    toPresentedError,
    updateExpenseCategory,
    type ExpenseCategory,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { EXPENSE_CATEGORY_COLORS } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    ConfirmDialog,
    Dialog,
    ErrorState,
    Field,
    IconButton,
    Input,
    Skeleton,
    Switch,
    cn,
  } from '@ocopus/ui';
  import { chartToneClass, type ChartTone } from '@ocopus/ui/charts';
  import { categoryTone } from './format';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Expense categories (finance-brief §5.3), MANAGER+: one divided row per
   * category with its colour, name, expense count and an active switch; add
   * and rename inline; delete (owners) hides a category that expenses use
   * instead of deleting it, and says so first.
   */
  interface Props {
    open: boolean;
    businessId: string;
    client: PolicyClient;
    canDelete: boolean;
  }
  let { open = $bindable(false), businessId, client, canDelete }: Props = $props();

  const queryClient = useQueryClient();
  const list = createQuery(() => ({
    queryKey: expenseKeys.categories(businessId, true),
    queryFn: () => fetchExpenseCategories(client, businessId, true),
    enabled: open,
  }));

  let editing = $state<string | null>(null);
  let name = $state('');
  let color = $state<string>('chart-1');
  let busy = $state<string | null>(null);
  let error = $state<string | null>(null);
  let toDelete = $state<ExpenseCategory | null>(null);
  let deleteOpen = $state(false);

  $effect(() => {
    if (open) {
      editing = null;
      name = '';
      color = 'chart-1';
      error = null;
    }
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: expenseKeys.all(businessId) });

  async function run(key: string, fn: () => Promise<unknown>) {
    if (busy) return false;
    busy = key;
    error = null;
    try {
      await fn();
      await refresh();
      return true;
    } catch (e) {
      error = toPresentedError(e).message;
      return false;
    } finally {
      busy = null;
    }
  }

  function startEdit(c: ExpenseCategory) {
    editing = c.id;
    name = c.name;
    color = /^chart-[1-8]$/.test(c.color) ? c.color : 'chart-1';
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    const ok = await run('save', () =>
      editing && editing !== 'new'
        ? updateExpenseCategory(client, businessId, editing, { name: name.trim(), color })
        : createExpenseCategory(client, businessId, { name: name.trim(), color }),
    );
    if (ok) {
      editing = null;
      name = '';
    }
  }

  async function confirmDelete() {
    const c = toDelete;
    if (!c) return;
    if (await run('delete', () => deleteExpenseCategory(client, businessId, c.id))) {
      deleteOpen = false;
      toDelete = null;
    }
  }

  const toneOf = (key: string) => Number(key.slice(6)) as ChartTone;
</script>

{#snippet editor()}
  <form class="flex flex-col gap-3 py-3" onsubmit={save}>
    <Field.Root required>
      <Field.Label>{editing === 'new' ? m.finance_cat_new() : m.common_name()}</Field.Label>
      <Input bind:value={name} maxlength={50} placeholder={m.finance_cat_placeholder()} />
    </Field.Root>
    <fieldset class="flex flex-col gap-2">
      <legend class="text-sm font-medium text-foreground">{m.finance_cat_colour()}</legend>
      <div class="flex flex-wrap gap-1">
        {#each EXPENSE_CATEGORY_COLORS as c (c)}
          <Button
            variant="ghost"
            size="icon"
            aria-label={m.finance_cat_colour_n({ n: c.slice(6) })}
            aria-pressed={color === c}
            class={cn(color === c && 'bg-muted ring-2 ring-ring')}
            onclick={() => (color = c)}
          >
            <span class={cn('size-5 rounded-full bg-current', chartToneClass(toneOf(c)))}></span>
          </Button>
        {/each}
      </div>
    </fieldset>
    <div class="flex justify-end gap-2">
      <Button variant="outline" size="sm" onclick={() => (editing = null)}
        >{m.common_cancel()}</Button
      >
      <Button type="submit" size="sm" loading={busy === 'save'} disabled={!name.trim()}>
        {editing === 'new' ? m.finance_cat_add() : m.common_save()}
      </Button>
    </div>
  </form>
{/snippet}

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title>{m.finance_cat_title()}</Dialog.Title>
      <Dialog.Description>{m.finance_cat_desc()}</Dialog.Description>
    </Dialog.Header>

    <div class="max-h-[60vh] overflow-y-auto">
      {#if list.isPending}
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3] as i (i)}<div class="flex items-center gap-3 py-3">
              <Skeleton class="size-3 rounded" /><Skeleton class="h-4 w-32" /><Skeleton
                class="ml-auto h-6 w-10 rounded-full"
              />
            </div>{/each}
        </div>
      {:else if list.isError}
        <ErrorState
          level={3}
          title={m.finance_cat_error()}
          message={list.error.message}
          onRetry={() => list.refetch()}
          class="items-start text-left"
        />
      {:else}
        <ul class="divide-y border-y">
          {#each list.data ?? [] as c (c.id)}
            <li>
              {#if editing === c.id}
                {@render editor()}
              {:else}
                <div class="flex items-center gap-3 py-2">
                  <span
                    class={cn(
                      'size-3 shrink-0 rounded-[3px] bg-current',
                      chartToneClass(categoryTone(c.color, c.id)),
                    )}
                    aria-hidden="true"
                  ></span>
                  <div class="flex min-w-0 flex-1 flex-col">
                    <span
                      class={cn(
                        'truncate text-[0.9375rem]',
                        c.isActive ? 'text-foreground' : 'text-muted-foreground',
                      )}>{c.isActive ? c.name : m.finance_cat_hidden({ name: c.name })}</span
                    >
                    <span class="text-xs text-muted-foreground tabular-nums"
                      >{m.finance_expense_count({ count: c.expenseCount })}</span
                    >
                  </div>
                  <Switch
                    checked={c.isActive}
                    aria-label={m.finance_cat_active_aria({ name: c.name })}
                    disabled={!!busy}
                    onCheckedChange={(v: boolean) =>
                      run(`active:${c.id}`, () =>
                        updateExpenseCategory(client, businessId, c.id, { isActive: v }),
                      )}
                  />
                  <IconButton
                    icon="edit"
                    label={m.finance_cat_rename({ name: c.name })}
                    variant="ghost"
                    onclick={() => startEdit(c)}
                  />
                  {#if canDelete}
                    <IconButton
                      icon="trash"
                      label={m.finance_cat_delete_aria({ name: c.name })}
                      variant="ghost"
                      onclick={() => {
                        toDelete = c;
                        deleteOpen = true;
                      }}
                    />
                  {/if}
                </div>
              {/if}
            </li>
          {/each}
          {#if editing === 'new'}<li>{@render editor()}</li>{/if}
        </ul>
      {/if}
    </div>

    {#if error}<Alert tone="destructive">{error}</Alert>{/if}

    <Dialog.Footer>
      {#if editing !== 'new'}
        <Button
          variant="outline"
          onclick={() => {
            editing = 'new';
            name = '';
            color = 'chart-1';
          }}>{m.finance_cat_add()}</Button
        >
      {/if}
      <Button onclick={() => (open = false)}>{m.common_done()}</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={deleteOpen}
  title={toDelete ? m.finance_cat_delete_title({ name: toDelete.name }) : m.finance_cat_delete()}
  description={toDelete && toDelete.expenseCount > 0
    ? m.finance_cat_used_by({ count: toDelete.expenseCount })
    : m.finance_cat_unused()}
  confirmLabel={toDelete && toDelete.expenseCount > 0
    ? m.finance_cat_hide()
    : m.finance_cat_delete()}
  tone="destructive"
  busy={busy === 'delete'}
  onConfirm={confirmDelete}
/>
