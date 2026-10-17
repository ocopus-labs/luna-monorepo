import type { BadgeTone } from '@ocopus/ui';

/** How the breach register shows severities, statuses and clocks (PR-6). */

type Tone = Exclude<BadgeTone, 'outline'>;

export function severityTone(severity: string): Tone {
  if (severity === 'sev1') return 'destructive';
  if (severity === 'sev2') return 'warning';
  if (severity === 'sev3') return 'info';
  return 'neutral';
}

export function statusTone(status: string): Tone {
  if (status === 'open') return 'destructive';
  if (status === 'contained') return 'warning';
  if (status === 'resolved') return 'info';
  return 'neutral';
}

export function clockTone(state: string): Tone {
  if (state === 'done') return 'success';
  if (state === 'overdue') return 'destructive';
  if (state === 'due') return 'warning';
  return 'neutral';
}

export const CLOCK_STATE_LABELS: Readonly<Record<string, string>> = {
  done: 'Done',
  due: 'Running',
  overdue: 'Overdue',
  not_applicable: 'Doesn’t apply',
};

/** An instant as a `datetime-local` value in this browser's time zone. */
export function toLocalInput(iso: string | Date | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

/** A `datetime-local` value (this browser's zone) as an ISO instant, or null. */
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** A notice log row's outcome, as people read it. */
export function noticeStatusLabel(status: string, error: string | null): string {
  if (status === 'sent') return 'Sent';
  if (status === 'suppressed') return error === 'DRILL' ? 'Drill, not sent' : 'Mail off, not sent';
  if (status === 'no_recipient') return 'No reachable owner';
  return `Failed (${error ?? 'error'})`;
}
