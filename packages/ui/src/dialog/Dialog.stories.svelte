<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import { Dialog } from './index';
  import Button from '../button/Button.svelte';

  const { Story } = defineMeta({ title: 'Overlays/Dialog', tags: ['autodocs'] });
</script>

<Story name="Confirm">
  {#snippet template()}
    <Dialog.Root>
      <Dialog.Trigger>
        {#snippet child({ props })}<Button variant="destructive" {...props}>Delete table</Button
          >{/snippet}
      </Dialog.Trigger>
      <Dialog.Content>
        <Dialog.Header>
          <Dialog.Title>Delete table T4?</Dialog.Title>
          <Dialog.Description>
            Open orders keep their table number. You can recreate the table later.
          </Dialog.Description>
        </Dialog.Header>
        <Dialog.Footer>
          <Dialog.Close>
            {#snippet child({ props })}<Button variant="outline" {...props}>Cancel</Button
              >{/snippet}
          </Dialog.Close>
          <Button variant="destructive">Delete</Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  {/snippet}
</Story>
