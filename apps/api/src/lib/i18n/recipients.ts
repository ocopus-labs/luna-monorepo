import { staffLocale, userLanguageOf, type ServerLocale } from './locale';

/** The two reads this needs, so services and specs can pass a narrow client. */
export interface StaffLocaleReader {
  user: {
    findMany(args: {
      where: { id: { in: string[] } };
      select: { id: true; preferences: true };
    }): Promise<{ id: string; preferences: unknown }[]>;
  };
  business: {
    findUnique(args: {
      where: { id: string };
      select: { settings: true };
    }): Promise<{ settings: unknown } | null>;
  };
}

/**
 * Each staff recipient's message language (their choice → the business
 * default → English), in two reads whatever the number of people. A
 * recipient with no row (deleted) gets the business default.
 */
export async function loadStaffLocales(
  prisma: StaffLocaleReader,
  userIds: readonly string[],
  businessId: string | null,
): Promise<Map<string, ServerLocale>> {
  const ids = [...new Set(userIds)];
  const out = new Map<string, ServerLocale>();
  if (ids.length === 0) return out;
  const businessRead: Promise<{ settings: unknown } | null> = businessId
    ? prisma.business.findUnique({
        where: { id: businessId },
        select: { settings: true },
      })
    : Promise.resolve<{ settings: unknown } | null>(null);
  const [users, business] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, preferences: true },
    }),
    businessRead,
  ]);
  const settings: unknown = business?.settings ?? null;
  const prefs = new Map(users.map((u) => [u.id, u.preferences]));
  for (const id of ids) out.set(id, staffLocale(prefs.get(id), settings));
  return out;
}

/** One person's message language (see {@link loadStaffLocales}). */
export async function loadStaffLocale(
  prisma: StaffLocaleReader,
  userId: string,
  businessId: string | null,
): Promise<ServerLocale> {
  return (
    (await loadStaffLocales(prisma, [userId], businessId)).get(userId) ?? 'en'
  );
}

/** The reads {@link loadAccountLocale} needs. */
export interface AccountLocaleReader {
  user: {
    findFirst(args: {
      where: { id: string } | { email: string };
      select: { id: true; preferences: true };
    }): Promise<{ id: string; preferences: unknown } | null>;
  };
  businessUser: {
    findFirst(args: {
      where: { userId: string; status: string; businessId?: string };
      orderBy: { joinedAt: 'desc' };
      select: { business: { select: { settings: true } } };
    }): Promise<{ business: { settings: unknown } | null } | null>;
  };
}

/**
 * An account email's language with no business in hand (sign-in codes,
 * welcome, data export): the person's choice → the default language of the
 * business they open after sign-in (else the one they joined last) →
 * English. Unknown email → English.
 */
export async function loadAccountLocale(
  prisma: AccountLocaleReader,
  who: { id: string } | { email: string },
): Promise<ServerLocale> {
  const user = await prisma.user.findFirst({
    where: who,
    select: { id: true, preferences: true },
  });
  // Both reads run whether or not the account exists, so the work (and
  // timing) of an unknown address matches a known one.
  const chosen = userLanguageOf(user?.preferences);
  const defaultBusinessId = (
    user?.preferences as { defaultBusinessId?: unknown } | null | undefined
  )?.defaultBusinessId;
  const member = await prisma.businessUser.findFirst({
    where: {
      userId: user?.id ?? '',
      status: 'active',
      ...(typeof defaultBusinessId === 'string'
        ? { businessId: defaultBusinessId }
        : {}),
    },
    orderBy: { joinedAt: 'desc' },
    select: { business: { select: { settings: true } } },
  });
  if (!user) return 'en';
  if (chosen) return chosen;
  return staffLocale(user.preferences, member?.business?.settings ?? null);
}
