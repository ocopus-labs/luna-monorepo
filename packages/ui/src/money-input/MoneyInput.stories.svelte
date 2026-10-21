<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import { Field } from '../field';
  import MoneyInput from './MoneyInput.svelte';

  const { Story } = defineMeta({ title: 'Fields/MoneyInput', tags: ['autodocs'] });
</script>

<Story name="Price (INR)">
  {#snippet template()}
    <div class="max-w-xs">
      <Field.Root required>
        <Field.Label>Price</Field.Label>
        <MoneyInput value="149.50" />
        <Field.Description>Before GST. Up to 2 decimal places.</Field.Description>
      </Field.Root>
    </div>
  {/snippet}
</Story>

<Story name="Invalid">
  {#snippet template()}
    <div class="max-w-xs">
      <Field.Root invalid>
        <Field.Label>Price</Field.Label>
        <MoneyInput value="" />
        <Field.Error message="Enter a price of ₹0 or more." />
      </Field.Root>
    </div>
  {/snippet}
</Story>

<Story name="Zero-decimal currency (JPY)">
  {#snippet template()}
    <div class="max-w-xs">
      <Field.Root>
        <Field.Label>Price</Field.Label>
        <MoneyInput currency="JPY" locale="en" value="1500" />
      </Field.Root>
    </div>
  {/snippet}
</Story>

<!-- The field carries data-private: session replay blocks the amount. -->
<Story name="Private in session recordings">
  {#snippet template()}
    <div class="max-w-xs">
      <Field.Root>
        <Field.Label>Cash received</Field.Label>
        <MoneyInput value="1200" />
        <Field.Description
          >Marked data-private: session replay never records the amount.</Field.Description
        >
      </Field.Root>
    </div>
  {/snippet}
</Story>
