<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import QuantityStepper from './QuantityStepper.svelte';

  const { Story } = defineMeta({ title: 'Fields/QuantityStepper', tags: ['autodocs'] });
</script>

<script lang="ts">
  let qty = $state(2);
  let removed = $state(false);
</script>

<Story name="Cart line (touch)">
  {#snippet template()}
    {#if removed}
      <p class="text-sm text-muted-foreground">Removed.</p>
    {:else}
      <QuantityStepper
        value={qty}
        label="Masala chai"
        size="touch"
        onValueChange={(v) => (qty = v)}
        onRemove={() => (removed = true)}
      />
    {/if}
  {/snippet}
</Story>

<Story name="Bounded (no remove)">
  {#snippet template()}
    <QuantityStepper value={1} label="Guests" min={1} max={8} />
  {/snippet}
</Story>
