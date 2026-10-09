<script lang="ts">
  import { setFeature, toPresentedError } from '@ocopus/client-core';
  import { Button, Icon, toast } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { browserStaffClient } from '$lib/session/staff';
  import type { OrdersAccess } from './access';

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
      toast.success('Kitchen display is on', {
        description: 'Open it on the kitchen screen from the menu.',
      });
      await invalidateAll();
    } catch (e) {
      toast.error("Couldn't turn on the kitchen display", {
        description: toPresentedError(e).message,
      });
    } finally {
      busy = false;
    }
  }
</script>

{#if kitchen.state === 'on'}
  <Button variant="outline" href="{tenant}/kitchen-display/orders"
    ><Icon name="kitchen" />Kitchen display</Button
  >
{:else}
  <span class="inline-flex h-11 items-center gap-2 text-[0.8125rem] text-muted-foreground">
    <Icon name="kitchen" class="size-4" />
    {#if kitchen.state === 'plan'}
      Kitchen display isn't on your plan ·
      <a
        href="/dashboard/billing"
        class="font-medium text-primary underline-offset-4 hover:underline">See plans</a
      >
    {:else if kitchen.state === 'off-can-enable'}
      Kitchen display is off ·
      <Button
        variant="link"
        size="sm"
        class="h-auto px-0"
        disabled={busy}
        aria-busy={busy}
        onclick={turnOn}
      >
        {busy ? 'Turning on…' : 'Turn on'}
      </Button>
    {:else}
      Kitchen display is off · an owner can turn it on
    {/if}
  </span>
{/if}
