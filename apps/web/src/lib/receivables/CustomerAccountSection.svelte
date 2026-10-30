<script lang="ts">
  import {
    fetchCustomerReceivable,
    formatMoney,
    receivableKeys,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Icon, Section, Skeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { absMoney, isNegative } from '$lib/inventory/payables';

  /**
   * The customer profile's "Account" section (RX-31): what they owe on
   * account and their credit limit, with a link to their account (credit
   * terms, open bills, statement, receive payment). Rendered only for
   * MANAGER+ (money); the figures are the server's.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    customerId: string;
    currency: string;
    tenant: string;
  }
  let { client, businessId, customerId, currency, tenant }: Props = $props();

  const q = createQuery(() => ({
    queryKey: receivableKeys.customer(businessId, customerId),
    queryFn: () => fetchCustomerReceivable(client, businessId, customerId),
    enabled: !!customerId,
  }));
  const r = $derived(q.data?.receivable ?? null);
  const money = (v: string) => formatMoney(v, r?.currency ?? currency);
</script>

<div data-customer-account>
  <Section level={3} title={m.cust_account_heading()} class="gap-2 px-6 py-5">
    {#snippet actions()}
      <Button
        variant="link"
        size="sm"
        href={`${tenant}/receivables/${customerId}`}
        class="h-auto min-h-11 p-0"
        >{m.finance_recv_open_account()}<Icon name="chevron-right" size={16} /></Button
      >
    {/snippet}
    {#if q.isPending}
      <Skeleton class="h-5 w-48" />
    {:else if r}
      {#if r.creditLimit === null && r.balance === '0.00'}
        <p class="text-sm text-muted-foreground">{m.cust_account_no_credit()}</p>
      {:else}
        <p class="text-[0.9375rem] text-foreground tabular-nums">
          {isNegative(r.balance)
            ? m.finance_recv_credit_of({ amount: money(absMoney(r.balance)) })
            : m.cust_account_owes({ amount: money(r.balance) })}
        </p>
        <p class="text-sm text-muted-foreground tabular-nums">
          {r.creditLimit === null
            ? m.finance_recv_no_credit()
            : m.cust_account_limit({ amount: money(r.creditLimit) })}
        </p>
      {/if}
    {/if}
  </Section>
</div>
