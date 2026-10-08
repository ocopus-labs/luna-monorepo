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
  }
</script>

<script lang="ts">
  import { cn } from '../utils';

  /**
   * A reconciliation ledger (finance-brief §5.2): label · count · amount rows
   * with hairlines, amounts right-aligned and tabular, and a total row ruled
   * above. Every amount is the server's, preformatted by the caller.
   */
  interface Props {
    caption: string;
    rows: readonly LedgerRow[];
    total: { label: string; amount: string; hint?: string | null };
    /** Hide the visible caption (it stays for assistive tech). */
    hideCaption?: boolean;
    /** Larger rows for the counter tablet (48 px). */
    size?: 'md' | 'touch';
    class?: string;
  }

  let {
    caption,
    rows,
    total,
    hideCaption = false,
    size = 'md',
    class: className,
  }: Props = $props();
  const rowY = $derived(size === 'touch' ? 'py-3' : 'py-2.5');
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
  <thead class="sr-only">
    <tr><th scope="col">Line</th><th scope="col">Count</th><th scope="col">Amount</th></tr>
  </thead>
  <tbody class="divide-y border-y">
    {#each rows as row (row.id)}
      <tr>
        <th scope="row" class={cn('text-left font-normal text-foreground', rowY)}>
          <span class="block">{row.label}</span>
          {#if row.hint}<span class="block text-xs text-muted-foreground">{row.hint}</span>{/if}
        </th>
        <td class={cn('w-16 px-3 text-right text-muted-foreground', rowY)}>{row.count ?? ''}</td>
        <td class={cn('w-40 text-right text-foreground', rowY)}>{row.amount}</td>
      </tr>
    {/each}
  </tbody>
  <tfoot>
    <tr class="border-t-2 border-foreground/80">
      <th scope="row" class={cn('text-left font-semibold text-foreground', rowY)}>
        <span class="block whitespace-nowrap">{total.label}</span>
        {#if total.hint}<span class="block text-xs font-normal text-muted-foreground"
            >{total.hint}</span
          >{/if}
      </th>
      <td></td>
      <td class={cn('text-right text-[1.0625rem] font-semibold text-foreground', rowY)}
        >{total.amount}</td
      >
    </tr>
  </tfoot>
</table>
