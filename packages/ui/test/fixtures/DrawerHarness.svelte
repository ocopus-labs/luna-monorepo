<script lang="ts">
  import { Button, ConfirmDialog, Dialog } from '../../src';

  let {
    behavior = 'close',
    blockOutside = false,
    onOpenChange = () => {},
  }: {
    behavior?: 'close' | 'ignore';
    blockOutside?: boolean;
    onOpenChange?: (open: boolean) => void;
  } = $props();
  let open = $state(false);
  let confirmOpen = $state(false);
</script>

<Button onclick={() => (open = true)}>Open payment</Button>
<Button onclick={() => (confirmOpen = true)}>Delete table</Button>

<Dialog.Root
  bind:open
  onOpenChange={(next) => {
    onOpenChange(next);
  }}
>
  <Dialog.Content
    interactOutsideBehavior={behavior}
    escapeKeydownBehavior={behavior}
    onInteractOutside={blockOutside ? (e) => e.preventDefault() : undefined}
  >
    <Dialog.Header>
      <Dialog.Title>Take payment</Dialog.Title>
      <Dialog.Description>
        https://order.example.test/masala-junction-1/T3?t=Cca8_cJMDeNCMWztuRoY9A-a-long-token
      </Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer>
      <Dialog.Close>
        {#snippet child({ props })}<Button variant="outline" {...props}>Cancel</Button>{/snippet}
      </Dialog.Close>
      <Button>Record ₹780.00</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={confirmOpen}
  title="Delete Garden pavilion table by the fountain?"
  description="It leaves the floor plan and its QR code stops working."
  confirmLabel="Delete table"
  tone="destructive"
  onConfirm={() => (confirmOpen = false)}
/>
