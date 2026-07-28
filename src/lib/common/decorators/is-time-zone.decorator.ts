import { registerDecorator, ValidationOptions } from 'class-validator';
import { isValidTimeZone } from '../utils/date.util';

/**
 * Validates that a value is an IANA timezone this runtime recognises.
 *
 * `Restaurant.timezone` was accepted as any string up to 50 characters, so a
 * typo persisted quietly and then threw on *read*, inside `Intl.DateTimeFormat`,
 * as a 500 from whatever happened to render a date next. `isValidTimeZone` was
 * written for exactly this and had never been called from a write path.
 *
 * The stakes changed with appointments: the outlet zone stops being a reporting
 * detail and becomes the thing every slot, shift window and booking instant is
 * resolved against. A bad value is then a booking flow that cannot open.
 */
export function IsTimeZone(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isTimeZone',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && isValidTimeZone(value),
        defaultMessage: () =>
          '$property must be a valid IANA timezone, e.g. Asia/Kolkata',
      },
    });
  };
}
