<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Badge from '../badge/Badge.svelte';
  import { Field } from '../field';
  import RadioGroup from './RadioGroup.svelte';

  const { Story } = defineMeta({ title: 'Fields/RadioGroup', tags: ['autodocs'] });
  const types = [
    { value: 'restaurant', label: 'Restaurant', description: 'Dine-in, takeaway and delivery' },
    { value: 'cafe', label: 'Cafe', description: 'Coffee, snacks and quick service' },
    { value: 'bar', label: 'Bar / Pub', description: 'Drinks first, food alongside' },
    { value: 'food_truck', label: 'Food truck', description: 'Street food on the move' },
  ];
</script>

<Story name="Cards">
  {#snippet template()}
    <Field.Root>
      <Field.Label>Business type</Field.Label>
      <RadioGroup variant="card" columns={2} value="cafe" options={types} />
    </Field.Root>
  {/snippet}
</Story>

<Story name="List with trailing badge">
  {#snippet template()}
    <Field.Root>
      <Field.Label>Order acceptance</Field.Label>
      <RadioGroup
        value="auto"
        options={[
          { value: 'auto', label: 'Accept automatically' },
          { value: 'manual', label: 'Review each order', description: 'Staff accept or reject' },
          { value: 'ai', label: 'Let the assistant decide', disabled: true },
        ]}
      >
        {#snippet trailing(option)}
          {#if option.disabled}<Badge tone="primary">Requires PRO</Badge>{/if}
        {/snippet}
      </RadioGroup>
    </Field.Root>
  {/snippet}
</Story>
