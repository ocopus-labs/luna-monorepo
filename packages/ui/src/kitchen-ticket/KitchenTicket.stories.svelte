<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Button from '../button/Button.svelte';
  import KitchenTicket, { type TicketItem } from './KitchenTicket.svelte';

  const { Story } = defineMeta({ title: 'Kitchen/KitchenTicket', tags: ['autodocs'] });

  const items: TicketItem[] = [
    {
      id: 'a',
      quantity: 2,
      name: 'Masala dosa',
      veg: true,
      options: ['Large', 'Ghee roast'],
      note: 'No onion',
      status: 'pending',
      statusLabel: 'Queued',
      actionable: true,
    },
    {
      id: 'b',
      quantity: 1,
      name: 'Chicken tikka',
      veg: false,
      options: [],
      note: null,
      status: 'preparing',
      statusLabel: 'Preparing',
      actionable: true,
      hasMenu: true,
    },
    {
      id: 'c',
      quantity: 2,
      name: 'Masala chai',
      options: ['Less sugar'],
      note: null,
      status: 'ready',
      statusLabel: 'Ready',
      hasMenu: true,
    },
    {
      id: 'd',
      quantity: 1,
      name: 'Filter coffee',
      options: [],
      note: null,
      status: 'cancelled',
      statusLabel: 'Cancelled',
    },
  ];
</script>

<Story name="Bands">
  {#snippet template()}
    <div class="dark grid grid-cols-3 gap-3 bg-background p-4">
      <KitchenTicket
        number="6E93"
        place="Takeaway"
        elapsed="4:12"
        ageText="4 min"
        band="normal"
        placedAt="12:41"
        {items}
      >
        {#snippet footer()}<Button block size="touch">Start all</Button>{/snippet}
      </KitchenTicket>
      <KitchenTicket
        number="C2D4"
        place="T4 · Dine-in"
        elapsed="12:41"
        ageText="12 min"
        band="warning"
        source="QR"
        {items}
      >
        {#snippet meta()}Waiting on Bar (2 items){/snippet}
      </KitchenTicket>
      <KitchenTicket
        number="A1B0"
        place="T2 · Dine-in"
        elapsed="18:05"
        ageText="18 min"
        band="critical"
        late="late by 4 min"
        priority="urgent"
        items={items.slice(1, 3)}
      >
        {#snippet footer()}<Button block size="touch" variant="outline">Complete</Button>{/snippet}
      </KitchenTicket>
    </div>
  {/snippet}
</Story>

<Story name="App order (Swiggy)">
  {#snippet template()}
    <div class="dark grid grid-cols-3 gap-3 bg-background p-4">
      <KitchenTicket
        number="6E93"
        place="Takeaway"
        elapsed="4:12"
        ageText="4 min"
        band="normal"
        placedAt="12:41"
        {items}
      >
        {#snippet footer()}<Button block size="touch">Start all</Button>{/snippet}
      </KitchenTicket>
      <KitchenTicket
        number="C2D4"
        place="T4 · Dine-in"
        elapsed="12:41"
        ageText="12 min"
        band="warning"
        source="Swiggy #4521"
        sourceTone={2}
        {items}
      >
        {#snippet meta()}Waiting on Bar (2 items){/snippet}
      </KitchenTicket>
      <KitchenTicket
        number="A1B0"
        place="T2 · Dine-in"
        elapsed="18:05"
        ageText="18 min"
        band="critical"
        late="late by 4 min"
        priority="urgent"
        items={items.slice(1, 3)}
      >
        {#snippet footer()}<Button block size="touch" variant="outline">Complete</Button>{/snippet}
      </KitchenTicket>
    </div>
  {/snippet}
</Story>

<Story name="View only, large text">
  {#snippet template()}
    <div class="w-88 p-4">
      <KitchenTicket
        number="9F21"
        place="T7 · Dine-in"
        elapsed="2:10"
        ageText="2 min"
        band="normal"
        size="l"
        viewOnly
        {items}
      />
    </div>
  {/snippet}
</Story>
