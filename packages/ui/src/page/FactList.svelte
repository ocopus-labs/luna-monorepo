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
  import Skeleton from '../skeleton/Skeleton.svelte';
  import Tooltip from '../tooltip/Tooltip.svelte';
  import { cn } from '../utils';

  /**
   * The facts row of a detail page (archetypes.md §2; from PO detail): the four
   * to six things you check first about one record, label over value, with
   * hairlines between, straight on the page under the header. Values are at
   * body-plus size, not KPI size: a detail page's hero is the record itself.
   * A compact value keeps its `exact` form on hover, focus and for screen
   * readers. `loading` draws `skeleton` facts of the same shape.
   */
  interface Props {
    label: string;
    facts: readonly Fact[];
    loading?: boolean;
    /** How many facts the skeleton shows while loading. */
    skeleton?: number;
    class?: string;
  }

  let { label, facts, loading = false, skeleton = 4, class: className }: Props = $props();
  const TONE = {
    default: 'text-foreground',
    warning: 'text-warning-ink',
    destructive: 'text-destructive',
    success: 'text-success',
  } as const;
</script>

<dl
  aria-label={label}
  aria-busy={loading || undefined}
  class={cn(
    'grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-y-4 border-y py-4',
    '[&>div]:px-5 [&>div+div]:border-l [&>div:first-child]:pl-0',
    className,
  )}
>
  {#if loading}
    {#each Array.from({ length: skeleton }, (_, i) => i) as i (i)}
      <div class="flex min-w-0 flex-col gap-2 py-0.5" aria-hidden="true">
        <Skeleton class="h-3 w-16" /><Skeleton class="h-5 w-24" />
      </div>
    {/each}
  {/if}
  {#each loading ? [] : facts as f (f.id)}
    {@const valueClass = cn(
      'text-base leading-6 font-semibold whitespace-nowrap tabular-nums',
      TONE[f.tone ?? 'default'],
    )}
    <div class="flex min-w-0 flex-col gap-1">
      <dt class="text-xs leading-4 text-muted-foreground">{f.label}</dt>
      <dd class={valueClass}>
        {#if f.exact && f.exact !== f.value}
          <Tooltip content={f.exact}>
            {#snippet trigger(props)}
              <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
              <span
                {...props}
                tabindex="0"
                class="w-fit cursor-default rounded-sm decoration-border decoration-dotted underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                ><span aria-hidden="true">{f.value}</span><span class="sr-only">{f.exact}</span
                ></span
              >
            {/snippet}
          </Tooltip>
        {:else}
          {f.value}
        {/if}
      </dd>
      {#if f.sub}<dd class="text-xs leading-4 text-muted-foreground">{f.sub}</dd>{/if}
    </div>
  {/each}
</dl>
