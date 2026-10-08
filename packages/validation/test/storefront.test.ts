import { describe, expect, it } from 'vitest';
import {
  checkoutContactSchema,
  indianAddressSchema,
  orderFeedbackSchema,
  selfReportSchema,
} from '../src/refinements/storefront';

describe('storefront checkout rules (PRD 06 ONL-FR-25, -53)', () => {
  it('normalises an Indian mobile to E.164 and drops an empty email', () => {
    expect(checkoutContactSchema.parse({ name: ' Asha ', phone: '98765 43210', email: '' })).toEqual({
      name: 'Asha',
      phone: '+919876543210',
      email: undefined,
    });
  });

  it('refuses a short number and a bad email', () => {
    expect(checkoutContactSchema.safeParse({ name: 'A', phone: '12345' }).success).toBe(false);
    expect(
      checkoutContactSchema.safeParse({ name: 'A', phone: '9876543210', email: 'nope' }).success,
    ).toBe(false);
  });

  it('needs a 6-digit pincode (56003 is refused)', () => {
    const base = { line1: '12 MG Road', city: 'Bengaluru', state: 'Karnataka' };
    expect(indianAddressSchema.safeParse({ ...base, pincode: '560038' }).success).toBe(true);
    expect(indianAddressSchema.safeParse({ ...base, pincode: '56003' }).success).toBe(false);
  });

  it('feedback is a whole 1-5 rating; self-report is UPI or bank transfer', () => {
    expect(orderFeedbackSchema.safeParse({ rating: 4.5 }).success).toBe(false);
    expect(orderFeedbackSchema.safeParse({ rating: 5, comment: 'Great' }).success).toBe(true);
    expect(selfReportSchema.safeParse({ method: 'card' }).success).toBe(false);
    expect(selfReportSchema.safeParse({ method: 'bank_transfer' }).success).toBe(true);
  });
});
