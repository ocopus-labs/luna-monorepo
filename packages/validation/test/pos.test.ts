import { describe, expect, it } from 'vitest';
import {
  cardReferenceSchema,
  exceedsStaffCap,
  firstIssue,
  managerPinSchema,
  normaliseIndianMobile,
  posDiscountSchema,
  posQuickCustomerSchema,
  upiReferenceSchema,
} from '../src';

describe('POS discount', () => {
  it('accepts a percentage up to 100 and a positive amount', () => {
    expect(posDiscountSchema.safeParse({ type: 'percentage', value: '10' }).success).toBe(true);
    expect(posDiscountSchema.safeParse({ type: 'fixed', value: '49.50' }).success).toBe(true);
  });

  it('refuses over 100 %, zero, and more than 2 decimals', () => {
    expect(firstIssue(posDiscountSchema, { type: 'percentage', value: '120' })).toBe('A percentage can be at most 100');
    expect(firstIssue(posDiscountSchema, { type: 'fixed', value: '0' })).toBe('Enter more than 0');
    expect(firstIssue(posDiscountSchema, { type: 'fixed', value: '1.234' })).toMatch(/2 decimal/);
  });

  it('knows the STAFF cap is about percentages', () => {
    expect(exceedsStaffCap('percentage', '25')).toBe(true);
    expect(exceedsStaffCap('percentage', '20')).toBe(false);
    expect(exceedsStaffCap('fixed', '500')).toBe(false);
  });
});

describe('POS customer quick-add', () => {
  it('normalises Indian mobiles to E.164', () => {
    expect(normaliseIndianMobile('98765 43210')).toBe('+919876543210');
    expect(normaliseIndianMobile('+91-98765-43210')).toBe('+919876543210');
    expect(normaliseIndianMobile('09876543210')).toBe('+919876543210');
    expect(normaliseIndianMobile('919876543210')).toBe('+919876543210');
    expect(normaliseIndianMobile('12345')).toBeNull();
    expect(normaliseIndianMobile('5876543210')).toBeNull();
    expect(normaliseIndianMobile('+14155550123')).toBeNull();
  });

  it('needs a name and a mobile', () => {
    expect(posQuickCustomerSchema.parse({ name: ' Asha ', phone: '9876543210' })).toEqual({ name: 'Asha', phone: '+919876543210' });
    expect(firstIssue(posQuickCustomerSchema, { name: '', phone: '9876543210' })).toBe('Enter a name');
    expect(firstIssue(posQuickCustomerSchema, { name: 'A', phone: '12' })).toBe('Enter a 10-digit mobile number');
  });
});

describe('POS references and PIN', () => {
  it('requires a card reference, keeps UTR optional', () => {
    expect(firstIssue(cardReferenceSchema, '  ')).toBe('Enter the card slip reference');
    expect(firstIssue(upiReferenceSchema, '')).toBeNull();
    expect(firstIssue(upiReferenceSchema, 'x'.repeat(256))).toMatch(/255/);
  });

  it('takes a 4–6 digit PIN only', () => {
    expect(managerPinSchema.safeParse('1234').success).toBe(true);
    expect(managerPinSchema.safeParse('123456').success).toBe(true);
    expect(managerPinSchema.safeParse('123').success).toBe(false);
    expect(managerPinSchema.safeParse('12a4').success).toBe(false);
  });
});
