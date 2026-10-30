<script lang="ts">
  import {
    callNumber,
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
    BucketBar,
    Button,
    ConfirmDialog,
    Field,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    SegmentedControl,
    Section,
    StatusBadge,
    Textarea,
    cellMoneyText,
    countText,
    moneyText,
    toast,
    type Bucket,
  } from '@ocopus/ui';
  import { financePage } from '$lib/finance/access';
  import SectionView from '$lib/section/SectionView.svelte';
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
   * UI-4d List: above the rows, how long the UPI still to check has been
   * waiting (the server's ageing over every unverified payment, in the
   * business currency), as one bar; Confirm / Not received stay 48 px.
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

  /** What staff call the order: the till's offline ref ("A-0042") or the order's number. */
  const orderRef = (i: UpiVerificationItem) =>
    i.offlineRef ?? `#${callNumber({ orderNumber: i.orderNumber })}`;

  // ── Ageing (unverified only; the business currency, never summed across) ──
  const cur = $derived(p?.currency ?? 'INR');
  const age = $derived(list.data?.ageing?.find((a) => a.currency === cur) ?? null);
  const otherCurrencies = $derived(
    (list.data?.ageing ?? []).filter((a) => a.currency !== cur).map((a) => a.currency),
  );
  const AGE_LABELS = {
    recent: () => m.finance_u4_upi_age_recent(),
    week: () => m.finance_u4_upi_age_week(),
    older: () => m.finance_u4_upi_age_older(),
  } as const;
  const AGE_TONES = { recent: 2, week: 'warning', older: 'destructive' } as const;
  const buckets = $derived<Bucket[]>(
    (age?.buckets ?? []).map((b) => ({
      id: b.id,
      label: `${AGE_LABELS[b.id]()} · ${countText(b.count)}`,
      value: b.amount,
      display: cellMoneyText(b.amount, cur)?.short ?? '',
      exact: money(b.amount, cur),
      tone: AGE_TONES[b.id],
      hatched: b.id === 'recent',
    })),
  );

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
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.finance_upi_title()}
      back={{ href: `${p.tenant}/payments`, label: m.finance_pay_payments() }}
    />
    <PageEmpty
      kind="restricted"
      title={m.finance_upi_forbidden()}
      description={m.finance_upi_forbidden_body()}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8" data-upi-to-verify>
    <PageHeader
      title={m.finance_upi_title()}
      description={m.finance_upi_lead()}
      back={{ href: `${p.tenant}/payments`, label: m.finance_pay_payments() }}
    >
      {#snippet actions()}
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
      {/snippet}
    </PageHeader>

    {#if status === 'unverified' && age && age.count > 0}
      <Section
        title={m.finance_u4_upi_waiting_title({
          count: age.count,
          amount: moneyText(age.amount, cur)?.short ?? '',
        })}
        description={m.finance_u4_upi_waiting_lead()}
        id="upi-ageing"
      >
        <BucketBar label={m.finance_u4_upi_waiting_aria()} {buckets} total={age.amount} />
        {#snippet footnote()}
          {[
            age.count > (list.data?.items.length ?? 0)
              ? m.finance_u4_upi_rows_note({ shown: list.data?.items.length ?? 0, count: age.count })
              : null,
            otherCurrencies.length
              ? m.finance_u4_upi_other_currency({ currencies: otherCurrencies.join(', ') })
              : null,
          ]
            .filter(Boolean)
            .join(' ')}
        {/snippet}
      </Section>
    {/if}

    <SectionView
      state={section.current}
      noun={m.finance_upi_noun()}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    >
      {#snippet loading()}
        <ListSkeleton rows={3} />
      {/snippet}
      {#snippet empty()}
        <PageEmpty
          kind={status === 'unverified' ? 'first-run' : 'filtered'}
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
                <span class="text-xs text-muted-foreground">{orderRef(i)}</span>
              </div>
              <div class="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
                <a
                  class="inline-flex min-h-11 items-center self-start font-medium text-foreground underline-offset-4 hover:underline"
                  href={`${p.tenant}/orders/${i.orderId}`}
                  >{m.finance_upi_order({ number: callNumber({ orderNumber: i.orderNumber }) })}</a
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
