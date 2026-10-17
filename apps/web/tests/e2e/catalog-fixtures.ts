import { CONSENT_POLICY_VERSION } from '@ocopus/domain/browser';
import { API_URL, PASSWORD, createVerifiedUser, inviteToken } from './support';

/**
 * Catalog test setup through the real API (PRD 08 release criteria): an
 * owner with a cafe, a seeded menu, and team members in other roles. The UI
 * paths under test are driven by the specs; only setup goes through here.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';

export type Call = <T = unknown>(method: string, path: string, body?: unknown) => Promise<T>;

export async function apiSession(email: string, password = PASSWORD): Promise<Call> {
  let res: Response;
  // Better Auth limits sign-ins per IP; a suite that signs in many users waits out the window.
  for (let attempt = 0; ; attempt++) {
    res = await fetch(`${API_URL}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify({ email, password }),
    });
    if (res.status !== 429 || attempt >= 6) break;
    await new Promise((r) => setTimeout(r, 10_000));
  }
  if (!res.ok) throw new Error(`sign-in: ${res.status}`);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    let r: Response;
    // Seeding many rows trips the dev API's per-second limit; wait it out.
    for (let attempt = 0; ; attempt++) {
      r = await fetch(`${API_URL}${path}`, {
        method,
        headers: {
          origin: BASE_URL,
          cookie,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      if (r.status !== 429 || attempt >= 8) break;
      const wait = Number(r.headers.get('retry-after') ?? 1);
      await new Promise((resolve) => setTimeout(resolve, (wait + 0.2) * 1000));
    }
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
    return (await r.json().catch(() => null)) as T;
  };
}

export async function consent(call: Call): Promise<void> {
  await call('POST', '/api/v1/users/consent', {
    consents: [
      { type: 'notice_ack', granted: true },
      { type: 'analytics', granted: true },
      { type: 'marketing', granted: false },
    ],
    version: CONSENT_POLICY_VERSION,
  });
}

export interface Business {
  id: string;
  slug: string;
  type: string;
  name: string;
  base: string;
}

export async function createCafe(call: Call, name: string): Promise<Business> {
  const created = await call<{ business?: Business } & Partial<Business>>(
    'POST',
    '/api/v1/business',
    {
      name,
      type: 'cafe',
      address: { country: 'IN', city: 'Bengaluru', state: 'KA' },
      contact: { phone: '+919800000000' },
      settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
    },
  );
  const b = (created.business ?? created) as Business;
  return { id: b.id, slug: b.slug, type: b.type, name, base: `/${b.type}/${b.slug}` };
}

export interface Owner {
  email: string;
  name: string;
  call: Call;
  business: Business;
}

export async function owner(tag: string, businessName = 'QA Catalog Cafe'): Promise<Owner> {
  const user = await createVerifiedUser(tag);
  const call = await apiSession(user.email);
  await consent(call);
  const business = await createCafe(call, businessName);
  return { ...user, call, business };
}

export async function setFeature(host: Owner, featureKey: string, on: boolean): Promise<void> {
  try {
    await host.call(
      'POST',
      `/api/v1/business/${host.business.id}/features/${on ? 'enable' : 'disable'}`,
      { featureKey },
    );
  } catch (error) {
    // Already in the wanted state (e.g. a restaurant starts with tables on).
    if (/already (enabled|disabled)/i.test(String(error))) return;
    throw error;
  }
}

/** A verified, consented user added to the owner's business with a role. */
export async function member(
  host: Owner,
  tag: string,
  role: 'manager' | 'staff' | 'accountant',
): Promise<{ email: string; name: string }> {
  const user = await createVerifiedUser(tag);
  const call = await apiSession(user.email);
  await consent(call);
  await setFeature(host, 'team', true).catch((e) => console.warn('enable team:', String(e)));
  // Nobody is added without accepting (BE-TEAM-07): invite, then accept the link.
  const { invitation } = await host.call<{ invitation: { id: string } }>(
    'POST',
    `/api/v1/business/${host.business.id}/team/invite`,
    { email: user.email, role },
  );
  const token = await inviteToken(invitation.id);
  await call('POST', `/api/v1/invitations/${token}/accept`);
  return user;
}

export interface SeededMenu {
  categories: { id: string; name: string }[];
  items: { id: string; name: string; categoryId: string }[];
}

const MENU: { category: string; items: [string, number, boolean | null][] }[] = [
  {
    category: 'Starters',
    items: [
      ['Paneer tikka', 260, true],
      ['Chicken 65', 290, false],
      ['Masala papad', 70, true],
    ],
  },
  {
    category: 'Mains',
    items: [
      ['Dal makhani', 240, true],
      ['Butter chicken', 360, false],
      ['Veg biryani', 280, true],
    ],
  },
  {
    category: 'Breads',
    items: [
      ['Butter naan', 60, true],
      ['Tandoori roti', 35, true],
    ],
  },
  {
    category: 'Drinks',
    items: [
      ['Masala chai', 40, true],
      ['Fresh lime soda', 90, true],
      ['Mineral water', 20, null],
    ],
  },
];

export async function seedMenu(host: Owner, extraItems = 0): Promise<SeededMenu> {
  const base = `/api/v1/business/${host.business.id}/menu`;
  const out: SeededMenu = { categories: [], items: [] };
  for (const section of MENU) {
    const { category } = await host.call<{ category: { id: string; name: string } }>(
      'POST',
      `${base}/categories`,
      { name: section.category, requiresKitchen: section.category !== 'Drinks' },
    );
    out.categories.push(category);
    for (const [name, price, veg] of section.items) {
      const { item } = await host.call<{ item: { id: string; name: string; categoryId: string } }>(
        'POST',
        `${base}/items`,
        {
          name,
          price,
          categoryId: category.id,
          isAvailable: name !== 'Chicken 65',
          ...(veg === null ? {} : { isVegetarian: veg }),
          ...(name === 'Butter naan'
            ? {
                modifiers: {
                  sizes: [],
                  addOns: [{ name: 'Extra butter', price: 15, sortOrder: 0 }],
                },
              }
            : {}),
        },
      );
      out.items.push(item);
    }
  }
  const drinks = out.categories[3]!;
  for (let i = 0; i < extraItems; i++) {
    const { item } = await host.call<{ item: { id: string; name: string; categoryId: string } }>(
      'POST',
      `${base}/items`,
      { name: `Cold coffee ${i + 1}`, price: 120 + i, categoryId: drinks.id, isVegetarian: true },
    );
    out.items.push(item);
  }
  return out;
}
