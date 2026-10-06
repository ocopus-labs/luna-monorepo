<script lang="ts">
  import { Badge, ItemTile, Kbd, QuantityStepper, SegmentedControl } from '../../src';

  let { onAdd = () => {} }: { onAdd?: (name: string) => void } = $props();
  let qty = $state(1);
  let removed = $state(false);
  let orderType = $state('takeaway');
</script>

<main>
  <h1>Till</h1>
  <SegmentedControl
    aria-label="Order type"
    bind:value={orderType}
    size="touch"
    options={[
      { value: 'dine_in', label: 'Dine-in' },
      { value: 'takeaway', label: 'Takeaway' },
      { value: 'delivery', label: 'Delivery', disabled: true },
    ]}
  />
  <p data-testid="order-type">{orderType}</p>

  <div>
    <ItemTile name="Masala chai" price="₹40.00" inCart={2} onclick={() => onAdd('Masala chai')}>
      {#snippet badges()}<Badge>Instant</Badge>{/snippet}
    </ItemTile>
    <ItemTile name="Chicken 65" price="₹290.00" soldOut onclick={() => onAdd('Chicken 65')} />
  </div>

  {#if removed}
    <p data-testid="removed">removed</p>
  {:else}
    <QuantityStepper
      value={qty}
      label="Masala chai"
      size="touch"
      max={3}
      onValueChange={(v) => (qty = v)}
      onRemove={() => (removed = true)}
    />
  {/if}
  <p>Charge <Kbd>F10</Kbd></p>
</main>
