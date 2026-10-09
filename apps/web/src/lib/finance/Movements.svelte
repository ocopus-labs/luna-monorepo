<script lang="ts">
  import type { DrawerMovement } from '@ocopus/client-core';
  import { Button } from '@ocopus/ui';
  import { MOVEMENT_LABELS, clock, signed } from './format';

  /**
   * Cash movements of a session (finance-brief §5.2): Time · Type · Order ·
   * By · Amount (±), newest first, from the server's movement list.
   */
  interface Props {
    movements: readonly DrawerMovement[];
    currency: string;
    timezone: string;
    tenant: string;
    caption?: string;
  }
  let { movements, currency, timezone, tenant, caption = 'Movements' }: Props = $props();

  const LIMIT = 12;
  let all = $state(false);
  const shown = $derived(all ? movements : movements.slice(0, LIMIT));
</script>

{#if movements.length === 0}
  <p class="border-y py-4 text-[0.875rem] text-muted-foreground">
    No cash in or out yet. Cash sales and refunds show here as they happen.
  </p>
{:else}
  <table class="w-full border-collapse text-[0.875rem] tabular-nums">
    <caption class="sr-only">{caption}</caption>
    <thead>
      <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
        <th scope="col" class="py-2 pr-3 font-medium">Time</th>
        <th scope="col" class="py-2 pr-3 font-medium">Type</th>
        <th scope="col" class="py-2 pr-3 font-medium">Order</th>
        <th scope="col" class="py-2 pr-3 font-medium max-sm:hidden">By</th>
        <th scope="col" class="py-2 text-right font-medium">Amount</th>
      </tr>
    </thead>
    <tbody class="divide-y">
      {#each shown as m (m.id + m.performedAt)}
        <tr>
          <td class="py-1 pr-3 text-muted-foreground">{clock(m.performedAt, timezone)}</td>
          <td class="py-1 pr-3 text-foreground">{MOVEMENT_LABELS[m.kind] ?? m.kind}</td>
          <td class="py-1 pr-3">
            {#if m.orderId && m.orderNumber}
              <Button
                variant="link"
                href="{tenant}/orders/{m.orderId}"
                class="min-h-11 px-0 font-medium">#{m.orderNumber}</Button
              >
            {:else}<span class="text-muted-foreground">—</span>{/if}
          </td>
          <td class="py-1 pr-3 text-muted-foreground max-sm:hidden">{m.performedBy?.name ?? '—'}</td
          >
          <td class="py-1 text-right font-medium text-foreground">{signed(m.amount, currency)}</td>
        </tr>
      {/each}
    </tbody>
  </table>
  {#if movements.length > LIMIT}
    <Button variant="ghost" class="self-start" onclick={() => (all = !all)}>
      {all ? 'Show fewer' : `Show all ${movements.length}`}
    </Button>
  {/if}
{/if}
