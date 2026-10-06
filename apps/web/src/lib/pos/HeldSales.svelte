<script lang="ts">
  import { formatTime, type HeldSale } from '@ocopus/client-core';
  import { Button, Dialog, Field, Input, Sheet } from '@ocopus/ui';
  import { ORDER_TYPE_LABELS } from './access';

  /**
   * Parking a sale and the list of parked sales. Parked sales live on this
   * till only (there is no server-side held order yet); resuming one checks
   * it against the current menu, and an open sale is parked in its place so
   * nothing is lost.
   */
  interface Props {
    holdOpen: boolean;
    listOpen: boolean;
    defaultLabel: string;
    held: readonly HeldSale[];
    timezone: string;
    onHold: (label: string) => void;
    onResume: (id: string) => void;
    onDiscard: (id: string) => void;
    onHoldOpenChange: (open: boolean) => void;
    onListOpenChange: (open: boolean) => void;
  }

  let {
    holdOpen,
    listOpen,
    defaultLabel,
    held,
    timezone,
    onHold,
    onResume,
    onDiscard,
    onHoldOpenChange,
    onListOpenChange,
  }: Props = $props();

  let label = $derived(defaultLabel);
  let confirmDiscard = $state<string | null>(null);
  const items = (s: HeldSale) => s.cart.lines.reduce((n, l) => n + l.quantity, 0);
</script>

<Dialog.Root open={holdOpen} onOpenChange={onHoldOpenChange}>
  <Dialog.Content class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title>Park this sale</Dialog.Title>
      <Dialog.Description
        >It waits on this till until you resume it. Nothing is sent to the kitchen.</Dialog.Description
      >
    </Dialog.Header>
    <form
      class="flex flex-col gap-5"
      onsubmit={(e) => {
        e.preventDefault();
        onHold(label.trim() || defaultLabel);
      }}
    >
      <Field.Root>
        <Field.Label>Name it</Field.Label>
        <Input bind:value={label} maxlength={60} autocomplete="off" class="h-12 text-base" />
        <Field.Description>A table, a name, or what they ordered.</Field.Description>
      </Field.Root>
      <Dialog.Footer>
        <Button type="submit" size="touch">Park sale</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

<Sheet.Root open={listOpen} onOpenChange={onListOpenChange}>
  <Sheet.Content side="right" class="w-[min(26rem,100%-2rem)]">
    <Sheet.Header class="pr-12">
      <Sheet.Title>Parked sales</Sheet.Title>
      <Sheet.Description>On this till. Each is kept for a day.</Sheet.Description>
    </Sheet.Header>
    {#if held.length === 0}
      <p class="text-sm text-muted-foreground">Nothing parked.</p>
    {:else}
      <ul class="-mx-1 flex flex-col divide-y border-y">
        {#each held as sale (sale.id)}
          <li class="flex items-center gap-3 px-1 py-3">
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium text-foreground">{sale.label}</p>
              <p class="text-xs text-muted-foreground">
                {ORDER_TYPE_LABELS[sale.cart.orderType]} · {items(sale)}
                {items(sale) === 1 ? 'item' : 'items'} · parked {formatTime(new Date(sale.heldAt), {
                  timeZone: timezone,
                })}
              </p>
            </div>
            {#if confirmDiscard === sale.id}
              <Button variant="ghost" size="sm" onclick={() => (confirmDiscard = null)}>Keep</Button
              >
              <Button
                variant="destructive"
                size="sm"
                onclick={() => {
                  onDiscard(sale.id);
                  confirmDiscard = null;
                }}>Discard</Button
              >
            {:else}
              <Button
                variant="ghost"
                size="sm"
                aria-label="Discard {sale.label}"
                onclick={() => (confirmDiscard = sale.id)}
              >
                Discard
              </Button>
              <Button size="sm" aria-label="Resume {sale.label}" onclick={() => onResume(sale.id)}
                >Resume</Button
              >
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </Sheet.Content>
</Sheet.Root>
