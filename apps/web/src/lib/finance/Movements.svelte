<script lang="ts">
  import type { DrawerMovement } from '@ocopus/client-core';
  import { Button } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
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
  let { movements, currency, timezone, tenant, caption }: Props = $props();

  const LIMIT = 12;
  let all = $state(false);
  const shown = $derived(all ? movements : movements.slice(0, LIMIT));
</script>

{#if movements.length === 0}
  <p class="border-y py-4 text-[0.875rem] text-muted-foreground">
    {m.finance_movements_empty()}
  </p>
{:else}
  <table class="w-full border-collapse text-[0.875rem] tabular-nums">
    <caption class="sr-only">{caption ?? m.finance_movements_caption()}</caption>
    <thead>
      <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
        <th scope="col" class="py-2 pr-3 font-medium">{m.finance_col_time()}</th>
        <th scope="col" class="py-2 pr-3 font-medium">{m.finance_col_type()}</th>
        <th scope="col" class="py-2 pr-3 font-medium">{m.finance_col_order()}</th>
        <th scope="col" class="py-2 pr-3 font-medium max-sm:hidden">{m.finance_col_by()}</th>
        <th scope="col" class="py-2 text-right font-medium">{m.finance_col_amount()}</th>
      </tr>
    </thead>
    <tbody class="divide-y">
      {#each shown as mv (mv.id + mv.performedAt)}
        <tr>
          <td class="py-1 pr-3 text-muted-foreground">{clock(mv.performedAt, timezone)}</td>
          <td class="py-1 pr-3 text-foreground">{MOVEMENT_LABELS[mv.kind]?.() ?? mv.kind}</td>
          <td class="py-1 pr-3">
            {#if mv.orderId && mv.orderNumber}
              <Button
                variant="link"
                href="{tenant}/orders/{mv.orderId}"
                class="min-h-11 px-0 font-medium">#{mv.orderNumber}</Button
              >
            {:else}<span class="text-muted-foreground">—</span>{/if}
          </td>
          <td class="py-1 pr-3 text-muted-foreground max-sm:hidden"
            >{mv.performedBy?.name ?? '—'}</td
          >
          <td class="py-1 text-right font-medium text-foreground">{signed(mv.amount, currency)}</td>
        </tr>
      {/each}
    </tbody>
  </table>
  {#if movements.length > LIMIT}
    <Button variant="ghost" class="self-start" onclick={() => (all = !all)}>
      {all ? m.finance_show_fewer() : m.finance_show_all({ count: movements.length })}
    </Button>
  {/if}
{/if}
