import type { CheckoutPaymentOption } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * The guest forms' field errors in the UI language. `@ocopus/validation`
 * words its rules in English (one copy shared with the API's checks); the
 * store pages show them through this table. A message not listed here is
 * shown as given.
 */
const FIELD_ERRORS: Readonly<Record<string, () => string>> = {
  'Enter your name': m.store_field_name_required,
  'Keep the name under 255 characters': m.store_field_name_long,
  'Enter a 10-digit mobile number': m.store_field_phone,
  'Enter a valid email, or leave it empty': m.store_field_email,
  'Enter the house or flat and street': m.store_field_line1,
  'Enter the city': m.store_field_city,
  'Enter the state': m.store_field_state,
  'Enter a 6-digit pincode': m.store_field_pincode,
  'Drop a pin so we can check delivery': m.store_field_pin,
  'Choose a rating': m.store_field_rating,
  'Keep it under 1000 characters': m.store_field_comment_long,
  'Keep the reference under 255 characters': m.store_field_reference_long,
};

/** A validation message → the same rule in the UI language. */
export function guestFieldError(message: string): string {
  return FIELD_ERRORS[message]?.() ?? message;
}

/**
 * The checkout's payment choices (client-core decides which), worded in the
 * UI language. `isDelivery` picks "Pay on delivery" or "Pay at pickup".
 */
export function localisePaymentOptions(
  options: readonly CheckoutPaymentOption[],
  isDelivery: boolean,
  testMode: boolean,
): { value: string; label: string; description: string }[] {
  // CQ-15: with UPI its own choice, "pay at pickup" means cash only.
  const withUpi = options.some((o) => o.value === 'upi');
  return options.map((o) => {
    switch (o.value) {
      case 'razorpay':
        return {
          value: o.value,
          label: m.store_payopt_online(),
          description: testMode ? m.store_payopt_online_desc_test() : m.store_payopt_online_desc(),
        };
      case 'dodo':
        return {
          value: o.value,
          label: m.store_payopt_card(),
          description: m.store_payopt_card_desc(),
        };
      case 'cash':
        return {
          value: o.value,
          label: isDelivery ? m.store_pay_on_delivery() : m.store_pay_at_pickup(),
          description: withUpi ? m.store_payopt_cash_only_desc() : m.store_payopt_cash_desc(),
        };
      case 'upi':
        return {
          value: o.value,
          label: isDelivery ? m.store_payopt_upi_delivery() : m.store_payopt_upi_pickup(),
          description: m.store_payopt_upi_desc(),
        };
      case 'card':
        return {
          value: o.value,
          label: isDelivery ? m.store_payopt_card_delivery() : m.store_payopt_card_pickup(),
          description: m.store_payopt_card_in_person_desc(),
        };
      default:
        return { ...o };
    }
  });
}
