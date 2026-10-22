<script lang="ts">
  import { deliverySpotTitle, trackerWindow } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, cn } from '@ocopus/ui';
  import { onlineStore } from './context.svelte';

  /**
   * "Deliver to" (plan §4.4, §6.1) under the order-type switch while the
   * guest orders delivery: where it goes and, once checked, when it should
   * arrive, or that we don't deliver there. One tap opens the address sheet.
   * No address yet: "Add your address" (the menu stays browsable).
   */
  let { class: className = '' }: { class?: string } = $props();

  const store = onlineStore();
  const { delivery } = store;
  const zone = $derived(store.config.business.timezone);
  const spot = $derived(delivery.spot);
  const check = $derived(delivery.check);
  const detail = $derived.by(() => {
    if (!spot) return m.store_dlv_chip_add_help();
    if (delivery.checkStatus === 'loading' && !check) return m.store_dlv_checking();
    if (!check) return [spot.line2, spot.city].filter(Boolean).join(', ');
    if (!check.serviceable) {
      return check.reason === 'DELIVERY_CLOSED' ? m.store_dlv_closed() : m.store_dlv_out_of_area();
    }
    return check.eta ? m.store_dlv_arrives({ window: trackerWindow(check.eta, zone) }) : m.store_dlv_we_deliver();
  });
  const refused = $derived(!!check && !check.serviceable);
</script>

<Button
  variant="outline"
  class={cn(
    'h-auto min-h-14 w-full justify-start gap-3 rounded-2xl px-4 py-2.5 text-left',
    !spot && 'border-dashed',
    className,
  )}
  onclick={() => (delivery.sheetOpen = true)}
  aria-haspopup="dialog"
  data-testid="deliver-to"
>
  <span
    class={cn(
      'flex size-9 shrink-0 items-center justify-center rounded-full',
      refused ? 'bg-warning-soft text-warning-soft-foreground' : 'bg-primary/10 text-primary',
    )}
  >
    <Icon name={refused ? 'warning' : 'map-point'} variant="duotone" size={20} />
  </span>
  <span class="flex min-w-0 flex-1 flex-col">
    <span class="text-xs font-normal text-muted-foreground">{m.store_dlv_chip_label()}</span>
    <span class="truncate font-semibold">{spot ? deliverySpotTitle(spot) : m.store_dlv_chip_add()}</span>
    <span class={cn('truncate text-sm font-normal', refused ? 'text-warning-soft-foreground' : 'text-muted-foreground')}>
      {detail}
    </span>
  </span>
  <span class="shrink-0 text-sm font-medium text-primary">{spot ? m.store_dlv_change() : ''}</span>
  <Icon name="chevron-right" size={20} class="shrink-0 text-muted-foreground" />
</Button>
