import { registerDecorator, ValidationOptions } from 'class-validator';

/** True for a real calendar date written `YYYY-MM-DD` (`2026-02-31` is not). */
export function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return (
    probe.getUTCFullYear() === y &&
    probe.getUTCMonth() === mo - 1 &&
    probe.getUTCDate() === d
  );
}

/**
 * A calendar date key (`YYYY-MM-DD`) that is a real date. A pattern alone
 * lets `2026-02-31` through, which `new Date` rolls into 3 March, so a
 * February receipt would be booked in March (finance-brief D9). Pair it with
 * `@Matches(/^\d{4}-\d{2}-\d{2}$/)` so the contract still documents the
 * pattern.
 */
export function IsDateKey(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isDateKey',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate: (value: unknown) => isDateKey(value),
        defaultMessage: () =>
          '$property must be a real calendar date written YYYY-MM-DD',
      },
    });
  };
}
