<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Skeleton, StatStrip, Table } from '@ocopus/ui';

  /** HQ stock's shape while it loads: its strip and the style × outlet grid. */
  interface Props {
    rows?: number;
    outlets?: number;
  }

  let { rows = 6, outlets = 3 }: Props = $props();
  const stats = [
    { id: 'o', label: m.hq_stock_outlets(), value: null, loading: true },
    { id: 'v', label: m.hq_stock_value(), value: null, loading: true },
    { id: 't', label: m.hq_stock_transit_value(), value: null, loading: true },
  ];
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);
</script>

<div class="flex flex-col gap-8" aria-hidden="true">
  <StatStrip {stats} />
  <Table.Root>
    <Table.Header>
      <Table.Row>
        <Table.Head><Skeleton class="h-3 w-20" /></Table.Head>
        <Table.Head numeric><Skeleton class="ml-auto h-3 w-10" /></Table.Head>
        {#each range(outlets) as j (j)}
          <Table.Head numeric><Skeleton class="ml-auto h-3 w-16" /></Table.Head>
        {/each}
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {#each range(rows) as i (i)}
        <Table.Row>
          <Table.Cell><Skeleton class="h-4 w-36" /></Table.Cell>
          {#each range(outlets + 1) as j (j)}
            <Table.Cell numeric><Skeleton class="ml-auto h-4 w-12" /></Table.Cell>
          {/each}
        </Table.Row>
      {/each}
    </Table.Body>
  </Table.Root>
</div>
