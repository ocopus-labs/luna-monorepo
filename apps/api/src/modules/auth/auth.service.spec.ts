import {
  BadRequestException,
  NotFoundException,
  HttpException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AuthService,
  DEFAULT_USER_PREFERENCES,
  normalizePreferences,
} from './auth.service';
import { UpdatePreferencesDto } from './dto/update-preferences.dto';

/** The rejection of `p`, typed for assertions; fails if `p` resolves. */
const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

/**
 * Profile and preferences (BE-12 profile fields, BE-36 display preferences,
 * PRD 01 AUTH-FR-24/32/33). Proves the profile exposes a pending deletion with
 * its schedule, that preferences round-trip the display fields the old DTO
 * stripped, that `defaultBusinessId` must be a business the user can open, and
 * that a malformed stored document never reaches a client.
 */
const BIZ = '5b0c6f8e-1f7a-4a57-9a43-8a3c3c0e9c11';

function makeService(stored: unknown = null, membership = true) {
  const prisma = {
    user: {
      findUnique: jest
        .fn()
        .mockImplementation(
          ({ select }: { select?: Record<string, boolean> }) => {
            if (select?.preferences)
              return Promise.resolve({ preferences: stored });
            if (select?.banned) return Promise.resolve({ banned: false });
            return Promise.resolve(null);
          },
        ),
      update: jest.fn().mockResolvedValue({}),
    },
    businessUser: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          membership
            ? { id: 'bu-1', role: 'manager', permissions: [], status: 'active' }
            : null,
        ),
    },
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({ franchiseId: null }),
    },
    franchiseUser: { findFirst: jest.fn().mockResolvedValue(null) },
    franchise: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const service = new AuthService(prisma as never, {} as never);
  return { service, prisma };
}

describe('AuthService.getUserById (profile)', () => {
  it('exposes a pending deletion and when it will be carried out', async () => {
    const { service, prisma } = makeService();
    const requested = new Date('2026-10-01T00:00:00Z');
    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'u-1',
      email: 'a@example.test',
      name: 'Asha',
      image: null,
      emailVerified: true,
      twoFactorEnabled: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      deletionRequestedAt: requested,
    });

    const user = await service.getUserById('u-1');

    expect(user).toEqual(
      expect.objectContaining({
        id: 'u-1',
        image: undefined,
        twoFactorEnabled: false,
        role: 'manager',
        deletionRequestedAt: requested,
        deletionScheduledFor: new Date('2026-10-31T00:00:00Z'),
      }),
    );
  });

  it('reports no schedule when no deletion is pending', async () => {
    const { service, prisma } = makeService();
    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'u-1',
      email: 'a@example.test',
      name: null,
      image: null,
      emailVerified: true,
      twoFactorEnabled: true,
      createdAt: new Date(),
      deletionRequestedAt: null,
    });

    const user = await service.getUserById('u-1');

    expect(user?.deletionRequestedAt).toBeNull();
    expect(user?.deletionScheduledFor).toBeNull();
    expect(user?.twoFactorEnabled).toBe(true);
    // No saved preferences: no language of their own (i18n PR 5), so the
    // business default (then English) applies.
    expect(user?.language).toBeNull();
  });

  it('carries the saved UI language (i18n) from the same read', async () => {
    const { service, prisma } = makeService();
    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'u-1',
      email: 'a@example.test',
      name: 'Asha',
      image: null,
      emailVerified: true,
      twoFactorEnabled: false,
      createdAt: new Date(),
      deletionRequestedAt: null,
      preferences: { language: 'mr-IN', timezone: 'Asia/Kolkata' },
    });

    const user = await service.getUserById('u-1');

    expect(user?.language).toBe('mr-IN');
    expect(prisma.user.findUnique).toHaveBeenLastCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ preferences: true }),
      }),
    );
  });
});

