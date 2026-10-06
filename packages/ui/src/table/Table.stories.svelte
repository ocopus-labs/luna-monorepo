<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Switch from '../switch/Switch.svelte';
  import { Table } from './index';

  const { Story } = defineMeta({ title: 'Data/Table', tags: ['autodocs'] });

  const items = [
    { id: 'idli', name: 'Idli (2 pcs)', category: 'Breakfast', price: '₹60.00', on: true },
    { id: 'dosa', name: 'Masala dosa', category: 'Breakfast', price: '₹120.00', on: true },
    { id: 'thali', name: 'South Indian thali', category: 'Meals', price: '₹1,250.00', on: false },
    { id: 'coffee', name: 'Filter coffee', category: 'Drinks', price: '₹35.00', on: true },
  ];
</script>

<Story name="Dense rows with row navigation">
  {#snippet template()}
    <Table.Root label="Menu items" rowNavigation>
      <Table.Header>
        <Table.Row>
          <Table.Head>Item</Table.Head>
          <Table.Head>Category</Table.Head>
          <Table.Head numeric>Price</Table.Head>
          <Table.Head class="w-16"><span class="sr-only">Available</span></Table.Head>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {#each items as item (item.id)}
          <Table.Row interactive selected={item.id === 'dosa'} aria-label={item.name}>
            <Table.Cell>
              <a href="#{item.id}" data-row-primary class="font-medium hover:underline"
                >{item.name}</a
              >
            </Table.Cell>
            <Table.Cell class="text-muted-foreground">{item.category}</Table.Cell>
            <Table.Cell numeric>{item.price}</Table.Cell>
            <Table.Cell>
              <Switch checked={item.on} aria-label="{item.name} available" />
            </Table.Cell>
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
  {/snippet}
</Story>
