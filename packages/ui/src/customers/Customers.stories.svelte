<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import ConsentRow from './ConsentRow.svelte';

  const { Story } = defineMeta({
    title: 'Customers/ConsentRow',
    component: ConsentRow,
    tags: ['autodocs'],
  });
</script>

<Story name="States">
  <div class="flex max-w-md flex-col divide-y">
    <ConsentRow
      class="py-3"
      channel="Email"
      state="granted"
      detail="since 3 Oct 2026 · recorded by Asha (staff, in person)"
    />
    <ConsentRow class="py-3" channel="Email" state="withdrawn" detail="since 5 Oct 2026 · by Ravi" />
    <ConsentRow
      class="py-3"
      channel="Email"
      state="unsubscribed"
      detail="since 7 Oct 2026 · unsubscribe link"
    />
    <ConsentRow class="py-3" channel="Email" state="none" detail="Never asked" />
  </div>
</Story>

<Story name="Compact">
  <div class="flex gap-6">
    <ConsentRow compact channel="Email" state="granted" />
    <ConsentRow compact channel="Email" state="none" />
  </div>
</Story>
