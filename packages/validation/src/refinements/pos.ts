import * as z from 'zod';
import { STAFF_MAX_DISCOUNT_PERCENT } from '@ocopus/domain/browser';

/**
 * POS field rules (PRD 03 §6 "Validation"): discount entry, customer
 * quick-add, card and UPI references, and the manager PIN. Money is typed
 * as a decimal string and compared in minor units by the caller; nothing
 * here does arithmetic on a float.
 */

/** The STAFF discount cap the server enforces (from `@ocopus/domain`). */
export { STAFF_MAX_DISCOUNT_PERCENT };

const DECIMAL = /^\d+(?:\.\d{1,2})?$/;

/**
 * A manual discount as typed: a percentage up to 100, or an amount. The
 * fixed ≤ subtotal rule needs the quote's subtotal, so the server's 400 is
 * shown for it (POS-FR-23); this only refuses what is never valid.
 */
export const posDiscountSchema = z
  .object({
    type: z.enum(['percentage', 'fixed']),
    value: z
      .string()
      .trim()
      .regex(DECIMAL, 'Enter a number, up to 2 decimal places')
      .refine((v) => Number(v) > 0, 'Enter more than 0'),
    reason: z.string().trim().max(255, 'Keep the reason under 255 characters').optional(),
  })
  .superRefine((d, ctx) => {
    if (d.type === 'percentage' && Number(d.value) > 100) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'A percentage can be at most 100' });
    }
  });
export type PosDiscountInput = z.infer<typeof posDiscountSchema>;

/** True when STAFF would need a manager for this percentage (the hint, POS-FR-21). */
export function exceedsStaffCap(type: 'percentage' | 'fixed', value: string): boolean {
  return type === 'percentage' && Number(value) > STAFF_MAX_DISCOUNT_PERCENT;
}

/**
 * An Indian mobile number in E.164 (`+91` and 10 digits starting 6–9), from
 * what a cashier types: spaces, dashes, a leading 0 or 91 are accepted.
 * `null` when it isn't one.
 */
export function normaliseIndianMobile(input: string): string | null {
  let digits = input.replace(/[^\d+]/g, '');
  if (digits.startsWith('+91')) digits = digits.slice(3);
  else if (digits.startsWith('+')) return null;
  else if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

export const posPhoneSchema = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const phone = normaliseIndianMobile(v);
    if (!phone) {
      ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit mobile number' });
      return z.NEVER;
    }
    return phone;
  });

/** Customer quick-add at the till (POS-FR-24): a name and a mobile number. */
export const posQuickCustomerSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(255, 'Keep the name under 255 characters'),
  phone: posPhoneSchema,
});
export type PosQuickCustomer = z.infer<typeof posQuickCustomerSchema>;

/** Card slip reference: required, ≤ 255 (POS-FR-38). */
export const cardReferenceSchema = z
  .string()
  .trim()
  .min(1, 'Enter the card slip reference')
  .max(255, 'Keep the reference under 255 characters');

/** UPI transaction reference (UTR): optional, ≤ 255. */
export const upiReferenceSchema = z.string().trim().max(255, 'Keep the reference under 255 characters');

/** A manager PIN: 4–6 digits. Never persisted, never logged (POS-FR-72). */
export const managerPinSchema = z
  .string()
  .regex(/^\d{4,6}$/, 'Enter the 4–6 digit PIN');

/** The first message for a value, or `null` when it passes. */
export function firstIssue(schema: z.ZodType, value: unknown): string | null {
  const r = schema.safeParse(value);
  return r.success ? null : (r.error.issues[0]?.message ?? 'Check this field');
}
