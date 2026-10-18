<script lang="ts">
  import { setFeature, toPresentedError } from '@ocopus/client-core';
  import { Button, Icon, toast } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { browserStaffClient } from '$lib/session/staff';
  import type { OrdersAccess } from './access';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The way to the kitchen display from Orders. When it's on, a link to the
   * screen. When it's off, owners get a quiet "Turn on" (the business
   * features endpoint, the same one Settings uses) and managers are told who
   * can; STAFF see nothing, as in the nav.
   */
  interface Props {
    kitchen: NonNullable<OrdersAccess['kitchen']>;
    businessId: string;
    tenant: string;
  }
  let { kitchen, businessId, tenant }: Props = $props();
  let busy = $state(false);

  async function turnOn() {
    busy = true;
    try {
      await setFeature(browserStaffClient(), businessId, 'kds', true);
      toast.success(m.orders_kds_turned_on(), {
        description: m.orders_kds_turned_on_body(),
      });
      await invalidateAll();
    } catch (e) {
      toast.error(m.orders_kds_turn_on_failed(), {
        description: toPresentedError(e).message,
      });
    } finally {
      busy = false;
    }
  }
</script>

{#if kitchen.state === 'on'}
  <Button variant="outline" href="{tenant}/kitchen-display/orders"
    ><Icon name="kitchen" />{m.orders_kds_link()}</Button
  >
{:else}
  <span class="inline-flex h-11 items-center gap-2 text-[0.8125rem] text-muted-foreground">
    <Icon name="kitchen" class="size-4" />
    {#if kitchen.state === 'plan'}
      {m.orders_kds_not_on_plan()}
      <a
        href="/dashboard/billing"
        class="font-medium text-primary underline-offset-4 hover:underline"
        >{m.orders_kds_see_plans()}</a
      >
    {:else if kitchen.state === 'off-can-enable'}
      {m.orders_kds_off()}
      <Button
        variant="link"
        size="sm"
        class="h-auto px-0"
        disabled={busy}
        aria-busy={busy}
        onclick={turnOn}
      >
        {busy ? m.orders_kds_turning_on() : m.orders_kds_turn_on()}
      </Button>
    {:else}
      {m.orders_kds_off_owner()}
    {/if}
  </span>
{/if}
