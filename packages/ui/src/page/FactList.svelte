<script lang="ts" module>
  export interface Fact {
    id: string;
    label: string;
    value: string;
    /** Exact value when `value` is compact. */
    exact?: string;
    sub?: string | null;
    tone?: 'default' | 'warning' | 'destructive' | 'success';
  }
</script>

<script lang="ts">
  import { cn } from '../utils';

  /**
   * The facts row of a detail page (UI-1 draft; from PO detail): the four
   * to six things you check first about one record, label over value, with
   * hairlines between, straight on the page under the header. Values are at
   * body-plus size, not KPI size: a detail page's hero is the record itself.
   */
  interface Props {
    label: string;
    facts: readonly Fact[];
    class?: string;
  }

  let { label, facts, class: className }: Props = $props();
</script>

<dl
  aria-label={label}
  class={cn(
    'grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-y-4 border-y py-4',
    '[&>div]:px-5 [&>div+div]:border-l [&>div:first-child]:pl-0',
    className,
  )}
>
  {#each facts as f (f.id)}
    <div class="flex min-w-0 flex-col gap-1">
      <dt class="text-xs leading-4 text-muted-foreground">{f.label}</dt>
      <dd
        class={cn(
          'text-base leading-6 font-semibold whitespace-nowrap text-foreground tabular-nums',
          f.tone === 'warning' && 'text-warning-soft-foreground',
          f.tone === 'destructive' && 'text-destructive',
          f.tone === 'success' && 'text-success',
        )}
        title={f.exact && f.exact !== f.value ? f.exact : undefined}
      >
        {f.value}
      </dd>
      {#if f.sub}<dd class="text-xs leading-4 text-muted-foreground">{f.sub}</dd>{/if}
    </div>
  {/each}
</dl>
