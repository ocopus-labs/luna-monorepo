<script lang="ts" module>
  export interface HqOutletField {
    id: string;
    label: string;
    value: string;
    /** Muted lines under the value (a money figure, a count). */
    detail?: string | readonly string[] | null;
    /** Status token for the value (overdue, short: warning; out of stock: destructive). */
    tone?: 'warning' | 'destructive' | null;
  }

  export interface HqOutletAction {
    label: string;
    href: string;
    ariaLabel: string;
  }

  export interface HqOutletListRow {
    id: string;
    name: string;
    /** Muted lines under the name ("Warehouse", "No reorder levels set"). */
    note?: string | readonly string[] | null;
    fields: HqOutletField[];
    actions?: HqOutletAction[];
  }
</script>

<script lang="ts">
  import { Button, cn } from '@ocopus/ui';

  /**
   * The phone form of an HQ per-outlet table (QA HQ-2): below `sm` each
   * outlet is a plain row (name, then its figures as label/value pairs in
   * two columns, then its links), so the page never scrolls sideways and no
   * figure is cut. The table it mirrors renders from `sm` up; pages show
   * one or the other with `sm:hidden` / `max-sm:hidden`.
   */
  interface Props {
    rows: readonly HqOutletListRow[];
    /** Accessible name of the list (the table's label). */
    label: string;
    testid?: string;
    class?: string;
  }

  let { rows, label, testid, class: className }: Props = $props();

  const lines = (d: string | readonly string[] | null | undefined): readonly string[] =>
    d == null ? [] : typeof d === 'string' ? [d] : d;
</script>

<ul
  aria-label={label}
  class={cn('flex flex-col divide-y border-y sm:hidden', className)}
  data-testid={testid}
>
  {#each rows as r (r.id)}
    <li class="flex min-w-0 flex-col gap-3 py-3" data-outlet={r.id}>
      <span class="flex min-w-0 flex-col">
        <span class="font-medium break-words text-foreground">{r.name}</span>
        {#each lines(r.note) as line, i (i)}<span class="text-xs break-words text-muted-foreground"
            >{line}</span
          >{/each}
      </span>
      <dl class="grid grid-cols-2 gap-x-4 gap-y-2">
        {#each r.fields as f (f.id)}
          <div class="flex min-w-0 flex-col" data-field={f.id}>
            <dt class="text-xs text-muted-foreground">{f.label}</dt>
            <dd
              class="text-sm break-words tabular-nums {f.tone === 'warning'
                ? 'text-warning-soft-foreground'
                : f.tone === 'destructive'
                  ? 'text-destructive'
                  : 'text-foreground'}"
            >
              {f.value}
              {#each lines(f.detail) as line, i (i)}<span
                  class="block text-xs text-muted-foreground">{line}</span
                >{/each}
            </dd>
          </div>
        {/each}
      </dl>
      {#if r.actions && r.actions.length > 0}
        <span class="flex flex-wrap gap-2">
          {#each r.actions as a (a.href)}
            <Button size="sm" variant="ghost" href={a.href} aria-label={a.ariaLabel}
              >{a.label}</Button
            >
          {/each}
        </span>
      {/if}
    </li>
  {/each}
</ul>
