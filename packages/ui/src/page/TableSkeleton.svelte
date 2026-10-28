<script lang="ts" module>
  /** One skeleton column: its real header (optional) and whether it holds figures. */
  export interface SkeletonColumn {
    label?: string;
    numeric?: boolean;
  }
</script>

<script lang="ts">
  import Skeleton from '../skeleton/Skeleton.svelte';
  import { Table } from '../table';
  import { cn } from '../utils';

  /**
   * A table while it loads (archetypes.md §5), for tables not on
   * `DataTable` (which has its own loading rows). It mirrors the real one:
   * the real header words when you pass them (`headers` or `columns`), the
   * first column a name and a sub-line, figure columns right-aligned, rows
   * the real height (56 px, 40 px `compact`).
   *
   * With `label` it is the busy region and names it; without, it is hidden
   * from assistive tech because the surrounding section announces loading.
   */
  interface Props {
    /** Accessible name; set it when nothing around announces the load. */
    label?: string;
    /** Real header words, in order. */
    headers?: readonly string[];
    /** Or the column shapes (a number = that many plain columns). */
    columns?: readonly SkeletonColumn[] | number;
    rows?: number;
    density?: 'comfortable' | 'compact';
    /** The first cell draws a sub-line under the name. */
    subLine?: boolean;
    class?: string;
  }

  let {
    label,
    headers,
    columns,
    rows = 8,
    density = 'comfortable',
    subLine = true,
    class: className,
  }: Props = $props();

  const cols = $derived<readonly SkeletonColumn[]>(
    headers
      ? headers.map((h) => ({ label: h }))
      : typeof columns === 'number'
        ? Array.from({ length: columns }, () => ({}))
        : (columns ?? [{}, {}, {}, {}]),
  );
  const range = $derived(Array.from({ length: rows }, (_, i) => i));
  const height = $derived(density === 'compact' ? 'h-10' : 'h-14');
  const WIDTHS = ['w-36', 'w-44', 'w-32'] as const;
</script>

<div
  data-slot="table-skeleton"
  aria-busy={label ? 'true' : undefined}
  aria-label={label}
  role={label ? 'region' : undefined}
  aria-hidden={label ? undefined : 'true'}
  class={cn('min-w-0', className)}
>
  <Table.Root label={label ?? ''}>
    <Table.Header>
      <tr class="border-b">
        {#each cols as c, i (i)}
          <Table.Head numeric={c.numeric}>
            {#if c.label}{c.label}{:else}<Skeleton
                class={cn('h-3', c.numeric ? 'ml-auto w-12' : 'w-16')}
              />{/if}
          </Table.Head>
        {/each}
      </tr>
    </Table.Header>
    <Table.Body>
      {#each range as r (r)}
        <Table.Row>
          {#each cols as c, i (i)}
            <Table.Cell class={height} numeric={c.numeric}>
              {#if i === 0 && subLine}
                <div class="flex flex-col gap-1.5">
                  <Skeleton class={cn('h-4', WIDTHS[r % 3])} /><Skeleton class="h-3 w-16" />
                </div>
              {:else}
                <Skeleton class={cn('h-4', c.numeric ? 'ml-auto w-16' : 'w-20')} />
              {/if}
            </Table.Cell>
          {/each}
        </Table.Row>
      {/each}
    </Table.Body>
  </Table.Root>
</div>
