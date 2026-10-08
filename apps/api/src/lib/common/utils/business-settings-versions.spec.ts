import { ConflictException } from '@nestjs/common';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
} from './business-settings.util';

/**
 * Optimistic concurrency per settings section (PRD 16, BE-SET-02).
 *
 * The contract: a save that carries the version it loaded is refused with a
 * coded 409 when the section moved on in between; a save without one always
 * goes through; and a bump moves only the sections the save touched, so a
 * parallel editor of a different section is never told they are stale.
 */

const conflictOf = (fn: () => void): ConflictException => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ConflictException) return e;
    throw e;
  }
  throw new Error('expected a ConflictException');
};

describe('assertSettingsVersion', () => {
  it('treats a section that was never versioned as version 0', () => {
    expect(() => assertSettingsVersion({}, 'tax', 0)).not.toThrow();
    expect(() =>
      assertSettingsVersion({ versions: { upi: 3 } }, 'tax', 0),
    ).not.toThrow();
  });

  it('never throws when the caller sent no expectedVersion', () => {
    expect(() =>
      assertSettingsVersion({ versions: { tax: 7 } }, 'tax', undefined),
    ).not.toThrow();
    expect(() =>
      assertSettingsVersion({ versions: { tax: 7 } }, 'tax', null),
    ).not.toThrow();
  });

  it('accepts the current version', () => {
    expect(() =>
      assertSettingsVersion({ versions: { hours: 4 } }, 'hours', 4),
    ).not.toThrow();
  });

  it('refuses a stale version with SETTINGS_CONFLICT carrying section and current version', () => {
    const err = conflictOf(() =>
      assertSettingsVersion({ versions: { hours: 5 } }, 'hours', 4),
    );
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({
      code: 'SETTINGS_CONFLICT',
      details: { section: 'hours', currentVersion: 5 },
    });
  });

  it('refuses a version ahead of the stored one too (not only behind)', () => {
    const err = conflictOf(() => assertSettingsVersion({}, 'loyalty', 1));
    expect(err.getResponse()).toMatchObject({
      code: 'SETTINGS_CONFLICT',
      details: { section: 'loyalty', currentVersion: 0 },
    });
  });

  it('reads a malformed stored version as 0', () => {
    const settings = { versions: { tax: 'nine', upi: -2, loyalty: 1.5 } };
    expect(() => assertSettingsVersion(settings, 'tax', 0)).not.toThrow();
    expect(() => assertSettingsVersion(settings, 'upi', 0)).not.toThrow();
    expect(() => assertSettingsVersion(settings, 'loyalty', 0)).not.toThrow();
  });
});

describe('bumpSettingsVersions', () => {
  it('starts a never-versioned section at 1', () => {
    expect(bumpSettingsVersions({}, ['tax']).versions).toEqual({ tax: 1 });
  });

  it('increments only the listed sections and keeps the others', () => {
    const before = {
      currency: 'INR',
      versions: { tax: 2, upi: 5, hours: 1 },
    };
    const after = bumpSettingsVersions(before, ['tax', 'hours']);
    expect(after.versions).toEqual({ tax: 3, upi: 5, hours: 2 });
    // Other keys of the blob survive, and the input is not mutated.
    expect(after.currency).toBe('INR');
    expect(before.versions).toEqual({ tax: 2, upi: 5, hours: 1 });
  });

  it('bumps a section listed twice only once', () => {
    const after = bumpSettingsVersions({ versions: { defaults: 1 } }, [
      'defaults',
      'defaults',
    ]);
    expect(after.versions).toEqual({ defaults: 2 });
  });

  it('drops malformed versions instead of carrying them forward', () => {
    const after = bumpSettingsVersions(
      { versions: { tax: 'x', upi: -1, loyalty: 2.5, hours: 3, junk: 9 } },
      ['tax'],
    );
    // tax: malformed -> 0 -> 1. upi/loyalty malformed: gone. junk: not a section.
    expect(after.versions).toEqual({ tax: 1, hours: 3 });
  });

  it('returns the blob unchanged when no section is listed', () => {
    const before = { versions: { tax: 'x' } };
    expect(bumpSettingsVersions(before, [])).toBe(before);
  });
});
