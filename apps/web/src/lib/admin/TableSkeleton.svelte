<script lang="ts">
  import { Skeleton, Table } from '@ocopus/ui';

  /** A loading table that mirrors the real one's columns. */
  interface Props {
    label: string;
    headers: readonly string[];
    rows?: number;
  }

  let { label, headers, rows = 8 }: Props = $props();
</script>

<div aria-busy="true" aria-label={label}>
  <Table.Root {label}>
    <Table.Header>
      <tr class="border-b">
        {#each headers as h (h)}<Table.Head>{h}</Table.Head>{/each}
      </tr>
    </Table.Header>
    <Table.Body>
      {#each Array.from({ length: rows }, (_, i) => i) as i (i)}
        <Table.Row>
          {#each headers as h, c (h)}
            <Table.Cell class="h-14">
              {#if c === 0}
                <div class="flex flex-col gap-1.5">
                  <Skeleton class="h-4 w-36" /><Skeleton class="h-3 w-16" />
                </div>
              {:else}
                <Skeleton class="h-4 w-20" />
              {/if}
            </Table.Cell>
          {/each}
        </Table.Row>
      {/each}
    </Table.Body>
  </Table.Root>
</div>
