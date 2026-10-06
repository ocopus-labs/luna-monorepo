<script lang="ts" module>
  /** F1: exactly the shortcuts that work on this till (POS-FR-57). */
  export const POS_SHORTCUTS: readonly { keys: string[]; action: string }[] = [
    { keys: ['F2'], action: 'Search the menu' },
    { keys: ['Enter'], action: 'In search: add the first match' },
    { keys: ['F3'], action: 'Next tab' },
    { keys: ['Shift', 'F3'], action: 'Previous tab' },
    { keys: ['↑', '↓', '←', '→'], action: 'Move between items and bill lines' },
    { keys: ['+', '−'], action: 'On a bill line: change the quantity' },
    { keys: ['Delete'], action: 'On a bill line: remove it (undo for 5 s)' },
    { keys: ['F4'], action: 'Park this sale' },
    { keys: ['F6'], action: 'Parked sales' },
    { keys: ['F8'], action: 'Take payment for the last unpaid order' },
    { keys: ['F9'], action: 'Discount' },
    { keys: ['F10'], action: 'Charge' },
    { keys: ['Esc'], action: 'Close a dialog or clear the search' },
  ];
</script>

<script lang="ts">
  import { Dialog, Kbd } from '@ocopus/ui';

  let { open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void } = $props();
</script>

<Dialog.Root {open} {onOpenChange}>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Keyboard shortcuts</Dialog.Title>
      <Dialog.Description>
        F-keys work anywhere on the till, even while typing. A barcode scanner works whenever the
        cursor isn't in a text field.
      </Dialog.Description>
    </Dialog.Header>
    <dl class="flex flex-col divide-y border-y">
      {#each POS_SHORTCUTS as s (s.action)}
        <div class="flex items-center justify-between gap-4 py-2.5">
          <dt class="text-sm text-foreground">{s.action}</dt>
          <dd class="flex shrink-0 gap-1">
            {#each s.keys as k (k)}<Kbd>{k}</Kbd>{/each}
          </dd>
        </div>
      {/each}
    </dl>
  </Dialog.Content>
</Dialog.Root>
