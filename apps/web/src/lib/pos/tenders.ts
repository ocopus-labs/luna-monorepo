import { TENDER_LABELS, type ManualTender } from '@ocopus/client-core';
import type { IconName, TenderOption } from '@ocopus/ui';

/** What the tender tiles can choose: a manual tender, or a split across them. */
export type TenderChoice = ManualTender | 'split';

const ICONS: Record<ManualTender, IconName> = {
  cash: 'cash',
  upi: 'qr',
  card: 'card',
  wallet: 'payments',
};

/** Tender tiles for the business's tenders (POS-FR-35), plus Split when there are two or more. */
export function tenderOptions(tenders: readonly ManualTender[]): TenderOption[] {
  return [
    ...tenders.map((t) => ({ value: t, label: TENDER_LABELS[t], icon: ICONS[t] })),
    ...(tenders.length > 0 ? [{ value: 'split', label: 'Split', icon: 'split' as const }] : []),
  ];
}

export function tenderLabel(t: TenderChoice | string): string {
  if (t === 'aggregator') return 'Paid to app';
  return t === 'split' ? 'Split' : (TENDER_LABELS[t as ManualTender] ?? t);
}
