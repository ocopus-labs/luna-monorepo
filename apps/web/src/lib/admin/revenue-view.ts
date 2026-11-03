import type { MrrMonth } from '@ocopus/client-core';
import type { WaterfallStep } from '@ocopus/ui/charts';
import { paise } from '$lib/billing/copy';

/**
 * Revenue (pa10, UI-4g Report): one month's MRR as a waterfall, from the
 * 1st to the month's end through new, expansion, reactivation, moves
 * between an owner's businesses, contraction and churn. Server figures in
 * paise (INR, ex-GST); nothing is added up here except the running total
 * the ledger already reports at both ends. Zero steps are left out.
 */
export function movementSteps(m: MrrMonth, monthLabel: string): WaterfallStep[] {
  const mv = m.movement;
  const signed = (v: number) => (v > 0 ? `+${paise(v)}` : v < 0 ? `−${paise(-v)}` : paise(0));
  const parts: [id: string, label: string, value: number][] = [
    ['new', 'New', mv.newPaise],
    ['expansion', 'Expansion', mv.expansionPaise],
    ['reactivation', 'Reactivation', mv.reactivationPaise],
    ['transfers', 'Moved between businesses', mv.transfersPaise],
    ['contraction', 'Contraction', -mv.contractionPaise],
    ['churn', 'Churn', -mv.churnPaise],
  ];
  let running = m.mrrStartPaise;
  const steps: WaterfallStep[] = [
    {
      id: 'start',
      label: 'On the 1st',
      longLabel: `MRR on 1 ${monthLabel}`,
      value: m.mrrStartPaise / 100,
      total: true,
      display: paise(m.mrrStartPaise),
    },
  ];
  for (const [id, label, value] of parts) {
    if (value === 0) continue;
    running += value;
    steps.push({
      id,
      label,
      value: value / 100,
      pending: m.partial,
      display: signed(value),
      runningDisplay: paise(running),
    });
  }
  steps.push({
    id: 'end',
    label: m.partial ? 'Now' : 'Month end',
    longLabel: m.partial ? 'MRR now' : `MRR at the end of ${monthLabel}`,
    value: m.mrrEndPaise / 100,
    total: true,
    display: paise(m.mrrEndPaise),
  });
  return steps;
}

/** Nothing has ever been billed: no MRR in any month and nobody paying now. */
export function preRevenue(months: readonly MrrMonth[], payingNow: number): boolean {
  return (
    payingNow === 0 &&
    months.every(
      (m) =>
        m.mrrStartPaise === 0 && m.mrrEndPaise === 0 && m.payingStart === 0 && m.payingEnd === 0,
    )
  );
}
