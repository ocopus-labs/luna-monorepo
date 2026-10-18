import type { BadgeTone } from '@ocopus/ui';

/** How the privacy-request queues show statuses and clocks (compliance PR-4). */

type Tone = Exclude<BadgeTone, 'outline'>;

export function requestStatusTone(status: string): Tone {
  if (status === 'open') return 'warning';
  if (status === 'in_progress') return 'info';
  if (status === 'completed') return 'success';
  return 'neutral';
}

/** The clock state as a tone: overdue is the only red. */
export function clockTone(state: string): Tone {
  if (state === 'overdue') return 'destructive';
  if (state === 'alert') return 'warning';
  if (state === 'on_track') return 'neutral';
  return 'neutral';
}

export const CLOCK_LABELS: Readonly<Record<string, string>> = {
  not_started: 'Not started',
  on_track: 'On track',
  alert: 'Due soon',
  overdue: 'Overdue',
  closed: 'Closed',
};
