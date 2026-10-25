<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Skeleton, StatStrip, Table } from '@ocopus/ui';

  /**
   * The HQ figures' shape while they load: the KPI strip, a header row and
   * outlet rows. Hidden from assistive tech (SectionView announces loading).
   */
  interface Props {
    rows?: number;
    columns?: number;
  }

  let { rows = 4, columns = 7 }: Props = $props();
  const stats = [
    { id: 'a', label: m.hq_kpi_net_sales(), value: null, loading: true },
    { id: 'b', label: m.hq_kpi_bills(), value: null, loading: true },
    { id: 'c', label: m.hq_kpi_average_bill(), value: null, loading: true },
    { id: 'd', label: m.hq_kpi_orders(), value: null, loading: true },
  ];
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);
</script>

<div class="flex flex-col gap-6" aria-hidden="true">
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
