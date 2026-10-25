import { describe, expect, it } from 'vitest';
import {
  canManageTransfers,
  canViewTransfers,
  isStockTransferStatus,
  STOCK_TRANSFER_CANCELLABLE,
  STOCK_TRANSFER_RECEIVABLE,
  STOCK_TRANSFER_STATUSES,
  transferPartnerRefusal,
  type TransferPartyFacts,
} from '../src/index';

const G = '27AAACR5055K1Z7';
const outlet = (o: Partial<TransferPartyFacts> & { id: string }): TransferPartyFacts => ({
  ownerId: 'o1',
  franchiseId: 'f1',
  franchiseRelation: 'company',
  status: 'active',
  closingRequestedAt: null,
  gstin: G,
  ...o,
});

describe('stock transfers (RX-09)', () => {
  it('statuses', () => {
    expect(STOCK_TRANSFER_STATUSES).toEqual([
      'requested',
      'approved',
      'in_transit',
      'partially_received',
      'received',
      'cancelled',
    ]);
    expect(STOCK_TRANSFER_CANCELLABLE).toEqual(['requested', 'approved']);
    expect(STOCK_TRANSFER_RECEIVABLE).toEqual(['in_transit', 'partially_received']);
    expect(isStockTransferStatus('in_transit')).toBe(true);
    expect(isStockTransferStatus('sent')).toBe(false);
  });

  it('roles: MANAGER and above work them, the accountant reads, STAFF neither', () => {
    for (const r of ['manager', 'restaurant_owner', 'franchise_owner', 'super_admin']) {
      expect(canManageTransfers(r)).toBe(true);
    }
    expect(canManageTransfers('staff')).toBe(false);
    expect(canManageTransfers('accountant')).toBe(false);
    expect(canViewTransfers('accountant')).toBe(true);
    expect(canViewTransfers('staff')).toBe(false);
    expect(canManageTransfers(null)).toBe(false);
  });

  // retail-plan §3.10 matrix.
  it.each([
    ['company ↔ company (warehouse) same GSTIN', outlet({ id: 'a' }), outlet({ id: 'b', ownerId: 'o2' }), null],
    ['same owner, no franchise', outlet({ id: 'a', franchiseId: null, franchiseRelation: null }), outlet({ id: 'b', franchiseId: null, franchiseRelation: null }), null],
    ['same owner, both franchisee in one brand', outlet({ id: 'a', franchiseRelation: 'franchisee' }), outlet({ id: 'b', franchiseRelation: 'franchisee' }), null],
    ['both unregistered', outlet({ id: 'a', gstin: null }), outlet({ id: 'b', gstin: null }), null],
    ['the same outlet', outlet({ id: 'a' }), outlet({ id: 'a' }), 'same_outlet'],
    ['another brand, another owner', outlet({ id: 'a' }), outlet({ id: 'b', ownerId: 'o9', franchiseId: 'f9' }), 'not_found'],
    ['franchisee ↔ company', outlet({ id: 'a' }), outlet({ id: 'b', ownerId: 'o3', franchiseRelation: 'franchisee' }), 'needs_sale'],
    ['same owner: franchisee ↔ company', outlet({ id: 'a' }), outlet({ id: 'b', franchiseRelation: 'franchisee' }), 'needs_sale'],
    ['two owners outside a franchise', outlet({ id: 'a', franchiseId: null }), outlet({ id: 'b', franchiseId: null, ownerId: 'o2' }), 'not_found'],
    ['another GSTIN', outlet({ id: 'a' }), outlet({ id: 'b', gstin: '24AAACR5055K1Z5' }), 'needs_invoice'],
    ['one registered, one not', outlet({ id: 'a' }), outlet({ id: 'b', gstin: null }), 'needs_invoice'],
    ['closing', outlet({ id: 'a' }), outlet({ id: 'b', closingRequestedAt: new Date() }), 'inactive'],
    ['suspended', outlet({ id: 'a' }), outlet({ id: 'b', status: 'suspended' }), 'inactive'],
  ])('%s', (_name, a, b, want) => {
    expect(transferPartnerRefusal(a, b)).toBe(want);
  });
});
