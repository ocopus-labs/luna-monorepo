<script lang="ts">
  import {
    confirmUpiPayment,
    disputeUpiPayment,
    fetchUpiToVerify,
    formatMoney,
    toPresentedError,
    uiDateLocale,
    upiVerificationKeys,
    type UpiVerificationItem,
    type UpiVerificationList,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    ConfirmDialog,
    EmptyState,
    Field,
    Icon,
    SegmentedControl,
    Skeleton,
    StatusBadge,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { financePage } from '$lib/finance/access';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Payments › UPI to verify (OFF-06, offline-write-brief §8.2, BE-OFF-11):
   * UPI a till recorded offline on its static QR or soundbox. It already
   * counts toward the order; a manager checks the bank or soundbox and
   * confirms it, or marks it not received, which makes the order's balance
   * due again (a receivable: the tax invoice stands, no credit note).
   * MANAGER+ (the rows carry amounts). Plain rows, hairline dividers.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.payments);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  let status = $state<'unverified' | 'verified' | 'disputed'>('unverified');

  const list = createQuery(() => ({
    queryKey: upiVerificationKeys.list(p?.businessId ?? '', status),
    queryFn: () => fetchUpiToVerify(client, p!.businessId, status),
    enabled: !!p && !!access?.upiVerify,
    staleTime: 15_000,
  }));
  const section = sectionState(
    () => list,
    () => ({ isEmpty: (d: UpiVerificationList) => d.items.length === 0 }),
  );

  const money = (n: number, currency?: string) =>
    formatMoney(n.toFixed(2), currency ?? p?.currency ?? 'INR');
  function when(iso: string | null): string {
    if (!iso || !p) return '';
    try {
      return new Intl.DateTimeFormat(uiDateLocale(), {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: p.timezone,
      }).format(Date.parse(iso));
    } catch {
      return '';
    }
  }

  let busy = $state<string | null>(null);
  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: upiVerificationKeys.all(p!.businessId) });
  }
  async function confirm(i: UpiVerificationItem) {
    busy = i.paymentId;
    try {
      await confirmUpiPayment(client, p!.businessId, i.paymentId);
      toast.success(m.finance_upi_confirmed_toast({ amount: money(i.amount, i.currency) }));
      await refresh();
    } catch (e) {
      toast.error(m.finance_upi_confirm_failed(), { description: toPresentedError(e).message });
    } finally {
      busy = null;
    }
  }

  let disputing = $state<UpiVerificationItem | null>(null);
  let disputeOpen = $state(false);
  let note = $state('');
  async function dispute() {
    const i = disputing;
    if (!i) return;
    busy = i.paymentId;
    try {
      const r = await disputeUpiPayment(
        client,
        p!.businessId,
        i.paymentId,
        note.trim() || undefined,
      );
      toast.success(m.finance_upi_marked_not_received(), {
        description: m.finance_upi_due_again({
          amount: money(r.balanceDue, i.currency),
          order: i.orderNumber,
        }),
      });
      disputeOpen = false;
      disputing = null;
      note = '';
      await refresh();
    } catch (e) {
      toast.error(m.finance_upi_mark_failed(), { description: toPresentedError(e).message });
    } finally {
      busy = null;
    }
  }
</script>

