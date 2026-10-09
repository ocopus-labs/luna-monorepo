<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import ToleranceVerdict from './ToleranceVerdict.svelte';
  import BarList from '../charts/BarList.svelte';

  const { Story } = defineMeta({ title: 'Inventory/Variance', tags: ['autodocs'] });
</script>

<Story name="ToleranceVerdict">
  {#snippet template()}
    <div class="flex flex-col items-start gap-3">
      <ToleranceVerdict verdict="within" detail="band ±600 g" />
      <ToleranceVerdict verdict="outside" detail="band ±193 g" />
      <ToleranceVerdict verdict="uncounted" />
      <ToleranceVerdict verdict="outside" compact />
    </div>
  {/snippet}
</Story>

<Story name="BarList (diverging: variance by category)">
  {#snippet template()}
    <div class="max-w-2xl">
      <BarList
        label="Variance by category, 2 to 8 Oct"
        diverging
        items={[
          {
            id: 'dairy',
            label: 'Dairy',
            value: -1180.4,
            display: '−₹1,180.40',
            tone: 'destructive',
            aside: '−2.3%',
          },
          {
            id: 'meat',
            label: 'Meat',
            value: -620,
            display: '−₹620.00',
            tone: 'destructive',
            aside: '−1.6%',
          },
          {
            id: 'veg',
            label: 'Vegetables',
            value: -14,
            display: '−₹14.00',
            tone: 'destructive',
            aside: '−0.4%',
          },
          {
            id: 'bev',
            label: 'Beverages',
            value: 112,
            display: '+₹112.00',
            tone: 1,
            aside: '+0.9%',
          },
        ]}
      />
    </div>
  {/snippet}
</Story>
