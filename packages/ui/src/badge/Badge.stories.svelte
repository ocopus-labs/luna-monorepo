<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Badge from './Badge.svelte';
  import StatusBadge from './StatusBadge.svelte';

  const { Story } = defineMeta({ title: 'Data/Badge', component: Badge, tags: ['autodocs'] });
</script>

<Story name="Tones">
  {#snippet template()}
    <div class="flex flex-wrap gap-2">
      <Badge>Neutral</Badge>
      <Badge tone="primary">Pro</Badge>
      <Badge tone="success">Paid</Badge>
      <Badge tone="warning">Pending</Badge>
      <Badge tone="destructive">Failed</Badge>
      <Badge tone="info">New</Badge>
      <Badge tone="outline">Outline</Badge>
    </div>
  {/snippet}
</Story>

<Story name="Status">
  {#snippet template()}
    <div class="flex flex-wrap gap-2">
      <StatusBadge tone="success" label="Completed" />
      <StatusBadge tone="warning" label="Awaiting approval" />
      <StatusBadge tone="info" label="Preparing" />
      <StatusBadge tone="destructive" label="Cancelled" />
      <StatusBadge tone="neutral" label="Draft" />
    </div>
  {/snippet}
</Story>
