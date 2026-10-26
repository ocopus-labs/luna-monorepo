<script lang="ts">
  import { fetchCreditCheck, minorFromApi, receivableKeys, toApiAmount } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Button, Icon, Skeleton, Spinner } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { money } from '$lib/pos/money';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * "On account" in the till's payment panels (RX-31): what is still due goes
   * on the attached customer's account (a credit sale). The server says
   * whether it fits under their credit limit; a manager also sees the room
   * left, STAFF only whether it fits. The server checks the limit again under
   * the customer's lock when the payment is recorded. Online only: offline
   * this only says so, calmly, and nothing can be put on account.
   */
  interface Props {
    businessId: string;
    currency: string;
    /** The attached customer, or null (the button asks for one). */
    customer: { id: string; name: string } | null;
    /** What is still due on the bill, minor units. */
    dueMinor: bigint;
    offline: boolean;
    busy?: boolean;
    disabled?: boolean;
    error?: string | null;
    onPut: (amountMinor: bigint) => void;
  }
  let {
    businessId,
    currency,
    customer,
    dueMinor,
    offline,
    busy = false,
    disabled = false,
    error = null,
    onPut,
  }: Props = $props();

  const client = browserStaffClient();
  const amount = $derived(toApiAmount(dueMinor > 0n ? dueMinor : 0n, currency));
  const check = createQuery(() => ({
    queryKey: receivableKeys.creditCheck(businessId, customer?.id ?? '', String(amount)),
    queryFn: () => fetchCreditCheck(client, businessId, customer!.id, amount),
    enabled: !!customer && !offline && dueMinor > 0n,
    staleTime: 10_000,
  }));
  const fmt = (minor: bigint) => money(minor, currency);
  const can = $derived(!!check.data?.enabled && !!check.data?.fits);
</script>

<div class="flex flex-col gap-2" data-on-account>
  {#if offline}
    <p
      class="flex items-start gap-2 text-sm text-muted-foreground"
      role="status"
      data-on-account-offline
    >
      <Icon name="wifi-off" size={20} class="mt-px shrink-0" />{m.pay_on_account_offline()}
    </p>
  {:else if !customer}
    <p class="flex items-start gap-2 text-sm text-muted-foreground" data-on-account-no-customer>
      <Icon name="customer" size={20} class="mt-px shrink-0" />{m.pay_on_account_needs_customer()}
    </p>
  {:else if check.isPending && dueMinor > 0n}
    <Skeleton class="h-12 w-56" />
  {:else if check.data && !check.data.enabled}
    <p class="text-sm text-muted-foreground" data-on-account-off>{m.pay_on_account_off()}</p>
  {:else if check.data}
    <div class="flex flex-col gap-2 border-y py-3">
      <p class="flex items-baseline justify-between gap-3 text-sm">
        <span class="text-muted-foreground">{m.pay_on_account_for({ name: customer.name })}</span>
        {#if check.data.available !== null}
          <span class="text-foreground tabular-nums" data-on-account-available
            >{m.pay_on_account_available({
              amount: fmt(minorFromApi(check.data.available, currency)),
            })}</span
          >
        {:else}
          <span class={check.data.fits ? 'text-muted-foreground' : 'text-warning'}
            >{check.data.fits ? m.pay_on_account_fits() : m.pay_on_account_over()}</span
          >
        {/if}
      </p>
      {#if !check.data.fits && check.data.available !== null}
        <Alert tone="warning" role="status">{m.pay_on_account_over()}</Alert>
      {/if}
      <Button
        variant="outline"
        size="touch"
        class="self-start"
        disabled={!can || busy || disabled || dueMinor <= 0n}
        aria-busy={busy}
        onclick={() => onPut(dueMinor)}
        data-on-account-put
      >
        {#if busy}<Spinner class="size-4" label="" />{:else}<Icon
            name="payments"
            size={20}
          />{/if}{m.pay_on_account_button({ amount: fmt(dueMinor) })}
      </Button>
    </div>
  {/if}
  {#if error}<Alert tone="destructive" role="alert">{error}</Alert>{/if}
</div>
