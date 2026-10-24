<script lang="ts" module>
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * F1: exactly the shortcuts that work on this till (POS-FR-57). `action`
   * is a message, read when the dialog renders (UI language).
   */
  export const POS_SHORTCUTS: readonly { keys: string[]; action: () => string }[] = [
    { keys: ['F1'], action: m.pos_shortcut_f1 },
    { keys: ['F2'], action: () => m.pos_shortcut_f2({ vertical: businessVertical() }) },
    { keys: ['F3'], action: m.pos_shortcut_f3 },
    { keys: ['3', '*'], action: m.pos_shortcut_qty },
    { keys: ['↑', '↓'], action: m.pos_shortcut_lines },
    { keys: ['+', '−'], action: m.pos_shortcut_qty_change },
    { keys: ['Delete'], action: m.pos_shortcut_delete },
    { keys: ['Enter'], action: m.pos_shortcut_enter_line },
    { keys: ['F4'], action: m.pos_rail_tables },
    { keys: ['F6'], action: m.pos_rail_open_orders },
    { keys: ['F7'], action: m.pos_shortcut_charge_dine_in },
    { keys: ['F8'], action: m.pos_shortcut_f8 },
    { keys: ['F9'], action: m.pos_shortcut_discount },
    { keys: ['F10'], action: m.pos_shortcut_f10 },
    { keys: ['1–9'], action: m.pos_shortcut_choices },
    { keys: ['0–9', '⌫'], action: m.pos_shortcut_cash },
    { keys: ['Alt', '1–5'], action: m.pos_shortcut_method },
    { keys: ['Enter'], action: m.pos_shortcut_record },
    { keys: ['Esc'], action: m.pos_shortcut_esc },
  ];
</script>

<script lang="ts">
  import { Dialog, Kbd } from '@ocopus/ui';

  let { open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void } = $props();
</script>

<Dialog.Root {open} {onOpenChange}>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>{m.pos_shortcuts_title()}</Dialog.Title>
      <Dialog.Description>
        {m.pos_shortcuts_lead()}
      </Dialog.Description>
    </Dialog.Header>
    <dl class="flex flex-col divide-y border-y">
      {#each POS_SHORTCUTS as s (s.action)}
        <div class="flex items-center justify-between gap-4 py-2.5">
          <dt class="text-sm text-foreground">{s.action()}</dt>
          <dd class="flex shrink-0 gap-1">
            {#each s.keys as k (k)}<Kbd>{k}</Kbd>{/each}
          </dd>
        </div>
      {/each}
    </dl>
  </Dialog.Content>
</Dialog.Root>
