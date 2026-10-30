<script lang="ts">
  import type { ExpenseSummary } from '@ocopus/client-core';
  import {
    Kpi,
    KpiGrid,
    MiniBar,
    cellMoneyText,
    deltaText,
    moneyText,
    type MiniSegment,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * An expenses period's figures on the shared `KpiGrid` (UI-4c; replaces
   * the `FigureStrip` on Day, Month and Range). The lead is what was spent
   * (rejected spend never counts, BE-FIN-08) against the period before, with
   * its paid / approved / waiting split as one bar (waiting hatched: not
   * yet). Then what waits for approval and what is approved but not paid;
   * a zero there is one quiet line, never a ₹0 tile. Rejected spend is said
   * once under the grid. Every figure is the server's.
   */
  interface Props {
    label: string;
    /** "Spent in October", "Spent today". */
    leadLabel: string;
    summary: ExpenseSummary | null;
    previous: ExpenseSummary | null;
    /** "vs 1 Oct", "vs September". */
    vs: string;
    currency: string;
    loading: boolean;
    error: { message: string; onRetry: () => void; retrying?: boolean } | null;
    approvalsHref?: string | null;
  }
  let {
    label,
    leadLabel,
    summary: s,
    previous,
    vs,
    currency,
    loading,
    error,
    approvalsHref = null,
  }: Props = $props();

  const short = (v: number) => moneyText(v, currency)?.short ?? '';
  const both = $derived(!!s && s.pendingAmount > 0 && s.approvedAmount > 0);
  const parts = $derived<MiniSegment[]>(
    s
      ? [
          {
            id: 'paid',
            label: m.finance_expense_status_paid(),
            value: s.paidAmount,
            display: short(s.paidAmount),
            tone: 1,
          },
          {
            id: 'approved',
            label: m.finance_expense_status_approved(),
            value: s.approvedAmount,
            display: short(s.approvedAmount),
            tone: 3,
          },
          {
            id: 'pending',
            label: m.finance_expense_status_pending(),
            value: s.pendingAmount,
            display: short(s.pendingAmount),
            tone: 'warning',
            hatched: true,
          },
        ]
      : [],
  );
</script>

<!-- Two figures that both need someone get their own tiles; with only one,
     it rides on the lead's line so no tile stands alone. -->
<KpiGrid {label} {loading} {error}>
  {#snippet lead()}
    <Kpi
      emphasis="lead"
      label={leadLabel}
      amount={s?.totalAmount ?? null}
      {currency}
      delta={s && previous
        ? deltaText(s.totalAmount, previous.totalAmount, { vs, higherIsBetter: false })
        : null}
      sub={s
        ? [
            !both && s.pendingAmount > 0
              ? m.finance_ui_exp_waiting_sub({
                  amount: short(s.pendingAmount),
                  count: s.counts.pending,
                })
              : null,
            !both && s.approvedAmount > 0
              ? m.finance_ui_exp_unpaid_sub({ amount: short(s.approvedAmount) })
              : null,
            s.rejectedAmount > 0
              ? m.finance_ui_exp_rejected_apart({
                  amount: cellMoneyText(s.rejectedAmount, currency)?.short ?? '',
                })
              : null,
          ]
            .filter(Boolean)
            .join(' · ') || m.finance_ui_exp_counted()
        : null}
      subTone={s && !both && s.pendingAmount > 0 ? 'warning' : 'default'}
      action={s && !both && s.pendingAmount > 0 && approvalsHref
        ? { href: approvalsHref, label: m.finance_ui_exp_review() }
        : null}
      {loading}
    >
      {#if s && s.totalAmount > 0}<MiniBar
          label={m.finance_ui_exp_by_status()}
          segments={parts}
        />{/if}
    </Kpi>
  {/snippet}
  {#if both && s}
    <Kpi
      label={m.finance_expense_status_pending()}
      amount={s.pendingAmount}
      {currency}
      tone="warning"
      sub={m.finance_fig_waiting_approval({ count: s.counts.pending })}
      action={approvalsHref ? { href: approvalsHref, label: m.finance_ui_exp_review() } : null}
    />
    <Kpi
      label={m.finance_ui_exp_to_pay()}
      amount={s.approvedAmount}
      {currency}
      sub={m.finance_fig_not_paid_yet({ count: s.counts.approved })}
    />
  {:else if s && s.pendingAmount === 0}
    <Kpi
      label={m.finance_expense_status_pending()}
      value="0"
      quietLine={m.finance_fig_none_waiting()}
      {loading}
    />
  {/if}
</KpiGrid>
