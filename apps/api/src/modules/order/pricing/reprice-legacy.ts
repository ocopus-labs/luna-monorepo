// CH-9: OrderService.repriceLegacy, the arithmetic unchanged.
import type { PricingDiscount } from '@ocopus/domain';
import { roundMoney } from 'src/lib/payments';
import type { OrderItem, OrderPricing } from '../interfaces';

function legacyDiscountAmount(
  discount: PricingDiscount | undefined,
  subtotal: number,
): number {
  if (!discount) return 0;
  const value = Math.max(0, Number(discount.value) || 0);
  const amount =
    discount.type === 'percentage'
      ? (subtotal * Math.min(100, value)) / 100
      : value;
  return roundMoney(Math.min(amount, subtotal));
}

function legacyServiceCharge(existing: OrderPricing, subtotal: number): number {
  return existing.serviceChargeRate != null
    ? roundMoney((subtotal * existing.serviceChargeRate) / 100)
    : roundMoney(Math.max(0, Number(existing.serviceCharge) || 0));
}

/** A stored GST split is kept, scaled to the new tax amount. */
function scaledTaxBreakdown(
  existing: OrderPricing,
  taxAmount: number,
): OrderPricing['taxBreakdown'] {
  const taxBreakdown = existing.taxBreakdown;
  if (!taxBreakdown) return taxBreakdown;
  const oldTax = Number(existing.taxAmount) || 0;
  const factor = oldTax > 0 ? taxAmount / oldTax : 0;
  return {
    ...taxBreakdown,
    componentTotals: Object.fromEntries(
      Object.entries(taxBreakdown.componentTotals ?? {}).map(([k, v]) => [
        k,
        roundMoney(Number(v) * factor),
      ]),
    ),
    totalTax: taxAmount,
  };
}

/**
 * Orders priced before the GST pricing change keep the formula they were
 * created with, so an open pre-deploy order never changes total silently:
 * tax = blended rate × subtotal (before discount), service charge untaxed,
 * total = subtotal + tax − discount + service charge. A stored GST split is
 * kept, scaled to the new tax amount.
 */
export function repriceLegacy(
  existing: OrderPricing,
  items: OrderItem[],
  discount: PricingDiscount | undefined,
): OrderPricing {
  const subtotal = roundMoney(items.reduce((s, i) => s + i.totalPrice, 0));
  const rate = Number(existing.taxRate) || 0;
  const taxAmount = roundMoney((subtotal * rate) / 100);
  const discountAmount = legacyDiscountAmount(discount, subtotal);
  const serviceCharge = legacyServiceCharge(existing, subtotal);
  const total = roundMoney(
    Math.max(0, subtotal + taxAmount - discountAmount + serviceCharge),
  );
  const taxBreakdown = scaledTaxBreakdown(existing, taxAmount);
  return {
    subtotal,
    taxRate: rate,
    taxAmount,
    ...(discount && {
      discountType: discount.type,
      discountValue: discount.value,
    }),
    discountAmount,
    serviceCharge,
    ...(existing.serviceChargeRate != null && {
      serviceChargeRate: existing.serviceChargeRate,
    }),
    total,
    ...(taxBreakdown && { taxBreakdown }),
  };
}
