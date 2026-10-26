<script lang="ts">
  import { Skeleton, StatStrip, Table } from '@ocopus/ui';

  /**
   * RX-43 HQ Transfers / Purchasing while they load: the KPI strip (its
   * real labels, figures shimmering) and an outlet table. Hidden from
   * assistive tech (SectionView announces loading).
   */
  interface Props {
    /** The strip's labels, already translated (pass them from a `$derived`). */
    labels: readonly string[];
    rows?: number;
    columns?: number;
  }

  let { labels, rows = 4, columns = 5 }: Props = $props();
  const stats = $derived(
    labels.map((label, i) => ({ id: `s${i}`, label, value: null, loading: true })),
  );
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);
</script>

<div class="flex flex-col gap-8" aria-hidden="true">
  <StatStrip {stats} />
  <Table.Root>
    <Table.Header>
      <Table.Row>
        <Table.Head><Skeleton class="h-3 w-16" /></Table.Head>
        {#each range(columns) as j (j)}
          <Table.Head numeric><Skeleton class="ml-auto h-3 w-12" /></Table.Head>
        {/each}
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {#each range(rows) as i (i)}
        <Table.Row>
          <Table.Cell><Skeleton class="h-4 w-36" /></Table.Cell>
          {#each range(columns) as j (j)}
            <Table.Cell numeric><Skeleton class="ml-auto h-4 w-16" /></Table.Cell>
          {/each}
        </Table.Row>
      {/each}
    </Table.Body>
  </Table.Root>
</div>
