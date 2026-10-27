<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import OptionGroup from './OptionGroup.svelte';

  const { Story } = defineMeta({ title: 'Till/OptionGroup', tags: ['autodocs'] });
</script>

<script lang="ts">
  let size = $state('reg');
  let picks = $state<string[]>(['mint']);
  let cup = $state('m');
</script>

<Story name="Single (size)">
  {#snippet template()}
    <OptionGroup
      mode="single"
      aria-label="Size"
      value={size}
      onChange={(v) => (size = v)}
      options={[
        { value: 'reg', label: 'Regular' },
        { value: 'large', label: 'Large', detail: '+₹40' },
      ]}
    />
  {/snippet}
</Story>

<Story name="Single, one out of stock (warning tone)">
  {#snippet template()}
    <OptionGroup
      mode="single"
      aria-label="Variant"
      value={size}
      onChange={(v) => (size = v)}
      options={[
        { value: 'm', label: 'M / Black', detail: '₹1,299.00' },
        { value: 'l', label: 'L / Black', detail: 'Out · ₹1,299.00', tone: 'warning' },
      ]}
    />
  {/snippet}
</Story>

<Story name="Multi, one off today">
  {#snippet template()}
    <OptionGroup
      mode="multi"
      aria-label="Chutneys"
      value={picks}
      onChange={(v) => (picks = picks.includes(v) ? picks.filter((x) => x !== v) : [...picks, v])}
      options={[
        { value: 'mint', label: 'Mint' },
        { value: 'tamarind', label: 'Tamarind', detail: '+₹10' },
        { value: 'garlic', label: 'Garlic', detail: 'Not today', disabled: true },
      ]}
    />
  {/snippet}
</Story>

<Story name="Round (expanding tile)">
  {#snippet template()}
    <OptionGroup
      mode="single"
      size="round"
      aria-label="Cup size"
      value={cup}
      onChange={(v) => (cup = v)}
      options={[
        { value: 's', label: 'S' },
        { value: 'm', label: 'M' },
        { value: 'l', label: 'L' },
      ]}
    />
  {/snippet}
</Story>

<Story name="Swatches (template colour)">
  {#snippet template()}
    <OptionGroup
      mode="single"
      size="round"
      aria-label="Colour"
      value={cup}
      onChange={(v) => (cup = v)}
      options={[
        { value: 's', label: 'Lime', swatch: 'bg-chart-1' },
        { value: 'm', label: 'Amber', swatch: 'bg-chart-2' },
        { value: 'l', label: 'Blue', swatch: 'bg-chart-3' },
      ]}
    />
  {/snippet}
</Story>
