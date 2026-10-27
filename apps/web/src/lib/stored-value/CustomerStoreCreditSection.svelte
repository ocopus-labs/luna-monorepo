<script lang="ts">
  import {
    fetchWallet,
    fetchWalletStatement,
    formatDateTime,
    formatMoney,
    invalidateStoredValue,
    storedValueKeys,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, Icon, Skeleton, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { offlineState } from '$lib/offline/status.svelte';
  import TopUpDialog from './TopUpDialog.svelte';
  import { walletEntryLabel } from './format';

  /**
   * The customer profile's "Store credit" section (RX-48): their wallet
   * balance (STAFF too: they spend it at the till), Top up (money in at the
   * counter) and, for MANAGER+ and the accountant, the last statement lines.
   * Figures are the server's. Online only for the top-up.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    customerId: string;
    customerName: string;
    currency: string;
    timezone: string;
    canTopUp: boolean;
    canStatement: boolean;
  }
  let {
    client,
    businessId,
    customerId,
    customerName,
    currency,
    timezone,
    canTopUp,
    canStatement,
  }: Props = $props();

  const queryClient = useQueryClient();
  const wallet = createQuery(() => ({
    queryKey: storedValueKeys.wallet(businessId, customerId),
    queryFn: () => fetchWallet(client, businessId, customerId),
    enabled: !!customerId,
  }));
  const statement = createQuery(() => ({
    queryKey: storedValueKeys.statement(businessId, customerId),
    queryFn: () => fetchWalletStatement(client, businessId, customerId, { limit: 5 }),
    enabled: !!customerId && canStatement && !!wallet.data?.exists,
  }));
  let topUpOpen = $state(false);
  const money = (v: string) => formatMoney(v, wallet.data?.currency ?? currency);
  const signed = (v: string) => (v.startsWith('-') ? `−${money(v.slice(1))}` : `+${money(v)}`);
</script>

<section
  class="flex flex-col gap-2 px-6 py-5"
  aria-labelledby="cus-store-credit-h"
  data-customer-store-credit
>
  <div class="flex items-baseline justify-between gap-3">
    <h3 id="cus-store-credit-h" class="text-sm font-semibold text-foreground">
      {m.finance_sv_customer_heading()}
    </h3>
    {#if canTopUp && !offlineState.active}
      <Button
        variant="link"
        size="sm"
        class="h-auto p-0"
        onclick={() => (topUpOpen = true)}
        data-wallet-top-up-open><Icon name="plus" size={16} />{m.finance_sv_topup_button()}</Button
      >
    {/if}
  </div>
  {#if wallet.isPending}
    <Skeleton class="h-5 w-40" />
  {:else if wallet.data}
    <p class="text-[0.9375rem] text-foreground tabular-nums" data-customer-wallet-balance>
      {wallet.data.exists
        ? m.finance_sv_customer_balance({ amount: money(wallet.data.balance) })
        : m.finance_sv_customer_none()}
    </p>
    {#if canStatement && statement.data && statement.data.entries.length > 0}
      <ul class="divide-y border-y text-sm" aria-label={m.finance_sv_customer_statement()}>
        {#each statement.data.entries as e (e.id)}
          <li class="flex items-baseline justify-between gap-3 py-2">
            <span class="flex min-w-0 flex-col">
              <span class="truncate text-foreground"
                >{walletEntryLabel(e.kind)}{e.invoiceNumber || e.orderNumber
                  ? ` · ${e.invoiceNumber ?? e.orderNumber}`
                  : ''}</span
              >
              <span class="text-xs text-muted-foreground"
                >{formatDateTime(e.createdAt, { timeZone: timezone })}</span
              >
            </span>
            <span class="shrink-0 tabular-nums">{signed(e.amount)}</span>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>

{#if canTopUp}
  <TopUpDialog
    bind:open={topUpOpen}
    {client}
    {businessId}
    {customerId}
    {customerName}
    {currency}
    onDone={(r) => {
      toast.success(m.finance_sv_topup_done({ amount: money(r.wallet.balance) }));
      void invalidateStoredValue(queryClient, businessId);
    }}
  />
{/if}
