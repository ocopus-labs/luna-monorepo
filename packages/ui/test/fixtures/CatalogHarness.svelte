<script lang="ts">
  import { Field, MoneyInput, ReorderList, Switch, Table } from '../../src';

  interface Props {
    onOpen?: (id: string) => void;
    onReorder?: (ids: string[]) => void;
    currency?: string;
  }

  let { onOpen = () => {}, onReorder = () => {}, currency = 'INR' }: Props = $props();

  let price = $state('');
  let categories = $state([
    { id: 'starters', name: 'Starters' },
    { id: 'mains', name: 'Mains' },
    { id: 'desserts', name: 'Desserts' },
  ]);
  const items = [
    { id: 'idli', name: 'Idli', category: 'Breakfast', price: '₹60.00' },
    { id: 'dosa', name: 'Masala dosa', category: 'Breakfast', price: '₹1,20.00' },
    { id: 'coffee', name: 'Filter coffee', category: 'Drinks', price: '₹35.00' },
  ];
</script>

<Field.Root>
  <Field.Label>Price</Field.Label>
  <MoneyInput bind:value={price} {currency} />
</Field.Root>
<MoneyInput aria-label="Bulk price" value="" />
<output data-testid="price">{price}</output>

<Table.Root label="Items" rowNavigation>
  <Table.Header>
    <Table.Row>
      <Table.Head>Name</Table.Head>
      <Table.Head>Category</Table.Head>
      <Table.Head numeric>Price</Table.Head>
      <Table.Head><span class="sr-only">Available</span></Table.Head>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    {#each items as item (item.id)}
      <Table.Row interactive aria-label={item.name}>
        <Table.Cell>
          <a href="#{item.id}" data-row-primary onclick={() => onOpen(item.id)}>{item.name}</a>
        </Table.Cell>
        <Table.Cell>{item.category}</Table.Cell>
        <Table.Cell numeric>{item.price}</Table.Cell>
        <Table.Cell>
          <Switch checked aria-label="{item.name} available" />
        </Table.Cell>
      </Table.Row>
    {/each}
  </Table.Body>
</Table.Root>

<ReorderList
  items={categories}
  key={(c) => c.id}
  label={(c) => c.name}
  listLabel="Categories"
  onReorder={(next) => {
    categories = next;
    onReorder(next.map((c) => c.id));
  }}
>
  {#snippet row({ item, handle })}
    <div class="flex items-center gap-3 py-2">
      {@render handle()}
      <span>{item.name}</span>
    </div>
  {/snippet}
</ReorderList>
