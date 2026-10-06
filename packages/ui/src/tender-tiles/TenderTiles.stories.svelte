<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import TenderTiles from './TenderTiles.svelte';

  const { Story } = defineMeta({ title: 'Till/TenderTiles', tags: ['autodocs'] });
</script>

<Story name="Ticket tenders">
  {#snippet template()}
    <div class="max-w-sm">
      <TenderTiles
        value="cash"
        options={[
          { value: 'cash', label: 'Cash', icon: 'cash' },
          { value: 'upi', label: 'UPI', icon: 'qr' },
          { value: 'card', label: 'Card', icon: 'card' },
          { value: 'split', label: 'Split', icon: 'split' },
        ]}
      />
    </div>
  {/snippet}
</Story>
