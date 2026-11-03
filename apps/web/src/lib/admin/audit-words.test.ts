import { describe, expect, it } from 'vitest';
import { auditActionWords, auditTargetWords } from './audit-words';

describe('audit words', () => {
  it('names known actions in words', () => {
    expect(auditActionWords('system.billing_reconcile')).toBe('Billing check ran');
    expect(auditActionWords('admin.maintenance.on')).toBe('Maintenance turned on');
  });

  it('builds a sentence for an action it doesn’t know, never raw dots', () => {
    expect(auditActionWords('admin.plan.archive')).toBe('Plan archive');
    expect(auditActionWords('loyalty.points_reset')).toBe('Loyalty points reset');
  });

  it('names targets', () => {
    expect(auditTargetWords('billing_drift')).toBe('Billing check');
    expect(auditTargetWords('new_thing')).toBe('New thing');
  });
});
