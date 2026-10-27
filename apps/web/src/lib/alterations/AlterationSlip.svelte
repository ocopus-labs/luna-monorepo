<script lang="ts">
  import type { AlterationTicket } from '@ocopus/client-core';
  import Code128Bars from '$lib/pos/Code128Bars.svelte';
  import { slipData } from './print';

  /**
   * The browser-printed alteration slip (RX-49), when this device has no
   * receipt printer: the same two copies the ESC/POS slip prints (customer
   * copy, then the shop copy kept with the garment). Printed slips stay
   * English (decision D1).
   */
  let {
    ticket,
    businessName,
    ref = $bindable(null),
  }: { ticket: AlterationTicket; businessName: string; ref?: HTMLElement | null } = $props();

  const d = $derived(slipData(ticket, businessName));
</script>

<!-- i18n-ignore-start -->
<article
  bind:this={ref}
  class="mx-auto flex w-full max-w-[20rem] flex-col gap-4 text-sm text-foreground"
  data-alteration-slip
  aria-label="Alteration slip"
>
  {#each ['Customer copy', 'Shop copy - keep with garment'] as copy, i (copy)}
    <section
      class="flex flex-col gap-1.5"
      class:border-t={i > 0}
      class:border-dashed={i > 0}
      class:pt-4={i > 0}
    >
      <p class="text-center font-semibold">{d.businessName}</p>
      <p class="text-center text-xs tracking-wide">ALTERATION</p>
      <p class="text-center text-2xl font-bold tabular-nums">{d.ticketNumber}</p>
      <p class="text-center text-xs text-muted-foreground">{copy}</p>
      <dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt class="text-muted-foreground">Item</dt>
        <dd class="text-right">{d.itemName}</dd>
        {#if d.orderNumber}<dt class="text-muted-foreground">Bill</dt>
          <dd class="text-right tabular-nums">{d.orderNumber}</dd>{/if}
        <dt class="text-muted-foreground">Work</dt>
        <dd class="text-right">{d.work.join(', ')}</dd>
        {#if d.description}<dd class="col-span-2">{d.description}</dd>{/if}
        <dt class="font-semibold">Ready by</dt>
        <dd class="text-right font-semibold">{d.dueDate}</dd>
        {#if d.charge}<dt class="text-muted-foreground">Charge</dt>
          <dd class="text-right tabular-nums">{d.charge}</dd>{/if}
        {#if i > 0}
          {#if d.customerLabel}<dt class="text-muted-foreground">Customer</dt>
            <dd class="text-right">{d.customerLabel}</dd>{/if}
          {#if d.tailorName}<dt class="text-muted-foreground">Tailor</dt>
            <dd class="text-right">{d.tailorName}</dd>{/if}
          {#each d.measurements ?? [] as m (m.label)}
            <dt class="text-muted-foreground">{m.label}</dt>
            <dd class="text-right">{m.value}</dd>
          {/each}
          {#if d.notes}<dd class="col-span-2 whitespace-pre-line">{d.notes}</dd>{/if}
        {/if}
      </dl>
      {#if i === 0}
        <div class="mt-2 flex justify-center"><Code128Bars value={d.ticketNumber} /></div>
        <p class="text-center text-xs">Bring this slip to collect.</p>
      {/if}
    </section>
  {/each}
</article>
<!-- i18n-ignore-end -->
