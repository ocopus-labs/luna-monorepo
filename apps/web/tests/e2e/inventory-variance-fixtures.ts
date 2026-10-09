import type { Owner } from './catalog-fixtures';

/**
 * Inventory phase B setup through the real API (inventory-brief §5.4–5.6,
 * §9.3): count helpers and a fixed scenario on the phase A stock room.
 */

export interface CountLine {
  inventoryItemId: string;
  name: string;
  baseUnit: string;
  countedBase: string | null;
  expectedBase?: string;
  bandBase?: string;
  varianceBase?: string | null;
  varianceValue?: string | null;
  withinTolerance?: boolean | null;
  unitCostBase?: string;
}

export interface CountDetail {
  id: string;
  number: number;
  status: string;
  blind: boolean;
  canSeeExpected: boolean;
  canPost: boolean;
  postBlockedCode: string | null;
  varianceValue?: string | null;
  outsideCount: number | null;
  ownerNotified: boolean;
  lines: CountLine[];
}

type Call = Owner['call'];

const key = (tag: string) => `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export async function startCount(
  call: Call,
  businessId: string,
  body: {
    type: 'full' | 'cycle' | 'spot';
    scope?: { categories?: string[]; itemIds?: string[]; notCountedDays?: number };
    blind?: boolean;
  },
): Promise<CountDetail> {
  const { count } = await call<{ count: CountDetail }>(
    'POST',
    `/api/v1/business/${businessId}/inventory/counts`,
    { ...body, idempotencyKey: key('start') },
  );
  return count;
}

export async function enterLines(
  call: Call,
  businessId: string,
  countId: string,
  lines: { inventoryItemId: string; entry: { unit: string; qty: number }[] }[],
): Promise<{ lines: CountLine[]; countedCount: number }> {
  return call('PATCH', `/api/v1/business/${businessId}/inventory/counts/${countId}/lines`, {
    lines,
  });
}

export async function getCount(call: Call, businessId: string, countId: string) {
  return (
    await call<{ count: CountDetail }>(
      'GET',
      `/api/v1/business/${businessId}/inventory/counts/${countId}`,
    )
  ).count;
}

export async function postCount(
  call: Call,
  businessId: string,
  countId: string,
  reasons: { inventoryItemId: string; reasonCode: string; note?: string }[] = [],
  idempotencyKey = key('post'),
) {
  return (
    await call<{ count: CountDetail; idempotentReplay?: boolean }>(
      'POST',
      `/api/v1/business/${businessId}/inventory/counts/${countId}/post`,
      { reasons, idempotencyKey },
    )
  ).count;
}

/** Log waste through the movements endpoint. */
export async function logWaste(
  call: Call,
  businessId: string,
  itemId: string,
  qty: number,
  unit: string,
  reasonCode = 'spoiled',
) {
  await call('POST', `/api/v1/business/${businessId}/inventory/${itemId}/movements`, {
    kind: 'waste',
    qty,
    unit,
    reasonCode,
  });
}