describe('AuthService preferences', () => {
  it('returns every default when nothing is stored', async () => {
    const { service } = makeService(null);

    await expect(service.getUserPreferences('u-1')).resolves.toEqual(
      DEFAULT_USER_PREFERENCES,
    );
    expect(DEFAULT_USER_PREFERENCES).toEqual(
      expect.objectContaining({
        language: null,
        timezone: 'Asia/Kolkata',
        dateFormat: 'DD/MM/YYYY',
        timeFormat: '12h',
        defaultBusinessId: null,
      }),
    );
  });

  it('404s for a user that does not exist', async () => {
    const { service, prisma } = makeService();
    prisma.user.findUnique.mockResolvedValueOnce(null);

    await expect(service.getUserPreferences('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('stores and returns language, timezone, date and time format', async () => {
    const { service, prisma } = makeService({ orderAlerts: false });

    const out = await service.updateUserPreferences('u-1', {
      language: 'hi-IN',
      timezone: 'Asia/Dubai',
      dateFormat: 'YYYY-MM-DD',
      timeFormat: '24h',
    });

    expect(out).toEqual(
      expect.objectContaining({
        orderAlerts: false, // untouched fields survive the merge
        language: 'hi-IN',
        timezone: 'Asia/Dubai',
        dateFormat: 'YYYY-MM-DD',
        timeFormat: '24h',
      }),
    );
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { preferences: out },
    });
  });

  it('accepts a defaultBusinessId the user can open', async () => {
    const { service } = makeService(null, true);

    const out = await service.updateUserPreferences('u-1', {
      defaultBusinessId: BIZ,
    });

    expect(out.defaultBusinessId).toBe(BIZ);
  });

  it('rejects a defaultBusinessId the user cannot open', async () => {
    const { service, prisma } = makeService(null, false);

    const err = await rejectionOf(
      service.updateUserPreferences('u-1', { defaultBusinessId: BIZ }),
    );

    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toEqual(
      expect.objectContaining({ code: 'DEFAULT_BUSINESS_NOT_ACCESSIBLE' }),
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('clears defaultBusinessId with null without a membership check', async () => {
    const { service, prisma } = makeService({ defaultBusinessId: BIZ });

    const out = await service.updateUserPreferences('u-1', {
      defaultBusinessId: null,
    });

    expect(out.defaultBusinessId).toBeNull();
    expect(prisma.businessUser.findFirst).not.toHaveBeenCalled();
  });
});

describe('normalizePreferences', () => {
  it('drops unknown keys and replaces malformed values with defaults', () => {
    const out = normalizePreferences({
      orderAlerts: 'yes',
      weeklyDigest: false,
      timezone: 'Mars/Olympus',
      dateFormat: 'DD.MM.YY',
      timeFormat: '24h',
      evil: '<script>',
    });

    expect(out).toEqual({
      ...DEFAULT_USER_PREFERENCES,
      weeklyDigest: false,
      timeFormat: '24h',
    });
    expect(out).not.toHaveProperty('evil');
  });

  it('treats a non-object document as empty', () => {
    expect(normalizePreferences(['x'])).toEqual(DEFAULT_USER_PREFERENCES);
    expect(normalizePreferences('x')).toEqual(DEFAULT_USER_PREFERENCES);
  });
});

describe('UpdatePreferencesDto', () => {
  const check = (body: object) =>
    validate(plainToInstance(UpdatePreferencesDto, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

  it('accepts the display preferences the old DTO stripped', async () => {
    await expect(
      check({
        language: 'en-IN',
        timezone: 'Asia/Kolkata',
        dateFormat: 'MM/DD/YYYY',
        timeFormat: '12h',
        defaultBusinessId: BIZ,
      }),
    ).resolves.toEqual([]);
    await expect(check({ defaultBusinessId: null })).resolves.toEqual([]);
    // i18n PR 5: null clears the language (the business default applies).
    await expect(check({ language: null })).resolves.toEqual([]);
    expect(await check({ language: 'not a tag!' })).not.toEqual([]);
  });

  it.each([
    [{ timezone: 'Not/AZone' }],
    [{ dateFormat: 'DD.MM.YYYY' }],
    [{ timeFormat: 'military' }],
    [{ language: 'not a locale!' }],
    [{ defaultBusinessId: 'biz-1' }],
    [{ orderAlerts: 'true' }],
  ])('rejects %j', async (body) => {
    const errors = await check(body);
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe('language preference after i18n PR 5', () => {
  it('reads the legacy stored default en-IN as "not chosen"', () => {
    expect(normalizePreferences({ language: 'en-IN' }).language).toBeNull();
    expect(normalizePreferences({ language: 'en' }).language).toBe('en');
    expect(normalizePreferences({ language: 'mr-IN' }).language).toBe('mr-IN');
  });
});
