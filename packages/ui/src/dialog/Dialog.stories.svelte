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

<!--
  Below 1024 px, or on any touch-first screen, the same Dialog renders as a
  bottom drawer (use a tablet viewport): grab handle, 90dvh cap with its own
  scroll, and a footer that stays put. Wide children (a long link, a row of
  tiles) shrink or wrap; nothing scrolls sideways.
-->
<Story name="Long content (drawer on tablets)" globals={{ viewport: { value: 'tablet' } }}>
  {#snippet template()}
    <Dialog.Root>
      <Dialog.Trigger>
        {#snippet child({ props })}<Button {...props}>Show QR code</Button>{/snippet}
      </Dialog.Trigger>
      <Dialog.Content class="max-w-md">
        <Dialog.Header>
          <Dialog.Title>T3 · QR code</Dialog.Title>
          <Dialog.Description
            >Guests scan it to see the menu and order at this table.</Dialog.Description
          >
        </Dialog.Header>
        <div class="flex items-center gap-2 rounded-lg bg-muted px-3 py-2">
          <span class="min-w-0 flex-1 truncate font-mono text-[0.8125rem] text-muted-foreground"
            >https://order.example.test/masala-junction-1/T3?t=Cca8_cJMDeNCMWztuRoY9A</span
          >
          <Button variant="ghost" size="sm">Copy</Button>
        </div>
        {#each ['Cash', 'UPI', 'Card', 'Wallet', 'Split'] as label (label)}
          <p class="text-sm text-muted-foreground">
            {label}: record it once the customer has paid. Longer copy wraps inside the surface
            instead of widening it.
          </p>
        {/each}
        <Dialog.Footer>
          <Dialog.Close>
            {#snippet child({ props })}<Button variant="outline" {...props}>Close</Button>{/snippet}
          </Dialog.Close>
          <Button>Print</Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  {/snippet}
</Story>
