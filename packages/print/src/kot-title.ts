import type { KotData, KotLabels } from './kot';

/**
 * The ticket's title line (CQ-2): REPRINT on a reprint; "KOT - Round 2" on a
 * later round's first print, which carries only that round's lines; else KOT.
 */
export function kotTitle(data: Pick<KotData, 'isReprint' | 'round'>, t: KotLabels): string {
  if (data.isReprint) return t.reprint;
  return data.round && data.round > 1 ? t.round(data.round) : t.kot;
}
