import type { Call, Owner } from './catalog-fixtures';
import type { StockSeed } from './inventory-fixtures';

/**
 * Inventory phase C setup through the real API (inventory-brief §5.7–5.8):
 * suppliers, purchase orders (draft and sent) and a prep recipe. Setup only;
 * the UI under test is driven by the specs.
 */

export interface PoLine {
  id: string;
  inventoryItemId: string;
  name: string;
  unit: string;
  quantity: string;
  qtyBase: string;
  receivedBase: string;
  closed: boolean;
  closedShort: boolean;
  closeReason: string | null;
}

export interface Po {
  id: string;
  number: number;
  orderNumber: string;
  status: string;
  source: string;
  supplier: { id: string; name: string } | null;
  totalAmount: string | null;
  receivedValue: string | null;
  lines: PoLine[];
  receipts: {
    id: string;
    lines: { verdict: string; variancePct: string; value: string | null }[];
  }[];
}

export const poBase = (businessId: string) => `/api/v1/business/${businessId}/purchase-orders`;

export async function createSupplier(
  call: Call,
  businessId: string,
  body: Record<string, unknown>,
): Promise<{ id: string; name: string }> {
  const r = await call<{ supplier: { id: string; name: string } }>(
    'POST',
    `/api/v1/business/${businessId}/suppliers`,
    body,
  );
  return r.supplier;
}

export async function createPo(
  call: Call,
  businessId: string,
  body: Record<string, unknown>,
): Promise<Po> {
  const r = await call<{ purchaseOrder: Po }>('POST', poBase(businessId), {
    idempotencyKey: crypto.randomUUID(),
    ...body,
  });
  return r.purchaseOrder;
}

export async function receive(
  call: Call,
  businessId: string,
  poId: string,
  items: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
): Promise<{ purchaseOrder: Po; receipt: Po['receipts'][number] | null }> {
  return call('POST', `${poBase(businessId)}/${poId}/receive`, {
    items,
    idempotencyKey: crypto.randomUUID(),
    ...extra,
  });
}

export async function getPo(call: Call, businessId: string, poId: string): Promise<Po> {
  return (await call<{ purchaseOrder: Po }>('GET', `${poBase(businessId)}/${poId}`)).purchaseOrder;
}

/** Fresh Farms with a 10 kg paneer line at ₹380/kg, sent; and a draft for flour in bags. */
export async function seedPurchasing(host: Owner, stock: StockSeed) {
  const biz = host.business.id;
  const farms = await createSupplier(host.call, biz, {
    name: 'Fresh Farms Dairy',
    contactPerson: 'Ravi Kumar',
    phone: '+91 98765 43210',
    email: 'orders@freshfarms.example',
    categories: ['dairy'],
    paymentTerms: 'Net 15',
    taxId: '27AAPFU0939F1ZV',
  });
  const mill = await createSupplier(host.call, biz, {
    name: 'Shree Flour Mill',
    phone: '+91 91234 56780',
    categories: ['raw_materials'],
    paymentTerms: 'Cash on delivery',
  });
  const sent = await createPo(host.call, biz, {
    supplierId: farms.id,
    status: 'sent',
    expectedDate: undefined,
    items: [
      { inventoryItemId: stock.paneer, quantity: 10, unit: 'kg', unitPrice: 380 },
      { inventoryItemId: stock.mozzarella, quantity: 5, unit: 'kg', unitPrice: 520 },
      { inventoryItemId: stock.milk, quantity: 12, unit: 'l', unitPrice: 64 },
    ],
  });
  const draft = await createPo(host.call, biz, {
    supplierId: mill.id,
    notes: 'Deliver before Friday lunch.',
    items: [{ inventoryItemId: stock.flour, quantity: 4, unit: 'Bag', unitPrice: 950 }],
  });
  return { farms, mill, sent, draft };
}

/** Makhani gravy: 5 L per batch from onion, milk and mozzarella (a stand-in for butter). */
export async function seedPrepRecipe(host: Owner, stock: StockSeed) {
  await host.call('PUT', `/api/v1/business/${host.business.id}/inventory/${stock.gravy}/recipe`, {
    yieldQty: 5,
    yieldUnit: 'l',
    lines: [
      { inventoryItemId: stock.onion, qty: 2, unit: 'kg' },
      { inventoryItemId: stock.milk, qty: 1.5, unit: 'l' },
      { inventoryItemId: stock.mozzarella, qty: 250, unit: 'g' },
      { inventoryItemId: stock.salt, qty: 40, unit: 'g' },
    ],
  });
}
