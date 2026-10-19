<script lang="ts" module>
  export interface LedgerRow {
    id: string;
    label: string;
    /** "38" sales; omitted for rows that aren't counts (opening float). */
    count?: string | null;
    /** Preformatted, signed ("+₹6,420.00", "−₹600.00"). */
    amount: string;
    /** Muted secondary line under the label. */
    hint?: string | null;
    /** Running balance after the row ("1,250 pts"); shown with `columns.balance`. */
    balance?: string | null;
  }

  /** Visible column headings; without them the header stays for assistive tech only. */
  export interface LedgerColumns {
    label: string;
    count?: string;
    amount: string;
    /** Adds a running-balance column (a points history). */
    balance?: string;
  }
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';

  /**
   * A reconciliation ledger (finance-brief §5.2): label · count · amount rows
   * with hairlines, amounts right-aligned and tabular, and a total row ruled
   * above. Every amount is the server's, preformatted by the caller. With
   * `columns` the headings are visible and an optional running-balance
   * column follows the amount (a points history, customers-brief §5.2); a
   * running ledger has no total.
   */
  interface Props {
    caption: string;
    rows: readonly LedgerRow[];
    total?: { label: string; amount: string; hint?: string | null } | null;
    columns?: LedgerColumns | null;
    /** Hide the visible caption (it stays for assistive tech). */
    hideCaption?: boolean;
    /** Larger rows for the counter tablet (48 px). */
    size?: 'md' | 'touch';
    class?: string;
  }

  let {
    caption,
    rows,
    total = null,
    columns = null,
    hideCaption = false,
    size = 'md',
    class: className,
  }: Props = $props();
  const rowY = $derived(size === 'touch' ? 'py-3' : 'py-2.5');
  // A count column only when there is a count to show (or a heading for it).
  const showCount = $derived(!columns || !!columns.count || rows.some((r) => r.count));
  const showBalance = $derived(!!columns?.balance);
</script>

<table class={cn('w-full border-collapse text-[0.9375rem] tabular-nums', className)}>
  <caption
    class={cn(
      'pb-2 text-left text-[0.8125rem] font-medium text-muted-foreground',
      hideCaption && 'sr-only',
    )}
  >
    {caption}
  </caption>
  {#if columns}
    <thead>
      <tr class="text-[0.75rem] text-muted-foreground">
        <th scope="col" class="pb-1.5 text-left font-medium">{columns.label}</th>
        {#if showCount}<th scope="col" class="px-3 pb-1.5 text-right font-medium"
            >{columns.count ?? ''}</th
          >{/if}
        <th scope="col" class="pb-1.5 pl-3 text-right font-medium">{columns.amount}</th>
        {#if showBalance}<th scope="col" class="pb-1.5 pl-3 text-right font-medium"
            >{columns.balance}</th
          >{/if}
      </tr>
    </thead>
  {:else}
    <thead class="sr-only">
      <tr>
        <th scope="col">{m.ui_ledger_line()}</th><th scope="col">{m.ui_ledger_count()}</th><th
          scope="col">{m.ui_ledger_amount()}</th
        >
      </tr>
    </thead>
  {/if}
  <tbody class="divide-y border-y">
    {#each rows as row (row.id)}
      <tr>
        <th scope="row" class={cn('text-left font-normal text-foreground', rowY)}>
          <span class="block">{row.label}</span>
          {#if row.hint}<span class="block text-xs text-muted-foreground">{row.hint}</span>{/if}
        </th>
        {#if showCount}
          <td class={cn('w-16 px-3 text-right text-muted-foreground', rowY)}>{row.count ?? ''}</td>
        {/if}
        <td
          class={cn(
            'text-right whitespace-nowrap text-foreground',
            columns ? 'pl-3' : 'w-40',
            rowY,
          )}>{row.amount}</td
        >
        {#if showBalance}
          <td class={cn('pl-3 text-right whitespace-nowrap text-muted-foreground', rowY)}
            >{row.balance ?? ''}</td
          >
        {/if}
      </tr>
    {/each}
  </tbody>
  {#if total}
    <tfoot>
      <tr class="border-t-2 border-foreground/80">
        <th scope="row" class={cn('text-left font-semibold text-foreground', rowY)}>
          <span class="block whitespace-nowrap">{total.label}</span>
          {#if total.hint}<span class="block text-xs font-normal text-muted-foreground"
              >{total.hint}</span
            >{/if}
        </th>
        {#if showCount}<td></td>{/if}
        <td class={cn('text-right text-[1.0625rem] font-semibold text-foreground', rowY)}
          >{total.amount}</td
        >
        {#if showBalance}<td></td>{/if}
      </tr>
    </tfoot>
  {/if}
</table>
