import { member, owner, type Owner } from './catalog-fixtures';
import { businessOnPro } from './billing-fixtures';
import { grantFeatures } from './support';
import { seedStock } from './inventory-fixtures';

/**
 * The assistant (PRD 15, assistant brief phase A) against a real API run
 * with the fake AI provider (`AI_PROVIDER_FAKE=1`): no provider traffic.
 * A Pro business with the assistant and the features its suggestions read.
 */
export interface AssistantFixture {
  host: Owner;
  manager: { email: string; name: string };
  staff: { email: string; name: string };
  accountant: { email: string; name: string };
}

export async function acknowledgeDisclosure(call: Owner['call'], businessId: string): Promise<void> {
  const status = await call<{ ready: boolean; consent?: { version: string; providers: string[] } }>(
    'GET',
    `/api/v1/business/${businessId}/agent/status`,
  );
  if (!status.ready || !status.consent) throw new Error('assistant not ready for consent');
  await call('POST', `/api/v1/business/${businessId}/agent/consent`, {
    version: status.consent.version,
    providers: status.consent.providers,
  });
}

export async function assistantFixture(tag: string, name = 'Masala Junction'): Promise<AssistantFixture> {
  const host = await owner(tag, name);
  await businessOnPro(host.business.id);
  await grantFeatures(host.business.id, ['ai-assistant', 'orders', 'menu', 'inventory', 'tables', 'analytics', 'team']);
  // A few items under par, so "running low" has an answer.
  await seedStock(host).catch((e: unknown) => console.warn('seed stock:', String(e)));
  const manager = await member(host, `${tag}-mgr`, 'manager');
  const staff = await member(host, `${tag}-staff`, 'staff');
  const accountant = await member(host, `${tag}-acct`, 'accountant');
  return { host, manager, staff, accountant };
}
