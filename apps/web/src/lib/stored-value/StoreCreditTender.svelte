<script lang="ts">
  import { fetchWallet, minorFromApi, storedValueKeys } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Button, Icon, IconButton, Skeleton, Spinner } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { money } from '$lib/pos/money';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * "Store credit" in the till's payment panels (RX-48): the bill's customer's
   * wallet balance, and "Use" takes up to what is still due. Shown only when
   * the bill has a customer with a balance, online (stored value lives on the
   * server; the voucher tender says so calmly while offline). The server
   * checks the balance again under the wallet's lock when the payment is
   * recorded, and never lets it go below zero.
   */
  interface Props {
    businessId: string;
    currency: string;
    customer: { id: string; name: string } | null;
    /** What is still due on the bill, minor units. */
    dueMinor: bigint;
    offline: boolean;
    /** Counter sale: what the wallet pays so far (sent with the sale). */
    applied?: bigint | null;
    busy?: boolean;
    disabled?: boolean;
    error?: string | null;
    onApply: (spend: { amountMinor: bigint; balanceMinor: bigint }) => void;
    onRemove?: () => void;
  }
  let {
    businessId,
    currency,
    customer,
    dueMinor,
    offline,
    applied = null,
    busy = false,
    disabled = false,
    error = null,
    onApply,
    onRemove,
  }: Props = $props();

  const client = browserStaffClient();
  const wallet = createQuery(() => ({
    queryKey: storedValueKeys.wallet(businessId, customer?.id ?? ''),
    queryFn: () => fetchWallet(client, businessId, customer!.id),
    enabled: !!customer && !offline,
    staleTime: 10_000,
  }));
  const fmt = (minor: bigint) => money(minor, currency);
  const balanceMinor = $derived(
    wallet.data && wallet.data.currency === currency
      ? minorFromApi(wallet.data.balance, currency)
      : 0n,
  );
  const useMinor = $derived(balanceMinor < dueMinor ? balanceMinor : dueMinor);
</script>

{#if !offline && customer}
  <div class="flex flex-col gap-2" data-store-credit>
    {#if applied !== null && applied > 0n}
      <div
        class="flex min-h-12 items-center justify-between gap-3 border-y py-2"
        data-store-credit-applied
      >
        <span class="flex min-w-0 items-center gap-2 text-sm">
          <Icon name="payments" size={20} class="text-muted-foreground" />
          <span class="truncate text-foreground">{m.pay_sv_wallet_applied()}</span>
        </span>
        <span class="flex items-center gap-1">
          <span class="font-semibold text-foreground tabular-nums">−{fmt(applied)}</span>
          {#if onRemove}
            <IconButton
              label={m.pay_sv_remove()}
              icon="close"
              size="touch"
              disabled={busy || disabled}
              onclick={onRemove}
            />
          {/if}
        </span>
      </div>
    {:else if wallet.isPending}
      <Skeleton class="h-12 w-56" />
    {:else if balanceMinor > 0n}
      <div class="flex flex-wrap items-center justify-between gap-3 border-y py-2">
        <span class="text-sm text-muted-foreground tabular-nums" data-store-credit-balance
          >{m.pay_sv_wallet_has({ name: customer.name, amount: fmt(balanceMinor) })}</span
        >
        <Button
          variant="outline"
          size="touch"
          disabled={busy || disabled || useMinor <= 0n}
          aria-busy={busy}
          onclick={() => onApply({ amountMinor: useMinor, balanceMinor })}
          data-store-credit-use
        >
          {#if busy}<Spinner class="size-4" label="" />{:else}<Icon
              name="payments"
              size={20}
            />{/if}{m.pay_sv_wallet_use({ amount: fmt(useMinor) })}
        </Button>
      </div>
    {/if}
    {#if error}<Alert tone="destructive" role="alert">{error}</Alert>{/if}
  </div>
{/if}
