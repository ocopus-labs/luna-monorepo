<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import SegmentedControl from './SegmentedControl.svelte';

  const { Story } = defineMeta({ title: 'Fields/SegmentedControl', tags: ['autodocs'] });
</script>

<Story name="Order type">
  {#snippet template()}
    <SegmentedControl
      aria-label="Order type"
      value="dine_in"
      size="touch"
      options={[
        { value: 'dine_in', label: 'Dine-in', icon: 'tables' },
        { value: 'takeaway', label: 'Takeaway', icon: 'takeaway' },
        { value: 'delivery', label: 'Delivery', icon: 'delivery', disabled: true },
      ]}
    />
  {/snippet}
</Story>

<Story name="Tender, full width">
  {#snippet template()}
    <div class="max-w-md">
      <SegmentedControl
        aria-label="Payment method"
        value="cash"
        block
        options={[
          { value: 'cash', label: 'Cash' },
          { value: 'card', label: 'Card' },
          { value: 'upi', label: 'UPI' },
          { value: 'split', label: 'Split' },
        ]}
      />
    </div>
  {/snippet}
</Story>
