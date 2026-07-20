import { registerDecorator, ValidationOptions } from 'class-validator';
import { isValidPhone, defaultPhoneRegion } from '../utils/phone.util';

/**
 * Validates that a value is a real, dialable phone number.
 *
 * Replaces the hand-rolled `@Matches(/^\+?[\d\s-]+$/)` that was repeated across
 * DTOs: that pattern requires no digits at all, so `"-"` and `"-------"` both
 * passed and were persisted as customer phone numbers and handed to the SMS
 * gateway. This delegates to libphonenumber, which is also what decides whether
 * the number can be normalized for dedup — so validation and normalization
 * can't drift apart.
 */
export function IsPhoneNumber(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isPhoneNumber',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && isValidPhone(value),
        defaultMessage: () =>
          `$property must be a valid phone number (region ${defaultPhoneRegion()})`,
      },
    });
  };
}
