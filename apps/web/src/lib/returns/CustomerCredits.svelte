<script lang="ts">
  import {
    fetchCustomerReturnCredits,
    minorFromApi,
    returnsKeys,
    type CustomerReturnCredit,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Icon, Skeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { money } from '$lib/pos/money';
  import { browserStaffClient } from '$lib/session/staff';
  import { shortCreditId } from './format';

  /**
   * CQ-14 (V-4): the exchange credits the bill's customer holds (returns from
   * their own bills with a balance left), listed on the pay screen so nobody
   * has to type the slip's number. "Use" applies one exactly as a scanned slip
   * would: up to what is still due, the rest stays on the credit, and the
   * server checks balance, expiry and customer again under the credit's lock.
   * Per-credit balances only; nothing is added up.
   */
  interface Props {
    businessId: string;
    customerId: string;
    currency: string;
    /** What is still due on the bill, minor units. */
    dueMinor: bigint;
    busy?: boolean;
    disabled?: boolean;
    onApply: (credit: { creditId: string; amountMinor: bigint; balanceMinor: bigint }) => void;
  }
  let {
    businessId,
    customerId,
    currency,
    dueMinor,
    busy = false,
    disabled = false,
    onApply,
  }: Props = $props();

  const client = browserStaffClient();
  const credits = createQuery(() => ({
    queryKey: returnsKeys.customerCredits(businessId, customerId),
    queryFn: () => fetchCustomerReturnCredits(client, businessId, { customerId }),
    staleTime: 0,
  }));
  // Only what this bill can take: usable, in its currency.
  const usable = $derived(
    (credits.data?.credits ?? []).filter((c) => c.usable && c.currency === currency),
  );
  const fmt = (minor: bigint) => money(minor, currency);
  const balanceOf = (c: CustomerReturnCredit) => minorFromApi(c.creditBalance, currency);
  const useOf = (c: CustomerReturnCredit) => {
    const b = balanceOf(c);
    return b < dueMinor ? b : dueMinor;
  };
</script>

{#if credits.isPending}
  <Skeleton class="h-12 w-64" />
{:else if usable.length > 0}
  <section class="flex flex-col" aria-label={m.pay_credit_customer_title()} data-customer-credits>
    <h3 class="text-sm font-medium text-foreground">{m.pay_credit_customer_title()}</h3>
    <ul class="flex flex-col divide-y border-y">
      {#each usable as c (c.creditId)}
        <li class="flex flex-wrap items-center justify-between gap-3 py-2" data-customer-credit>
          <span class="flex min-w-0 flex-col">
            <span class="text-sm text-foreground"
              >{m.pay_credit_balance({ number: shortCreditId(c.creditId) })}
              <span class="font-semibold tabular-nums">{fmt(balanceOf(c))}</span></span
            >
            <span class="truncate text-[0.8125rem] text-muted-foreground"
              >{m.pay_credit_customer_from({ bill: c.invoiceNumber ?? c.orderNumber })}</span
            >
          </span>
          <Button
            variant="outline"
            size="touch"
            disabled={busy || disabled || useOf(c) <= 0n}
            onclick={() =>
              onApply({ creditId: c.creditId, amountMinor: useOf(c), balanceMinor: balanceOf(c) })}
            data-customer-credit-use
          >
            <Icon name="refund" size={20} />{m.pay_credit_apply({ amount: fmt(useOf(c)) })}
          </Button>
        </li>
      {/each}
    </ul>
    {#if credits.data?.hasMore}
      <p class="pt-2 text-[0.8125rem] text-muted-foreground" data-customer-credits-more>
        {m.pay_credit_customer_more()}
      </p>
    {/if}
  </section>
{/if}
