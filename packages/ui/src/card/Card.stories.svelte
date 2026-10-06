<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import { Card } from './index';
  import Badge from '../badge/Badge.svelte';
  import Button from '../button/Button.svelte';

  const { Story } = defineMeta({ title: 'Layout/Card', tags: ['autodocs'] });
</script>

<Story name="Default">
  {#snippet template()}
    <Card.Root class="max-w-sm">
      <Card.Header>
        <Card.Title>Today's sales</Card.Title>
        <Card.Description>Since 00:00 IST</Card.Description>
        {#snippet actions()}<Badge tone="success">+6.4%</Badge>{/snippet}
      </Card.Header>
      <Card.Content><p class="text-2xl font-semibold tabular-nums">₹1,24,500.00</p></Card.Content>
      <Card.Footer><Button variant="outline" size="sm">View details</Button></Card.Footer>
    </Card.Root>
  {/snippet}
</Story>
