<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import DataTableStory from './DataTableStory.svelte';

  const { Story } = defineMeta({
    title: 'Data/Table/Server-driven (createTable)',
    tags: ['autodocs'],
  });

  const all = [
    { id: 'idli', name: 'Idli (2 pcs)', price: '₹60.00' },
    { id: 'dosa', name: 'Masala dosa', price: '₹120.00' },
    { id: 'vada', name: 'Medu vada', price: '₹70.00' },
    { id: 'coffee', name: 'Filter coffee', price: '₹35.00' },
    { id: 'kesari', name: 'Kesari bath', price: '₹55.00' },
  ];
</script>

<!-- TanStack table-core holds selection and paging; the server owns the rows.
     Select a row, page on, and the selection is still there. -->
<Story name="Paged, selection kept across pages">
  {#snippet template()}<DataTableStory {all} />{/snippet}
</Story>
