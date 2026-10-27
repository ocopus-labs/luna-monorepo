<script lang="ts">
  import {
    fetchGiftVoucher,
    formatDateTime,
    formatMoney,
    invalidateStoredValue,
    replaceGiftVoucher,
    storedValueKeys,
    toPresentedError,
    voidGiftVoucher,
    type IssuedGiftVoucher,
    type PolicyClient,
    type VoidGiftVoucherInput,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    Field,
    Sheet,
    Skeleton,
    SegmentedControl,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import VoucherCodePanel from './VoucherCodePanel.svelte';
  import {
    fundingMethodLabel,
    voucherEntryLabel,
    voucherStatusLabel,
    voucherStatusTone,
    voucherValidUntil,
  } from './format';

  /**
   * One gift voucher (RX-48): value, balance, expiry and its history, with
   * Cancel (MANAGER+: the balance paid back in cash, card or UPI, or
   * forfeited) and Replace (a new code carries the balance; the old one
   * stops working). The code itself is never shown again here.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
    businessName: string;
    voucherId: string | null;
    timezone: string;
    canVoid: boolean;
    canReplace: boolean;
  }
  let {
    open = $bindable(false),
    client,
    businessId,
    businessName,
    voucherId,
    timezone,
    canVoid,
    canReplace,
  }: Props = $props();

  const queryClient = useQueryClient();
  const q = createQuery(() => ({
    queryKey: storedValueKeys.voucher(businessId, voucherId ?? ''),
    queryFn: () => fetchGiftVoucher(client, businessId, voucherId!),
    enabled: open && !!voucherId,
  }));
  const v = $derived(q.data ?? null);
  const money = (s: string) => formatMoney(s, v?.currency ?? 'INR');
  const active = $derived(v?.status === 'active' || v?.status === 'used');
  const hasBalance = $derived(!!v && Number(v.balance) > 0);

  type Mode = 'view' | 'void' | 'replace';
  let mode = $state<Mode>('view');
  let settlement = $state<VoidGiftVoucherInput['settlement']>('cash');
  let reason = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let replaced = $state.raw<IssuedGiftVoucher | null>(null);

  $effect(() => {
    if (open && voucherId) {
      mode = 'view';
      reason = '';
      error = null;
      replaced = null;
      settlement = 'cash';
    }
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!v || busy || reason.trim().length < 3) return;
    busy = true;
    error = null;
    try {
      if (mode === 'void') {
        await voidGiftVoucher(client, businessId, v.id, {
          settlement: hasBalance ? settlement : 'forfeit',
          reason: reason.trim(),
        });
        toast.success(m.finance_sv_void_done({ number: v.number }));
        mode = 'view';
      } else if (mode === 'replace') {
        replaced = await replaceGiftVoucher(client, businessId, v.id, reason.trim());
      }
      void invalidateStoredValue(queryClient, businessId);
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-md">
    {#if replaced}
      <Sheet.Header class="px-6 pt-6">
        <Sheet.Title>{m.finance_sv_replaced_title({ number: replaced.voucher.number })}</Sheet.Title
        >
      </Sheet.Header>
      <div class="px-6 py-5">
        {#if replaced.code}
          <VoucherCodePanel
            voucher={replaced.voucher}
            code={replaced.code}
            {businessName}
            {timezone}
          />
        {/if}
      </div>
    {:else if q.isPending || !v}
      <div class="flex flex-col gap-3 px-6 pt-6">
        <Skeleton class="h-7 w-40" /><Skeleton class="h-5 w-56" /><Skeleton class="h-5 w-48" />
      </div>
    {:else}
      <Sheet.Header class="px-6 pt-6">
        <Sheet.Title class="flex items-center gap-3">
          {v.number}
          <Badge tone={voucherStatusTone(v.status)}>{voucherStatusLabel(v.status)}</Badge>
        </Sheet.Title>
        <Sheet.Description>
          {m.finance_sv_detail_sold({
            amount: money(v.faceValue),
            date: formatDateTime(v.issuedAt, { timeZone: timezone }),
          })}{v.method ? ` · ${fundingMethodLabel(v.method)}` : ''}
        </Sheet.Description>
      </Sheet.Header>
      <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 px-6 py-5 text-sm">
        <dt class="text-muted-foreground">{m.finance_sv_col_balance()}</dt>
        <dd class="font-semibold tabular-nums" data-voucher-detail-balance>{money(v.balance)}</dd>
        <dt class="text-muted-foreground">{m.finance_sv_col_expires()}</dt>
        <dd>
          {v.expiresAt ? voucherValidUntil(v.expiresAt, timezone) : m.finance_sv_no_expiry()}
        </dd>
        {#if v.replacedFromNumber}
          <dt class="text-muted-foreground">{m.finance_sv_detail_replaces()}</dt>
          <dd>{v.replacedFromNumber}</dd>
        {/if}
        {#if v.closedAmount && v.status !== 'active'}
          <dt class="text-muted-foreground">{m.finance_sv_detail_closed()}</dt>
          <dd class="tabular-nums">{money(v.closedAmount)}</dd>
        {/if}
        {#if v.voidReason}
          <dt class="text-muted-foreground">{m.common_reason()}</dt>
          <dd>{v.voidReason}</dd>
        {/if}
      </dl>

      <section class="flex flex-col gap-2 px-6 pb-5" aria-labelledby="sv-history-h">
        <h3 id="sv-history-h" class="text-sm font-semibold text-foreground">
          {m.finance_sv_detail_history()}
        </h3>
        <ul class="divide-y border-y text-sm">
          {#each v.entries as e, i (i)}
            <li class="flex items-baseline justify-between gap-3 py-2">
              <span class="flex min-w-0 flex-col">
                <span class="truncate text-foreground"
                  >{voucherEntryLabel(e.kind)}{e.orderNumber ? ` · ${e.orderNumber}` : ''}</span
                >
                <span class="text-xs text-muted-foreground"
                  >{formatDateTime(e.createdAt, { timeZone: timezone })}</span
                >
              </span>
              <span class="shrink-0 tabular-nums"
                >{e.amount.startsWith('-')
                  ? `−${money(e.amount.slice(1))}`
                  : `+${money(e.amount)}`}</span
              >
            </li>
          {/each}
        </ul>
      </section>

      {#if active && (canVoid || canReplace)}
        <div class="flex flex-col gap-4 border-t px-6 py-5">
          {#if mode === 'view'}
            <div class="flex flex-wrap gap-2">
              {#if canReplace && hasBalance}
                <Button
                  variant="outline"
                  size="touch"
                  onclick={() => (mode = 'replace')}
                  data-voucher-replace>{m.finance_sv_replace_button()}</Button
                >
              {/if}
              {#if canVoid}
                <Button
                  variant="destructive"
                  size="touch"
                  onclick={() => (mode = 'void')}
                  data-voucher-void>{m.finance_sv_void_button()}</Button
                >
              {/if}
            </div>
          {:else}
            <form class="flex flex-col gap-4" onsubmit={submit} novalidate>
              <p class="text-sm text-muted-foreground">
                {mode === 'void' ? m.finance_sv_void_body() : m.finance_sv_replace_body()}
              </p>
              {#if mode === 'void' && hasBalance}
                <Field.Root>
                  <Field.Label>{m.finance_sv_void_settlement()}</Field.Label>
                  <SegmentedControl
                    value={settlement}
                    options={[
                      { value: 'cash', label: fundingMethodLabel('cash') },
                      { value: 'card', label: fundingMethodLabel('card') },
                      { value: 'upi', label: fundingMethodLabel('upi') },
                      { value: 'forfeit', label: m.finance_sv_void_forfeit() },
                    ]}
                    onValueChange={(s) => (settlement = s as VoidGiftVoucherInput['settlement'])}
                    size="touch"
                  />
                  <Field.Description
                    >{settlement === 'forfeit'
                      ? m.finance_sv_void_forfeit_hint()
                      : m.finance_sv_void_pay_back_hint({
                          amount: money(v.balance),
                        })}</Field.Description
                  >
                </Field.Root>
              {/if}
              <Field.Root required invalid={reason.trim().length > 0 && reason.trim().length < 3}>
                <Field.Label>{m.common_reason()}</Field.Label>
                <Textarea bind:value={reason} maxlength={300} rows={2} />
              </Field.Root>
              {#if error}<Alert tone="destructive" role="alert">{error}</Alert>{/if}
              <div class="flex flex-wrap justify-end gap-2">
                <Button variant="outline" size="touch" onclick={() => (mode = 'view')}
                  >{m.common_cancel()}</Button
                >
                <Button
                  type="submit"
                  size="touch"
                  variant={mode === 'void' ? 'destructive' : 'primary'}
                  disabled={busy || reason.trim().length < 3}
                  aria-busy={busy}
                  >{mode === 'void'
                    ? m.finance_sv_void_confirm()
                    : m.finance_sv_replace_confirm()}</Button
                >
              </div>
            </form>
          {/if}
        </div>
      {/if}
    {/if}
  </Sheet.Content>
</Sheet.Root>
