import { findIndianState } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import type { AddressFields, AddressPart } from '@ocopus/ui/maps';
import { indianAddressSchema } from '@ocopus/validation';

/**
 * `LocationField` errors for an Indian address, from the shared
 * `indianAddressSchema` (the API's DTOs accept the same values), in the
 * page's language.
 *
 * - `required: true` (a delivery address): line 1, city, state and pincode
 *   must be there.
 * - `required: false` (the business's own address, all optional today):
 *   only what was entered is checked, the pincode's shape and the state
 *   being one of ours.
 */
type Errors = Partial<Record<AddressPart, string>>;

const MESSAGES: Partial<Record<AddressPart, () => string>> = {
  line1: m.ui_location_err_line1,
  city: m.ui_location_err_city,
  state: m.ui_location_err_state,
  pincode: m.settings_general_err_pincode,
};

/** Every part the full schema refuses (a delivery address). */
function requiredErrors(a: AddressFields): Errors {
  const parsed = indianAddressSchema.safeParse({
    line1: a.line1,
    landmark: a.landmark || undefined,
    city: a.city,
    state: a.state.trim(),
    pincode: a.pincode.trim(),
  });
  const e: Errors = {};
  for (const issue of parsed.error?.issues ?? []) {
    const part = issue.path[0] as AddressPart;
    const message = MESSAGES[part];
    if (message) e[part] ??= message();
  }
  return e;
}

/** Only what was entered: the pincode's shape. */
function enteredErrors(a: AddressFields): Errors {
  const pincode = a.pincode.trim();
  const bad = !!pincode && !indianAddressSchema.shape.pincode.safeParse(pincode).success;
  return bad ? { pincode: m.settings_general_err_pincode() } : {};
}

export function indianLocationErrors(
  a: AddressFields,
  { required }: { required: boolean },
): Errors {
  const e = required ? requiredErrors(a) : enteredErrors(a);
  const state = a.state.trim();
  if (state && !findIndianState(state)) e.state ??= m.ui_location_err_state();
  return e;
}
