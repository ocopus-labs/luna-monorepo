import { describe, expect, it } from 'vitest';
import { parseTable } from '@ocopus/client-core';
import { compactMinutes, floorTable } from './format';

// UI-4d: a table left seated for days reads in days, not "332h 13".
describe('compactMinutes', () => {
  it('keeps minutes under an hour', () => {
    expect(compactMinutes(45)).toBe('45m');
  });
  it('reads hours and minutes under a day', () => {
    expect(compactMinutes(125)).toBe('2h 05');
  });
  it('reads days and hours from a day on', () => {
    expect(compactMinutes(332 * 60 + 13)).toBe('13d 20h');
  });
});

// CQ-23 (PD-14): a paid table reads "Paid · Clear table"; it is never freed by itself.
describe('floorTable: a paid table', () => {
  const seated = (session: Record<string, unknown>) =>
    parseTable({
      id: 't-1',
      tableNumber: '4',
      capacity: 4,
      status: 'occupied',
      currentSession: { orderId: 'o-1', startedAt: '2026-11-17T10:00:00Z', ...session },
    })!;
  const NOW = Date.parse('2026-11-17T10:20:00Z');
  it('shows Paid · Clear table under the time', () => {
    const t = floorTable(seated({ currentTotal: 0, paid: true }), NOW, 'UTC', 'INR');
    expect(t.lines).toEqual(['20m', 'Paid · Clear table']);
    expect(t.description).toContain('paid, ready to clear');
  });
  it('a bill still due shows no paid line', () => {
    const t = floorTable(seated({ currentTotal: 120, paid: false }), NOW, 'UTC', 'INR');
    expect(t.lines).toEqual(['20m']);
  });
});