<svelte:head><title>{m.finance_upi_head()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.upiVerify}
  <StateNotice
    icon="forbidden"
    title={m.finance_upi_forbidden()}
    body={m.finance_upi_forbidden_body()}
  />
{:else}
  <div class="flex flex-col gap-6 pb-24 sm:pb-8" data-upi-to-verify>
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div class="flex max-w-2xl flex-col gap-1">
        <a
          href={`${p.tenant}/payments`}
          class="inline-flex min-h-11 items-center gap-1.5 self-start text-sm text-muted-foreground underline-offset-4 hover:underline"
          ><Icon name="arrow-left" size={16} />{m.finance_pay_payments()}</a
        >
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {m.finance_upi_title()}
        </h1>
        <p class="text-sm text-muted-foreground">
          {m.finance_upi_lead()}
        </p>
      </div>
      <SegmentedControl
        aria-label={m.finance_upi_show()}
        size="touch"
        value={status}
        onValueChange={(v) =>
          (status = v === 'verified' ? 'verified' : v === 'disputed' ? 'disputed' : 'unverified')}
        options={[
          {
            value: 'unverified',
            label: m.finance_upi_to_check(),
            count: list.data ? list.data.openCount : null,
          },
          { value: 'verified', label: m.finance_upi_confirmed() },
          { value: 'disputed', label: m.finance_upi_not_received() },
        ]}
      />
    </header>

    <SectionView
      state={section.current}
      noun={m.finance_upi_noun()}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col divide-y border-y">
          {#each [0, 1, 2] as i (i)}
            <div class="flex flex-wrap items-center gap-x-6 gap-y-3 py-4">
              <div class="flex w-32 shrink-0 flex-col gap-1.5">
                <Skeleton class="h-6 w-20" /><Skeleton class="h-3 w-16" />
              </div>
              <div class="flex min-w-0 flex-1 flex-col gap-1.5">
                <Skeleton class="h-4 w-28" /><Skeleton class="h-4 w-64 max-w-full" />
              </div>
              <div class="flex shrink-0 gap-2">
                <Skeleton class="h-12 w-36" /><Skeleton class="h-12 w-28" />
              </div>
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}
        <EmptyState
          align="start"
          icon="check-circle"
          level={3}
          title={status === 'unverified' ? m.finance_upi_nothing() : m.finance_upi_none_yet()}
          description={status === 'unverified'
            ? m.finance_upi_nothing_desc()
            : m.finance_upi_decided_desc()}
        />
      {/snippet}
      {#snippet data(d)}
        <ul class="flex flex-col divide-y border-y">
          {#each d.items as i (i.paymentId)}
            <li
              class="flex flex-wrap items-center gap-x-6 gap-y-3 py-4"
              data-upi-item={i.paymentId}
            >
              <div class="flex w-32 shrink-0 flex-col">
                <span class="text-[1.0625rem] font-semibold text-foreground tabular-nums"
                  >{money(i.amount, i.currency)}</span
                >
                <span class="text-xs text-muted-foreground">{i.offlineRef ?? i.orderNumber}</span>
              </div>
              <div class="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
                <a
                  class="inline-flex min-h-11 items-center self-start font-medium text-foreground underline-offset-4 hover:underline"
                  href={`${p.tenant}/orders/${i.orderId}`}
                  >{m.finance_upi_order({ number: i.orderNumber })}</a
                >
                <span class="text-muted-foreground">
                  {i.deviceName
                    ? m.finance_upi_taken_on({
                        when: when(i.capturedAt ?? i.recordedAt),
                        device: i.deviceName,
                      })
                    : m.finance_upi_taken({
                        when: when(i.capturedAt ?? i.recordedAt),
                      })}{i.upiReference
                    ? ` · UTR ${i.upiReference}`
                    : ` · ${m.finance_upi_no_utr()}`}
                </span>
              </div>
              <div class="flex shrink-0 items-center gap-2">
                {#if i.verification === 'unverified'}
                  {#if access.upiDecide}
                    <Button
                      size="touch"
                      variant="outline"
                      disabled={busy !== null}
                      onclick={() => {
                        disputing = i;
                        note = '';
                        disputeOpen = true;
                      }}>{m.finance_upi_not_received()}</Button
                    >
                    <Button
                      size="touch"
                      loading={busy === i.paymentId}
                      disabled={busy !== null}
                      aria-label={m.finance_upi_confirm_aria({
                        amount: money(i.amount, i.currency),
                      })}
                      onclick={() => void confirm(i)}>{m.finance_upi_confirm()}</Button
                    >
                  {:else}
                    <StatusBadge tone="warning" label={m.finance_upi_to_check()} />
                  {/if}
                {:else if i.verification === 'verified'}
                  <StatusBadge tone="success" label={m.finance_upi_confirmed()} />
                {:else}
                  <StatusBadge tone="destructive" label={m.finance_upi_not_received()} />
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      {/snippet}
    </SectionView>
  </div>

  <ConfirmDialog
    bind:open={disputeOpen}
    title={m.finance_upi_dispute_title()}
    description={disputing
      ? m.finance_upi_dispute_desc({
          amount: money(disputing.amount, disputing.currency),
          order: disputing.orderNumber,
        })
      : ''}
    confirmLabel={m.finance_upi_mark_not_received()}
    tone="destructive"
    busy={busy !== null}
    onConfirm={() => void dispute()}
  >
    <Field.Root>
      <Field.Label>{m.finance_upi_checked()}</Field.Label>
      <Textarea bind:value={note} maxlength={200} rows={2} />
    </Field.Root>
  </ConfirmDialog>
{/if}
