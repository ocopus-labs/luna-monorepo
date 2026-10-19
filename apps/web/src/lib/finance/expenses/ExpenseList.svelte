<script lang="ts">
  import { type ExpenseRow } from '@ocopus/client-core';
  import { Badge, Button, Icon, cn } from '@ocopus/ui';
  import { chartToneClass } from '@ocopus/ui/charts';
  import { money } from '../format';
  import {
    categoryTone,
    expenseMethodLabel,
    expenseStatus,
    keyShort,
    repeatLabel,
    waitingLabel,
  } from './format';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Expense rows (finance-brief §5.3): a table on wide screens (Title with
   * the vendor under it · Category · Method · Added by · Status · Amount),
   * two-line rows on phones. Templates carry "Repeats monthly · until …",
   * generated copies "Auto-generated". A row opens the expense sheet.
   */
  interface Props {
    rows: readonly ExpenseRow[];
    label: string;
    today: string;
    openId: string | null;
    /** Show each row's date (ranges longer than a day). */
    showDate?: boolean;
    dimmed?: boolean;
    onOpen: (id: string) => void;
  }
  let { rows, label, today, openId, showDate = false, dimmed = false, onOpen }: Props = $props();
</script>

<div class="overflow-x-auto max-md:hidden">
  <table class={cn('w-full border-collapse text-[0.875rem]', dimmed && 'opacity-70')}>
    <caption class="sr-only">{label}</caption>
    <thead>
      <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
        {#if showDate}<th scope="col" class="py-2 pr-3 font-medium">{m.finance_col_date()}</th>{/if}
        <th scope="col" class="py-2 pr-3 font-medium">{m.finance_col_expense()}</th>
        <th scope="col" class="py-2 pr-3 font-medium">{m.finance_col_category()}</th>
        <th scope="col" class="py-2 pr-3 font-medium max-lg:hidden">{m.finance_payment_method()}</th
        >
        <th scope="col" class="py-2 pr-3 font-medium max-xl:hidden">{m.finance_col_added_by()}</th>
        <th scope="col" class="py-2 pr-3 font-medium">{m.finance_col_status()}</th>
        <th scope="col" class="py-2 text-right font-medium">{m.finance_col_amount()}</th>
      </tr>
    </thead>
    <tbody class="divide-y">
      {#each rows as row (row.id)}
        {@const st = expenseStatus(row.status)}
        {@const repeat = repeatLabel(row, today)}
        <tr class={cn('transition-colors hover:bg-muted/50', openId === row.id && 'bg-muted/60')}>
          {#if showDate}<td class="py-3 pr-3 text-muted-foreground tabular-nums"
              >{keyShort(row.expenseDate, today)}</td
            >{/if}
          <td class="max-w-72 py-2 pr-3">
            <Button
              variant="link"
              class="h-auto min-h-11 max-w-full justify-start px-0 text-left font-medium text-foreground"
              onclick={() => onOpen(row.id)}
            >
              <span class="flex min-w-0 flex-col items-start">
                <span class="max-w-full truncate">{row.title}</span>
                {#if row.vendorName || repeat || row.recurringSourceId}
                  <span
                    class="flex max-w-full items-center gap-1.5 truncate text-xs font-normal text-muted-foreground"
                  >
                    {#if repeat}<Icon name="repeat" size={16} />{repeat}{/if}
                    {#if row.recurringSourceId}{m.finance_expense_auto_generated()}{/if}
                    {#if row.vendorName}{repeat || row.recurringSourceId
                        ? ' · '
                        : ''}{row.vendorName}{/if}
                  </span>
                {/if}
              </span>
            </Button>
          </td>
          <td class="py-3 pr-3 text-foreground">
            <span class="flex items-center gap-2">
              <span
                class={cn(
                  'inline-block size-2.5 shrink-0 rounded-[3px] bg-current',
                  chartToneClass(categoryTone(row.category.color, row.category.id)),
                )}
                aria-hidden="true"
              ></span>
              <span class="truncate">{row.category.name}</span>
            </span>
          </td>
          <td class="py-3 pr-3 text-foreground max-lg:hidden"
            >{expenseMethodLabel(row.paymentMethod)}</td
          >
          <td class="py-3 pr-3 text-muted-foreground max-xl:hidden"
            >{row.recurringSourceId
              ? m.finance_expense_repeating()
              : (row.createdBy.name ?? '—')}</td
          >
          <td class="py-3 pr-3">
            <Badge tone={st.tone}>{st.label}</Badge>
            {#if waitingLabel(row)}<span class="mt-1 block text-xs text-muted-foreground"
                >{waitingLabel(row)}</span
              >{/if}
          </td>
          <td class="py-3 text-right font-semibold text-foreground tabular-nums">
            <span class="sr-only">{row.title}, </span>{money(row.amount, row.currency)}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>
<ul class="divide-y border-y md:hidden" aria-label={label}>
  {#each rows as row (row.id)}
    {@const st = expenseStatus(row.status)}
    <li>
      <Button
        variant="ghost"
        class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
        onclick={() => onOpen(row.id)}
      >
        <span class="flex min-w-0 flex-col gap-1">
          <span class="truncate text-[0.875rem] font-medium text-foreground">{row.title}</span>
          <span class="truncate text-xs text-muted-foreground"
            >{showDate ? `${keyShort(row.expenseDate, today)} · ` : ''}{row.category.name} · {expenseMethodLabel(
              row.paymentMethod,
            )}{row.isRecurring
              ? ` · ${m.finance_expense_repeats_short()}`
              : ''}{row.recurringSourceId ? ` · ${m.finance_expense_auto_short()}` : ''}</span
          >
          {#if waitingLabel(row)}<span class="text-xs text-muted-foreground"
              >{waitingLabel(row)}</span
            >{/if}
        </span>
        <span class="flex shrink-0 flex-col items-end gap-1 tabular-nums">
          <span class="text-[0.9375rem] font-semibold text-foreground"
            >{money(row.amount, row.currency)}</span
          >
          <Badge tone={st.tone}>{st.label}</Badge>
        </span>
      </Button>
    </li>
  {/each}
</ul>
