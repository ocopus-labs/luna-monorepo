<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import DataTableV2Story from '../reference/DataTableV2Story.svelte';

  /**
   * DataTable v2 behaviours (archetypes.md §4): sticky name column, figures
   * right-aligned in whole units of the outlet's currency, one value + one
   * sub-line, quiet zeros, all-zero rows folded into one sentence, the row
   * menu with link items, the bulk bar in the toolbar's place, density, and
   * the loading / error / first-run / filtered states. Fits 1280 × 800 with
   * the sidebar without scrolling sideways.
   */
  const { Story } = defineMeta({ title: 'Page/DataTable v2', tags: ['autodocs'] });
</script>

<Story name="Loaded (folded zero rows)">
  {#snippet template()}<DataTableV2Story />{/snippet}
</Story>
<Story name="Loaded, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}<DataTableV2Story />{/snippet}
</Story>
<Story name="Rows selected (bulk bar in place)">
  {#snippet template()}<DataTableV2Story selected={['bandra', 'andheri']} />{/snippet}
</Story>
<Story name="Rows selected, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}<DataTableV2Story selected={['bandra']} />{/snippet}
</Story>
<Story name="Compact density">
  {#snippet template()}<DataTableV2Story density="compact" />{/snippet}
</Story>
<Story name="Counts only (no money columns)">
  {#snippet template()}<DataTableV2Story money={false} />{/snippet}
</Story>
<Story name="Another currency (AED)">
  {#snippet template()}<DataTableV2Story currency="AED" />{/snippet}
</Story>
<Story name="Server paging">
  {#snippet template()}<DataTableV2Story server />{/snippet}
</Story>
<Story name="Loading">
  {#snippet template()}<DataTableV2Story status="loading" />{/snippet}
</Story>
<Story name="Error">
  {#snippet template()}<DataTableV2Story status="error" />{/snippet}
</Story>
<Story name="First run">
  {#snippet template()}<DataTableV2Story status="empty" />{/snippet}
</Story>
<Story name="Filtered, nothing matches">
  {#snippet template()}<DataTableV2Story search="Pune" />{/snippet}
</Story>
<Story name="Filtered, dark" globals={{ theme: 'dark' }}>
  {#snippet template()}<DataTableV2Story search="Pune" />{/snippet}
</Story>
