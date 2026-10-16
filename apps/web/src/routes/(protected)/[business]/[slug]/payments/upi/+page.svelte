<script lang="ts">
  import {
    confirmUpiPayment,
    disputeUpiPayment,
    fetchUpiToVerify,
    formatMoney,
    toPresentedError,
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
      return new Intl.DateTimeFormat('en-IN', {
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
      toast.success(`${money(i.amount, i.currency)} UPI confirmed`);
      await refresh();
    } catch (e) {
      toast.error("Couldn't confirm it", { description: toPresentedError(e).message });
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
      toast.success('Marked not received', {
        description: `${money(r.balanceDue, i.currency)} is due on order ${i.orderNumber} again.`,
      });
      disputeOpen = false;
      disputing = null;
      note = '';
      await refresh();
    } catch (e) {
      toast.error("Couldn't mark it", { description: toPresentedError(e).message });
    } finally {
      busy = null;
    }
  }
</script>

<svelte:head><title>UPI to verify · Payments{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.upiVerify}
  <StateNotice
    icon="forbidden"
    title="Checking UPI is for managers"
    body="Ask a manager or the owner to confirm UPI payments taken offline."
  />
{:else}
  <div class="flex flex-col gap-6 pb-24 sm:pb-8" data-upi-to-verify>
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div class="flex max-w-2xl flex-col gap-1">
        <a
          href={`${p.tenant}/payments`}
          class="inline-flex min-h-11 items-center gap-1.5 self-start text-sm text-muted-foreground underline-offset-4 hover:underline"
          ><Icon name="arrow-left" size={16} />Payments</a
        >
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          UPI to verify
        </h1>
        <p class="text-sm text-muted-foreground">
          UPI the tills recorded while offline. Each already counts toward its order. Check your
          bank or soundbox, then confirm it, or mark it not received to collect it again.
        </p>
      </div>
      <SegmentedControl
        aria-label="Show"
        size="touch"
        value={status}
        onValueChange={(v) =>
          (status = v === 'verified' ? 'verified' : v === 'disputed' ? 'disputed' : 'unverified')}
        options={[
          {
            value: 'unverified',
            label: 'To check',
            count: list.data ? list.data.openCount : null,
          },
          { value: 'verified', label: 'Confirmed' },
          { value: 'disputed', label: 'Not received' },
        ]}
      />
    </header>

    <SectionView
      state={section.current}
      noun="UPI payments"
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
          title={status === 'unverified' ? 'Nothing to check' : 'None yet'}
          description={status === 'unverified'
            ? 'UPI taken offline shows here once the till syncs.'
            : 'Decided payments show here.'}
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
                  href={`${p.tenant}/orders/${i.orderId}`}>Order {i.orderNumber}</a
                >
                <span class="text-muted-foreground">
                  Taken {when(i.capturedAt ?? i.recordedAt)}{i.deviceName
                    ? ` on ${i.deviceName}`
                    : ''}{i.upiReference ? ` · UTR ${i.upiReference}` : ' · no UTR typed'}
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
                      }}>Not received</Button
                    >
                    <Button
                      size="touch"
                      loading={busy === i.paymentId}
                      disabled={busy !== null}
                      aria-label={`Confirm ${money(i.amount, i.currency)} UPI`}
                      onclick={() => void confirm(i)}>Confirm</Button
                    >
                  {:else}
                    <StatusBadge tone="warning" label="To check" />
                  {/if}
                {:else if i.verification === 'verified'}
                  <StatusBadge tone="success" label="Confirmed" />
                {:else}
                  <StatusBadge tone="destructive" label="Not received" />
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
    title="Mark this UPI not received?"
    description={disputing
      ? `${money(disputing.amount, disputing.currency)} on order ${disputing.orderNumber} becomes due again. The tax invoice stays as issued.`
      : ''}
    confirmLabel="Mark not received"
    tone="destructive"
    busy={busy !== null}
    onConfirm={() => void dispute()}
  >
    <Field.Root>
      <Field.Label>What you checked (optional)</Field.Label>
      <Textarea bind:value={note} maxlength={200} rows={2} />
    </Field.Root>
  </ConfirmDialog>
{/if}
