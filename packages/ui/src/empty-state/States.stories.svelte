<script module lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import EmptyState from './EmptyState.svelte';
  import ErrorState from '../error-state/ErrorState.svelte';
  import Button from '../button/Button.svelte';

  const { Story } = defineMeta({ title: 'Feedback/Empty and error states', tags: ['autodocs'] });
</script>

<Story name="Empty">
  {#snippet template()}
    <EmptyState
      title="No orders yet"
      description="Orders from POS, QR and online ordering appear here."
      icon="orders"
    >
      {#snippet actions()}<Button><Icon name="plus" /> New order</Button>{/snippet}
    </EmptyState>
  {/snippet}
</Story>

<Story name="Error">
  {#snippet template()}
    <ErrorState
      message="Can't reach the server. Check your connection and try again."
      onRetry={() => {}}
    />
  {/snippet}
</Story>
