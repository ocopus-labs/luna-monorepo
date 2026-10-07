import { z } from 'zod';
import { normaliseIndianMobile } from './pos';

/**
 * Storefront and QR checkout rules (PRD 06 ONL-FR-25, -45, -53, -65; India-
 * only launch, decision 2026-10-06). The server DTOs accept the same values:
 * an E.164 phone, an optional email, and for delivery an Indian address with a
 * 6-digit pincode and a map pin.
 */

export const customerPhoneSchema = z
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

export const checkoutContactSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(255, 'Keep the name under 255 characters'),
  phone: customerPhoneSchema,
  email: z
    .union([z.literal(''), z.email('Enter a valid email, or leave it empty')])
    .optional()
    .transform((v) => (v ? v : undefined)),
});
export type CheckoutContact = z.infer<typeof checkoutContactSchema>;

export const pincodeSchema = z
  .string()
  .trim()
  .regex(/^[1-9]\d{5}$/, 'Enter a 6-digit pincode');

export const indianAddressSchema = z.object({
  line1: z.string().trim().min(1, 'Enter the house or flat and street').max(200),
  line2: z.string().trim().max(200).optional(),
  landmark: z.string().trim().max(120).optional(),
  city: z.string().trim().min(1, 'Enter the city').max(100),
  state: z.string().trim().min(1, 'Enter the state').max(100),
  pincode: pincodeSchema,
});
export type IndianAddress = z.infer<typeof indianAddressSchema>;

/** A delivery address needs its map pin (ONL-FR-65). */
export const deliveryPinSchema = z.object(
  {
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  },
  { error: 'Drop a pin so we can check delivery' },
);

/** Tracker feedback (ONL-FR-51): a whole star rating and an optional comment. */
export const orderFeedbackSchema = z.object({
  rating: z.number().int('Choose a rating').min(1, 'Choose a rating').max(5),
  comment: z.string().trim().max(1000, 'Keep it under 1000 characters').optional(),
});

/** "I've already paid" (ONL-FR-44, -50; Q5): UPI or bank transfer, optional reference. */
export const selfReportSchema = z.object({
  method: z.enum(['upi', 'bank_transfer']),
  transactionReference: z.string().trim().max(255, 'Keep the reference under 255 characters').optional(),
});
