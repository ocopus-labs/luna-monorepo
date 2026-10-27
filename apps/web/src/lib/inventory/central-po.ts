import type { CentralPoAllocationState } from '@ocopus/domain/browser';
import type { BadgeTone } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';

/** RX-51: where a central PO's branch allocation stands. */
export function allocationStateLabel(state: CentralPoAllocationState | string): string {
  switch (state) {
    case 'allocated':
      return m.inv_ca_state_allocated();
    case 'partly_sent':
      return m.inv_ca_state_partly_sent();
    case 'sent':
      return m.inv_ca_state_sent();
    default:
      return m.inv_ca_state_none();
  }
}

export function allocationStateTone(state: CentralPoAllocationState | string): BadgeTone {
  switch (state) {
    case 'sent':
      return 'success';
    case 'partly_sent':
      return 'warning';
    case 'allocated':
      return 'info';
    default:
      return 'neutral';
  }
}

/**
 * `total` split over `n` branches in whole units, the remainder to the
 * first ones ("Split evenly"); a fractional total is split to 3 dp.
 */
export function splitEvenly(total: number, n: number): number[] {
  if (n <= 0 || !(total > 0)) return Array.from({ length: Math.max(n, 0) }, () => 0);
  const whole = Number.isInteger(total);
  const unit = whole ? 1 : 0.001;
  const units = Math.round(total / unit);
  const base = Math.floor(units / n);
  const extra = units - base * n;
  return Array.from({ length: n }, (_, i) => {
    const u = base + (i < extra ? 1 : 0);
    return whole ? u : Math.round(u) / 1000;
  });
}
