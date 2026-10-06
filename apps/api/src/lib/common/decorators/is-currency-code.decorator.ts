import {
  isISO4217CurrencyCode,
  registerDecorator,
  ValidationOptions,
} from 'class-validator';

/**
 * Validates an ISO 4217 currency id in its canonical upper-case form (`INR`).
 *
 * Currency was accepted as any string up to 10 characters (BE-40), so `inr`,
 * `Rs` or `rupees` persisted and then broke `Intl.NumberFormat` on every read,
 * and payment providers rejected the order. class-validator's own check
 * upper-cases first, which would store `inr` as-is; this one does not.
 */
export function IsCurrencyCode(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isCurrencyCode',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' &&
          value === value.toUpperCase() &&
          isISO4217CurrencyCode(value),
        defaultMessage: () =>
          '$property must be an ISO 4217 currency code in upper case, e.g. INR',
      },
    });
  };
}
