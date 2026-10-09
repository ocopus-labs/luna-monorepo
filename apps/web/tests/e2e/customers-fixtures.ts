import { member, owner, setFeature, type Owner } from './catalog-fixtures';
import { seedFinanceMenu, type FinanceMenu } from './finance-fixtures';
import { orderTotal } from './orders-fixtures';
import { grantFeatures } from './support';
import { proPlan } from './team-fixtures';

/**
 * Customers phase A setup through the real API (customers-brief §12.3): a cafe
 * with a small guest book (regulars with paid orders, one with email consent,
 * a likely duplicate pair), plus a manager, a staff member and an accountant.
 * Setup only; the UI under test is driven by the specs.
 */

const key = () => `seed-${crypto.randomUUID()}`;
const base = (host: Owner) => `/api/v1/business/${host.business.id}`;

export interface Guest {
  id: string;
  name: string;
  phone: string;
}

export interface CustomersFixture {
  host: Owner;
  menu: FinanceMenu;
  asha: Guest;
  ravi: Guest;
  meera: Guest;
  /** Same name and phone ending as Asha: the duplicates queue pairs them. */
  ashaDup: Guest;
  manager: { email: string; name: string };
  staff: { email: string; name: string };
  accountant: { email: string; name: string };
}

/** A unique valid Indian mobile ending in `last4`. */
export function mobile(last4: string): string {
  const mid = String(Math.floor(Math.random() * 1e5)).padStart(5, '0');
  return `+919${mid}${last4}`;
}

export async function addCustomer(
  host: Owner,
  body: { name: string; phone: string; email?: string; tags?: string[]; notes?: string; taxId?: string },
): Promise<Guest> {
  const r = await host.call<{ customer: { id: string } }>('POST', `${base(host)}/customers`, body);
  return { id: r.customer.id, name: body.name, phone: body.phone };
}

/** One paid, completed takeaway order for a customer. */
export async function paidOrder(host: Owner, customerId: string, menuItemId: string, price: number, qty = 1) {
  const r = await host.call<{ order: { id: string } }>('POST', `${base(host)}/orders`, {
    orderType: 'takeaway',
    customerId,
    items: [{ menuItemId, name: 'Item', quantity: qty, basePrice: price }],
    idempotencyKey: key(),
  });
  const total = await orderTotal(host, r.order.id);
  await host.call('POST', `${base(host)}/payments`, {
    orderId: r.order.id,
    amount: total,
    method: 'cash',
    cashReceived: total,
    idempotencyKey: key(),
  });
  await host.call('PATCH', `${base(host)}/orders/${r.order.id}/status`, { status: 'completed' }).catch(() => undefined);
  return r.order.id;
}

export async function recordConsent(host: Owner, customerId: string): Promise<void> {
  await host.call('POST', `${base(host)}/customers/${customerId}/consents`, {
    channel: 'email',
    state: 'granted',
    source: 'staff_in_person',
    attestation: true,
  });
}

export async function customersFixture(tag: string, name = 'QA Guest Book Cafe'): Promise<CustomersFixture> {
  const host = await owner(tag, name);
  await grantFeatures(host.business.id, ['menu', 'pos', 'orders', 'team']);
  await setFeature(host, 'team', true).catch(() => undefined);
  const menu = await seedFinanceMenu(host);

  const asha = await addCustomer(host, {
    name: 'Asha Rao',
    phone: mobile('3210'),
    email: `asha.${tag}@example.in`,
    tags: ['Regular', 'Office lunch'],
    notes: 'Prefers the window table.',
    taxId: '27AAPFU0939F1ZV',
  });
  const ravi = await addCustomer(host, { name: 'Ravi Kumar', phone: mobile('4417'), tags: ['Regular'] });
  const meera = await addCustomer(host, {
    name: 'Meera Iyer',
    phone: mobile('9082'),
    email: `meera.${tag}@example.in`,
  });
  const ashaDup = await addCustomer(host, { name: 'Asha Rao', phone: mobile('3210') });
  for (const [n, last] of [
    ['Kabir Shah', '1200'],
    ['Nisha Menon', '5521'],
    ['Arjun Patel', '7734'],
    ['Farah Khan', '0846'],
    ['Vikram Singh', '6650'],
  ] as const) {
    await addCustomer(host, { name: n, phone: mobile(last) });
  }

  await paidOrder(host, asha.id, menu.thali, 280, 2);
  await paidOrder(host, asha.id, menu.chai, 40, 3);
  await paidOrder(host, asha.id, menu.paneer, 260);
  await paidOrder(host, ravi.id, menu.thali, 280);
  await paidOrder(host, ravi.id, menu.lassi, 90, 2);
  await paidOrder(host, meera.id, menu.paneer, 260);
  await paidOrder(host, ashaDup.id, menu.chai, 40);
  await recordConsent(host, asha.id);

  await proPlan(host);
  const manager = await member(host, `${tag}-mgr`, 'manager');
  const staff = await member(host, `${tag}-staff`, 'staff');
  const accountant = await member(host, `${tag}-acct`, 'accountant');
  return { host, menu, asha, ravi, meera, ashaDup, manager, staff, accountant };
}
