import { restaurantOwner } from './orders-fixtures';
import { member, setFeature, type Owner } from './catalog-fixtures';
import { grantFeatures } from './support';

/**
 * Settings setup through the real API (PRD 16 §12). A restaurant owner with a
 * believable business; managers, staff and accountants are added through the
 * team route like the Team page does.
 */

export const biz = (host: Owner) => `/api/v1/business/${host.business.id}`;

/**
 * `features` are granted straight in the database before any business-scoped
 * call, so the API's 5-minute feature cache never holds the old set.
 */
export async function settingsOwner(
  tag: string,
  name = 'Masala Junction',
  features: readonly string[] = [],
): Promise<Owner> {
  const host = await restaurantOwner(tag, name);
  if (features.length > 0) await grantFeatures(host.business.id, features);
  await host.call('PATCH', biz(host), {
    description: 'North Indian kitchen and tandoor, open late on weekends.',
    address: {
      street: '14, 100 Feet Road, Indiranagar',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560038',
      country: 'IN',
    },
    contact: { phone: '+919845012345', email: 'hello@masalajunction.in' },
  });
  return host;
}

/** A business that has done most of its setup (hours, GST, tenders, UPI). */
export async function configuredOwner(
  tag: string,
  name = 'Masala Junction',
  features: readonly string[] = [],
): Promise<Owner> {
  const host = await settingsOwner(tag, name, features);
  await host.call('PATCH', `${biz(host)}/settings`, {
    businessHours: {
      Monday: { open: '11:00', close: '23:00', isClosed: false },
      Tuesday: { open: '11:00', close: '23:00', isClosed: false },
      Wednesday: { open: '11:00', close: '23:00', isClosed: false },
      Thursday: { open: '11:00', close: '23:00', isClosed: false },
      Friday: { open: '11:00', close: '01:00', isClosed: false },
      Saturday: { open: '11:00', close: '01:00', isClosed: false },
      Sunday: { open: '12:00', close: '22:00', isClosed: true },
    },
    paymentMethods: ['cash', 'card', 'upi'],
    serviceCharge: 0,
  });
  await host.call('PUT', `${biz(host)}/tax/settings`, {
    enabled: true,
    regime: 'gst_india',
    registrationNumber: '29AAPFU0939F1ZR',
    legalName: 'Masala Junction Foods LLP',
    regionCode: '29',
    regionName: 'Karnataka',
    defaultTaxRate: 5,
    invoicePrefix: 'MJ',
    financialYearStart: 4,
    gstConfig: { placeOfSupply: '29', compositionScheme: false },
  });
  await host.call('PUT', `${biz(host)}/qr/settings`, {
    enabled: true,
    vpa: 'masalajunction@okhdfcbank',
    merchantName: 'Masala Junction',
  });
  return host;
}

export async function withFeatures(host: Owner, slugs: readonly string[]): Promise<void> {
  await grantFeatures(host.business.id, slugs);
}

export { member, setFeature };
export type { Owner };
