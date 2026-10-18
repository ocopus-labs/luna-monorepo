<script lang="ts">
  import { callNumber, formatDateTime, type PosKot } from '@ocopus/client-core';
  import { ORDER_TYPE_LABELS } from './access';

  /**
   * The kitchen ticket as the server returned it (POS-FR-52): never the
   * client cart. Kept off screen; `printElement` sends it to the printer.
   */
  let {
    kot,
    timezone,
    ref = $bindable(null),
  }: { kot: PosKot | null; timezone: string; ref?: HTMLElement | null } = $props();
</script>

<div
  bind:this={ref}
  aria-hidden="true"
  class="pointer-events-none fixed top-0 left-[-200vw] w-[72mm] bg-background p-2 text-foreground"
>
  {#if kot}
    <!-- The printed KOT stays English until i18n PR 3 (KOT language per station). -->
    <!-- i18n-ignore-start -->
    <article class="flex flex-col gap-2 font-mono text-sm">
      <header class="flex flex-col gap-0.5 border-b border-dashed pb-2">
        {#if kot.appHeader}
          <!-- AG-03: the app and its order id, so the bag matches the rider's phone. -->
          <p class="border-y-2 border-foreground py-1 text-center text-lg font-bold tracking-wide">
            {kot.appHeader}
          </p>
        {/if}
        <p class="text-base font-bold">
          <!-- OFF-04: offline, a VOID slip, and the till's call label until the server numbers it. -->
          {kot.kind === 'void'
            ? '*** VOID *** Stop: do not make'
            : kot.isReprint
              ? 'KOT · REPRINT'
              : 'KOT'}
          · Order {kot.callLabel || callNumber(kot)}
        </p>
        <p class="text-xs">{kot.orderNumber}</p>
        <p>
          {ORDER_TYPE_LABELS[kot.orderType as keyof typeof ORDER_TYPE_LABELS] ??
            kot.orderType}{kot.tableNumber ? ` · Table ${kot.tableNumber}` : ''}
        </p>
        <p>
          {formatDateTime(kot.printedAt, { timeZone: timezone })}{kot.staffName
            ? ` · ${kot.staffName}`
            : ''}
        </p>
      </header>
      <ul class="flex flex-col gap-1.5">
        {#each kot.items as item, i (i)}
          <li>
            <p class="font-bold">{item.quantity} × {item.name}</p>
            {#each item.details as d (d)}<p class="pl-4">- {d}</p>{/each}
            {#if item.note}<p class="pl-4">Note: {item.note}</p>{/if}
          </li>
        {/each}
      </ul>
    </article>
    <!-- i18n-ignore-end -->
  {/if}
</div>
