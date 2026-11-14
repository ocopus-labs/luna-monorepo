<script lang="ts">
  import { callNumber, formatDateTime, kotPrintedName, type PosKot } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { orderTypeLabel } from '$lib/i18n/labels';

  /**
   * The kitchen ticket as the server returned it (POS-FR-52): never the
   * client cart. Kept off screen; `printElement` sends it to the printer.
   *
   * i18n PR 3: the browser fallback prints from this device, so it is in this
   * device's language (decision: KOT = the device's language), with the
   * menu's name in that language when it has one. Numbers stay 0–9.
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
    <!-- Sans, not mono: --font-sans carries the bundled Noto Sans Devanagari. -->
    <article class="flex flex-col gap-2 text-sm tabular-nums">
      <header class="flex flex-col gap-0.5 border-b border-dashed pb-2">
        {#if kot.appHeader}
          <!-- AG-03: the app and its order id, so the bag matches the rider's phone. -->
          <p class="border-y-2 border-foreground py-1 text-center text-lg font-bold">
            {kot.appHeader}
          </p>
        {/if}
        <!-- OFF-04: a VOID slip for lines the kitchen already had. One line per
             message, as on the native ticket: never joined fragments. -->
        {#if kot.kind === 'void'}
          <p class="text-lg font-bold">{m.print_kot_void()}</p>
          <p class="font-bold">{m.print_kot_void_stop()}</p>
        {:else}
          <!-- CQ-2: a later round's ticket says so ("KOT - Round 2"). -->
          <p class="font-bold">
            {kot.isReprint
              ? m.print_kot_reprint()
              : kot.round > 1
                ? m.print_kot_round({ round: String(kot.round) })
                : m.print_kot_title()}
          </p>
        {/if}
        <!-- OFF-04: offline, the till's call label until the server numbers it. -->
        <p class="text-base font-bold">
          {m.print_kot_order({ number: kot.callLabel || callNumber(kot) })}
        </p>
        <p class="text-xs">{kot.orderNumber}</p>
        <p>
          {kot.tableNumber
            ? m.print_kot_order_table({
                type: orderTypeLabel(kot.orderType),
                table: kot.tableNumber,
              })
            : orderTypeLabel(kot.orderType)}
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
            <p class="font-bold">{item.quantity} × {kotPrintedName(item, i18n.locale)}</p>
            {#each item.details as d (d)}<p class="pl-4">- {d}</p>{/each}
            {#if item.note}<p class="pl-4">{m.print_kot_note({ note: item.note })}</p>{/if}
          </li>
        {/each}
      </ul>
    </article>
  {/if}
</div>
