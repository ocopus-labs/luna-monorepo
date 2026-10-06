<script lang="ts" module>
  /** F1: exactly the shortcuts that work on this till (POS-FR-57). */
  export const POS_SHORTCUTS: readonly { keys: string[]; action: string }[] = [
    { keys: ['F1'], action: 'These shortcuts (also ?)' },
    { keys: ['F2'], action: 'Search the menu; Enter adds the first match' },
    { keys: ['F3'], action: 'Next section (Shift+F3: previous)' },
    { keys: ['3', '*'], action: 'Add 3 of the next item you tap, search or scan' },
    { keys: ['↑', '↓'], action: 'On the order: move between lines' },
    { keys: ['+', '−'], action: 'On a line: change the quantity' },
    { keys: ['Delete'], action: 'On a line: remove it (undo for 5 s)' },
    { keys: ['Enter'], action: 'On a selected line: change its choices' },
    { keys: ['F4'], action: 'Tables' },
    { keys: ['F6'], action: 'Open orders' },
    { keys: ['F7'], action: 'Charge (dine-in, when F10 sends to the kitchen)' },
    { keys: ['F8'], action: 'Take payment for the last unpaid order' },
    { keys: ['F9'], action: 'Discount' },
    { keys: ['F10'], action: 'Send to kitchen (dine-in) or Charge (takeaway)' },
    { keys: ['1–9'], action: 'In choices: pick an option of the focused group' },
    { keys: ['0–9', '⌫'], action: 'In payment: type the cash received' },
    { keys: ['Alt', '1–5'], action: 'In payment: choose a payment method' },
    { keys: ['Enter'], action: 'In payment: record it (nothing typed = exact cash)' },
    { keys: ['Esc'], action: 'Close the top panel (never leaves the till)' },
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
