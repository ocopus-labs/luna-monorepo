<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import TableTile from './TableTile.svelte';

  const { Story } = defineMeta({ title: 'Till/TableTile', tags: ['autodocs'] });
</script>

<Story name="Floor">
  {#snippet template()}
    <div class="grid max-w-xl grid-cols-4 gap-3">
      <TableTile name="T1" status="free" detail="4 seats" />
      <TableTile name="T2" status="free" detail="2 seats" selected />
      <TableTile name="T3" status="occupied" detail="₹1,240.00" elapsed="18 min" />
      <TableTile name="P1" status="occupied" detail="₹312.50" elapsed="74 min" warn />
      <TableTile name="P2" status="unavailable" detail="Out of service" />
    </div>
  {/snippet}
</Story>

<Story name="Guest calls">
  {#snippet template()}
    <div class="grid max-w-xl grid-cols-3 gap-3">
      <TableTile
        name="T4"
        status="occupied"
        detail="₹1,240.00"
        call={{ icon: 'call-bill', text: '0:42', label: 'Bring the bill, waiting 42 seconds', tone: 'open' }}
      />
      <TableTile
        name="T5"
        status="occupied"
        detail="₹640.00"
        call={{ icon: 'call-waiter', text: '2:31', label: 'Call waiter, waiting 2 minutes', tone: 'late' }}
      />
      <TableTile
        name="T6"
        status="occupied"
        detail="No order yet"
        call={{ icon: 'on-my-way', text: 'Asha', label: 'Water, Asha is on the way', tone: 'taken' }}
      />
    </div>
  {/snippet}
</Story>
