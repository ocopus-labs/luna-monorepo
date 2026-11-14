import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPROVAL_REMINDER_MS } from '@ocopus/domain/browser';
import {
  countAlert,
  reminderAlert,
  startApprovalReminder,
  type AlertContext,
} from './approval-alerts';

const open: AlertContext = { muted: false, onApprovalPage: false };
const muted: AlertContext = { muted: true, onApprovalPage: false };
const onTab: AlertContext = { muted: false, onApprovalPage: true };

describe('countAlert (CQ-12)', () => {
  it('announces orders already waiting on the first count this page load knows', () => {
    expect(countAlert(null, 2, open)).toEqual({
      chime: true,
      toast: { kind: 'waiting', count: 2 },
    });
  });

  it('says nothing on load when nothing waits, or while the count is unknown', () => {
    expect(countAlert(null, 0, open)).toEqual({ chime: false, toast: null });
    expect(countAlert(null, null, open)).toEqual({ chime: false, toast: null });
  });

  it('announces only the new ones on a rise', () => {
    expect(countAlert(1, 2, open)).toEqual({ chime: true, toast: { kind: 'new', added: 1 } });
    expect(countAlert(0, 3, open)).toEqual({ chime: true, toast: { kind: 'new', added: 3 } });
  });

  it('is quiet on a fall or no change', () => {
    expect(countAlert(3, 2, open)).toEqual({ chime: false, toast: null });
    expect(countAlert(2, 2, open)).toEqual({ chime: false, toast: null });
    expect(countAlert(2, 0, open)).toEqual({ chime: false, toast: null });
  });

  it('keeps the toast but not the chime when the device is muted', () => {
    expect(countAlert(null, 1, muted)).toEqual({
      chime: false,
      toast: { kind: 'waiting', count: 1 },
    });
    expect(countAlert(1, 2, muted)).toEqual({ chime: false, toast: { kind: 'new', added: 1 } });
  });

  it('chimes but skips the toast on the Approval tab, which lists them', () => {
    expect(countAlert(null, 1, onTab)).toEqual({ chime: true, toast: null });
  });
});

describe('reminders (CQ-12)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reminds while anything waits, never when nothing does', () => {
    expect(reminderAlert(2, open)).toEqual({ chime: true, toast: { kind: 'waiting', count: 2 } });
    expect(reminderAlert(0, open)).toEqual({ chime: false, toast: null });
    expect(reminderAlert(null, open)).toEqual({ chime: false, toast: null });
    expect(reminderAlert(1, muted)).toEqual({ chime: false, toast: { kind: 'waiting', count: 1 } });
  });

  it('fires every 60 s with the count at that tick, and stops when told', () => {
    expect(APPROVAL_REMINDER_MS).toBe(60_000);
    let count: number | null = 1;
    const fire = vi.fn();
    const stop = startApprovalReminder(() => ({ count, ctx: open }), fire);

    vi.advanceTimersByTime(59_999);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenLastCalledWith({ chime: true, toast: { kind: 'waiting', count: 1 } });

    count = 3;
    vi.advanceTimersByTime(60_000);
    expect(fire).toHaveBeenLastCalledWith({ chime: true, toast: { kind: 'waiting', count: 3 } });

    // Nothing waits: the timer keeps running but says nothing.
    count = 0;
    vi.advanceTimersByTime(60_000);
    expect(fire).toHaveBeenCalledTimes(2);

    count = 1;
    stop();
    vi.advanceTimersByTime(120_000);
    expect(fire).toHaveBeenCalledTimes(2);
  });

  it('follows the mute at each tick', () => {
    let ctx = open;
    const fire = vi.fn();
    const stop = startApprovalReminder(() => ({ count: 1, ctx }), fire);
    ctx = muted;
    vi.advanceTimersByTime(60_000);
    expect(fire).toHaveBeenLastCalledWith({ chime: false, toast: { kind: 'waiting', count: 1 } });
    stop();
  });
});
